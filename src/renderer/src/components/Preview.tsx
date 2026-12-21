import { useEffect, useMemo, useRef, useState } from 'react'
import { Pause, Play, SkipBack, SkipForward, ChevronLeft, ChevronRight, ScanEye, Shield } from 'lucide-react'
import type { Project } from '@shared/types'
import { clipEnd } from '@shared/anim'
import { buildAss } from '@shared/ass'
import { SAFE_ZONES } from '@shared/defaults'
import { Compositor } from '../engine/compositor'
import { SubsOverlay } from '../engine/subs'
import { getState, useStore } from '../store'
import { api, fmtTime, mediaUrl } from '../api'
import { findClip, projectEnd } from '../ops'
import { editableTransform, setPropAt } from '../kf'
import { evalProp } from '@shared/anim'

/** Código de tiempo aparte: es lo único de React que cambia en cada fotograma al reproducir. */
function Timecode({ fps, total }: { fps: number; total: number }) {
  const time = useStore((s) => s.time)
  return <span className="tc">{fmtTime(time, fps)} <span className="dim">/ {fmtTime(total, fps)}</span></span>
}

const endOf = (p: Project) => p.subtitles.cues.reduce((m, c) => Math.max(m, c.end), projectEnd(p))

export function Preview() {
  const project = useStore((s) => s.project)
  const playing = useStore((s) => s.playing)
  const time = useStore((s) => (s.playing ? -1 : s.time)) // reproduciendo, la preview se dibuja sin pasar por React
  const quality = useStore((s) => s.previewQuality)
  const showSafe = useStore((s) => s.showSafe)
  const selection = useStore((s) => s.selection)
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const subsRef = useRef<HTMLCanvasElement>(null)
  const comp = useRef<Compositor | null>(null)
  const subs = useRef<SubsOverlay | null>(null)
  const [box, setBox] = useState({ w: 300, h: 500 })
  const [realFrame, setRealFrame] = useState<string | null>(null)
  const [rendering, setRendering] = useState(false)
  const out = project.outputs.find((o) => o.id === project.activeOutput) ?? project.outputs[0]

  // tamaño visible manteniendo proporción
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect()
      const aspect = out.width / out.height
      let w = r.width - 24
      let h = w / aspect
      if (h > r.height - 24) {
        h = r.height - 24
        w = h * aspect
      }
      setBox({ w: Math.max(50, w), h: Math.max(50, h) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [out.width, out.height])

  useEffect(() => {
    comp.current = new Compositor(canvasRef.current!)
    comp.current.onNeedRedraw = () => {
      if (!getState().playing) redraw()
    }
    subs.current = new SubsOverlay(subsRef.current!)
    return () => {
      comp.current?.stopAll()
      subs.current?.destroy()
    }
  }, [])

  // ASS (textos + subtítulos) para la salida activa
  const ass = useMemo(() => buildAss(project, out), [project.tracks, project.subtitles, out])
  useEffect(() => {
    void subs.current?.setContent(ass).then(() => redraw())
  }, [ass])

  const redraw = () => {
    const c = comp.current
    if (!c) return
    const s = getState()
    const o = s.project.outputs.find((x) => x.id === s.project.activeOutput) ?? s.project.outputs[0]
    c.setOutput(o, s.previewQuality)
    // justo al final no hay ningún clip debajo del cabezal: se enseña el último fotograma, no negro
    const end = projectEnd(s.project)
    const t = end > 0 && Math.abs(s.time - end) < 1e-3 ? end - 0.5 / s.project.fps : s.time
    c.sync(s.project, t, s.playing)
    c.draw(s.project, t)
    subs.current?.render(t, o.width, o.height)
  }

  useEffect(() => {
    if (!playing) redraw()
  }, [project, time, quality, out.id, playing])

  // bucle de reproducción
  useEffect(() => {
    if (!playing) {
      comp.current?.stopAll()
      return
    }
    let raf = 0
    let last = performance.now()
    let known = getState().project
    let end = endOf(known)
    const loop = (now: number) => {
      const dt = (now - last) / 1000
      last = now
      const s = getState()
      if (s.project !== known) end = endOf((known = s.project)) // se puede editar mientras suena
      let t = s.time + dt
      if (t >= end) {
        t = end
        s.setPlaying(false)
      }
      s.setTime(t)
      redraw()
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [playing])

  useEffect(() => setRealFrame(null), [time, project, playing])

  // ---- gizmo de transformación ----
  const sel = selection.length === 1 ? findClip(project, selection[0]) : null
  const selClip = sel && time >= sel.clip.start && time < clipEnd(sel.clip) && sel.track.kind !== 'audio' ? sel.clip : null
  const selAsset = selClip ? project.assets.find((a) => a.id === selClip.assetId) : undefined
  const scale = comp.current ? box.w / comp.current.W : 1
  let gizmo: null | { cx: number; cy: number; w: number; h: number; rot: number } = null
  if (selClip && comp.current && comp.current.W) {
    if (selClip.kind === 'media') {
      const r = comp.current.clipRect(project, selClip, time - selClip.start)
      if (r) gizmo = { cx: r.cx * scale, cy: r.cy * scale, w: r.w * scale, h: r.h * scale, rot: r.rot }
    } else {
      const tr = editableTransform(selClip, out.id)
      gizmo = { cx: box.w / 2 + evalProp(tr.x, 0) * box.w, cy: box.h / 2 + evalProp(tr.y, 0) * box.h, w: 0, h: 0, rot: 0 }
    }
  }

  const drag = useRef<null | { mode: 'move' | 'scale' | 'look'; x: number; y: number; start: any }>(null)
  const onPointerDown = (e: React.PointerEvent, mode: 'move' | 'scale' | 'look') => {
    if (!selClip) return
    e.stopPropagation()
    ;(e.target as Element).setPointerCapture(e.pointerId)
    const s = getState()
    s.beginGesture()
    const tl = s.time - selClip.start
    const tr = editableTransform(selClip, out.id)
    drag.current = {
      mode,
      x: e.clientX,
      y: e.clientY,
      start: {
        x: evalProp(tr.x, tl), y: evalProp(tr.y, tl), s: evalProp(tr.scale, tl),
        yaw: selClip.view360 ? evalProp(selClip.view360.yaw, tl) : 0,
        pitch: selClip.view360 ? evalProp(selClip.view360.pitch, tl) : 0,
        r: gizmo ? Math.hypot(e.clientX - (stageRect().left + gizmo.cx), e.clientY - (stageRect().top + gizmo.cy)) : 1
      }
    }
  }
  const surfRef = useRef<HTMLDivElement>(null)
  const stageRect = () => surfRef.current!.getBoundingClientRect()
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d || !selClip) return
    const s = getState()
    const tl = s.time - selClip.start
    const dx = (e.clientX - d.x) / box.w
    const dy = (e.clientY - d.y) / box.h
    s.edit((p) => {
      const f = findClip(p, selClip.id)
      if (!f) return
      const c = f.clip
      if (d.mode === 'look' && c.view360) {
        const fov = evalProp(c.view360.fov, tl)
        setPropAt(c.view360.yaw, tl, ((d.start.yaw - dx * fov + 540) % 360) - 180)
        setPropAt(c.view360.pitch, tl, Math.max(-90, Math.min(90, d.start.pitch + dy * fov * (box.h / box.w))))
        return
      }
      const tr = editableTransform(c, out.id)
      if (d.mode === 'move') {
        setPropAt(tr.x, tl, Math.round((d.start.x + dx) * 1000) / 1000)
        setPropAt(tr.y, tl, Math.round((d.start.y + dy) * 1000) / 1000)
      } else {
        const r = gizmo ? Math.hypot(e.clientX - (stageRect().left + gizmo.cx), e.clientY - (stageRect().top + gizmo.cy)) : d.start.r
        setPropAt(tr.scale, tl, Math.max(0.02, Math.round(((d.start.s * r) / Math.max(1, d.start.r)) * 1000) / 1000))
      }
    })
  }
  const onPointerUp = () => {
    if (drag.current) getState().endGesture()
    drag.current = null
  }
  const onWheel = (e: React.WheelEvent) => {
    if (!selClip) return
    const s = getState()
    const tl = s.time - selClip.start
    s.merging(`rueda-${selClip.id}`, () => s.commit((p) => {
      const c = findClip(p, selClip.id)?.clip
      if (!c) return
      if (c.view360 && selAsset?.is360 && !e.shiftKey) {
        setPropAt(c.view360.fov, tl, Math.max(20, Math.min(c.view360.mode === 'flat' ? 170 : 359, evalProp(c.view360.fov, tl) * (e.deltaY > 0 ? 1.06 : 0.94))))
      } else {
        const tr = editableTransform(c, out.id)
        setPropAt(tr.scale, tl, Math.max(0.02, evalProp(tr.scale, tl) * (e.deltaY > 0 ? 0.95 : 1.05)))
      }
    }))
  }

  const total = endOf(project)
  const fps = project.fps
  const s = getState
  const safe = out.width < out.height ? SAFE_ZONES.vertical : SAFE_ZONES.horizontal
  const is360sel = !!(selClip?.view360 && selAsset?.is360 && out.kind === 'flat')

  const checkFrame = async () => {
    setRendering(true)
    try {
      const f = await api.renderFrame(getState().project, out.id, getState().time)
      setRealFrame(mediaUrl(f) + `?t=${Date.now()}`)
    } catch (e) {
      getState().toast(`Error al renderizar el fotograma: ${String((e as Error).message).slice(0, 300)}`, 'error')
    } finally {
      setRendering(false)
    }
  }

  return (
    <div className="preview">
      <div className="stage" ref={stageRef} onPointerDown={() => (s().playing ? s().setPlaying(false) : s().select([]))}>
        <div className="surface" ref={surfRef} style={{ width: box.w, height: box.h }} onWheel={onWheel} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onLostPointerCapture={onPointerUp}>
          <canvas ref={canvasRef} className="layer" />
          <canvas ref={subsRef} className="layer subs" />
          {realFrame && <img className="layer real" src={realFrame} onClick={() => setRealFrame(null)} title="Fotograma renderizado por FFmpeg (clic para cerrar)" />}
          {showSafe && out.kind === 'flat' && (
            <div className="safe" style={{ left: `${safe.left * 100}%`, right: `${safe.right * 100}%`, top: `${safe.top * 100}%`, bottom: `${safe.bottom * 100}%` }} />
          )}
          {gizmo && selClip && (
            is360sel ? (
              <div className="look-area" onPointerDown={(e) => onPointerDown(e, e.shiftKey ? 'move' : 'look')} title="Arrastra para mirar alrededor (rueda = FOV). Mayús+arrastrar = mover." />
            ) : selClip.kind === 'text' ? (
              <div className="gz-text" style={{ left: gizmo.cx - 10, top: gizmo.cy - 10 }} onPointerDown={(e) => onPointerDown(e, 'move')} title="Arrastra para mover el texto" />
            ) : (
              <div
                className="gizmo"
                style={{ left: gizmo.cx - gizmo.w / 2, top: gizmo.cy - gizmo.h / 2, width: gizmo.w, height: gizmo.h, transform: `rotate(${gizmo.rot}deg)` }}
                onPointerDown={(e) => onPointerDown(e, 'move')}
              >
                {['nw', 'ne', 'sw', 'se'].map((h) => (
                  <span key={h} className={`hd ${h}`} onPointerDown={(e) => onPointerDown(e, 'scale')} />
                ))}
              </div>
            )
          )}
        </div>
      </div>
      <div className="transport">
        <button className="ib" title="Inicio (Inicio)" onClick={() => s().setTime(0)}><SkipBack size={16} /></button>
        <button className="ib" title="Fotograma anterior (←)" onClick={() => s().setTime(s().time - 1 / fps)}><ChevronLeft size={16} /></button>
        <button className="ib play" title="Reproducir / pausa (Espacio)" onClick={() => s().setPlaying(!s().playing)}>{playing ? <Pause size={18} /> : <Play size={18} />}</button>
        <button className="ib" title="Fotograma siguiente (→)" onClick={() => s().setTime(s().time + 1 / fps)}><ChevronRight size={16} /></button>
        <button className="ib" title="Final (Fin)" onClick={() => s().setTime(total)}><SkipForward size={16} /></button>
        <Timecode fps={fps} total={total} />
        <span className="grow" />
        <span className="dim small">{out.width}×{out.height}</span>
        <select value={quality} onChange={(e) => s().set({ previewQuality: Number(e.target.value) })} title="Calidad de la preview">
          <option value={0.25}>Preview ¼</option>
          <option value={0.5}>Preview ½</option>
          <option value={1}>Preview completa</option>
        </select>
        <button className={`ib ${showSafe ? 'on' : ''}`} title="Zonas seguras (lo que tapan los botones de TikTok/Reels)" onClick={() => s().set({ showSafe: !showSafe })}><Shield size={16} /></button>
        <button className="ib" title="Comprobar: renderiza este fotograma con FFmpeg tal y como saldrá en el export" onClick={checkFrame} disabled={rendering}><ScanEye size={16} />{rendering ? '…' : ''}</button>
      </div>
    </div>
  )
}
