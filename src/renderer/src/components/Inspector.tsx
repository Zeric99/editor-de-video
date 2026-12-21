import { useEffect, useState } from 'react'
import { Diamond } from 'lucide-react'
import type { Clip, Ease, Mode360, Project, Prop, Transform } from '@shared/types'
import { clipDuration, evalProp } from '@shared/anim'
import { ANIM_IN, ANIM_LOOP, FONTS, OUTPUT_PRESETS, TEXT_ANIMS, TRANSITIONS, defaultEffects, defaultTransform } from '@shared/defaults'
import { AUTOZOOM_DEFAULT, autoZoomTrack } from '@shared/autozoom'
import { beatGrid, clipBeats, snapTrackToBeats } from '@shared/beats'
import { getState, useStore } from '../store'
import { api, fmtTime } from '../api'
import { deleteClips, findClip, setSpeed, setTransition } from '../ops'
import { editableTransform, keyAt, setEaseAt, setPropAt, toggleKey, clearKeys } from '../kf'
import { Btn, Color, NumInput, Row, Section, Select, Slider, TextInput, Toggle } from './ui'

function KfBtn({ prop, t, onToggle }: { prop: Prop; t: number; onToggle: () => void }) {
  const animated = !!prop.keys?.length
  const here = keyAt(prop, t) >= 0
  return (
    <button className={`kfbtn ${here ? 'here' : animated ? 'anim' : ''}`} title={here ? 'Quitar keyframe aquí' : 'Añadir keyframe aquí (anima la propiedad)'} onClick={(e) => { e.preventDefault(); onToggle() }}>
      <Diamond size={12} fill={here ? 'currentColor' : 'none'} />
    </button>
  )
}

const EASES: { id: Ease; name: string }[] = [
  { id: 'easeInOut', name: 'Suave' }, { id: 'linear', name: 'Lineal' }, { id: 'easeIn', name: 'Acelera' }, { id: 'easeOut', name: 'Frena' }, { id: 'hold', name: 'Mantener (salto)' }
]

export function Inspector() {
  const project = useStore((s) => s.project)
  const selection = useStore((s) => s.selection)
  // al reproducir basta con refrescar los valores animados unas pocas veces por segundo
  const time = useStore((s) => (s.playing ? Math.floor(s.time * 4) / 4 : s.time))
  if (selection.length > 1) {
    return (
      <div className="inspector">
        <div className="insp-title">{selection.length} clips seleccionados</div>
        <div className="pad">
          <Btn kind="danger" onClick={() => { getState().commit((p) => deleteClips(p, selection, false)); getState().select([]) }}>Borrar</Btn>{' '}
          <Btn onClick={() => { getState().commit((p) => deleteClips(p, selection, true)); getState().select([]) }}>Borrar y cerrar huecos</Btn>
        </div>
      </div>
    )
  }
  const f = selection.length === 1 ? findClip(project, selection[0]) : null
  if (!f) return <ProjectInspector project={project} />
  return <ClipInspector key={f.clip.id} clip={f.clip} project={project} time={time} trackKind={f.track.kind} />
}

function ClipInspector({ clip: c, project, time, trackKind }: { clip: Clip; project: Project; time: number; trackKind: string }) {
  const a = c.assetId ? project.assets.find((x) => x.id === c.assetId) : undefined
  const out = project.outputs.find((o) => o.id === project.activeOutput) ?? project.outputs[0]
  const tl = Math.max(0, Math.min(clipDuration(c), time - c.start))
  const env = useStore((st) => st.env)
  const [luts, setLuts] = useState<{ name: string; path: string }[]>([])
  const [beatBusy, setBeatBusy] = useState(false)
  const [every, setEvery] = useState('2')
  useEffect(() => {
    void api.luts().then(setLuts)
  }, [])
  const s = getState
  const upd = (fn: (c: Clip, p: Project) => void) => s().edit((p) => { const f = findClip(p, c.id); if (f) fn(f.clip, p) })
  const tr = editableTransform(c, out.id)
  const ownFraming = !!c.framing[out.id]
  const tp = (k: keyof Transform) => (
    <KfBtn prop={tr[k]} t={tl} onToggle={() => s().commit((p) => { const cl = findClip(p, c.id)!.clip; toggleKey(editableTransform(cl, out.id)[k], tl) })} />
  )
  const setT = (k: keyof Transform, v: number) => upd((cl) => setPropAt(editableTransform(cl, out.id)[k], tl, v))
  const anyKeyHere = (Object.keys(tr) as (keyof Transform)[]).some((k) => keyAt(tr[k], tl) >= 0)
  const isVisual = c.kind === 'text' || (a && a.kind !== 'audio')
  const v360 = c.view360
  const vp = (k: 'yaw' | 'pitch' | 'roll' | 'fov') => (
    <KfBtn prop={v360![k]} t={tl} onToggle={() => s().commit((p) => toggleKey(findClip(p, c.id)!.clip.view360![k], tl))} />
  )

  return (
    <div className="inspector">
      <div className="insp-title" title={a?.path}>
        {c.kind === 'text' ? 'Texto' : a?.name ?? 'Clip'}
        <span className="dim small"> · {fmtTime(clipDuration(c), project.fps)} · inicio {fmtTime(c.start, project.fps)}</span>
      </div>

      {c.kind === 'text' && c.text && (
        <Section title="Texto">
          <TextInput area value={c.text.content} onChange={(v) => s().commit((p) => { const cl = findClip(p, c.id)!.clip; cl.text!.content = v; cl.label = v })} />
          <Row label="Fuente"><Select value={c.text.style.font} options={FONTS.map((f) => ({ id: f.name, name: f.name }))} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.text!.style.font = v })} /></Row>
          <Row label="Tamaño"><Slider value={c.text.style.size} min={20} max={300} step={1} onChange={(v) => upd((cl) => (cl.text!.style.size = v))} /></Row>
          <Row label="Color"><Color value={c.text.style.color} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.text!.style.color = v })} /> <Toggle label="Negrita" value={c.text.style.bold} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.text!.style.bold = v })} /> <Toggle label="MAYÚS" value={c.text.style.uppercase} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.text!.style.uppercase = v })} /></Row>
          <Row label="Contorno"><Slider value={c.text.style.outline} min={0} max={20} step={0.5} onChange={(v) => upd((cl) => (cl.text!.style.outline = v))} /><Color value={c.text.style.outlineColor} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.text!.style.outlineColor = v })} /></Row>
          <Row label="Sombra"><Slider value={c.text.style.shadow} min={0} max={15} step={0.5} onChange={(v) => upd((cl) => (cl.text!.style.shadow = v))} /></Row>
          <Row label="Caja"><Toggle value={c.text.style.box} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.text!.style.box = v })} /><Color value={c.text.style.boxColor} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.text!.style.boxColor = v })} /></Row>
          <Row label="Alineación"><Select value={c.text.style.align} options={[{ id: 'left', name: 'Izquierda' }, { id: 'center', name: 'Centro' }, { id: 'right', name: 'Derecha' }]} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.text!.style.align = v })} /></Row>
          <Row label="Animación"><Select value={c.text.anim} options={TEXT_ANIMS} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.text!.anim = v })} /></Row>
          <Row label="Duración anim."><Slider value={c.text.animDuration} min={0.1} max={2} step={0.05} onChange={(v) => upd((cl) => (cl.text!.animDuration = v))} /></Row>
          <Row label="Duración clip"><NumInput value={clipDuration(c)} min={0.1} onChange={(v) => s().commit((p) => {
            const f = findClip(p, c.id)!
            const next = Math.min(...f.track.clips.filter((x) => x.start > c.start).map((x) => x.start)) // hasta el texto siguiente
            f.clip.out = f.clip.in + Math.min(v, next - c.start)
          })} /> s</Row>
        </Section>
      )}

      {isVisual && (
        <Section
          title={`Encuadre · ${out.name.split(' ')[0]}`}
          right={<Toggle label="Propio" value={ownFraming} onChange={(v) => s().commit((p) => {
            const cl = findClip(p, c.id)!.clip
            if (v) cl.framing[out.id] = structuredClone(cl.transform)
            else delete cl.framing[out.id]
          })} />}
        >
          <div className="hint">{ownFraming ? `Este clip tiene un encuadre distinto en ${out.name}.` : 'Encuadre compartido por todos los formatos. Activa "Propio" para encuadrar distinto en este formato.'}</div>
          {c.kind === 'media' && <Row label="Ajuste"><Select value={c.fit} options={[{ id: 'cover', name: 'Rellenar (recorta)' }, { id: 'contain', name: 'Encajar (bandas)' }]} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.fit = v })} /></Row>}
          <Row label="Posición X"><Slider value={evalProp(tr.x, tl)} min={-1} max={1} onChange={(v) => setT('x', v)} kf={c.kind === 'media' ? tp('x') : undefined} /></Row>
          <Row label="Posición Y"><Slider value={evalProp(tr.y, tl)} min={-1} max={1} onChange={(v) => setT('y', v)} kf={c.kind === 'media' ? tp('y') : undefined} /></Row>
          <Row label="Escala"><Slider value={evalProp(tr.scale, tl)} min={0.05} max={4} onChange={(v) => setT('scale', v)} kf={c.kind === 'media' ? tp('scale') : undefined} /></Row>
          {c.kind === 'media' && <Row label="Rotación"><Slider value={evalProp(tr.rotation, tl)} min={-180} max={180} step={0.5} onChange={(v) => setT('rotation', v)} kf={tp('rotation')} /></Row>}
          <Row label="Opacidad"><Slider value={evalProp(tr.opacity, tl)} min={0} max={1} onChange={(v) => setT('opacity', v)} kf={c.kind === 'media' ? tp('opacity') : undefined} /></Row>
          {anyKeyHere && (
            <Row label="Curva keyframe">
              <Select value={(Object.values(tr).map((pr: Prop) => pr.keys?.[keyAt(pr, tl)]?.ease).find(Boolean) ?? 'easeInOut') as Ease} options={EASES} onChange={(v) => s().commit((p) => {
                const t2 = editableTransform(findClip(p, c.id)!.clip, out.id)
                for (const k of Object.keys(t2) as (keyof Transform)[]) setEaseAt(t2[k], tl, v)
              })} />
            </Row>
          )}
          <div className="btns">
            <Btn small onClick={() => s().commit((p) => { const t2 = editableTransform(findClip(p, c.id)!.clip, out.id); t2.x = { value: 0 }; t2.y = { value: 0 } })}>Centrar</Btn>
            <Btn small onClick={() => s().commit((p) => { const cl = findClip(p, c.id)!.clip; Object.assign(editableTransform(cl, out.id), defaultTransform()) })}>Reiniciar</Btn>
            <Btn small onClick={() => s().commit((p) => { const t2 = editableTransform(findClip(p, c.id)!.clip, out.id); for (const k of Object.keys(t2) as (keyof Transform)[]) clearKeys(t2[k], tl) })}>Quitar keyframes</Btn>
          </div>
          <div className="hint">Arrastra el clip en la preview para moverlo, las esquinas o la rueda para escalar.</div>
        </Section>
      )}

      {a?.is360 && v360 && (
        <Section title="Vídeo 360">
          {out.kind === '360' ? <div className="hint">La salida activa es 360: el clip se exporta como equirectangular completo.</div> : (
            <>
              <Row label="Modo">
                <Select<Mode360> value={v360.mode} options={[{ id: 'flat', name: 'Reencuadre (vista normal)' }, { id: 'tinyplanet', name: 'Tiny planet' }, { id: 'tunnel', name: 'Túnel' }]} onChange={(m) => s().commit((p) => {
                  const v = findClip(p, c.id)!.clip.view360!
                  v.mode = m
                  if (m === 'flat') { v.pitch = { value: 0 }; v.fov = { value: 100 } }
                  if (m === 'tinyplanet') { v.pitch = { value: -90 }; v.fov = { value: 300 } }
                  if (m === 'tunnel') { v.pitch = { value: 90 }; v.fov = { value: 300 } }
                })} />
              </Row>
              <Row label="Yaw (girar)"><Slider value={evalProp(v360.yaw, tl)} min={-180} max={180} step={0.5} onChange={(v) => upd((cl) => setPropAt(cl.view360!.yaw, tl, v))} kf={vp('yaw')} /></Row>
              <Row label="Pitch (arriba/abajo)"><Slider value={evalProp(v360.pitch, tl)} min={-90} max={90} step={0.5} onChange={(v) => upd((cl) => setPropAt(cl.view360!.pitch, tl, v))} kf={vp('pitch')} /></Row>
              <Row label="Roll (horizonte)"><Slider value={evalProp(v360.roll, tl)} min={-180} max={180} step={0.5} onChange={(v) => upd((cl) => setPropAt(cl.view360!.roll, tl, v))} kf={vp('roll')} /></Row>
              <Row label="FOV (zoom)"><Slider value={evalProp(v360.fov, tl)} min={20} max={v360.mode === 'flat' ? 170 : 359} step={0.5} onChange={(v) => upd((cl) => setPropAt(cl.view360!.fov, tl, v))} kf={vp('fov')} /></Row>
              <div className="hint">En la preview: arrastra para mirar alrededor y usa la rueda para el FOV. Pon keyframes (◆) para hacer movimientos de cámara.</div>
            </>
          )}
          {a.raw360 && (
            <>
              <div className="hint warn">Crudo Insta360 (.insv) cosido por la app: experimental. Para la mejor costura y estabilización, exporta en equirectangular desde Insta360 Studio.</div>
              <Row label="FOV lente"><NumInput value={a.raw360.fov} min={180} max={220} step={0.5} onChange={(v) => {
                const na = { ...a, raw360: { ...a.raw360!, fov: v }, status: 'processing' as const }
                s().updateAsset(na)
                void api.reprocess(na)
              }} /></Row>
              <Row label="Intercambiar lentes"><Toggle value={a.raw360.swap} onChange={(v) => {
                const na = { ...a, raw360: { ...a.raw360!, swap: v }, status: 'processing' as const }
                s().updateAsset(na)
                void api.reprocess(na)
              }} /></Row>
            </>
          )}
        </Section>
      )}

      {c.kind === 'media' && a?.kind !== 'audio' && (
        <Section title="Animación">
          <Row label="Entrada"><Select value={c.anim.in.type} options={ANIM_IN} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.anim.in.type = v })} /><NumInput value={c.anim.in.duration} min={0.05} max={5} step={0.1} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.anim.in.duration = v })} width={48} /></Row>
          <Row label="Salida"><Select value={c.anim.out.type} options={ANIM_IN} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.anim.out.type = v })} /><NumInput value={c.anim.out.duration} min={0.05} max={5} step={0.1} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.anim.out.duration = v })} width={48} /></Row>
          <Row label="Durante el clip"><Select value={c.anim.loop.type} options={ANIM_LOOP} onChange={(v) => s().commit((p) => { const cl = findClip(p, c.id)!.clip; cl.anim.loop.type = v; if (v === 'punchIn') cl.anim.loop.at = tl })} /></Row>
          {c.anim.loop.type !== 'none' && <Row label="Intensidad"><Slider value={c.anim.loop.intensity} min={0.1} max={3} onChange={(v) => upd((cl) => (cl.anim.loop.intensity = v))} /></Row>}
          {c.anim.loop.type === 'punchIn' && <Row label="Zoom en"><span>{fmtTime(c.anim.loop.at ?? 0, project.fps)}</span> <Btn small onClick={() => s().commit((p) => { findClip(p, c.id)!.clip.anim.loop.at = tl })}>Usar cabezal</Btn></Row>}
        </Section>
      )}

      {c.transitionIn && (
        <Section title="Transición de entrada">
          <Row label="Tipo"><Select value={c.transitionIn.type} options={TRANSITIONS} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.transitionIn!.type = v })} /></Row>
          <Row label="Duración"><NumInput value={c.transitionIn.duration} min={0.1} max={3} step={0.1} onChange={(v) => { let err: string | null = null; s().commit((p) => { err = setTransition(p, c.id, c.transitionIn!.type, v) }); if (err) s().toast(err, 'error') }} /> s</Row>
          <Btn small kind="danger" onClick={() => s().commit((p) => { setTransition(p, c.id, null) })}>Quitar transición</Btn>
        </Section>
      )}

      {c.kind === 'media' && (
        <Section title="Velocidad">
          <Row label="Velocidad">
            <Select value={String(c.speed)} options={['0.25', '0.5', '0.75', '1', '1.25', '1.5', '2', '3', '4'].map((x) => ({ id: x, name: `${x}×` }))} onChange={(v) => s().commit((p) => { setSpeed(p, c.id, Number(v)) })} />
            <NumInput value={c.speed} min={0.1} max={8} step={0.05} onChange={(v) => s().commit((p) => { setSpeed(p, c.id, v) })} width={52} />
          </Row>
        </Section>
      )}

      {c.kind === 'media' && a?.kind !== 'audio' && (
        <Section title="Recorte" defaultOpen={false}>
          {(['left', 'right', 'top', 'bottom'] as const).map((k) => (
            <Row key={k} label={{ left: 'Izquierda', right: 'Derecha', top: 'Arriba', bottom: 'Abajo' }[k]}>
              <Slider value={c.crop[k]} min={0} max={0.45} onChange={(v) => upd((cl) => (cl.crop[k] = v))} />
            </Row>
          ))}
        </Section>
      )}

      {c.kind === 'media' && a?.kind !== 'audio' && (
        <Section title="Color y efectos" right={<Btn small onClick={() => s().commit((p) => { findClip(p, c.id)!.clip.effects = { ...defaultEffects(), blurFill: c.effects.blurFill } })}>Reset</Btn>}>
          <Row label="Brillo"><Slider value={c.effects.brightness} min={-0.5} max={0.5} onChange={(v) => upd((cl) => (cl.effects.brightness = v))} /></Row>
          <Row label="Contraste"><Slider value={c.effects.contrast} min={0.3} max={2} onChange={(v) => upd((cl) => (cl.effects.contrast = v))} /></Row>
          <Row label="Saturación"><Slider value={c.effects.saturation} min={0} max={3} onChange={(v) => upd((cl) => (cl.effects.saturation = v))} /></Row>
          <Row label="Temperatura" hint="Kelvin: menos = más cálido"><Slider value={c.effects.temperature} min={2500} max={12000} step={50} onChange={(v) => upd((cl) => (cl.effects.temperature = v))} /></Row>
          <Row label="Viñeta"><Slider value={c.effects.vignette} min={0} max={1} onChange={(v) => upd((cl) => (cl.effects.vignette = v))} /></Row>
          <Row label="Desenfoque"><Slider value={c.effects.blur} min={0} max={30} step={0.5} onChange={(v) => upd((cl) => (cl.effects.blur = v))} /></Row>
          <Row label="Nitidez"><Slider value={c.effects.sharpen} min={0} max={2} onChange={(v) => upd((cl) => (cl.effects.sharpen = v))} /></Row>
          <Row label="LUT">
            <select value={c.effects.lut ?? ''} onChange={(e) => s().commit((p) => { const cl = findClip(p, c.id)!.clip; const l = luts.find((x) => x.path === e.target.value); cl.effects.lut = l?.path; cl.effects.lutName = l?.name })}>
              <option value="">Ninguno</option>
              {luts.map((l) => <option key={l.path} value={l.path}>{l.name}</option>)}
            </select>
            <Btn small onClick={async () => { await api.importLuts(); setLuts(await api.luts()) }}>Importar .cube</Btn>
          </Row>
          {c.effects.lut && <div className="hint">El LUT solo se ve en el export y en "Comprobar fotograma".</div>}
          <Row label="Blanco y negro"><Toggle value={c.effects.grayscale} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.effects.grayscale = v })} /></Row>
          <Row label="Espejo"><Toggle label="H" value={c.effects.flipH} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.effects.flipH = v })} /> <Toggle label="V" value={c.effects.flipV} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.effects.flipV = v })} /></Row>
          <Row label="Fondo desenfocado" hint="Rellena el lienzo con la propia imagen desenfocada (vídeo horizontal en vertical)"><Toggle value={c.effects.blurFill} onChange={(v) => s().commit((p) => { const cl = findClip(p, c.id)!.clip; cl.effects.blurFill = v; if (v) cl.fit = 'contain' })} /></Row>
          {a?.kind === 'video' && (
            <Row label="Estabilizar" hint="Básica: deshake de FFmpeg. Giroscopio: Gyroflow con los datos del sensor de la cámara (o midiendo la imagen si no los hay). Solo en export.">
              <Select value={c.effects.gyro ? 'gyro' : c.effects.stabilize ? 'basic' : 'off'} options={[{ id: 'off', name: 'No' }, { id: 'basic', name: 'Básica' }, { id: 'gyro', name: 'Giroscopio (Gyroflow)' }]} onChange={(v) => s().commit((p) => {
                const e = findClip(p, c.id)!.clip.effects
                e.stabilize = v === 'basic'
                if (v === 'gyro') e.gyro = e.gyro || 0.5
                else delete e.gyro
              })} />
            </Row>
          )}
          {!!c.effects.gyro && (
            <>
              <Row label="Suavidad"><Slider value={c.effects.gyro} min={0.05} max={1} step={0.05} onChange={(v) => upd((cl) => (cl.effects.gyro = v))} /></Row>
              {(a?.is360 || a?.raw360) ? <div className="hint warn">Gyroflow no estabiliza vídeo 360. Exporta el 360 con FlowState desde Insta360 Studio y usa ese archivo.</div>
                : env && !env.gyroflow ? <div className="hint warn">Falta Gyroflow: ejecuta Instalar.bat. Mientras, se usa la estabilización básica.</div>
                : <div className="hint">La primera exportación tarda más: Gyroflow prepara una copia estabilizada (queda en caché).</div>}
            </>
          )}
        </Section>
      )}

      {c.kind === 'media' && a?.hasAudio && (
        <Section title="Audio">
          <Row label="Volumen"><Slider value={c.audio.volume} min={0} max={2} onChange={(v) => upd((cl) => (cl.audio.volume = v))} format={(v) => `${Math.round(v * 100)}%`} /></Row>
          <Row label="Fundido entrada"><Slider value={c.audio.fadeIn} min={0} max={5} step={0.1} onChange={(v) => upd((cl) => (cl.audio.fadeIn = v))} /></Row>
          <Row label="Fundido salida"><Slider value={c.audio.fadeOut} min={0} max={5} step={0.1} onChange={(v) => upd((cl) => (cl.audio.fadeOut = v))} /></Row>
          <Row label="Voz limpia" hint="DeepFilterNet (IA): quita viento, mar, motor y ruido de fondo dejando solo la voz. Solo en export."><Toggle value={!!c.audio.cleanVoice} onChange={(v) => s().commit((p) => { const au = findClip(p, c.id)!.clip.audio; if (v) au.cleanVoice = 1; else delete au.cleanVoice })} /></Row>
          {!!c.audio.cleanVoice && (
            <>
              <Row label="Intensidad" hint="Menos = deja algo de ambiente (más natural)"><Slider value={c.audio.cleanVoice} min={0.1} max={1} step={0.05} onChange={(v) => upd((cl) => (cl.audio.cleanVoice = v))} format={(v) => `${Math.round(v * 100)}%`} /></Row>
              {env && !env.deepFilter && <div className="hint warn">Falta DeepFilterNet: ejecuta Instalar.bat. Mientras, se usa RNNoise (limpia menos).</div>}
            </>
          )}
          <Row label="Reducir ruido suave" hint="RNNoise: rápido, para ruido de fondo ligero. Solo en export."><Toggle value={c.audio.denoise} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.audio.denoise = v })} /></Row>
          <Row label="Silenciar"><Toggle value={c.audio.muted} onChange={(v) => s().commit((p) => { findClip(p, c.id)!.clip.audio.muted = v })} /></Row>
        </Section>
      )}
      {c.kind === 'media' && a?.hasAudio && trackKind === 'audio' && (
        <Section title="Ritmo">
          {a.beats?.length ? (
            <>
              <div className="hint">{a.bpm} BPM · {clipBeats(c, a.beats).length} golpes en este clip (marcas en el timeline).</div>
              <Row label="Cortar cada"><Select value={every} options={[{ id: '1', name: '1 golpe' }, { id: '2', name: '2 golpes' }, { id: '4', name: '4 golpes (compás)' }, { id: '8', name: '8 golpes' }]} onChange={setEvery} /></Row>
              <Btn small onClick={() => {
                const main = autoZoomTrack(project)
                if (!main) return s().toast('No hay clips en la pista de vídeo principal', 'error')
                let n = 0
                s().commit((p) => { n = snapTrackToBeats(p, main.id, beatGrid(clipBeats(c, a.beats!), Number(every))) })
                s().toast(n ? `${n} clips ajustados al ritmo (Ctrl+Z para deshacer)` : 'Ningún clip llega a un golpe: prueba cortando cada menos golpes', n ? 'info' : 'error')
              }}>Ajustar cortes al ritmo</Btn>
              <div className="hint">Coloca los clips de {autoZoomTrack(project)?.name ?? 'Vídeo 1'} uno tras otro y acorta cada uno hasta el golpe anterior a su final (las fotos se alargan o acortan al más cercano).</div>
            </>
          ) : (
            <Btn small disabled={beatBusy} onClick={async () => {
              setBeatBusy(true)
              try {
                const r = await api.beats(a.path)
                s().updateAsset({ ...a, beats: r.beats, bpm: r.bpm })
                if (!r.beats.length) s().toast('No se encontró ritmo en esta música', 'error')
              } catch (e) {
                s().toast(`No se pudo analizar: ${(e as Error).message}`, 'error')
              } finally {
                setBeatBusy(false)
              }
            }}>{beatBusy ? 'Analizando…' : 'Detectar ritmo'}</Btn>
          )}
        </Section>
      )}
      <div className="dim small pad">Pista: {trackKind}</div>
    </div>
  )
}

function ProjectInspector({ project }: { project: Project }) {
  const s = getState
  return (
    <div className="inspector">
      <div className="insp-title">Proyecto</div>
      <Section title="General">
        <Row label="Nombre"><TextInput value={project.name} onChange={(v) => s().commit((p) => { p.name = v })} /></Row>
        <Row label="Fotogramas/s"><Select value={String(project.fps)} options={['24', '25', '30', '50', '60'].map((x) => ({ id: x, name: `${x} fps` }))} onChange={(v) => s().commit((p) => { p.fps = Number(v) })} /></Row>
      </Section>
      <Section title="Formatos de salida">
        {project.outputs.map((o) => (
          <div key={o.id} className={`out-row ${o.id === project.activeOutput ? 'act' : ''}`}>
            <span onClick={() => s().commit((p) => { p.activeOutput = o.id })}>{o.name} <span className="dim small">{o.width}×{o.height}</span></span>
            {project.outputs.length > 1 && <button className="ib xs" onClick={() => s().commit((p) => {
              p.outputs = p.outputs.filter((x) => x.id !== o.id)
              if (p.activeOutput === o.id) p.activeOutput = p.outputs[0].id
              for (const t of p.tracks) for (const c of t.clips) delete c.framing[o.id]
            })}>✕</button>}
          </div>
        ))}
        <select value="" onChange={(e) => {
          const o = OUTPUT_PRESETS.find((x) => x.id === e.target.value)
          if (o) s().commit((p) => { if (!p.outputs.some((x) => x.id === o.id)) p.outputs.push({ ...o }); p.activeOutput = o.id })
        }}>
          <option value="">+ Añadir formato…</option>
          {OUTPUT_PRESETS.filter((o) => !project.outputs.some((x) => x.id === o.id)).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </Section>
      <Section title="Zoom automático" right={<Toggle value={!!project.autoZoom?.enabled} onChange={(v) => s().commit((p) => { p.autoZoom = { ...AUTOZOOM_DEFAULT, ...p.autoZoom, enabled: v } })} />}>
        <div className="hint">Acerca y aleja el encuadre en cada corte de la pista principal, para que los saltos al quitar silencios parezcan hechos a propósito. Se puede quitar cuando quieras: no cambia los clips.</div>
        {project.autoZoom?.enabled && (
          <>
            <Row label="Cuánto acerca"><Slider value={project.autoZoom.amount} min={0.05} max={0.4} step={0.01} onChange={(v) => s().edit((p) => { p.autoZoom!.amount = v })} format={(v) => `+${Math.round(v * 100)}%`} /></Row>
            <Row label="También cada" hint="Cambia de encuadre dentro de los clips largos. 0 = solo en los cortes"><Slider value={project.autoZoom.every} min={0} max={10} step={0.5} onChange={(v) => s().edit((p) => { p.autoZoom!.every = v })} format={(v) => (v ? `${v} s` : 'cortes')} /></Row>
            {project.autoZoom.every > 0 && <Row label="Suave" hint="Acercamiento progresivo en vez de salto seco (solo dentro de un clip)"><Toggle value={project.autoZoom.smooth} onChange={(v) => s().commit((p) => { p.autoZoom!.smooth = v })} /></Row>}
          </>
        )}
      </Section>
      <Section title="Audio del proyecto">
        <Row label="Normalizar (-14 LUFS)" hint="Volumen estándar de TikTok/YouTube"><Toggle value={project.audio.normalize} onChange={(v) => s().commit((p) => { p.audio.normalize = v })} /></Row>
        <Row label="Ducking" hint="Baja la música (pistas de audio) cuando hay voz en los vídeos"><Toggle value={project.audio.ducking} onChange={(v) => s().commit((p) => { p.audio.ducking = v })} /></Row>
        {project.audio.ducking && <Row label="Cuánto baja"><Slider value={project.audio.duckAmount} min={0} max={1} onChange={(v) => s().edit((p) => { p.audio.duckAmount = v })} /></Row>}
      </Section>
      <div className="hint pad">Selecciona un clip en el timeline para editarlo. Atajos: Espacio reproducir · S dividir · Supr borrar · Ctrl+Z deshacer · ←/→ fotograma · J/K/L.</div>
    </div>
  )
}
