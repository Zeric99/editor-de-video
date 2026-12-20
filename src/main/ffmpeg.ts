import { spawn, ChildProcess } from 'node:child_process'
import { join } from 'node:path'

export interface RunOpts {
  duration?: number // para calcular progreso
  onProgress?: (p: number, outTime: number, speed: number) => void
  onStderr?: (line: string) => void
  signal?: { child?: ChildProcess; cancelled?: boolean }
}

export interface RunResult {
  code: number
  stderr: string
  stdout: string
}

// FFmpeg a usar: por defecto el del PATH; si existe tools/ffmpeg/bin (o EDITOR_FFMPEG_DIR) se usa ese.
let ffDir: string | null = null
export function setFfmpegDir(dir: string | null) {
  ffDir = dir
}
export function ffmpegDir() {
  return ffDir
}
function resolveBin(bin: string) {
  if (ffDir && (bin === 'ffmpeg' || bin === 'ffprobe')) return join(ffDir, `${bin}.exe`)
  return bin
}

export function run(bin: 'ffmpeg' | 'ffprobe' | string, args: string[], opts: RunOpts = {}): Promise<RunResult> {
  bin = resolveBin(bin)
  return new Promise((resolve) => {
    const child = spawn(bin, args, { windowsHide: true })
    if (opts.signal) opts.signal.child = child
    let stderr = ''
    let stdout = ''
    let buf = ''
    let lastOut = 0
    let speed = 0
    child.stdout.on('data', (d: Buffer) => {
      const s = d.toString()
      stdout += s.length < 1e6 ? s : ''
      if (!opts.onProgress) return
      buf += s
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const l of lines) {
        const [k, v] = l.trim().split('=')
        if (k === 'out_time_us' || k === 'out_time_ms') {
          const us = Number(v)
          if (Number.isFinite(us) && us > 0) lastOut = us / 1e6
        } else if (k === 'speed') {
          speed = parseFloat(v) || speed
        } else if (k === 'progress') {
          const p = opts.duration ? Math.min(1, lastOut / opts.duration) : 0
          opts.onProgress(v === 'end' ? 1 : p, lastOut, speed)
        }
      }
    })
    child.stderr.on('data', (d: Buffer) => {
      const s = d.toString()
      stderr += s
      if (stderr.length > 400000) stderr = stderr.slice(-200000)
      opts.onStderr?.(s)
    })
    child.on('error', (e) => resolve({ code: -1, stderr: String(e), stdout }))
    child.on('close', (code) => resolve({ code: code ?? -1, stderr, stdout }))
  })
}

export async function runBuffer(bin: string, args: string[]): Promise<Buffer> {
  bin = resolveBin(bin)
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true })
    const chunks: Buffer[] = []
    let err = ''
    child.stdout.on('data', (d: Buffer) => chunks.push(d))
    child.stderr.on('data', (d: Buffer) => (err += d.toString()))
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(err.slice(-2000)))))
  })
}

export async function ffprobe(file: string): Promise<any> {
  const r = await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file])
  if (r.code !== 0) throw new Error(r.stderr || 'ffprobe falló')
  return JSON.parse(r.stdout)
}

export async function checkEnv() {
  const v = await run('ffmpeg', ['-hide_banner', '-version'])
  if (v.code !== 0) return { ok: false, version: '', nvenc: false, nvencError: '', missing: ['ffmpeg'] }
  const f = await run('ffmpeg', ['-hide_banner', '-filters'])
  const need = ['v360', 'ass', 'xfade', 'loudnorm', 'whisper', 'lut3d', 'arnndn', 'sidechaincompress']
  const missing = need.filter((n) => !new RegExp(`\\s${n}\\s`).test(f.stdout))
  // Prueba real de NVENC: que el codificador aparezca en la lista no basta (p. ej. driver demasiado antiguo para el FFmpeg)
  const probe = await run('ffmpeg', ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=256x256:d=0.2', '-c:v', 'h264_nvenc', '-f', 'null', '-'])
  const nvencError = probe.code === 0 ? '' : probe.stderr.split('\n').map((l) => l.replace(/^\[[^\]]+\]\s*/, '').trim()).filter(Boolean).slice(0, 2).join(' ')
  return { ok: missing.length === 0, version: v.stdout.split('\n')[0], nvenc: probe.code === 0, nvencError, missing }
}
