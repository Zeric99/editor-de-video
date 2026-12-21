// Exportación: vídeo por tramos en paralelo + mezcla de audio aparte + unión sin recomprimir.
// Partir el vídeo aprovecha todos los núcleos (los filtros de FFmpeg van casi en un solo hilo), y evita abrir
// cientos de archivos a la vez en montajes con muchos cortes.
import { existsSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { availableParallelism, freemem } from 'node:os'
import { join } from 'node:path'
import type { ExportPreset, ExportRequest, Project } from '../shared/types'
import {
  buildAudio, buildMux, buildVideo, chunkExt, cpuFallback, measureLoudnessArgs, planChunks, totalFrames,
  type BuildEnv, type FrameWindow, type Loudness, type SideFile
} from '../shared/builder'
import { run, type RunResult, type Signal } from './ffmpeg'

export interface RenderOpts {
  signal?: Signal
  onProgress?: (p: number) => void
  onLog?: (msg: string) => void
  nvenc?: boolean // la GPU puede codificar
  /** Para pruebas: tramos en paralelo y fotogramas por tramo. */
  parallel?: number
  chunkFrames?: number
}

export class RenderError extends Error {
  constructor(public stderr: string) {
    const lines = stderr.split('\n').filter((l) => /error|invalid|failed|no such|not found|no space/i.test(l) && !/error while filtering: (success|immediate exit)/i.test(l))
    super(lines.slice(-6).join('\n') || stderr.slice(-1200))
  }
}

/** Ejecuta tareas con un máximo en paralelo; al primer error se detiene y lo lanza. */
export async function parallel<T>(items: T[], n: number, fn: (x: T, i: number) => Promise<void>) {
  let next = 0
  let failed = false
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (!failed && next < items.length) {
      const i = next++
      try {
        await fn(items[i], i)
      } catch (e) {
        failed = true
        throw e
      }
    }
  }))
}

/** Cuántos tramos codificar a la vez según núcleos, memoria libre y tamaño del vídeo. */
function defaultParallel(width: number, height: number, nvenc: boolean): number {
  if (nvenc) return 2 // las GeForce limitan las sesiones simultáneas
  const mp = (width * height) / 1e6
  const byCpu = Math.round(availableParallelism() / 4)
  const byMem = Math.floor(freemem() / 1e9 / (0.7 + mp * 0.35))
  return Math.max(1, Math.min(4, byCpu, byMem, mp > 6 ? 2 : 4))
}

const write = (files: SideFile[]) => files.forEach((f) => writeFileSync(f.path, f.content, 'utf8'))
const listLine = (f: string) => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`

/** Pone el archivo terminado en su sitio, sustituyendo al anterior. Si el anterior está abierto en un reproductor, no se pierde el nuevo. */
export function moveFile(from: string, to: string) {
  try {
    renameSync(from, to)
  } catch (e) {
    const other = to.replace(/(\.\w+)$/, ` (${new Date().toTimeString().slice(0, 8).replace(/:/g, '-')})$1`)
    renameSync(from, other)
    throw new Error(`No se pudo sustituir ${to}: ¿está abierto en otro programa? El vídeo nuevo está en ${other} (${(e as NodeJS.ErrnoException).code})`)
  }
}

/** Renderiza el proyecto en `req.file`. El archivo solo aparece (o se sustituye) cuando está completo. */
export async function renderProject(p: Project, req: ExportRequest, preset: ExportPreset, env: BuildEnv, opts: RenderOpts = {}): Promise<{ duration: number; chunks: number }> {
  const signal: Signal = opts.signal ?? {}
  const o = p.outputs.find((x) => x.id === req.outputId)
  if (!o) throw new Error(`Salida no encontrada: ${req.outputId}`)
  const fps = req.fps || p.fps
  const NT = totalFrames(p, fps)
  const range: FrameWindow = { f0: 0, f1: NT }
  if (req.range) {
    range.f0 = Math.max(0, Math.min(NT - 1, Math.round(req.range.start * fps)))
    range.f1 = Math.max(range.f0 + 1, Math.min(NT, Math.round(req.range.end * fps)))
  }
  const frames = range.f1 - range.f0
  const duration = frames / fps
  const temp: string[] = []
  const tmpFile = (name: string) => {
    const f = join(env.tmpDir, `${env.jobId}_${name}`)
    temp.push(f)
    return f
  }
  const partial = req.file.replace(/(\.\w+)$/, '.parcial$1')
  temp.push(partial)
  const ff = async (args: string[], extra: { duration?: number; onTime?: (t: number) => void } = {}): Promise<RunResult> => {
    const r = await run('ffmpeg', args, { signal, duration: extra.duration, onProgress: extra.onTime ? (_p, t) => extra.onTime!(t) : undefined })
    if (signal.cancelled) throw new Error('cancelled')
    if (r.code !== 0) throw new RenderError(r.stderr)
    return r
  }
  let shown = 0
  const report = (x: number) => {
    shown = Math.max(shown, Math.min(0.999, x)) // nunca retrocede
    opts.onProgress?.(shown)
  }

  try {
    if (preset.codec === 'gif') {
      const b = buildVideo(p, req, preset, env, range, partial)
      write(b.files)
      temp.push(...b.files.map((f) => f.path))
      await ff(b.args, { duration, onTime: (t) => report(t / duration) })
      moveFile(partial, req.file)
      opts.onProgress?.(1)
      return { duration, chunks: 1 }
    }

    // --- audio: mezcla completa (y medida de volumen), a la vez que el vídeo
    const audio = async (): Promise<{ wav: string; loud: Loudness | null }> => {
      const A = buildAudio(p, fps, env)
      for (const s of A.stages) {
        write(s.files)
        temp.push(s.file, ...s.files.map((f) => f.path))
      }
      await parallel(A.stages.slice(0, -1), 2, async (s) => void (await ff(s.args)))
      await ff(A.stages[A.stages.length - 1].args)
      let loud: Loudness | null = null
      if (req.normalizeAudio) {
        const r = await ff(measureLoudnessArgs(A.file))
        const m = /\{[^{}]*"input_i"[^{}]*\}/.exec(r.stderr)
        const j = m ? (JSON.parse(m[0]) as Loudness) : null
        // silencio total: no hay nada que normalizar
        if (j && Number.isFinite(Number(j.input_i)) && Number(j.input_i) > -70) loud = j
      }
      return { wav: A.file, loud }
    }

    // --- vídeo por tramos
    const video = async (nvenc: boolean): Promise<string[]> => {
      const par = opts.parallel ?? defaultParallel(o.width, o.height, nvenc)
      // tramos de 6 a 20 s: pequeños para repartir bien, no tanto como para perder tiempo arrancando
      const target = opts.chunkFrames ?? Math.round(Math.max(6 * fps, Math.min(20 * fps, frames / (par * 3))))
      const chunks = par === 1 && frames < 60 * fps && !opts.chunkFrames ? planChunks(p, fps, range, frames) : planChunks(p, fps, range, target)
      const done = chunks.map(() => 0)
      const files = chunks.map((_, i) => tmpFile(`v${nvenc ? 'g' : ''}${i}.${chunkExt(preset)}`))
      await parallel(chunks, par, async (w, i) => {
        const b = buildVideo(p, req, preset, { ...env, jobId: `${env.jobId}_v${i}` }, w, files[i])
        write(b.files)
        temp.push(...b.files.map((f) => f.path))
        const args = b.usesNvenc && !nvenc ? cpuFallback(b.args) : b.args
        const len = (w.f1 - w.f0) / fps
        await ff(args, {
          onTime: (t) => {
            done[i] = Math.min(len, t)
            report((done.reduce((a, x) => a + x, 0) / duration) * 0.97)
          }
        })
        done[i] = len
      })
      const list = tmpFile('lista.txt')
      writeFileSync(list, 'ffconcat version 1.0\n' + files.map((f, i) => `${listLine(f)}\nduration ${((chunks[i].f1 - chunks[i].f0) / fps).toFixed(6)}`).join('\n') + '\n', 'utf8')
      return [list, String(chunks.length)]
    }
    const tryVideo = async () => {
      const gpu = !!opts.nvenc && (preset.codec === 'h264' || preset.codec === 'hevc')
      if (!gpu) return video(false)
      try {
        return await video(true)
      } catch (e) {
        if (signal.cancelled) throw e
        opts.onLog?.('NVENC falló, reintentando con codificador por software...')
        return video(false)
      }
    }
    // si uno falla se espera al otro antes de limpiar (en Windows no se puede borrar un archivo en uso)
    const [v, a] = await Promise.allSettled([tryVideo(), audio()])
    if (v.status === 'rejected') throw v.reason
    if (a.status === 'rejected') throw a.reason
    const [list, count] = v.value
    await ff(buildMux(o, preset, fps, { list, wav: a.value.wav, loud: a.value.loud, range: req.range ? range : undefined, frames }, partial), {
      onTime: (t) => report(0.97 + 0.03 * Math.min(1, t / duration))
    })
    if (!existsSync(partial) || statSync(partial).size === 0) throw new Error('FFmpeg no generó el archivo final')
    moveFile(partial, req.file)
    opts.onProgress?.(1)
    return { duration, chunks: Number(count) }
  } finally {
    if (!process.env.EDITOR_KEEP_TEMP) for (const f of new Set(temp)) {
      try {
        rmSync(f, { force: true })
      } catch {
        /* en uso: lo limpia cleanTemp() otro día */
      }
    }
  }
}
