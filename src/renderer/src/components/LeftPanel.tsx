import { memo, useEffect, useRef, useState } from 'react'
import { Film, Type, Blend, Captions, Wand2, Upload, Music, Image as ImageIcon, Globe, Trash2 } from 'lucide-react'
import type { Asset, Cue, SubtitleStyle } from '@shared/types'
import { clipEnd } from '@shared/anim'
import { FONTS, SUBTITLE_PRESETS, SUBTITLE_PRESET_NAMES, TEXT_PRESETS, TRANSITIONS, defaultTextStyle } from '@shared/defaults'
import { buildSrt, parseSrt } from '@shared/ass'
import { getState, useStore, type LeftTab } from '../store'
import { api, fmtTime, mediaUrl } from '../api'
import { addAssetClip, addText, applySilenceCut, findClip, setTransition, splitAtTimes } from '../ops'
import { Btn, Color, NumInput, Progress, Row, Section, Select, Slider, Toggle } from './ui'
import { autoReframe } from '../engine/faces'

const TABS: { id: LeftTab; icon: any; name: string }[] = [
  { id: 'media', icon: Film, name: 'Medios' },
  { id: 'text', icon: Type, name: 'Texto' },
  { id: 'transitions', icon: Blend, name: 'Transiciones' },
  { id: 'subtitles', icon: Captions, name: 'Subtítulos' },
  { id: 'tools', icon: Wand2, name: 'Herramientas' }
]

export const MEDIA_FILTERS = [
  { name: 'Medios', extensions: ['mp4', 'mov', 'mkv', 'avi', 'webm', 'mts', 'm2ts', 'insv', 'insp', 'm4v', '3gp', 'mpg', 'mpeg', 'wmv', 'flv', 'gif', 'jpg', 'jpeg', 'png', 'webp', 'heic', 'bmp', 'tif', 'tiff', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus'] },
  { name: 'Todos', extensions: ['*'] }
]

export async function importPaths(paths: string[]) {
  if (!paths.length) return []
  const s = getState()
  const assets = await api.importMedia(paths)
  s.commit((p) => {
    for (const a of assets) p.assets.push(a)
  })
  if (assets.length) s.toast(`${assets.length} archivo(s) importado(s). Generando proxies...`, 'ok')
  return assets
}

export function LeftPanel() {
  const tab = useStore((s) => s.leftTab)
  return (
    <div className="left">
      <div className="tabs-v">
        {TABS.map((t) => (
          <button key={t.id} className={`tab-v ${tab === t.id ? 'act' : ''}`} onClick={() => getState().set({ leftTab: t.id })} title={t.name}>
            <t.icon size={18} />
            <span>{t.name}</span>
          </button>
        ))}
      </div>
      <div className="left-body">
        {tab === 'media' && <MediaBin />}
        {tab === 'text' && <TextPanel />}
        {tab === 'transitions' && <TransitionsPanel />}
        {tab === 'subtitles' && <SubtitlesPanel />}
        {tab === 'tools' && <ToolsPanel />}
      </div>
    </div>
  )
}

function MediaBin() {
  const assets = useStore((s) => s.project.assets)
  const progress = useStore((s) => s.assetProgress)
  const tracks = useStore((s) => s.project.tracks)
  const used = new Set(tracks.flatMap((t) => t.clips.map((c) => c.assetId)))
  const addAtPlayhead = (a: Asset) => {
    const s = getState()
    let id = ''
    s.commit((p) => { id = addAssetClip(p, a, s.time).id })
    s.select([id])
  }
  return (
    <div className="pane">
      <div className="pane-h">
        <span>Medios</span>
        <Btn small kind="primary" onClick={async () => importPaths(await api.openDialog({ title: 'Importar medios', filters: MEDIA_FILTERS, multi: true }))}><Upload size={13} /> Importar</Btn>
      </div>
      <div
        className="dropzone"
        onDragOver={(e) => e.preventDefault()}
        onDrop={async (e) => {
          e.preventDefault()
          await importPaths(Array.from(e.dataTransfer.files).map((f) => api.pathForFile(f)).filter(Boolean))
        }}
      >
        {!assets.length && <div className="empty">Arrastra aquí vídeos, fotos, audio o archivos 360 (.insv)<br />o pulsa Importar</div>}
        <div className="grid">
          {assets.map((a) => (
            <div
              key={a.id}
              className={`asset ${a.status}`}
              draggable={a.status !== 'error'}
              onDragStart={(e) => e.dataTransfer.setData('application/x-asset', a.id)}
              onDoubleClick={() => addAtPlayhead(a)}
              title={`${a.path}\n${a.width}×${a.height} · ${a.vcodec ?? ''} · ${fmtTime(a.duration)}${a.error ? `\nError: ${a.error}` : ''}\nDoble clic: añadir en el cabezal`}
            >
              <div className="thumb">
                {a.thumb ? <img src={mediaUrl(a.thumb)} style={a.kind === 'video' ? { objectFit: 'cover', objectPosition: '0 0', width: '1000%' } : {}} /> : a.kind === 'audio' ? <Music size={28} /> : <ImageIcon size={28} />}
                {a.is360 && <span className="badge b360"><Globe size={10} /> 360{a.raw360 ? ' crudo' : ''}</span>}
                {a.kind !== 'image' && <span className="dur">{fmtTime(a.duration).slice(0, 5)}</span>}
                {a.status === 'processing' && <Progress value={progress[a.id] ?? 0} />}
              </div>
              <div className="aname">{a.name}</div>
              {a.status === 'error' && <div className="err small">Error al procesar</div>}
              {!used.has(a.id) && (
                <button className="ib xs del" title="Quitar del proyecto" onClick={(e) => { e.stopPropagation(); getState().commit((p) => { p.assets = p.assets.filter((x) => x.id !== a.id) }) }}><Trash2 size={12} /></button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}


function TextPanel() {
  return (
    <div className="pane">
      <div className="pane-h"><span>Texto</span></div>
      <div className="hint">Clic para añadir en el cabezal. Edita el contenido y el estilo en el panel derecho.</div>
      <div className="presets">
        {TEXT_PRESETS.map((tp) => (
          <div key={tp.name} className="tpreset" onClick={() => {
            const s = getState()
            let id = ''
            s.commit((p) => {
              const c = addText(p, s.time, tp.content)
              c.text!.style = { ...defaultTextStyle(), ...tp.style }
              c.text!.anim = tp.anim
              c.transform.y = { value: tp.y }
              id = c.id
            })
            s.select([id])
          }}>
            <span style={{ fontFamily: `'${tp.style.font}'`, color: tp.style.color ?? '#fff', background: tp.style.box ? tp.style.boxColor : 'transparent', WebkitTextStroke: tp.style.outline ? '1px #000' : undefined }}>{tp.content}</span>
            <small>{tp.name}</small>
          </div>
        ))}
      </div>
    </div>
  )
}

function TransitionsPanel() {
  const selection = useStore((s) => s.selection)
  return (
    <div className="pane">
      <div className="pane-h"><span>Transiciones</span></div>
      <div className="hint">Arrastra una transición sobre el <b>segundo</b> clip de un corte (los dos clips deben estar pegados en la misma pista), o selecciona ese clip y haz clic.</div>
      <div className="trgrid">
        {TRANSITIONS.map((t) => (
          <div key={t.id} className={`trans t-${t.id}`} draggable onDragStart={(e) => e.dataTransfer.setData('application/x-transition', t.id)}
            onClick={() => {
              const s = getState()
              if (selection.length !== 1) return s.toast('Selecciona el clip que va después del corte', 'info')
              let err: string | null = null
              s.commit((p) => { err = setTransition(p, selection[0], t.id, 0.5) })
              if (err) s.toast(err, 'error')
            }}>
            <div className="tprev"><span className="ta" /><span className="tb" /></div>
            <small>{t.name}</small>
          </div>
        ))}
      </div>
    </div>
  )
}

function SubtitleStyleEditor({ st }: { st: SubtitleStyle }) {
  const s = getState
  const set = (fn: (x: SubtitleStyle) => void) => s().edit((p) => fn(p.subtitles.style))
  return (
    <>
      <Row label="Fuente"><Select value={st.font} options={FONTS.map((f) => ({ id: f.name, name: f.name }))} onChange={(v) => s().commit((p) => { p.subtitles.style.font = v })} /></Row>
      <Row label="Animación"><Select value={st.anim} options={[{ id: 'karaoke', name: 'Karaoke (resalta palabra)' }, { id: 'pop', name: 'Pop palabra a palabra' }, { id: 'wordByWord', name: 'Aparecen una a una' }, { id: 'line', name: 'Línea fija' }]} onChange={(v) => s().commit((p) => { p.subtitles.style.anim = v })} /></Row>
      <Row label="Tamaño"><Slider value={st.size} min={30} max={180} step={1} onChange={(v) => set((x) => (x.size = v))} /></Row>
      <Row label="Palabras/línea"><Slider value={st.maxWords} min={1} max={10} step={1} onChange={(v) => set((x) => (x.maxWords = v))} /></Row>
      <Row label="Altura"><Slider value={st.posY} min={0.03} max={0.95} onChange={(v) => set((x) => (x.posY = v))} /></Row>
      <Row label="Colores"><Color value={st.color} onChange={(v) => s().commit((p) => { p.subtitles.style.color = v })} /> resalte <Color value={st.highlight} onChange={(v) => s().commit((p) => { p.subtitles.style.highlight = v })} /></Row>
      <Row label="Contorno"><Slider value={st.outline} min={0} max={14} step={0.5} onChange={(v) => set((x) => (x.outline = v))} /><Color value={st.outlineColor} onChange={(v) => s().commit((p) => { p.subtitles.style.outlineColor = v })} /></Row>
      <Row label="Sombra"><Slider value={st.shadow} min={0} max={10} step={0.5} onChange={(v) => set((x) => (x.shadow = v))} /></Row>
      <Row label="Caja de fondo"><Toggle value={st.box} onChange={(v) => s().commit((p) => { p.subtitles.style.box = v })} /><Color value={st.boxColor} onChange={(v) => s().commit((p) => { p.subtitles.style.boxColor = v })} /></Row>
      <Row label="MAYÚSCULAS"><Toggle value={st.uppercase} onChange={(v) => s().commit((p) => { p.subtitles.style.uppercase = v })} /></Row>
      {st.anim === 'karaoke' && <Row label="Escala palabra"><Slider value={st.emphasisScale} min={1} max={1.5} onChange={(v) => set((x) => (x.emphasisScale = v))} /></Row>}
    </>
  )
}

const CueRow = memo(function CueRow({ cue, active }: { cue: Cue; active: boolean }) {
  const [txt, setTxt] = useState(cue.words.map((w) => w.text).join(' '))
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => setTxt(cue.words.map((w) => w.text).join(' ')), [cue])
  useEffect(() => {
    const h = (e: Event) => {
      if ((e as CustomEvent).detail === cue.id) ref.current?.scrollIntoView({ block: 'center' })
    }
    window.addEventListener('focus-cue', h)
    return () => window.removeEventListener('focus-cue', h)
  }, [cue.id])
  const s = getState
  const save = () => {
    const words = txt.split(/\s+/).filter(Boolean)
    const old = cue.words
    if (words.join(' ') === old.map((w) => w.text).join(' ')) return
    s().commit((p) => {
      const c = p.subtitles.cues.find((x) => x.id === cue.id)
      if (!c) return
      if (!words.length) {
        p.subtitles.cues = p.subtitles.cues.filter((x) => x.id !== cue.id)
        return
      }
      if (words.length === old.length) c.words = old.map((w, i) => ({ ...w, text: words[i] }))
      else {
        const d = (c.end - c.start) / words.length
        c.words = words.map((w, i) => ({ text: w, start: c.start + i * d, end: c.start + (i + 1) * d }))
      }
    })
  }
  return (
    <div ref={ref} className={`cue-row ${active ? 'act' : ''}`}>
      <div className="cue-t" onClick={() => s().setTime(cue.start)}>
        {fmtTime(cue.start)}
        <span className="cue-tools">
          <NumInput value={Math.round(cue.start * 100) / 100} min={0} step={0.05} width={52} onChange={(v) => s().commit((p) => { const c = p.subtitles.cues.find((x) => x.id === cue.id)!; const d = v - c.start; c.start += d; c.end += d; c.words.forEach((w) => { w.start += d; w.end += d }); p.subtitles.cues.sort((x, y) => x.start - y.start) })} />
          <button className="ib xs" title="Borrar" onClick={() => s().commit((p) => { p.subtitles.cues = p.subtitles.cues.filter((x) => x.id !== cue.id) })}><Trash2 size={12} /></button>
        </span>
      </div>
      <textarea rows={2} value={txt} onChange={(e) => setTxt(e.target.value)} onBlur={save} onKeyDown={(e) => e.stopPropagation()} />
      <div className="cue-words">
        {cue.words.map((w, i) => (
          <span key={i} className={`w ${w.highlight ? 'hl' : ''}`} title="Clic: resaltar esta palabra siempre" onClick={() => s().commit((p) => { const c = p.subtitles.cues.find((x) => x.id === cue.id)!; c.words[i].highlight = !c.words[i].highlight })}>{w.text}</span>
        ))}
      </div>
    </div>
  )
})

/** Barra de la tarea en curso (se actualiza sola, sin redibujar el panel). */
function BusyBar() {
  const v = useStore((s) => s.busyProgress)
  return <Progress value={v} />
}

function SubtitlesPanel() {
  const subs = useStore((s) => s.project.subtitles)
  const env = useStore((s) => s.env)
  const busy = useStore((s) => s.busy)
  const selection = useStore((s) => s.selection)
  // solo cambia al pasar de una frase a otra, no en cada fotograma
  const activeCue = useStore((s) => s.project.subtitles.cues.find((c) => s.time >= c.start && s.time < c.end)?.id)
  const [scope, setScope] = useState<'all' | 'sel'>('all')
  const s = getState
  const generate = async () => {
    const st = s()
    if (scope === 'sel' && !st.selection.length) return st.toast('Selecciona uno o varios clips con voz', 'info')
    st.set({ busy: 'Transcribiendo con Whisper…', busyProgress: 0 })
    try {
      const cues = await api.transcribe(st.project, scope === 'sel' ? st.selection : null, subs.language)
      if (!cues.length) return st.toast('No se ha entendido ninguna voz. Tus subtítulos no se han tocado.', 'info')
      st.commit((p) => {
        if (scope === 'sel') {
          const lo = Math.min(...cues.map((c) => c.start)), hi = Math.max(...cues.map((c) => c.end))
          p.subtitles.cues = [...p.subtitles.cues.filter((c) => c.end <= lo || c.start >= hi), ...cues].sort((a, b) => a.start - b.start)
        } else p.subtitles.cues = cues
        p.subtitles.enabled = true
      })
      st.toast(`${cues.length} frases transcritas`, 'ok')
    } catch (e) {
      st.toast(`Error al transcribir: ${String((e as Error).message).slice(0, 400)}`, 'error')
    } finally {
      st.set({ busy: null })
    }
  }
  return (
    <div className="pane">
      <div className="pane-h"><span>Subtítulos</span></div>
      <Section title="Generar automáticamente">
        {!env?.whisper && <div className="hint warn">Falta el modelo de Whisper en resources/models.</div>}
        <Row label="Idioma"><Select value={subs.language} options={[{ id: 'es', name: 'Español' }, { id: 'en', name: 'Inglés' }, { id: 'ca', name: 'Catalán' }, { id: 'pt', name: 'Portugués' }, { id: 'fr', name: 'Francés' }, { id: 'it', name: 'Italiano' }, { id: 'de', name: 'Alemán' }, { id: 'auto', name: 'Detectar' }]} onChange={(v) => s().commit((p) => { p.subtitles.language = v })} /></Row>
        <Row label="De"><Select value={scope} options={[{ id: 'all', name: 'Todo el vídeo (voz)' }, { id: 'sel', name: `Clips seleccionados (${selection.length})` }]} onChange={setScope} /></Row>
        <Btn kind="primary" onClick={generate} disabled={!!busy}>Generar subtítulos</Btn>
        {busy && <BusyBar />}
      </Section>
      <Section title="Estilo">
        <div className="subpresets">
          {SUBTITLE_PRESETS.map((pr) => (
            <div key={pr.preset} className={`subpreset ${subs.style.preset === pr.preset ? 'act' : ''}`} onClick={() => s().commit((p) => { p.subtitles.style = { ...pr } })}>
              <span style={{ fontFamily: `'${pr.font}'`, color: pr.color, background: pr.box ? pr.boxColor : 'transparent', textTransform: pr.uppercase ? 'uppercase' : 'none', WebkitTextStroke: pr.outline ? `1px ${pr.outlineColor}` : undefined }}>
                Hola <span style={{ color: pr.highlight }}>mundo</span>
              </span>
              <small>{SUBTITLE_PRESET_NAMES[pr.preset]}</small>
            </div>
          ))}
        </div>
        <SubtitleStyleEditor st={subs.style} />
      </Section>
      <Section title={`Frases (${subs.cues.length})`} right={
        <span className="btns">
          <Btn small onClick={async () => { const f = await api.openDialog({ title: 'Importar SRT/VTT', filters: [{ name: 'Subtítulos', extensions: ['srt', 'vtt'] }] }); if (f[0]) { const cues = parseSrt(await api.readFile(f[0])); s().commit((p) => { p.subtitles.cues = cues; p.subtitles.enabled = true }) } }}>Importar SRT</Btn>
          <Btn small onClick={async () => { const f = await api.saveDialog({ title: 'Exportar SRT', defaultPath: 'subtitulos.srt', filters: [{ name: 'SRT', extensions: ['srt'] }] }); if (f) await api.writeFile(f, buildSrt(s().project)) }}>SRT</Btn>
          <Btn small kind="danger" onClick={() => s().commit((p) => { p.subtitles.cues = [] })}>Borrar</Btn>
        </span>
      }>
        <div className="cues">
          {subs.cues.map((c) => <CueRow key={c.id} cue={c} active={c.id === activeCue} />)}
          {!subs.cues.length && <div className="hint">Todavía no hay subtítulos.</div>}
        </div>
      </Section>
    </div>
  )
}

function ToolsPanel() {
  const selection = useStore((s) => s.selection)
  const project = useStore((s) => s.project)
  const env = useStore((s) => s.env)
  const busy = useStore((s) => s.busy)
  const [db, setDb] = useState(-35)
  const [minDur, setMinDur] = useState(0.5)
  const [pad, setPad] = useState(0.12)
  const [found, setFound] = useState<null | { clipId: string; silences: { start: number; end: number }[] }>(null)
  const [sceneTh, setSceneTh] = useState(0.35)
  const s = getState
  const sel = selection.length === 1 ? findClip(project, selection[0]) : null
  const asset = sel?.clip.assetId ? project.assets.find((a) => a.id === sel.clip.assetId) : undefined
  const needClip = () => {
    if (!sel || !asset) {
      s().toast('Selecciona un clip de vídeo o audio', 'info')
      return false
    }
    return true
  }
  const srcPath = asset ? (asset.raw360 ? asset.raw360.files[0] : asset.path) : ''
  const removed = found ? found.silences.reduce((a, x) => a + Math.max(0, x.end - x.start - 2 * pad), 0) : 0
  return (
    <div className="pane">
      <div className="pane-h"><span>Herramientas</span></div>
      <Section title="Quitar silencios (jump cuts)">
        <div className="hint">Corta automáticamente las pausas del clip seleccionado (ideal para vídeos hablando a cámara).</div>
        <Row label="Umbral"><Slider value={db} min={-60} max={-15} step={1} onChange={setDb} format={(v) => `${v} dB`} /></Row>
        <Row label="Silencio mín."><Slider value={minDur} min={0.2} max={2} step={0.05} onChange={setMinDur} format={(v) => `${v}s`} /></Row>
        <Row label="Margen"><Slider value={pad} min={0} max={0.4} step={0.01} onChange={setPad} format={(v) => `${v}s`} /></Row>
        <div className="btns">
          <Btn disabled={!!busy} onClick={async () => {
            if (!needClip() || !asset?.hasAudio) return s().toast('El clip necesita audio', 'info')
            s().set({ busy: 'Analizando silencios…', busyProgress: 0 })
            try {
              const sil = await api.silences(srcPath, sel!.clip.in, sel!.clip.out, db, minDur)
              setFound({ clipId: sel!.clip.id, silences: sil })
            } catch (e) {
              s().toast(`No se pudieron analizar los silencios: ${String((e as Error).message).slice(0, 300)}`, 'error')
            } finally { s().set({ busy: null }) }
          }}>Analizar</Btn>
          {found && <Btn kind="primary" onClick={() => {
            let cut = 0
            s().commit((p) => { cut = applySilenceCut(p, found.clipId, found.silences, pad) })
            s().toast(`Quitados ${cut.toFixed(1)} s de silencio`, 'ok')
            setFound(null)
          }}>Aplicar ({found.silences.length} cortes, −{removed.toFixed(1)} s)</Btn>}
        </div>
      </Section>
      <Section title="Dividir por escenas">
        <div className="hint">Detecta cambios de plano en el clip seleccionado y lo divide.</div>
        <Row label="Sensibilidad"><Slider value={sceneTh} min={0.1} max={0.8} onChange={setSceneTh} /></Row>
        <Btn disabled={!!busy} onClick={async () => {
          if (!needClip() || asset!.kind !== 'video') return
          s().set({ busy: 'Detectando escenas…', busyProgress: 0 })
          try {
            const times = await api.scenes(asset!.proxy ?? srcPath, sel!.clip.in, sel!.clip.out, sceneTh)
            const c = sel!.clip
            const tl = times.map((x) => c.start + (x - c.in) / c.speed).filter((x) => x > c.start + 0.2 && x < clipEnd(c) - 0.2)
            s().commit((p) => splitAtTimes(p, c.id, tl))
            s().toast(`${tl.length} cortes de escena`, 'ok')
          } catch (e) {
            s().toast(`No se pudieron detectar escenas: ${String((e as Error).message).slice(0, 300)}`, 'error')
          } finally { s().set({ busy: null }) }
        }}>Dividir</Btn>
      </Section>
      <Section title="Auto-reencuadre vertical (sigue la cara)">
        <div className="hint">Para un vídeo horizontal en formato vertical: detecta la cara con MediaPipe y crea keyframes de posición en el encuadre del formato activo.</div>
        {!env?.faceModel && <div className="hint warn">Falta el modelo de caras.</div>}
        <Btn disabled={!!busy} onClick={async () => {
          if (!needClip() || asset!.kind !== 'video') return
          s().set({ busy: 'Buscando caras…', busyProgress: 0 })
          try {
            const n = await autoReframe(sel!.clip.id, (x) => s().set({ busyProgress: x }))
            s().toast(n ? `Encuadre automático: ${n} keyframes` : 'No se detectaron caras', n ? 'ok' : 'info')
          } catch (e) {
            s().toast(`Error: ${String((e as Error).message).slice(0, 300)}`, 'error')
          } finally { s().set({ busy: null }) }
        }}>Reencuadrar clip seleccionado</Btn>
      </Section>
      <Section title="Miniatura / captura">
        <div className="hint">Guarda el fotograma del cabezal a resolución completa (con textos y subtítulos) para usarlo de miniatura.</div>
        <Btn onClick={async () => {
          const st = s()
          const out = st.project.activeOutput
          const f = await api.saveDialog({ title: 'Guardar miniatura', defaultPath: `${st.project.name}_miniatura.png`, filters: [{ name: 'PNG', extensions: ['png'] }] })
          if (!f) return
          try {
            await api.renderFrame(st.project, out, st.time, f)
            st.toast('Miniatura guardada', 'ok')
            void api.reveal(f)
          } catch (e) { st.toast(String((e as Error).message).slice(0, 300), 'error') }
        }}>Guardar fotograma PNG</Btn>
      </Section>
      <Section title="Sistema" defaultOpen={false}>
        <div className="small">{env?.version}</div>
        <div className="small">NVENC (GPU): {env?.nvenc ? 'sí' : 'no'} · Whisper: {env?.whisper ? 'sí' : 'no'} · RNNoise: {env?.rnnoise ? 'sí' : 'no'}</div>
        {!!env?.missing.length && <div className="small err">Filtros que faltan: {env.missing.join(', ')}</div>}
      </Section>
      {busy && <div className="busy">{busy} <BusyBar /></div>}
    </div>
  )
}
