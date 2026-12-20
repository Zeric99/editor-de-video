import { memo, useEffect, useRef, useState } from 'react'
import { Eye, EyeOff, Volume2, VolumeX, Lock, Unlock, Plus, Trash2, ZoomIn, ZoomOut, Scissors, Magnet } from 'lucide-react'
import type { Clip, Project, Track, TrackKind } from '@shared/types'
import { clipDuration, clipEnd } from '@shared/anim'
import { newTrack, TRANSITIONS } from '@shared/defaults'
import { getState, useStore } from '../store'
import { api, fmtTime, mediaUrl } from '../api'
import { addAssetClip, deleteClips, EPS, findClip, freeSpot, projectEnd, setTransition, sortClips, splitClip } from '../ops'

const HEAD_W = 150
const RULER_H = 26
const rowH = (k: TrackKind) => (k === 'video' ? 66 : k === 'audio' ? 50 : 34)
const SUB_H = 30

const waveCache = new Map<string, number[] | Promise<number[]>>()
function useWave(file?: string) {
  const [w, setW] = useState<number[] | null>(() => {
    const c = file ? waveCache.get(file) : undefined
    return Array.isArray(c) ? c : null
  })
  useEffect(() => {
    if (!file) return
    const c = waveCache.get(file)
    if (Array.isArray(c)) return setW(c)
    const pr = (c as Promise<number[]>) ?? api.waveform(file)
    waveCache.set(file, pr)
    void pr.then((v) => {
      waveCache.set(file, v)
      setW(v)
    })
  }, [file])
  return w
}

function Wave({ file, from, to, speed, width, height, color }: { file?: string; from: number; to: number; speed: number; width: number; height: number; color: string }) {
  const peaks = useWave(file)
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c || !peaks) return
    const w = Math.max(1, Math.min(8000, Math.round(width)))
    c.width = w
    c.height = height
    const g = c.getContext('2d')!
    g.clearRect(0, 0, w, height)
    g.fillStyle = color
    const span = to - from
    for (let x = 0; x < w; x++) {
      const a = Math.floor((from + (x / w) * span) * 100)
      const b = Math.max(a + 1, Math.floor((from + ((x + 1) / w) * span) * 100))
      let m = 0
      for (let i = a; i < b && i < peaks.length; i++) m = Math.max(m, peaks[i])
      const hh = Math.max(1, m * height)
      g.fillRect(x, (height - hh) / 2, 1, hh)
    }
  }, [peaks, from, to, width, height, color, speed])
  return <canvas ref={ref} className="wave" style={{ width, height }} />
}

interface DragState {
  kind: 'move' | 'trimL' | 'trimR'
  ids: string[]
  x0: number
  y0: number
  orig: Record<string, { start: number; in: number; out: number; track: string }>
  trackIdx: number
  moved: boolean
}

function snapTargets(p: Project, exclude: string[], time: number): number[] {
  const pts = [0, time]
  for (const t of p.tracks) for (const c of t.clips) if (!exclude.includes(c.id)) pts.push(c.start, clipEnd(c))
  return pts
}

const ClipView = memo(function ClipView({ c, track, zoom, selected, project }: { c: Clip; track: Track; zoom: number; selected: boolean; project: Project }) {
  const a = c.assetId ? project.assets.find((x) => x.id === c.assetId) : undefined
  const dur = clipDuration(c)
  const w = Math.max(2, dur * zoom)
  const h = rowH(track.kind) - 6
  const kfTimes = new Set<number>()
  const tr = c.framing[project.activeOutput] ?? c.transform
  for (const pr of Object.values(tr)) for (const k of pr.keys ?? []) kfTimes.add(Math.round(k.t * 100) / 100)
  if (c.view360) for (const pr of [c.view360.yaw, c.view360.pitch, c.view360.roll, c.view360.fov]) for (const k of pr.keys ?? []) kfTimes.add(Math.round(k.t * 100) / 100)
  const cls = `clip ${track.kind} ${selected ? 'sel' : ''} ${c.kind === 'text' ? 'text' : ''} ${a?.status === 'processing' ? 'proc' : ''} ${a?.status === 'error' ? 'err' : ''}`
  const stripW = 160 * (h / 90)
  return (
    <div className={cls} data-clip={c.id} style={{ left: c.start * zoom, width: w, height: h }}>
      {track.kind === 'video' && a?.thumb && <div className="strip" style={{ backgroundImage: `url("${mediaUrl(a.thumb)}")`, backgroundSize: `${stripW * 10}px ${h}px` }} />}
      {a?.hasAudio && a.waveform && !c.audio.muted && (
        <Wave file={a.waveform} from={c.in} to={c.out} speed={c.speed} width={w} height={track.kind === 'audio' ? h - 16 : 18} color={track.kind === 'audio' ? '#7fd3a6' : 'rgba(255,255,255,.55)'} />
      )}
      <div className="clip-label">
        {c.transitionIn && <span className="tr-badge" title={`Transición: ${c.transitionIn.type}`}>⧓</span>}
        {a?.is360 && <span className="badge">360</span>}
        {c.speed !== 1 && <span className="badge">{c.speed}×</span>}
        {c.kind === 'text' ? c.text?.content : c.label ?? a?.name}
      </div>
      {c.transitionIn && <div className="tr-zone" style={{ width: c.transitionIn.duration * zoom }} />}
      {track.kind === 'audio' && !!a?.beats?.length && (
        <svg className="beats" width={w} height={h}>
          {a.beats.filter((b) => b >= c.in && b <= c.out).map((b, i) => {
            const x = ((b - c.in) / c.speed) * zoom
            return <line key={i} x1={x} x2={x} y1={h * 0.45} y2={h} />
          })}
        </svg>
      )}
      {[...kfTimes].map((t) => (
        <span key={t} className="kf" style={{ left: t * zoom - 4 }} />
      ))}
      <div className="h-l" data-trim="L" />
      <div className="h-r" data-trim="R" />
    </div>
  )
})

function Playhead({ zoom, height, scroller }: { zoom: number; height: number; scroller: React.RefObject<HTMLDivElement | null> }) {
  const time = useStore((s) => s.time)
  const playing = useStore((s) => s.playing)
  useEffect(() => {
    const sc = scroller.current
    if (!sc || !playing) return
    const x = time * zoom
    if (x > sc.scrollLeft + sc.clientWidth - HEAD_W - 60 || x < sc.scrollLeft) sc.scrollLeft = Math.max(0, x - 100)
  }, [time, playing])
  return <div className="playhead" style={{ left: HEAD_W + time * zoom, height }} />
}

export function Timeline() {
  const project = useStore((s) => s.project)
  const zoom = useStore((s) => s.zoom)
  const selection = useStore((s) => s.selection)
  const [snap, setSnap] = useState(true)
  const scroller = useRef<HTMLDivElement>(null)
  const drag = useRef<DragState | null>(null)
  const [guide, setGuide] = useState<number | null>(null)
  const fps = project.fps
  const end = Math.max(projectEnd(project), ...project.subtitles.cues.map((c) => c.end), 10)
  const width = (end + 30) * zoom

  const rows: { track: Track; top: number; h: number }[] = []
  let y = RULER_H
  for (const t of project.tracks) {
    rows.push({ track: t, top: y, h: rowH(t.kind) })
    y += rowH(t.kind)
  }
  const subTop = y
  const totalH = y + SUB_H

  const timeAt = (clientX: number) => {
    const r = scroller.current!.getBoundingClientRect()
    return Math.max(0, (clientX - r.left - HEAD_W + scroller.current!.scrollLeft) / zoom)
  }
  const rowAt = (clientY: number) => {
    const r = scroller.current!.getBoundingClientRect()
    const yy = clientY - r.top + scroller.current!.scrollTop
    return rows.findIndex((rw) => yy >= rw.top && yy < rw.top + rw.h)
  }

  const doSnap = (t: number, exclude: string[]) => {
    if (!snap) return { t, hit: null as number | null }
    const th = 8 / zoom
    let best: number | null = null
    for (const p of snapTargets(getState().project, exclude, getState().time)) if (Math.abs(p - t) < th && (best === null || Math.abs(p - t) < Math.abs(best - t))) best = p
    return best === null ? { t, hit: null } : { t: best, hit: best }
  }

  const onClipPointerDown = (e: React.PointerEvent) => {
    const el = (e.target as HTMLElement).closest('[data-clip]') as HTMLElement | null
    if (!el || e.button !== 0) return
    e.stopPropagation()
    const id = el.dataset.clip!
    const s = getState()
    const f = findClip(s.project, id)
    if (!f) return
    if (f.track.locked) return
    let sel = s.selection
    if (e.shiftKey || e.ctrlKey) sel = sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]
    else if (!sel.includes(id)) sel = [id]
    s.select(sel)
    const trim = (e.target as HTMLElement).dataset.trim
    const ids = trim ? [id] : sel
    const orig: DragState['orig'] = {}
    for (const cid of ids) {
      const ff = findClip(s.project, cid)
      if (ff) orig[cid] = { start: ff.clip.start, in: ff.clip.in, out: ff.clip.out, track: ff.track.id }
    }
    drag.current = { kind: trim === 'L' ? 'trimL' : trim === 'R' ? 'trimR' : 'move', ids, x0: e.clientX, y0: e.clientY, orig, trackIdx: rowAt(e.clientY), moved: false }
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    s.beginGesture()
  }

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const s = getState()
    const dt = (e.clientX - d.x0) / zoom
    if (!d.moved && Math.abs(e.clientX - d.x0) < 3 && Math.abs(e.clientY - d.y0) < 3) return
    d.moved = true
    if (d.kind === 'move') {
      const lead = d.ids[0]
      const o = d.orig[lead]
      const leadDur = clipDuration(findClip(s.project, lead)!.clip)
      let ns = Math.max(0, o.start + dt)
      const a = doSnap(ns, d.ids)
      const b = doSnap(ns + leadDur, d.ids)
      if (a.hit !== null) ns = a.t
      else if (b.hit !== null) ns = b.t - leadDur
      setGuide(a.hit ?? b.hit)
      ns = Math.round(ns * fps) / fps
      const delta = ns - o.start
      const ri = rowAt(e.clientY)
      s.live((p) => {
        for (const cid of d.ids) {
          const f = findClip(p, cid)
          if (!f) continue
          f.clip.start = Math.max(0, d.orig[cid].start + delta)
          // cambio de pista (solo arrastre simple)
          if (d.ids.length === 1 && ri >= 0) {
            const target = p.tracks[ri]
            const compatible = target && !target.locked && (f.clip.kind === 'text' ? target.kind === 'text' : (target.kind === 'audio') === (f.track.kind === 'audio') && target.kind !== 'text')
            if (compatible && target.id !== f.track.id) {
              f.track.clips = f.track.clips.filter((c) => c.id !== cid)
              target.clips.push(f.clip)
            }
          }
        }
      })
    } else {
      const id = d.ids[0]
      const o = d.orig[id]
      s.live((p) => {
        const f = findClip(p, id)
        if (!f) return
        const c = f.clip
        const a = c.assetId ? p.assets.find((x) => x.id === c.assetId) : undefined
        const unlimited = c.kind === 'text' || a?.kind === 'image'
        const minDur = 1 / fps
        if (d.kind === 'trimR') {
          let endT = o.start + (o.out - o.in) / c.speed + dt
          const sn = doSnap(endT, [id])
          if (sn.hit !== null) endT = sn.t
          setGuide(sn.hit)
          let out = o.in + (endT - o.start) * c.speed
          if (!unlimited && a) out = Math.min(out, a.duration)
          c.out = Math.max(o.in + minDur * c.speed, out)
        } else {
          let ns = o.start + dt
          const sn = doSnap(ns, [id])
          if (sn.hit !== null) ns = sn.t
          setGuide(sn.hit)
          ns = Math.max(0, Math.min(ns, o.start + (o.out - o.in) / c.speed - minDur))
          let nin = o.in + (ns - o.start) * c.speed
          if (unlimited) {
            c.start = ns
            c.out = o.out - (ns - o.start) * c.speed
            c.in = 0
            if (c.out < minDur) c.out = minDur
          } else {
            if (nin < 0) {
              nin = 0
              ns = o.start - o.in / c.speed
            }
            c.start = ns
            c.in = nin
          }
        }
      })
    }
  }

  const onPointerUp = () => {
    const d = drag.current
    drag.current = null
    setGuide(null)
    if (!d) return
    const s = getState()
    if (d.moved && d.kind === 'move') {
      // resolver solapes: los clips que caen encima de otros se colocan en el primer hueco libre
      s.live((p) => {
        for (const cid of d.ids) {
          const f = findClip(p, cid)
          if (!f) continue
          const c = f.clip
          const others = f.track.clips.filter((x) => x.id !== cid && !d.ids.includes(x.id))
          const hit = others.some((o) => clipEnd(o) > c.start + EPS && o.start < clipEnd(c) - EPS)
          if (hit) {
            c.transitionIn = undefined
            c.start = freeSpot({ ...f.track, clips: others }, c.start, clipDuration(c))
          }
          if (c.transitionIn) {
            const prev = others.filter((o) => o.start < c.start).sort((a, b) => b.start - a.start)[0]
            if (!prev || Math.abs(clipEnd(prev) - (c.start + c.transitionIn.duration)) > 0.05) c.transitionIn = undefined
          }
          sortClips(f.track)
        }
      })
    }
    s.endGesture()
  }

  const onBgPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    const s = getState()
    s.select([])
    s.setPlaying(false)
    s.setTime(Math.round(timeAt(e.clientX) * fps) / fps)
    const move = (ev: PointerEvent) => s.setTime(Math.round(timeAt(ev.clientX) * fps) / fps)
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    const s = getState()
    const t = Math.round(timeAt(e.clientX) * fps) / fps
    const ri = rowAt(e.clientY)
    const trackId = ri >= 0 ? s.project.tracks[ri].id : undefined
    const assetId = e.dataTransfer.getData('application/x-asset')
    const trans = e.dataTransfer.getData('application/x-transition')
    if (trans) {
      const el = (e.target as HTMLElement).closest('[data-clip]') as HTMLElement | null
      if (!el) return s.toast('Suelta la transición sobre el segundo clip del corte', 'info')
      let err: string | null = null
      s.commit((p) => {
        err = setTransition(p, el.dataset.clip!, trans as any, 0.5)
      })
      if (err) s.toast(err, 'error')
      return
    }
    if (assetId) {
      const a = s.project.assets.find((x) => x.id === assetId)
      if (!a) return
      let newId = ''
      s.commit((p) => {
        newId = addAssetClip(p, a, t, trackId).id
      })
      s.select([newId])
      return
    }
    if (e.dataTransfer.files.length) {
      const paths = Array.from(e.dataTransfer.files).map((f) => api.pathForFile(f)).filter(Boolean)
      const assets = await api.importMedia(paths)
      let pos = t
      s.commit((p) => {
        for (const a of assets) {
          p.assets.push(a)
          const c = addAssetClip(p, a, pos, trackId)
          pos = clipEnd(c)
        }
      })
    }
  }

  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey) {
      const s = getState()
      const t = timeAt(e.clientX)
      const nz = Math.max(4, Math.min(600, zoom * (e.deltaY > 0 ? 0.85 : 1.18)))
      s.set({ zoom: nz })
      requestAnimationFrame(() => {
        const sc = scroller.current!
        const r = sc.getBoundingClientRect()
        sc.scrollLeft = Math.max(0, t * nz - (e.clientX - r.left - HEAD_W))
      })
    } else if (e.shiftKey) {
      scroller.current!.scrollLeft += e.deltaY
    }
  }

  const trackOp = (id: string, fn: (t: Track) => void) => getState().commit((p) => {
    const t = p.tracks.find((x) => x.id === id)
    if (t) fn(t)
  })

  const addTrack = (kind: TrackKind) => getState().commit((p) => {
    const n = p.tracks.filter((t) => t.kind === kind).length + 1
    const t = newTrack(kind, n)
    if (kind === 'audio') p.tracks.push(t)
    else if (kind === 'text') p.tracks.unshift(t)
    else p.tracks.splice(p.tracks.findIndex((x) => x.kind === 'video'), 0, t)
  })

  // marcas de la regla
  const step = zoom > 150 ? 0.5 : zoom > 60 ? 1 : zoom > 25 ? 2 : zoom > 10 ? 5 : 10
  const ticks: number[] = []
  for (let t = 0; t <= end + 30; t += step) ticks.push(t)

  const splitAtPlayhead = () => {
    const s = getState()
    const t = s.time
    s.commit((p) => {
      const targets = s.selection.length ? s.selection : p.tracks.filter((tr) => !tr.locked).flatMap((tr) => tr.clips.filter((c) => t > c.start && t < clipEnd(c)).map((c) => c.id))
      for (const id of targets) splitClip(p, id, t)
    })
  }

  return (
    <div className="timeline">
      <div className="tl-toolbar">
        <button className="ib" title="Dividir en el cabezal (S)" onClick={splitAtPlayhead}><Scissors size={15} /></button>
        <button className="ib" title="Borrar selección (Supr). Mayús+Supr borra cerrando el hueco" onClick={() => {
          const s = getState()
          s.commit((p) => deleteClips(p, s.selection, false))
          s.select([])
        }}><Trash2 size={15} /></button>
        <button className={`ib ${snap ? 'on' : ''}`} title="Imán (ajustar a bordes y cabezal)" onClick={() => setSnap(!snap)}><Magnet size={15} /></button>
        <span className="sep" />
        <button className="ib" title="Añadir pista de vídeo" onClick={() => addTrack('video')}><Plus size={13} />V</button>
        <button className="ib" title="Añadir pista de audio" onClick={() => addTrack('audio')}><Plus size={13} />A</button>
        <button className="ib" title="Añadir pista de texto" onClick={() => addTrack('text')}><Plus size={13} />T</button>
        <span className="grow" />
        <span className="dim small">Ctrl+rueda: zoom · Mayús+rueda: desplazar</span>
        <button className="ib" onClick={() => getState().set({ zoom: Math.max(4, zoom / 1.4) })}><ZoomOut size={15} /></button>
        <input type="range" min={4} max={400} value={zoom} onChange={(e) => getState().set({ zoom: Number(e.target.value) })} style={{ width: 120 }} />
        <button className="ib" onClick={() => getState().set({ zoom: Math.min(600, zoom * 1.4) })}><ZoomIn size={15} /></button>
      </div>
      <div className="tl-scroll" ref={scroller} onWheel={onWheel} onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
        <div className="tl-inner" style={{ width: HEAD_W + width, height: totalH }}>
          <div className="track-row ruler-row" style={{ top: 0, height: RULER_H }}>
            <div className="track-head" style={{ width: HEAD_W }} />
            <div className="ruler" style={{ width }} onPointerDown={onBgPointerDown}>
              {ticks.map((t) => (
                <span key={t} className="tick" style={{ left: t * zoom }}>{Number.isInteger(t) ? fmtTime(t, fps).slice(0, 5) : ''}</span>
              ))}
            </div>
          </div>
          {rows.map(({ track, top, h }) => (
            <div key={track.id} className={`track-row ${track.kind}`} style={{ top, height: h }}>
              <div className="track-head" style={{ width: HEAD_W }}>
                <span className="tname" title={track.name}>{track.name}</span>
                {track.kind !== 'audio' && (
                  <button className="ib xs" title="Ocultar" onClick={() => trackOp(track.id, (t) => (t.hidden = !t.hidden))}>{track.hidden ? <EyeOff size={13} /> : <Eye size={13} />}</button>
                )}
                {track.kind !== 'text' && (
                  <button className="ib xs" title="Silenciar" onClick={() => trackOp(track.id, (t) => (t.muted = !t.muted))}>{track.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}</button>
                )}
                <button className="ib xs" title="Bloquear" onClick={() => trackOp(track.id, (t) => (t.locked = !t.locked))}>{track.locked ? <Lock size={13} /> : <Unlock size={13} />}</button>
                {!track.clips.length && (
                  <button className="ib xs" title="Eliminar pista" onClick={() => getState().commit((p) => { p.tracks = p.tracks.filter((t) => t.id !== track.id) })}><Trash2 size={12} /></button>
                )}
              </div>
              <div className={`track-lane ${track.locked ? 'locked' : ''} ${track.hidden ? 'hidden' : ''}`} style={{ width }} onPointerDown={onBgPointerDown}>
                <div className="clips" onPointerDown={onClipPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
                  {track.clips.map((c) => (
                    <ClipView key={c.id} c={c} track={track} zoom={zoom} selected={selection.includes(c.id)} project={project} />
                  ))}
                </div>
              </div>
            </div>
          ))}
          <div className="track-row sub" style={{ top: subTop, height: SUB_H }}>
            <div className="track-head" style={{ width: HEAD_W }}>
              <span className="tname">Subtítulos</span>
              <button className="ib xs" title="Mostrar/ocultar subtítulos" onClick={() => getState().commit((p) => { p.subtitles.enabled = !p.subtitles.enabled })}>{project.subtitles.enabled ? <Eye size={13} /> : <EyeOff size={13} />}</button>
            </div>
            <div className="track-lane" style={{ width }} onPointerDown={onBgPointerDown}>
              {project.subtitles.cues.map((c) => (
                <div key={c.id} className="cue" style={{ left: c.start * zoom, width: Math.max(2, (c.end - c.start) * zoom) }} title={c.words.map((w) => w.text).join(' ')}
                  onPointerDown={(e) => {
                    e.stopPropagation()
                    getState().set({ leftTab: 'subtitles' })
                    getState().setTime(c.start)
                    window.dispatchEvent(new CustomEvent('focus-cue', { detail: c.id }))
                  }}>
                  {c.words.map((w) => w.text).join(' ')}
                </div>
              ))}
            </div>
          </div>
          {guide !== null && <div className="snap-guide" style={{ left: HEAD_W + guide * zoom, height: totalH }} />}
          <Playhead zoom={zoom} height={totalH} scroller={scroller} />
        </div>
      </div>
      <datalist id="transitions">{TRANSITIONS.map((t) => <option key={t.id} value={t.id} />)}</datalist>
    </div>
  )
}
