// Detección de ritmo (tempo y golpes) y ajuste de cortes al ritmo. Puro, sin dependencias.
// Algoritmo clásico: envolvente de ataques por flujo espectral -> tempo por autocorrelación ->
// seguimiento de golpes por programación dinámica (Ellis, 2007, el mismo que usa librosa).
import type { Clip, Project } from './types'
import { clipDuration, clipEnd } from './anim'

export const BEAT_SR = 22050
const N = 1024
const HOP = 256

function fft(re: Float64Array, im: Float64Array) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      ;[re[i], re[j]] = [re[j], re[i]]
      ;[im[i], im[j]] = [im[j], im[i]]
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wr = Math.cos(ang)
    const wi = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let k = 0; k < len / 2; k++) {
        const a = i + k
        const b = a + len / 2
        const tr = re[b] * cr - im[b] * ci
        const ti = re[b] * ci + im[b] * cr
        re[b] = re[a] - tr
        im[b] = im[a] - ti
        re[a] += tr
        im[a] += ti
        const nr = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = nr
      }
    }
  }
}

/** Bandas logarítmicas de 30 Hz a 8 kHz (como un banco mel): el bombo pesa tanto como los platos. */
function bandEdges(sr: number, bands = 40): number[] {
  const lo = Math.log(30)
  const hi = Math.log(Math.min(8000, sr / 2 - 1))
  const edges: number[] = []
  for (let b = 0; b <= bands; b++) edges.push(Math.max(1, Math.round((Math.exp(lo + ((hi - lo) * b) / bands) * N) / sr)))
  return edges
}

/** Envolvente de ataques (una muestra cada HOP), normalizada. */
export function onsetEnvelope(x: Float32Array, sr = BEAT_SR): Float64Array {
  const frames = Math.max(0, Math.floor((x.length - N) / HOP) + 1)
  const win = new Float64Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N))
  const edges = bandEdges(sr)
  const B = edges.length - 1
  const re = new Float64Array(N)
  const im = new Float64Array(N)
  let prev = new Float64Array(B)
  let cur = new Float64Array(B)
  const env = new Float64Array(frames)
  for (let f = 0; f < frames; f++) {
    const o = f * HOP
    for (let i = 0; i < N; i++) {
      re[i] = x[o + i] * win[i]
      im[i] = 0
    }
    fft(re, im)
    let flux = 0
    for (let b = 0; b < B; b++) {
      const k0 = edges[b]
      const k1 = Math.max(k0 + 1, edges[b + 1])
      let pow = 0
      for (let k = k0; k < k1; k++) pow += re[k] * re[k] + im[k] * im[k]
      cur[b] = 10 * Math.log10(1e-10 + pow / (k1 - k0))
      if (f > 0) flux += Math.max(0, cur[b] - prev[b])
    }
    env[f] = flux
    ;[prev, cur] = [cur, prev]
  }
  // quitar la media local (~0.5 s) y normalizar por la desviación típica
  const w = Math.max(1, Math.round((0.25 * sr) / HOP))
  const out = new Float64Array(frames)
  let acc = 0
  for (let i = 0; i < Math.min(frames, w); i++) acc += env[i]
  for (let i = 0; i < frames; i++) {
    const a = i - w - 1
    const b = i + w
    if (b < frames) acc += env[b]
    if (a >= 0) acc -= env[a]
    const cnt = Math.min(frames - 1, b) - Math.max(0, a + 1) + 1
    out[i] = Math.max(0, env[i] - acc / cnt)
  }
  let sd = 0
  for (const v of out) sd += v * v
  sd = Math.sqrt(sd / Math.max(1, frames)) || 1
  for (let i = 0; i < frames; i++) out[i] /= sd
  return out
}

/** Periodo del golpe en fotogramas de envolvente (con decimales). Prefiere tempos cercanos a 120 BPM. */
export function estimatePeriod(env: Float64Array, sr = BEAT_SR): number {
  const fps = sr / HOP
  const minLag = Math.floor((60 / 220) * fps)
  const maxLag = Math.ceil((60 / 55) * fps)
  const lag120 = (60 / 120) * fps
  // autocorrelación de la envolvente suavizada (picos más anchos: periodos fraccionarios no se pierden)
  const sm = new Float64Array(env.length)
  for (let i = 0; i < env.length; i++) sm[i] = 0.25 * (env[i - 1] ?? 0) + 0.5 * env[i] + 0.25 * (env[i + 1] ?? 0)
  const top = 2 * maxLag + 2
  const ac = new Float64Array(top + 1)
  for (let lag = minLag - 1; lag <= top; lag++) {
    let s = 0
    for (let i = lag; i < sm.length; i++) s += sm[i] * sm[i - lag]
    ac[lag] = s / Math.max(1, sm.length - lag)
  }
  let best = minLag
  let bestV = -Infinity
  for (let lag = minLag; lag <= maxLag; lag++) {
    const wgt = Math.exp(-0.5 * Math.pow(Math.log2(lag / lag120) / 0.9, 2))
    // el doble del periodo también debe repetirse: refuerza el tempo real frente a su mitad
    const v = (ac[lag] + 0.5 * ac[2 * lag]) * wgt
    if (v > bestV) {
      bestV = v
      best = lag
    }
  }
  // interpolación parabólica para un periodo fraccionario
  const a = ac[best - 1]
  const b = ac[best]
  const c = ac[best + 1]
  const den = a - 2 * b + c
  const d = den < 0 ? (0.5 * (a - c)) / den : 0
  return best + Math.max(-0.5, Math.min(0.5, d))
}

export interface BeatResult {
  bpm: number
  beats: number[] // segundos desde el inicio del audio analizado
}

/** Tempo y golpes de un audio mono a BEAT_SR. */
export function detectBeatsPcm(x: Float32Array, sr = BEAT_SR): BeatResult {
  const env = onsetEnvelope(x, sr)
  const fps = sr / HOP
  if (env.length < fps * 2) return { bpm: 0, beats: [] }
  const P = estimatePeriod(env, sr)
  const tight = 100
  const score = new Float64Array(env.length)
  const back = new Int32Array(env.length).fill(-1)
  const lo = Math.round(P / 2)
  const hi = Math.round(2 * P)
  for (let t = 0; t < env.length; t++) {
    let bestV = -Infinity
    let bestI = -1
    for (let tau = t - hi; tau <= t - lo; tau++) {
      if (tau < 0) continue
      const v = score[tau] - tight * Math.pow(Math.log((t - tau) / P), 2)
      if (v > bestV) {
        bestV = v
        bestI = tau
      }
    }
    score[t] = env[t] + (bestI >= 0 ? Math.max(0, bestV) : 0)
    back[t] = bestV > 0 ? bestI : -1
  }
  // último golpe: el máximo de puntuación en el último periodo
  let t = env.length - 1
  for (let i = Math.max(0, env.length - Math.ceil(P)); i < env.length; i++) if (score[i] > score[t]) t = i
  const idx: number[] = []
  while (t >= 0) {
    idx.push(t)
    t = back[t]
  }
  idx.reverse()
  // quitar golpes de los extremos donde no suena nada (silencio al principio/final)
  let rms = 0
  for (const v of env) rms += v * v
  rms = Math.sqrt(rms / env.length)
  const strong = (i: number) => {
    let m = 0
    for (let k = Math.max(0, i - 2); k <= Math.min(env.length - 1, i + 2); k++) m = Math.max(m, env[k])
    return m > 0.5 * rms
  }
  while (idx.length && !strong(idx[0])) idx.shift()
  while (idx.length && !strong(idx[idx.length - 1])) idx.pop()
  // centro de la ventana donde aparece el ataque
  const toSec = (f: number) => (f * HOP + N / 2 - HOP / 2) / sr
  return { bpm: Math.round(((60 * fps) / P) * 10) / 10, beats: idx.map((f) => Math.round(toSec(f) * 1000) / 1000) }
}

// ---------------------------------------------------------------- cortes al ritmo

/** Uno de cada `every` golpes, empezando por el golpe `offset`. */
export function beatGrid(beats: number[], every = 1, offset = 0): number[] {
  const e = Math.max(1, Math.round(every))
  return beats.filter((_, i) => i >= offset && (i - offset) % e === 0)
}

/** Golpes de un clip de audio pasados a tiempo de la línea de tiempo. */
export function clipBeats(c: Clip, beats: number[]): number[] {
  return beats.filter((b) => b >= c.in - 1e-6 && b <= c.out + 1e-6).map((b) => c.start + (b - c.in) / c.speed)
}

/**
 * Final ajustado al golpe: el golpe más cercano al final natural si el clip puede alargarse (imágenes),
 * o el último golpe antes del final si no (vídeo: no se inventa metraje). null si no hay ninguno útil.
 */
export function snapEnd(start: number, naturalEnd: number, grid: number[], canExtend: boolean, minLen = 0.3): number | null {
  // si el clip acaba después de que termine la música, no hay golpe al que ajustarlo
  const step = grid.length > 1 ? grid[grid.length - 1] - grid[grid.length - 2] : 0
  if (!grid.length || naturalEnd > grid[grid.length - 1] + step + 0.04) return null
  let best: number | null = null
  for (const g of grid) {
    if (g < start + minLen) continue
    if (!canExtend) {
      if (g <= naturalEnd + 0.04) best = g
      else break
    } else if (best === null || Math.abs(g - naturalEnd) < Math.abs(best - naturalEnd)) best = g
  }
  return best
}

/**
 * Ajusta los clips de una pista de vídeo para que cada corte caiga en un golpe (`grid`, tiempos del timeline).
 * Coloca los clips uno detrás de otro desde el primero (respeta las transiciones). Devuelve cuántos se ajustaron.
 */
export function snapTrackToBeats(p: Project, trackId: string, grid: number[]): number {
  const t = p.tracks.find((x) => x.id === trackId)
  if (!t || !grid.length) return 0
  const clips = t.clips.filter((c) => c.kind === 'media').sort((a, b) => a.start - b.start)
  if (!clips.length) return 0
  let cursor = clips[0].start
  let n = 0
  clips.forEach((c, i) => {
    if (i > 0) c.start = c.transitionIn ? Math.max(0, cursor - c.transitionIn.duration) : cursor
    const a = p.assets.find((x) => x.id === c.assetId)
    const img = a?.kind === 'image'
    // la transición del clip debe caber entera
    const end = snapEnd(c.start, clipEnd(c), grid, img, Math.max(0.3, (c.transitionIn?.duration ?? 0) + 0.2))
    if (end !== null && Math.abs(end - clipEnd(c)) > 1e-3) {
      c.out = c.in + (end - c.start) * c.speed
      n++
    } else if (end !== null) n++
    cursor = c.start + clipDuration(c)
  })
  return n
}
