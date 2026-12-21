import { useEffect, useState } from 'react'
import { FolderOpen, X } from 'lucide-react'
import type { ExportRequest } from '@shared/types'
import { EXPORT_PRESETS } from '@shared/defaults'
import { getState, useStore } from '../store'
import { api } from '../api'
import { Btn, Progress, Row, Select, Toggle } from './ui'

const SETTINGS_KEY = 'export-settings'

export function ExportDialog() {
  const project = useStore((s) => s.project)
  const jobs = useStore((s) => s.jobs)
  const env = useStore((s) => s.env)
  const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')
  const [folder, setFolder] = useState<string>(saved.folder || env?.videos || '')
  const [base, setBase] = useState(project.name.replace(/[\\/:*?"<>|]/g, '_'))
  const [sel, setSel] = useState<Record<string, boolean>>(Object.fromEntries(project.outputs.map((o) => [o.id, true])))
  const [presets, setPresets] = useState<Record<string, string>>(
    Object.fromEntries(project.outputs.map((o) => [o.id, saved.presets?.[o.id] ?? (o.kind === '360' || o.width >= 2560 ? 'youtube_hq' : 'social')]))
  )
  const [fps, setFps] = useState(project.fps)
  const [burn, setBurn] = useState(saved.burn ?? true)
  const [srt, setSrt] = useState(saved.srt ?? false)
  const [norm, setNorm] = useState(project.audio.normalize)
  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ folder, presets, burn, srt }))
  }, [folder, presets, burn, srt])

  const start = async () => {
    if (!folder) return getState().toast('Elige una carpeta de destino', 'error')
    const name = base.trim().replace(/[\\/:*?"<>|]/g, '_') || 'video'
    const reqs: ExportRequest[] = []
    for (const o of project.outputs) {
      if (!sel[o.id]) continue
      const pr = EXPORT_PRESETS.find((p) => p.id === presets[o.id]) ?? EXPORT_PRESETS[0]
      const file = `${folder.replace(/[\\/]+$/, '')}\\${name}_${o.id}${pr.id !== 'social' ? '_' + pr.id : ''}.${pr.container}`
      reqs.push({ outputId: o.id, presetId: pr.id, fps, file, burnSubtitles: burn, sidecarSrt: srt, normalizeAudio: norm, inject360: o.kind === '360' })
    }
    if (!reqs.length) return getState().toast('Marca al menos un formato', 'error')
    const old = (await Promise.all(reqs.map(async (r) => ((await api.exists(r.file)) ? r.file : '')))).filter(Boolean)
    if (old.length && !confirm(`Ya existe${old.length > 1 ? 'n' : ''}:\n${old.join('\n')}\n\n¿Sustituir?`)) return
    const infos = await api.exportStart(getState().project, reqs)
    getState().set({ jobs: [...getState().jobs, ...infos.filter((i) => !getState().jobs.some((j) => j.id === i.id))] })
  }

  return (
    <div className="modal-bg" onPointerDown={() => getState().set({ showExport: false })}>
      <div className="modal" onPointerDown={(e) => e.stopPropagation()}>
        <div className="modal-h">
          <span>Exportar</span>
          <button className="ib" onClick={() => getState().set({ showExport: false })}><X size={16} /></button>
        </div>
        <div className="modal-b">
          <div className="exp-outs">
            {project.outputs.map((o) => (
              <div key={o.id} className="exp-out">
                <Toggle value={!!sel[o.id]} onChange={(v) => setSel({ ...sel, [o.id]: v })} />
                <span className="grow">{o.name} <span className="dim small">{o.width}×{o.height}</span></span>
                <Select value={presets[o.id]} options={EXPORT_PRESETS.map((p) => ({ id: p.id, name: p.name }))} onChange={(v) => setPresets({ ...presets, [o.id]: v })} />
              </div>
            ))}
          </div>
          <Row label="Carpeta">
            <input type="text" value={folder} onChange={(e) => setFolder(e.target.value)} style={{ flex: 1 }} />
            <Btn small onClick={async () => { const d = await api.openDialog({ dir: true, title: 'Carpeta de destino' }); if (d[0]) setFolder(d[0]) }}><FolderOpen size={13} /></Btn>
          </Row>
          <Row label="Nombre"><input type="text" value={base} onChange={(e) => setBase(e.target.value)} /></Row>
          <Row label="Fotogramas/s"><Select value={String(fps)} options={['24', '25', '30', '50', '60'].map((x) => ({ id: x, name: `${x} fps` }))} onChange={(v) => setFps(Number(v))} /></Row>
          <Row label="Subtítulos quemados"><Toggle value={burn} onChange={setBurn} /></Row>
          <Row label="Además .srt aparte"><Toggle value={srt} onChange={setSrt} /></Row>
          <Row label="Normalizar audio (-14 LUFS)"><Toggle value={norm} onChange={setNorm} /></Row>
          {env && !env.nvenc && (
            <div className="hint warn">
              La GPU no está disponible para codificar: se usará la CPU (x264/x265, más lento).
              {env.nvencError && <div className="small">{env.nvencError}</div>}
              {/driver|API version/i.test(env.nvencError) && <div className="small">Solución: usar un FFmpeg compilado para tu driver en tools\ffmpeg (ver README).</div>}
            </div>
          )}
          <div className="hint">Con una NVIDIA, H.264 y HEVC van por GPU. AV1 solo por GPU en series RTX 40 o más nuevas; si no, por software (lento).</div>
          <div className="btns right"><Btn kind="primary" onClick={start}>Exportar</Btn></div>
          {!!jobs.length && (
            <div className="jobs">
              <div className="pane-h"><span>Cola de exportación</span><Btn small onClick={() => getState().set({ jobs: jobs.filter((j) => j.status === 'running' || j.status === 'queued') })}>Limpiar</Btn></div>
              {[...jobs].reverse().map((j) => (
                <div key={j.id} className={`job ${j.status}`}>
                  <div className="job-h">
                    <span className="grow">{j.label}</span>
                    <span className="small">{{ queued: 'En cola', running: `${Math.round(j.progress * 100)}%${j.etaSec !== undefined ? ` · quedan ${j.etaSec}s` : ''}`, done: 'Listo', error: 'Error', cancelled: 'Cancelado' }[j.status]}</span>
                    {(j.status === 'running' || j.status === 'queued') && <Btn small onClick={() => api.exportCancel(j.id)}>Cancelar</Btn>}
                    {j.status === 'done' && <Btn small onClick={() => api.reveal(j.file)}>Mostrar</Btn>}
                    {j.status === 'done' && <Btn small onClick={() => api.openPath(j.file)}>Abrir</Btn>}
                  </div>
                  {j.status === 'running' && <Progress value={j.progress} />}
                  <div className="dim small ellipsis">{j.file}</div>
                  {j.log && <div className="small">{j.log}</div>}
                  {j.error && <pre className="err small">{j.error}</pre>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
