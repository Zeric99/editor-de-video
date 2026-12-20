import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from 'electron'
import { createReadStream, existsSync, unwatchFile, watchFile, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, copyFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import type { Asset, ExportRequest, Project } from '../shared/types'
import { buildFrame } from '../shared/builder'
import { checkEnv, run, setFfmpegDir } from './ffmpeg'
import { probeAsset, processAsset } from './media'
import { cancel, enqueue, onJobUpdate, setJobsNvenc } from './jobs'
import { detectBeats, detectScenes, detectSilences, transcribe } from './ai'
import { prepareSources } from './prepare'
import { appRoot, configurePaths, deepFilterBin, fontsDir, gyroflowBin, jobsDir, lutsDir, modelsDir, rnnoiseModel, whisperModel } from './paths'

configurePaths({ root: app.getAppPath(), userData: app.getPath('userData') })

protocol.registerSchemesAsPrivileged([
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, bypassCSP: true } }
])

let win: BrowserWindow | null = null
let env = { ok: false, version: '', nvenc: false, nvencError: '', missing: [] as string[] }

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.aac': 'audio/aac',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
  '.json': 'application/json', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.js': 'text/javascript', '.tflite': 'application/octet-stream',
  '.ass': 'text/plain'
}

/** media://f/<ruta codificada>  -> fichero local con soporte de Range (necesario para buscar en vídeos). */
function handleMedia(req: Request): Response {
  const url = new URL(req.url)
  let p = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
  if (url.hostname === 'res') p = join(appRoot(), p)
  if (!existsSync(p)) return new Response('not found', { status: 404 })
  const st = statSync(p)
  const type = MIME[extname(p).toLowerCase()] ?? 'application/octet-stream'
  const headers: Record<string, string> = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-cache' }
  const range = req.headers.get('range')
  if (range) {
    const m = range.match(/bytes=(\d*)-(\d*)/)
    const start = m && m[1] ? Number(m[1]) : 0
    const end = m && m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1
    headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`
    headers['Content-Length'] = String(end - start + 1)
    const body = Readable.toWeb(createReadStream(p, { start, end })) as unknown as ReadableStream
    return new Response(body, { status: 206, headers })
  }
  headers['Content-Length'] = String(st.size)
  return new Response(Readable.toWeb(createReadStream(p)) as unknown as ReadableStream, { status: 200, headers })
}

function send(channel: string, payload: unknown) {
  win?.webContents.send(channel, payload)
}

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 980,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#111216',
    title: 'Editor de vídeo',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })
  win.maximize()
  // Modo de prueba automatizada: EDITOR_E2E=<script.mjs> ejecuta un guion contra la ventana
  if (process.env.EDITOR_E2E) {
    win.webContents.once('did-finish-load', async () => {
      try {
        const mod = await import(pathToFileURL(process.env.EDITOR_E2E!).href)
        await mod.default(win, { app })
      } catch (e) {
        console.error('E2E error', e)
        process.exitCode = 1
      }
      ;(win as any).__forceClose = true
      app.quit()
    })
  }
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.key === 'F12' && input.type === 'keyDown') win?.webContents.toggleDevTools()
  })
  win.on('close', (e) => {
    if ((win as any).__forceClose) return
    e.preventDefault()
    send('app:before-close', null)
  })
}

// ---- abrir .vproj pasado por línea de comandos (editor open / doble clic) y una sola ventana
const vprojArg = (args: string[]) => args.find((a) => /\.vproj$/i.test(a) && existsSync(a)) ?? null
let initialFile = vprojArg(process.argv)
if ((!process.env.EDITOR_E2E || process.env.EDITOR_SINGLE) && !app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', (_e, args) => {
  const f = vprojArg(args)
  if (f) send('project:open-file', { path: f, data: readFileSync(f, 'utf8') })
  if (win) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})
ipcMain.handle('app:initial-file', () => {
  const f = initialFile
  initialFile = null
  return f ? { path: f, data: readFileSync(f, 'utf8') } : null
})

// ---- vigilar el proyecto abierto: si otro programa (una IA con la CLI) lo cambia, la app lo recarga
let watched: string | null = null
let lastWritten = ''
ipcMain.handle('project:watch', (_e, file: string | null) => {
  if (watched) unwatchFile(watched)
  watched = file
  if (!file) return
  try {
    lastWritten = readFileSync(file, 'utf8')
  } catch {
    lastWritten = ''
  }
  watchFile(file, { interval: 800 }, () => {
    let data = ''
    try {
      data = readFileSync(file, 'utf8')
    } catch {
      return
    }
    if (!data || data === lastWritten) return
    try {
      JSON.parse(data) // escritura a medias: se espera a la siguiente
    } catch {
      return
    }
    lastWritten = data
    send('project:external-change', { path: file, data })
  })
})

app.whenReady().then(async () => {
  protocol.handle('media', handleMedia)
  const ffDir = process.env.EDITOR_FFMPEG_DIR || join(app.getAppPath(), 'tools', 'ffmpeg', 'bin')
  if (existsSync(join(ffDir, 'ffmpeg.exe'))) setFfmpegDir(ffDir)
  env = await checkEnv()
  setJobsNvenc(env.nvenc)
  onJobUpdate((j) => send('job:update', j))
  createWindow()
})

app.on('window-all-closed', () => app.quit())

// ---------------- IPC ----------------
ipcMain.handle('app:env', () => ({
  ...env,
  whisper: existsSync(whisperModel()),
  rnnoise: existsSync(rnnoiseModel()),
  deepFilter: existsSync(deepFilterBin()),
  gyroflow: existsSync(gyroflowBin()),
  fontsDir: fontsDir(),
  modelsDir: modelsDir(),
  faceModel: existsSync(join(modelsDir(), 'blaze_face_short_range.tflite')),
  userData: app.getPath('userData'),
  videos: app.getPath('videos')
}))

ipcMain.handle('app:close-now', () => {
  if (win) {
    ;(win as any).__forceClose = true
    win.close()
  }
})

ipcMain.handle('dialog:open', async (_e, opts: { title?: string; filters?: Electron.FileFilter[]; multi?: boolean; dir?: boolean }) => {
  const r = await dialog.showOpenDialog(win!, {
    title: opts.title,
    filters: opts.filters,
    properties: [opts.dir ? 'openDirectory' : 'openFile', ...(opts.multi ? (['multiSelections'] as const) : [])]
  })
  return r.canceled ? [] : r.filePaths
})

ipcMain.handle('dialog:save', async (_e, opts: { title?: string; defaultPath?: string; filters?: Electron.FileFilter[] }) => {
  const r = await dialog.showSaveDialog(win!, { title: opts.title, defaultPath: opts.defaultPath, filters: opts.filters })
  return r.canceled ? null : r.filePath
})

ipcMain.handle('media:import', async (_e, paths: string[]) => {
  const assets: Asset[] = []
  for (const p of paths) {
    try {
      const a = await probeAsset(p)
      assets.push(a)
    } catch (e) {
      send('toast', { kind: 'error', text: `No se pudo leer ${basename(p)}: ${String((e as Error).message).slice(0, 200)}` })
    }
  }
  // procesa proxies en segundo plano, de uno en uno
  void (async () => {
    for (const a of assets) {
      const done = await processAsset(a, env.nvenc, { onProgress: (x) => send('asset:progress', { id: a.id, progress: x }) })
      send('asset:update', done)
    }
  })()
  return assets
})

ipcMain.handle('media:reprocess', async (_e, a: Asset) => {
  const done = await processAsset(a, env.nvenc, { onProgress: (x) => send('asset:progress', { id: a.id, progress: x }) })
  send('asset:update', done)
  return done
})

ipcMain.handle('media:waveform', (_e, file: string) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
})

ipcMain.handle('project:save', (_e, file: string, data: string) => {
  if (file === watched) lastWritten = data
  writeFileSync(file, data, 'utf8')
  return true
})

ipcMain.handle('project:load', (_e, file: string) => readFileSync(file, 'utf8'))

ipcMain.handle('project:autosave', (_e, data: string) => {
  const d = join(app.getPath('userData'), 'autosave')
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'ultimo.vproj'), data, 'utf8')
  return true
})

ipcMain.handle('project:recover', () => {
  if (process.env.EDITOR_E2E) return null // las pruebas automáticas empiezan siempre limpias
  const f = join(app.getPath('userData'), 'autosave', 'ultimo.vproj')
  return existsSync(f) ? readFileSync(f, 'utf8') : null
})

ipcMain.handle('export:start', (_e, project: Project, reqs: ExportRequest[]) => enqueue(project, reqs))
ipcMain.handle('export:cancel', (_e, id: string) => cancel(id))

ipcMain.handle('frame:render', async (_e, project: Project, outputId: string, t: number, target?: string) => {
  const file = target ?? join(jobsDir(), `frame_${Date.now()}.png`)
  // fotograma suelto: usa el vídeo estabilizado si ya está en caché, sin lanzar Gyroflow
  const prep = await prepareSources(structuredClone(project), { cachedOnly: true })
  const envB = { tmpDir: jobsDir(), fontsDir: fontsDir(), rnnoiseModel: rnnoiseModel(), jobId: `frame_${Date.now()}`, sources: { video: prep.video } }
  const b = buildFrame(project, outputId, t, file, envB)
  for (const f of b.files) writeFileSync(f.path, f.content, 'utf8')
  const r = await run('ffmpeg', b.args)
  if (r.code !== 0) {
    writeFileSync(join(jobsDir(), 'frame_last.log'), JSON.stringify(b.args) + '\n\n' + r.stderr)
    throw new Error(r.stderr.split('\n').filter((l) => /error|invalid|failed/i.test(l)).slice(-5).join('\n') || r.stderr.slice(-800))
  }
  return file
})

ipcMain.handle('ai:transcribe', async (_e, project: Project, clipIds: string[] | null, language: string) => {
  return transcribe(project, clipIds, language, (x) => send('ai:progress', { task: 'transcribe', progress: x }))
})

ipcMain.handle('ai:silences', (_e, file: string, from: number, to: number, db: number, minDur: number) => detectSilences(file, from, to, db, minDur))
ipcMain.handle('ai:beats', (_e, file: string) => detectBeats(file))
ipcMain.handle('ai:scenes', (_e, file: string, from: number, to: number, th: number) => detectScenes(file, from, to, th))

ipcMain.handle('luts:list', () => {
  mkdirSync(lutsDir(), { recursive: true })
  return readdirSync(lutsDir())
    .filter((f) => /\.(cube|3dl)$/i.test(f))
    .map((f) => ({ name: f.replace(/\.\w+$/, ''), path: join(lutsDir(), f) }))
})

ipcMain.handle('luts:import', async () => {
  const r = await dialog.showOpenDialog(win!, { title: 'Importar LUTs', filters: [{ name: 'LUT', extensions: ['cube', '3dl'] }], properties: ['openFile', 'multiSelections'] })
  mkdirSync(lutsDir(), { recursive: true })
  for (const f of r.filePaths) copyFileSync(f, join(lutsDir(), basename(f)))
  return r.filePaths.length
})

ipcMain.handle('shell:reveal', (_e, p: string) => shell.showItemInFolder(p))
ipcMain.handle('shell:open', (_e, p: string) => shell.openPath(p))
ipcMain.handle('fs:exists', (_e, p: string) => existsSync(p))
ipcMain.handle('fs:write', (_e, p: string, data: string) => writeFileSync(p, data, 'utf8'))
ipcMain.handle('fs:read', (_e, p: string) => readFileSync(p, 'utf8'))
