import { contextBridge, ipcRenderer, webUtils } from 'electron'

const invoke = (ch: string, ...args: unknown[]) => ipcRenderer.invoke(ch, ...args)

const api = {
  env: () => invoke('app:env'),
  closeNow: () => invoke('app:close-now'),
  openDialog: (opts: unknown) => invoke('dialog:open', opts),
  saveDialog: (opts: unknown) => invoke('dialog:save', opts),
  importMedia: (paths: string[]) => invoke('media:import', paths),
  reprocess: (a: unknown) => invoke('media:reprocess', a),
  waveform: (file: string) => invoke('media:waveform', file),
  saveProject: (file: string, data: string) => invoke('project:save', file, data),
  loadProject: (file: string) => invoke('project:load', file),
  autosave: (data: string | null) => invoke('project:autosave', data),
  recover: () => invoke('project:recover'),
  initialFile: () => invoke('app:initial-file'),
  watchProject: (file: string | null) => invoke('project:watch', file),
  exportStart: (project: unknown, reqs: unknown) => invoke('export:start', project, reqs),
  exportCancel: (id: string) => invoke('export:cancel', id),
  renderFrame: (project: unknown, outputId: string, t: number, target?: string) => invoke('frame:render', project, outputId, t, target),
  transcribe: (project: unknown, clipIds: string[] | null, lang: string) => invoke('ai:transcribe', project, clipIds, lang),
  silences: (file: string, from: number, to: number, db: number, minDur: number) => invoke('ai:silences', file, from, to, db, minDur),
  scenes: (file: string, from: number, to: number, th: number) => invoke('ai:scenes', file, from, to, th),
  beats: (file: string) => invoke('ai:beats', file),
  luts: () => invoke('luts:list'),
  importLuts: () => invoke('luts:import'),
  reveal: (p: string) => invoke('shell:reveal', p),
  openPath: (p: string) => invoke('shell:open', p),
  exists: (p: string) => invoke('fs:exists', p),
  writeFile: (p: string, d: string) => invoke('fs:write', p, d),
  readFile: (p: string) => invoke('fs:read', p),
  pathForFile: (f: File) => webUtils.getPathForFile(f),
  on: (ch: string, fn: (payload: any) => void) => {
    const h = (_e: unknown, p: unknown) => fn(p)
    ipcRenderer.on(ch, h)
    return () => ipcRenderer.removeListener(ch, h)
  }
}

contextBridge.exposeInMainWorld('api', api)
export type Api = typeof api
