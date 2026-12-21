import { existsSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Clip, Cue, Project, Word } from '../shared/types'
import { clipEnd } from '../shared/anim'
import { buildAudio, fpath } from '../shared/builder'
import { uid } from '../shared/defaults'
import { run, runBuffer, type RunResult } from './ffmpeg'
import { BEAT_SR, detectBeatsPcm } from '../shared/beats'
import { jobsDir, rnnoiseModel, whisperModel } from './paths'

/** Agrupa palabras en frases (cues). */
export function wordsToCues(words: Word[]): Cue[] {
  const cues: Cue[] = []
  let cur: Word[] = []
  const flush = () => {
    if (!cur.length) return
    cues.push({ id: uid('cue'), start: cur[0].start, end: cur[cur.length - 1].end, words: cur })
    cur = []
  }
  for (const w of words) {
    const prev = cur[cur.length - 1]
    if (prev && (w.start - prev.end > 0.8 || cur.length >= 12)) flush()
    cur.push(w)
    if (/[.!?…]$/.test(w.text)) flush()
  }
  flush()
  return cues
}

// Artefactos de Whisper que nunca son voz real
const ALWAYS_FAKE = [/subt[ií]tulos (realizados|por) /i, /amara\.org/i, /^\s*\[.*\]\s*$/, /^\s*\(.*\)\s*$/]
// Frases que Whisper se inventa sobre silencio, música o ruido... pero que un youtuber también dice de verdad.
// Solo se quitan si además "suenan" inventadas (lentas, palabras espaciadas, o sobre silencio).
const TYPICAL_FAKE = [/gracias por ver/i, /suscr[ií]be/i, /thanks? for watching/i, /please subscribe/i, /^\s*m[uú]sica\.?\s*$/i, /^\s*gracias\.?\s*$/i]

/** Limpia tokens: une signos de puntuación sueltos a la palabra anterior. */
function mergeTokens(raw: { start: number; end: number; text: string }[]): Word[] {
  const out: Word[] = []
  for (const r of raw) {
    const t = r.text.trim()
    if (!t) continue
    const isPunct = /^[.,;:!?…»)"]+$/.test(t)
    if (isPunct && out.length) {
      const last = out[out.length - 1]
      last.text += t
      last.end = Math.max(last.end, r.end)
    } else {
      out.push({ text: t, start: r.start, end: r.end })
    }
  }
  return out
}

function dropHallucinations(cues: Cue[], suspicious: (c: Cue) => boolean): Cue[] {
  return cues.filter((c) => {
    const txt = c.words.map((w) => w.text).join(' ')
    if (ALWAYS_FAKE.some((re) => re.test(txt))) return false
    if (TYPICAL_FAKE.some((re) => re.test(txt))) {
      const rate = c.words.length / Math.max(0.1, c.end - c.start)
      return !(rate < 1.8 || suspicious(c))
    }
    return !suspicious(c)
  })
}

/**
 * Transcribe la voz del timeline (o solo los clips indicados) con el filtro whisper de FFmpeg.
 * Devuelve palabras con tiempos en el timeline.
 */
export async function transcribe(p: Project, clipIds: string[] | null, language: string, onProgress: (x: number) => void): Promise<Cue[]> {
  const model = whisperModel()
  if (!existsSync(model)) throw new Error(`No se encuentra el modelo de whisper en ${model}`)
  const clips: Clip[] = []
  for (const t of p.tracks) {
    if (t.muted) continue
    for (const c of t.clips) {
      if (c.kind !== 'media') continue
      if (clipIds && !clipIds.includes(c.id)) continue
      const a = p.assets.find((x) => x.id === c.assetId)
      if (!a?.hasAudio || c.audio.muted) continue
      // por defecto solo voz: clips de pistas de vídeo; si se seleccionan explícitamente, cualquiera
      if (!clipIds && t.kind === 'audio') continue
      clips.push(c)
    }
  }
  if (!clips.length) throw new Error('No hay clips con audio para transcribir (por defecto se usan los vídeos; selecciona un clip de audio para transcribirlo).')
  const t0 = Math.min(...clips.map((c) => c.start))
  const t1 = Math.max(...clips.map((c) => clipEnd(c)))
  // solo la voz elegida, sin música ni volumen: la mezcla va por tandas, así valen también montajes con cientos de cortes
  const only: Project = {
    ...p,
    audio: { ...p.audio, ducking: false },
    tracks: [{
      ...p.tracks[0], kind: 'video', muted: false, hidden: false,
      clips: clips.map((c) => ({ ...c, start: c.start - t0, transitionIn: undefined, audio: { ...c.audio, volume: 1, fadeIn: 0, fadeOut: 0, denoise: false, cleanVoice: 0 } }))
    }]
  }
  const jobId = `voz_${Date.now()}`
  const mix = buildAudio(only, 100, { tmpDir: jobsDir(), fontsDir: '', rnnoiseModel: rnnoiseModel(), jobId })
  const dest = join(jobsDir(), `whisper_${Date.now()}.json`)
  const lang = language || 'auto'
  const af = `aresample=16000,aformat=channel_layouts=mono,silencedetect=n=-35dB:d=0.25,whisper=model=${fpath(model)}:language=${lang}:queue=8:max_len=1:format=json:destination=${fpath(dest)}`
  let r: RunResult
  try {
    for (const s of mix.stages) {
      for (const f of s.files) writeFileSync(f.path, f.content, 'utf8')
      const m = await run('ffmpeg', s.args)
      if (m.code !== 0) throw new Error(m.stderr.slice(-1500))
    }
    r = await run('ffmpeg', ['-hide_banner', '-y', '-nostats', '-progress', 'pipe:1', '-i', mix.file, '-af', af, '-f', 'null', '-'], { duration: t1 - t0, onProgress: (x) => onProgress(x) })
  } finally {
    for (const s of mix.stages) for (const f of [s.file, ...s.files.map((x) => x.path)]) rmSync(f, { force: true })
  }
  if (r.code !== 0) throw new Error(r.stderr.slice(-1500))
  if (!existsSync(dest)) return []
  const raw = readFileSync(dest, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      try {
        const j = JSON.parse(l)
        return { start: Number(j.start) / 1000 + t0, end: Number(j.end) / 1000 + t0, text: String(j.text ?? '') }
      } catch {
        return null
      }
    })
    .filter((x): x is { start: number; end: number; text: string } => !!x)
  try {
    unlinkSync(dest)
  } catch {
    /* noop */
  }
  // Silencios detectados en el mismo pase (tiempos del timeline)
  const silences: { start: number; end: number }[] = []
  let sStart: number | null = null
  for (const line of r.stderr.split('\n')) {
    const a = /silence_start:\s*(-?[\d.]+)/.exec(line)
    const b = /silence_end:\s*(-?[\d.]+)/.exec(line)
    if (a) sStart = Math.max(0, Number(a[1])) + t0
    if (b && sStart !== null) {
      silences.push({ start: sStart, end: Number(b[1]) + t0 })
      sStart = null
    }
  }
  if (sStart !== null) silences.push({ start: sStart, end: t1 })
  // Whisper alarga la última palabra de cada frase sobre el silencio o el ruido que sigue, y a veces
  // "completa" una palabra cortada al final: se recortan los finales a algo verosímil.
  const clamped = raw
    .filter((w) => w.start < t1 - 0.05)
    .map((w) => {
      let end = Math.min(w.end, t1)
      const sil = silences.find((s) => s.start > w.start + 0.05 && s.start < end)
      if (sil) end = sil.start
      end = Math.min(end, w.start + Math.max(0.6, 0.12 * w.text.trim().length))
      return { ...w, end: Math.max(end, w.start + 0.05) }
    })
  // Whisper se inventa frases sobre el silencio ("gracias por ver el vídeo"...): fuera las que caen casi
  // enteras en silencio o empiezan en mitad de uno (la voz real empieza, como pronto, donde acaba el silencio)
  const silentShare = (a: number, b: number) => silences.reduce((n, s) => n + Math.max(0, Math.min(b, s.end) - Math.max(a, s.start)), 0) / Math.max(0.01, b - a)
  if (process.env.EDITOR_DEBUG) console.error('[whisper] silencios', JSON.stringify(silences), '\n[whisper] palabras', JSON.stringify(clamped))
  const startsInSilence = (t: number) => silences.some((s) => t > s.start + 0.05 && t < s.end - 0.25)
  return dropHallucinations(wordsToCues(mergeTokens(clamped)), (c) => silentShare(c.start, c.end) >= 0.7 || startsInSilence(c.start))
}

/** Detecta silencios en [in,out] del archivo. Tiempos en segundos de la fuente. */
export async function detectSilences(file: string, from: number, to: number, thresholdDb: number, minDur: number) {
  const r = await run('ffmpeg', ['-hide_banner', '-nostats', '-ss', String(from), '-t', String(to - from), '-i', file, '-vn', '-af', `silencedetect=n=${thresholdDb}dB:d=${minDur}`, '-f', 'null', '-'])
  if (r.code !== 0) throw new Error(`No se pudo leer el audio: ${r.stderr.trim().split('\n').slice(-2).join(' ')}`)
  const out: { start: number; end: number }[] = []
  let cur: number | null = null
  for (const line of r.stderr.split('\n')) {
    const s = line.match(/silence_start:\s*(-?[\d.]+)/)
    const e = line.match(/silence_end:\s*(-?[\d.]+)/)
    if (s) cur = Math.max(0, Number(s[1]))
    if (e && cur !== null) {
      out.push({ start: from + cur, end: from + Number(e[1]) })
      cur = null
    }
  }
  if (cur !== null) out.push({ start: from + cur, end: to })
  return out
}

/** Cambios de escena (tiempos de la fuente). */
export async function detectScenes(file: string, from: number, to: number, threshold: number) {
  const r = await run('ffmpeg', ['-hide_banner', '-nostats', '-hwaccel', 'auto', '-ss', String(from), '-t', String(to - from), '-i', file, '-vf', `scale=320:-2,select='gt(scene,${threshold})',showinfo`, '-an', '-f', 'null', '-'])
  if (r.code !== 0) throw new Error(`No se pudo leer el vídeo: ${r.stderr.trim().split('\n').slice(-2).join(' ')}`)
  const times: number[] = []
  for (const line of r.stderr.split('\n')) {
    const m = line.match(/pts_time:\s*([\d.]+)/)
    if (m && /Parsed_showinfo/.test(line)) times.push(from + Number(m[1]))
  }
  return times
}

/** Tempo y golpes de un audio (tiempos de la fuente). `to` <= 0: hasta el final. */
export async function detectBeats(file: string, from = 0, to = 0): Promise<{ bpm: number; beats: number[] }> {
  const args = ['-hide_banner', '-v', 'error', '-ss', String(from), ...(to > from ? ['-t', String(to - from)] : []), '-i', file, '-vn', '-ac', '1', '-ar', String(BEAT_SR), '-f', 'f32le', '-']
  const buf = await runBuffer('ffmpeg', args)
  const n = Math.floor(buf.byteLength / 4)
  const pcm = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + n * 4)) // copia alineada
  const r = detectBeatsPcm(pcm)
  return { bpm: r.bpm, beats: r.beats.map((b) => Math.round((b + from) * 1000) / 1000) }
}
