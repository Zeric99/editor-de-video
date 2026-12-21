// Preparación de fuentes antes de exportar (sin Electron: la usa también la CLI).
// - Voz limpia: DeepFilterNet limpia el audio de los tramos usados (viento, mar, motor) -> WAV en caché.
// - Estabilización con giroscopio: Gyroflow renderiza una copia estabilizada del vídeo -> MP4 en caché.
// El builder recibe estos archivos como `env.sources` y los usa en lugar del original. Todo se guarda en caché
// (clave = archivo + tamaño + fecha + ajustes), así que la segunda exportación no repite el trabajo.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { Asset, Clip, Project } from '../shared/types'
import type { SourceOverride } from '../shared/builder'
import { run, type Signal } from './ffmpeg'
import { cacheDir, deepFilterBin, gyroflowBin, jobsDir } from './paths'

export interface Prepared {
  video: Record<string, SourceOverride>
  audio: Record<string, SourceOverride>
  warnings: string[]
}

export interface PrepareOpts {
  /** Solo usar lo que ya esté en caché (para fotogramas sueltos: no lanza trabajos largos). */
  cachedOnly?: boolean
  onLog?: (msg: string) => void
  signal?: Signal
}

const hash = (...parts: (string | number)[]) => createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16)
const sig = (f: string) => {
  const st = statSync(f)
  return `${f}|${st.size}|${Math.round(st.mtimeMs)}`
}
const sub = (name: string) => {
  const d = join(cacheDir(), name)
  mkdirSync(d, { recursive: true })
  return d
}

function mediaClips(p: Project): { c: Clip; a: Asset }[] {
  const out: { c: Clip; a: Asset }[] = []
  for (const t of p.tracks) {
    for (const c of t.clips) {
      if (c.kind !== 'media') continue
      const a = p.assets.find((x) => x.id === c.assetId)
      if (a) out.push({ c, a })
    }
  }
  return out
}

/** Atenuación máxima de DeepFilterNet según la intensidad 0..1 (1 = sin límite: quita todo el ruido). */
export const cleanAttenuation = (strength: number) => (strength >= 0.99 ? 100 : Math.round(6 + 40 * Math.max(0, strength)))

/** Tramos de la fuente que hay que limpiar (los usados, con 1 s de margen, unidos si están cerca). */
export function cleanIntervals(ranges: [number, number][], duration: number): [number, number][] {
  const rs = ranges.map(([a, b]) => [Math.max(0, a - 1), Math.min(duration || b + 1, b + 1)] as [number, number]).sort((x, y) => x[0] - y[0])
  const out: [number, number][] = []
  for (const r of rs) {
    const last = out[out.length - 1]
    if (last && r[0] <= last[1] + 2) last[1] = Math.max(last[1], r[1])
    else out.push([...r])
  }
  return out.map(([a, b]) => [Math.round(a * 1000) / 1000, Math.round(b * 1000) / 1000])
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  const queue = [...items]
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => {
    for (let x = queue.shift(); x !== undefined; x = queue.shift()) await fn(x)
  }))
}

async function cleanAudio(p: Project, opts: PrepareOpts, res: Prepared) {
  const groups = new Map<string, { src: string; a: Asset; strength: number; clips: Clip[] }>()
  for (const { c, a } of mediaClips(p)) {
    const s = c.audio.cleanVoice ?? 0
    if (!(s > 0) || c.audio.muted || !a.hasAudio) continue
    const src = a.raw360 ? a.raw360.files[0] : a.path
    const strength = Math.round(Math.min(1, s) * 20) / 20
    const k = `${src}|${strength}`
    if (!groups.has(k)) groups.set(k, { src, a, strength, clips: [] })
    groups.get(k)!.clips.push(c)
  }
  if (!groups.size) return
  const bin = deepFilterBin()
  if (!existsSync(bin)) {
    res.warnings.push('Voz limpia: falta DeepFilterNet (tools/deepfilter). Se usa RNNoise, que limpia menos. Ejecuta Instalar.bat para descargarlo.')
    return
  }
  const jobs: { src: string; from: number; to: number; strength: number; file: string; clips: Clip[] }[] = []
  for (const g of groups.values()) {
    if (!existsSync(g.src)) continue
    const s = sig(g.src)
    for (const [from, to] of cleanIntervals(g.clips.map((c) => [c.in, c.out]), g.a.duration)) {
      const file = join(sub('voz-limpia'), `${hash(s, from, to, g.strength, 'df1')}.wav`)
      const clips = g.clips.filter((c) => c.in >= from - 1e-3 && c.out <= to + 1e-3)
      for (const c of clips) res.audio[c.id] = { file, offset: from }
      if (!existsSync(file)) jobs.push({ src: g.src, from, to, strength: g.strength, file, clips })
    }
  }
  if (!jobs.length) return
  if (opts.cachedOnly) {
    for (const j of jobs) for (const c of j.clips) delete res.audio[c.id]
    return
  }
  const total = jobs.reduce((s, j) => s + j.to - j.from, 0)
  opts.onLog?.(`Limpiando la voz con DeepFilterNet (${Math.round(total)} s de audio)...`)
  await pool(jobs, 3, async (j) => {
    if (opts.signal?.cancelled) return
    const id = hash(j.file, Date.now(), Math.random())
    const dir = join(jobsDir(), `df_${id}`)
    mkdirSync(join(dir, 'out'), { recursive: true })
    const raw = join(dir, 'voz.wav')
    try {
      // mono a 48 kHz: lo que pide DeepFilterNet; la voz no pierde nada y va el doble de rápido
      const ex = await run('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-ss', String(j.from), '-t', String(j.to - j.from), '-i', j.src, '-vn', '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le', raw], { signal: opts.signal })
      if (ex.code !== 0) throw new Error(ex.stderr.slice(-400))
      const r = await run(bin, ['-D', '-a', String(cleanAttenuation(j.strength)), '-o', join(dir, 'out'), raw], { signal: opts.signal })
      const out = join(dir, 'out', 'voz.wav')
      if (r.code !== 0 || !existsSync(out)) throw new Error((r.stderr || r.stdout).slice(-400))
      // primero al disco de la caché: %TEMP% puede estar en otro y ahí rename no funciona
      copyFileSync(out, `${j.file}.tmp`)
      renameSync(`${j.file}.tmp`, j.file)
    } catch (e) {
      if (opts.signal?.cancelled) return
      for (const c of j.clips) delete res.audio[c.id]
      res.warnings.push(`Voz limpia falló en ${j.src} (${j.from.toFixed(1)}-${j.to.toFixed(1)} s); se usa RNNoise. ${String((e as Error).message ?? e).trim()}`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

/** ¿El archivo trae datos de movimiento (giroscopio) que Gyroflow sepa leer? */
async function hasMotionData(bin: string, src: string, signal?: Signal): Promise<boolean> {
  const f = join(jobsDir(), `gyrometa_${hash(src, Date.now())}.json`)
  try {
    await run(bin, [src, '--export-metadata', `2:${f.replace(/\\/g, '/')}`], { signal })
    if (!existsSync(f)) return false
    const m = JSON.parse(readFileSync(f, 'utf8'))
    return !!(m.detected_source || m.raw_imu?.length || Object.keys(m.quaternions ?? {}).length)
  } catch {
    return false
  } finally {
    rmSync(f, { force: true })
  }
}

/** Bitrate (Mbps) del intermedio estabilizado: alto para que no se note la recompresión. */
const gyroBitrate = (a: Asset) => Math.max(20, Math.min(200, Math.round(((a.width * a.height * (a.fps || 30)) / 1e6) * 0.6)))

async function stabilize(p: Project, opts: PrepareOpts, res: Prepared) {
  const groups = new Map<string, { a: Asset; smooth: number; clips: Clip[] }>()
  for (const { c, a } of mediaClips(p)) {
    const g = c.effects.gyro ?? 0
    if (!(g > 0) || a.kind !== 'video') continue
    if (a.is360 || a.raw360) {
      res.warnings.push(`Estabilización con giroscopio: "${a.name}" es 360 y Gyroflow no lo admite. Exporta el 360 con FlowState desde Insta360 Studio y usa ese archivo.`)
      continue
    }
    const smooth = Math.round(Math.min(1, g) * 20) / 20
    const k = `${a.path}|${smooth}`
    if (!groups.has(k)) groups.set(k, { a, smooth, clips: [] })
    groups.get(k)!.clips.push(c)
  }
  if (!groups.size) return
  const bin = gyroflowBin()
  if (!existsSync(bin)) {
    res.warnings.push('Estabilización con giroscopio: falta Gyroflow (tools/gyroflow). Se usa la estabilización básica. Ejecuta Instalar.bat para descargarlo.')
    for (const g of groups.values()) for (const c of g.clips) c.effects.stabilize = true
    return
  }
  for (const g of groups.values()) {
    if (opts.signal?.cancelled) return
    if (!existsSync(g.a.path)) continue
    const file = join(sub('estabilizado'), `${hash(sig(g.a.path), g.smooth, 'gf1')}.mp4`)
    if (!existsSync(file)) {
      if (opts.cachedOnly) continue
      const motion = await hasMotionData(bin, g.a.path, opts.signal)
      opts.onLog?.(motion
        ? `Estabilizando "${g.a.name}" con los datos del giroscopio (Gyroflow)...`
        : `"${g.a.name}" no trae datos de giroscopio: Gyroflow mide el movimiento con la imagen (más lento)...`)
      const tmp = file.replace(/\.mp4$/, '_tmp.mp4')
      const preset = `{ 'version': 2, 'stabilization': { 'smoothing_params': [ { 'name': 'smoothness', 'value': ${g.smooth} } ] } }`
      const big = g.a.width > 4096 || g.a.height > 4096
      const out = (gpu: boolean) =>
        `{ 'codec': '${big ? 'H.265/HEVC' : 'H.264/AVC'}', 'bitrate': ${gyroBitrate(g.a)}, 'use_gpu': ${gpu}, 'audio': false, 'output_path': '${tmp.replace(/\\/g, '/')}' }`
      const args = (gpu: boolean) => [g.a.path, '-f', '--preset', preset, '-p', out(gpu), ...(motion ? [] : ['--optical-correction', '100'])]
      let r = await run(bin, args(true), { signal: opts.signal })
      if ((r.code !== 0 || !existsSync(tmp)) && !opts.signal?.cancelled) r = await run(bin, args(false), { signal: opts.signal })
      if (opts.signal?.cancelled) return rmSync(tmp, { force: true })
      if (r.code !== 0 || !existsSync(tmp)) {
        rmSync(tmp, { force: true })
        const why = (r.stderr + r.stdout).split('\n').filter((l) => /error|fail/i.test(l)).slice(-3).join(' ').replace(/\x1b\[[0-9;]*m/g, '')
        res.warnings.push(`Gyroflow no pudo estabilizar "${g.a.name}"; se usa la estabilización básica. ${why}`)
        for (const c of g.clips) c.effects.stabilize = true
        continue
      }
      renameSync(tmp, file)
    }
    for (const c of g.clips) res.video[c.id] = { file, offset: 0 }
  }
}

/**
 * Prepara las fuentes que necesitan proceso externo. Devuelve los archivos sustitutos y avisos.
 * Puede activar `effects.stabilize` (deshake) en clips cuyo Gyroflow falló: pásale una copia del proyecto.
 */
export async function prepareSources(p: Project, opts: PrepareOpts = {}): Promise<Prepared> {
  const res: Prepared = { video: {}, audio: {}, warnings: [] }
  await cleanAudio(p, opts, res)
  await stabilize(p, opts, res)
  res.warnings = [...new Set(res.warnings)]
  return res
}
