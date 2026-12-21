import { FilePlus, FolderOpen, Save, Undo2, Redo2, Download, Smartphone, Monitor, Square, Globe, RectangleVertical } from 'lucide-react'
import { newProject } from '@shared/defaults'
import type { Asset } from '@shared/types'
import { getState, useStore } from '../store'
import { api } from '../api'

const outIcon = (id: string, kind: string) => (kind === '360' ? Globe : id === 'vertical' ? Smartphone : id === 'square' ? Square : id === 'portrait' ? RectangleVertical : Monitor)

export async function saveProject(as = false) {
  const s = getState()
  let file = s.filePath
  if (!file || as) {
    file = await api.saveDialog({ title: 'Guardar proyecto', defaultPath: `${s.project.name}.vproj`, filters: [{ name: 'Proyecto', extensions: ['vproj'] }] })
    if (!file) return false
  }
  const saved = getState().project // lo último, por si se editó con el diálogo abierto
  try {
    await api.saveProject(file, JSON.stringify(saved))
  } catch (e) {
    s.toast(`No se pudo guardar: ${(e as Error).message}`, 'error')
    return false
  }
  s.set({ filePath: file, dirty: getState().project !== saved })
  void api.autosave(null)
  s.toast('Proyecto guardado', 'ok')
  return true
}

/** Tras abrir/recuperar: vuelve a procesar medios sin terminar o cuya caché se borró. */
export async function refreshAssets(assets: Asset[]) {
  for (const a of assets) {
    const stale = a.status !== 'ready' || (a.proxy && !(await api.exists(a.proxy))) || (a.thumb && !(await api.exists(a.thumb)))
    if (!stale) continue
    if (!(await api.exists(a.path))) {
      getState().updateAsset({ ...a, status: 'error', error: `No se encuentra el archivo: ${a.path}` })
      continue
    }
    getState().updateAsset({ ...a, status: 'processing' })
    void api.reprocess({ ...a, proxy: undefined, thumb: undefined, waveform: undefined, status: 'processing' })
  }
}

export async function openProject() {
  const s = getState()
  if (s.dirty && !confirm('Hay cambios sin guardar. ¿Abrir otro proyecto igualmente?')) return
  const f = await api.openDialog({ title: 'Abrir proyecto', filters: [{ name: 'Proyecto', extensions: ['vproj'] }] })
  if (!f[0]) return
  try {
    const p = JSON.parse(await api.loadProject(f[0]))
    s.setProject(p, f[0])
    void refreshAssets(p.assets)
  } catch (e) {
    s.toast(`No se pudo abrir: ${(e as Error).message}`, 'error')
  }
}

export function TopBar() {
  const project = useStore((s) => s.project)
  const dirty = useStore((s) => s.dirty)
  const past = useStore((s) => s.past.length)
  const future = useStore((s) => s.future.length)
  const jobs = useStore((s) => s.jobs)
  const running = jobs.filter((j) => j.status === 'running' || j.status === 'queued')
  const s = getState
  return (
    <div className="topbar">
      <div className="brand">▶ Editor</div>
      <button className="ib" title="Nuevo proyecto" onClick={() => { if (!s().dirty || confirm('¿Descartar los cambios sin guardar?')) s().setProject(newProject()) }}><FilePlus size={16} /></button>
      <button className="ib" title="Abrir proyecto (Ctrl+O)" onClick={openProject}><FolderOpen size={16} /></button>
      <button className="ib" title="Guardar (Ctrl+S)" onClick={() => saveProject()}><Save size={16} /></button>
      <span className="sep" />
      <button className="ib" title="Deshacer (Ctrl+Z)" disabled={!past} onClick={() => s().undo()}><Undo2 size={16} /></button>
      <button className="ib" title="Rehacer (Ctrl+Y)" disabled={!future} onClick={() => s().redo()}><Redo2 size={16} /></button>
      <span className="pname">{project.name}{dirty ? ' •' : ''}</span>
      <span className="grow" />
      <div className="outs">
        {project.outputs.map((o) => {
          const I = outIcon(o.id, o.kind)
          return (
            <button key={o.id} className={`out ${o.id === project.activeOutput ? 'act' : ''}`} title={`${o.name} (${o.width}×${o.height}) — cada formato puede tener su propio encuadre`} onClick={() => s().commit((p) => { p.activeOutput = o.id })}>
              <I size={14} /> {o.name.split(' ')[0]}
            </button>
          )
        })}
      </div>
      <span className="grow" />
      {!!running.length && <span className="small dim">Exportando {Math.round((running[0].progress ?? 0) * 100)}%</span>}
      <button className="btn primary" onClick={() => s().set({ showExport: true })}><Download size={15} /> Exportar</button>
    </div>
  )
}
