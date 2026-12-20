// Rutas del motor. Sin dependencia de Electron para que la CLI (src/cli) pueda usarlas:
// la app llama a configurePaths() con las rutas de Electron; la CLI con las suyas.
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'

let root = process.env.EDITOR_ROOT || process.cwd()
// mismo directorio que usa Electron para la app "editor-video": la caché de proxies se comparte
let userData = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'editor-video')

export function configurePaths(p: { root?: string; userData?: string }) {
  if (p.root) root = p.root
  if (p.userData) userData = p.userData
}

export const appRoot = () => root
export const userDataDir = () => userData
export const resDir = () => join(appRoot(), 'resources')
export const fontsDir = () => join(resDir(), 'fonts')
export const modelsDir = () => join(resDir(), 'models')
export const lutsDir = () => join(resDir(), 'luts')
export const rnnoiseModel = () => join(resDir(), 'rnnoise', 'std.rnnn')
export const whisperModel = () => join(modelsDir(), 'ggml-large-v3-turbo-q5_0.bin')
export const spatialMediaDir = () => join(appRoot(), 'tools', 'spatial-media')
/** DeepFilterNet (voz limpia) y Gyroflow (estabilización): los descarga scripts/instalar.ps1 en tools/. */
export const deepFilterBin = () => process.env.EDITOR_DEEPFILTER || join(appRoot(), 'tools', 'deepfilter', 'deep-filter.exe')
export const gyroflowBin = () => process.env.EDITOR_GYROFLOW || join(appRoot(), 'tools', 'gyroflow', 'Gyroflow.exe')

export function cacheDir(): string {
  const d = join(userData, 'cache')
  mkdirSync(d, { recursive: true })
  return d
}

export function jobsDir(): string {
  // sin espacios en la ruta: facilita el escapado en filtergraphs
  const d = join(tmpdir(), 'editor-video', 'jobs')
  mkdirSync(d, { recursive: true })
  return d
}
