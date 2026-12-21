import type { Asset, Cue, ExportRequest, JobInfo, Project } from '@shared/types'

export interface Env {
  ok: boolean
  version: string
  nvenc: boolean
  nvencError: string
  missing: string[]
  whisper: boolean
  rnnoise: boolean
  deepFilter: boolean
  gyroflow: boolean
  fontsDir: string
  modelsDir: string
  faceModel: boolean
  userData: string
  videos: string
}

interface Api {
  env(): Promise<Env>
  closeNow(): Promise<void>
  openDialog(opts: { title?: string; filters?: { name: string; extensions: string[] }[]; multi?: boolean; dir?: boolean }): Promise<string[]>
  saveDialog(opts: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] }): Promise<string | null>
  importMedia(paths: string[]): Promise<Asset[]>
  reprocess(a: Asset): Promise<Asset>
  waveform(file: string): Promise<number[]>
  saveProject(file: string, data: string): Promise<boolean>
  loadProject(file: string): Promise<string>
  /** null = no hay nada pendiente de guardar */
  autosave(data: string | null): Promise<boolean>
  recover(): Promise<string | null>
  initialFile(): Promise<{ path: string; data: string } | null>
  watchProject(file: string | null): Promise<void>
  exportStart(project: Project, reqs: ExportRequest[]): Promise<JobInfo[]>
  exportCancel(id: string): Promise<void>
  renderFrame(project: Project, outputId: string, t: number, target?: string): Promise<string>
  transcribe(project: Project, clipIds: string[] | null, lang: string): Promise<Cue[]>
  silences(file: string, from: number, to: number, db: number, minDur: number): Promise<{ start: number; end: number }[]>
  scenes(file: string, from: number, to: number, th: number): Promise<number[]>
  beats(file: string): Promise<{ bpm: number; beats: number[] }>
  luts(): Promise<{ name: string; path: string }[]>
  importLuts(): Promise<number>
  reveal(p: string): Promise<void>
  openPath(p: string): Promise<string>
  exists(p: string): Promise<boolean>
  writeFile(p: string, d: string): Promise<void>
  readFile(p: string): Promise<string>
  pathForFile(f: File): string
  on(ch: string, fn: (payload: any) => void): () => void
}

declare global {
  interface Window {
    api: Api
  }
}

export const api = window.api

/** URL para cargar un fichero local en <video>/<img>/fetch. */
export const mediaUrl = (path: string) => `media://f/${encodeURIComponent(path.replace(/\\/g, '/'))}`
/** URL de un recurso dentro de la carpeta de la app (resources/, node_modules/). */
export const resUrl = (rel: string) => `media://res/${rel.split('/').map(encodeURIComponent).join('/')}`

export function fmtTime(s: number, fps = 30): string {
  if (!Number.isFinite(s)) s = 0
  const neg = s < 0
  s = Math.abs(s)
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  const f = Math.floor((s - Math.floor(s)) * fps + 1e-6)
  return `${neg ? '-' : ''}${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(f).padStart(2, '0')}`
}
