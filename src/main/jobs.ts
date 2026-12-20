import { writeFileSync, existsSync, renameSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { ExportRequest, JobInfo, Project } from '../shared/types'
import { EXPORT_PRESETS, uid } from '../shared/defaults'
import { buildExport, cpuFallback } from '../shared/builder'
import { buildSrt } from '../shared/ass'
import { run } from './ffmpeg'
import { fontsDir, jobsDir, rnnoiseModel, spatialMediaDir } from './paths'
import { prepareSources } from './prepare'

interface Job {
  info: JobInfo
  project: Project
  req: ExportRequest
  signal: { child?: import('node:child_process').ChildProcess; cancelled?: boolean }
}

const queue: Job[] = []
let running = false
let notify: (j: JobInfo) => void = () => {}

export function onJobUpdate(fn: (j: JobInfo) => void) {
  notify = fn
}

let nvencOk = true
export function setJobsNvenc(ok: boolean) {
  nvencOk = ok
}

export function enqueue(project: Project, reqs: ExportRequest[]): JobInfo[] {
  const out: JobInfo[] = []
  for (const req of reqs) {
    const o = project.outputs.find((x) => x.id === req.outputId)
    const preset = EXPORT_PRESETS.find((p) => p.id === req.presetId)
    const info: JobInfo = { id: uid('job'), label: `${o?.name ?? req.outputId} · ${preset?.name ?? req.presetId}`, file: req.file, progress: 0, status: 'queued' }
    queue.push({ info, project: structuredClone(project), req, signal: {} })
    notify(info)
    out.push(info)
  }
  void pump()
  return out
}

export function cancel(id: string) {
  const j = queue.find((x) => x.info.id === id)
  if (!j) return
  j.signal.cancelled = true
  j.signal.child?.kill('SIGKILL')
  if (j.info.status === 'queued') {
    j.info.status = 'cancelled'
    notify(j.info)
  }
}

async function inject360(file: string): Promise<string | null> {
  const tmp = file.replace(/(\.\w+)$/, '_360tmp$1')
  const r = await run('python', ['-I', join(spatialMediaDir(), 'spatialmedia'), '-i', file, tmp])
  if (r.code !== 0 || !existsSync(tmp)) return (r.stderr || r.stdout || 'spatialmedia falló').slice(-600)
  unlinkSync(file)
  renameSync(tmp, file)
  return null
}

export interface ExportOpts {
  jobId?: string
  onProgress?: (p: number, etaSec?: number) => void
  onLog?: (msg: string) => void
  signal?: { child?: import('node:child_process').ChildProcess; cancelled?: boolean }
}

/** Exporta un proyecto a un archivo (lo usan la cola de la app y la CLI). Devuelve un mensaje informativo o ''. */
export async function exportProject(project: Project, req: ExportRequest, opts: ExportOpts = {}): Promise<string> {
  const preset = EXPORT_PRESETS.find((p) => p.id === req.presetId)
  if (!preset) throw new Error(`Preset desconocido: ${req.presetId}`)
  const jobId = opts.jobId ?? uid('job')
  const signal = opts.signal ?? {}
  // voz limpia / estabilización: procesos externos con caché (puede marcar deshake si Gyroflow falla)
  project = structuredClone(project)
  const prep = await prepareSources(project, { onLog: opts.onLog, signal })
  if (signal.cancelled) throw new Error('cancelled')
  const env = { tmpDir: jobsDir(), fontsDir: fontsDir(), rnnoiseModel: rnnoiseModel(), jobId, sources: { video: prep.video, audio: prep.audio } }
  const b = buildExport(project, req, preset, env)
  for (const f of b.files) writeFileSync(f.path, f.content, 'utf8')
  // sin NVENC usable (driver/FFmpeg incompatibles) se va directo a CPU, sin intento fallido
  const args = b.usesNvenc && !nvencOk ? cpuFallback(b.args) : b.args
  writeFileSync(join(jobsDir(), `${jobId}.args.json`), JSON.stringify(args, null, 1))
  const t0 = Date.now()
  const onProgress = (p: number) => {
    const el = (Date.now() - t0) / 1000
    opts.onProgress?.(p, p > 0.02 ? Math.round((el / p) * (1 - p)) : undefined)
  }
  let r = await run('ffmpeg', args, { duration: b.duration, onProgress, signal })
  if (signal.cancelled) throw new Error('cancelled')
  if (r.code !== 0 && b.usesNvenc && nvencOk) {
    opts.onLog?.('NVENC falló, reintentando con codificador por software...')
    r = await run('ffmpeg', cpuFallback(b.args), { duration: b.duration, onProgress, signal })
    if (signal.cancelled) throw new Error('cancelled')
  }
  if (r.code !== 0) {
    writeFileSync(join(jobsDir(), `${jobId}.log`), r.stderr)
    throw new Error(r.stderr.split('\n').filter((l) => /error|invalid|failed|no such/i.test(l)).slice(-6).join('\n') || r.stderr.slice(-1200))
  }
  if (req.sidecarSrt && project.subtitles.cues.length) {
    writeFileSync(req.file.replace(/\.\w+$/, '.srt'), buildSrt(project), 'utf8')
  }
  const o = project.outputs.find((x) => x.id === req.outputId)
  const notes = [...prep.warnings]
  if (o?.kind === '360' && req.inject360 !== false) {
    const err = await inject360(req.file)
    notes.push(err ? `Vídeo exportado, pero no se pudieron inyectar los metadatos 360: ${err}` : 'Metadatos 360 inyectados (YouTube lo reconocerá como 360).')
  }
  return notes.join('\n')
}

async function exec(j: Job) {
  const { info } = j
  const msg = await exportProject(j.project, j.req, {
    jobId: info.id,
    signal: j.signal,
    onProgress: (p, eta) => {
      info.progress = p
      info.etaSec = eta
      notify(info)
    },
    onLog: (m) => {
      info.log = m
      notify(info)
    }
  })
  if (msg) info.log = msg
}

async function pump() {
  if (running) return
  running = true
  try {
    for (;;) {
      const j = queue.find((x) => x.info.status === 'queued')
      if (!j) break
      j.info.status = 'running'
      notify(j.info)
      try {
        await exec(j)
        j.info.status = 'done'
        j.info.progress = 1
      } catch (e) {
        const msg = String((e as Error).message || e)
        j.info.status = msg === 'cancelled' ? 'cancelled' : 'error'
        if (j.info.status === 'error') j.info.error = msg.slice(-1500)
      }
      notify(j.info)
    }
  } finally {
    running = false
  }
}
