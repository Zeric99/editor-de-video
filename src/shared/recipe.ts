// Receta: formato JSON corto y declarativo para describir un vídeo (pensado para que lo escriba una IA o una persona).
// compileRecipe() lo convierte en un Project completo (.vproj) que se abre en el editor o se exporta con la CLI.
// Todo es puro: la CLI se encarga de leer archivos, sondear medios, detectar silencios y transcribir.
import type {
  AnimInType, Asset, Clip, Crop, Effects, Ease, Keyframe, LoopAnimType, Output, Project, Prop, SubtitleStyle, TextAnim, TextStyle, Track,
  Transform, TransitionType, View360
} from './types'
import {
  ANIM_IN, ANIM_LOOP, EXPORT_PRESETS, FONTS, OUTPUT_PRESETS, SUBTITLE_PRESETS, TEXT_ANIMS, TEXT_PRESETS, TRANSITIONS, defaultTextStyle,
  newMediaClip, newProject, newTextClip, newTrack
} from './defaults'
import { clipDuration, clipEnd } from './anim'
import { sortClips } from './ops'
import { AUTOZOOM_DEFAULT } from './autozoom'
import { beatGrid, snapEnd } from './beats'

// ---------------------------------------------------------------- tipos de la receta

export type Time = number | string // segundos, o "m:ss.s" / "h:mm:ss.s"
export type Animatable = number | [number, number][] | { t: Time; v: number; ease?: Ease }[]

export interface RecipeTransform {
  x?: Animatable // -0.5..0.5 (fracción del ancho; 0 = centro)
  y?: Animatable // -0.5..0.5 (fracción del alto; negativo = arriba)
  scale?: Animatable
  rotation?: Animatable // grados
  opacity?: Animatable // 0..1
}

export interface RecipeClip extends RecipeTransform {
  src: string
  in?: Time
  out?: Time
  dur?: Time // alternativa a out (imágenes: duración; por defecto 5 s)
  /** Tramos a conservar de la fuente (segundos de la fuente). Sustituye a in/out: crea un trozo por tramo. */
  keep?: [Time, Time][]
  /** Quitar silencios de este clip (lo resuelve la CLI antes de compilar). */
  cutSilences?: boolean | SilenceOpts
  speed?: number
  fit?: 'cover' | 'contain'
  volume?: number
  mute?: boolean
  denoise?: boolean
  /** Voz limpia con DeepFilterNet (viento, mar, motor). true = 1 (máximo); 0.1..1 = intensidad. */
  cleanVoice?: boolean | number
  /** false = este clip no se ajusta al ritmo con cutToBeat. */
  beat?: boolean
  fadeIn?: number // audio
  fadeOut?: number
  transition?: TransitionType | { type: TransitionType; duration?: number } // transición de entrada desde el clip anterior
  animIn?: AnimInType | { type: AnimInType; duration?: number }
  animOut?: AnimInType | { type: AnimInType; duration?: number }
  loop?: LoopAnimType | { type: LoopAnimType; intensity?: number; at?: Time }
  effects?: Partial<Effects>
  crop?: Partial<Crop>
  framing?: Record<string, RecipeTransform> // encuadre propio por salida, p. ej. { "horizontal": { "scale": 1 } }
  view360?: { mode?: View360['mode']; yaw?: Animatable; pitch?: Animatable; roll?: Animatable; fov?: Animatable }
  label?: string
}

export type Anchor = Time | { clip: number; t?: Time; offset?: Time }

export interface RecipeOverlay extends Omit<RecipeClip, 'keep' | 'cutSilences' | 'transition'> {
  at: Anchor
}

export interface RecipeText extends RecipeTransform {
  text: string
  at: Anchor
  dur?: Time
  preset?: string // titulo | gancho | subtitulo | rotulo | cta | maquina | impacto
  style?: Partial<TextStyle>
  font?: string
  size?: number
  color?: string
  anim?: TextAnim
  animIn?: AnimInType | { type: AnimInType; duration?: number }
  animOut?: AnimInType | { type: AnimInType; duration?: number }
  framing?: Record<string, RecipeTransform>
}

export interface RecipeAudio {
  src: string
  at?: Anchor
  in?: Time
  out?: Time
  dur?: Time
  volume?: number
  fadeIn?: number
  fadeOut?: number
  /** Repetir hasta cubrir el vídeo (música corta). */
  loop?: boolean
}

export interface SilenceOpts {
  thresholdDb?: number // -35
  minSilence?: number // 0.5 s
  padding?: number // 0.12 s de margen que se conserva alrededor de la voz
}

export interface RecipeSubtitles {
  auto?: boolean // transcribir con Whisper (lo hace la CLI)
  lang?: string
  srt?: string // o importar un .srt
  style?: string | (Partial<SubtitleStyle> & { preset?: string })
  enabled?: boolean
}

export interface RecipeExport {
  preset?: string // social | youtube_hq | max_h264 | max_hevc | master | av1 | webm | gif
  dir?: string
  name?: string
  srt?: boolean
  burnSubtitles?: boolean
  presets?: Record<string, string> // preset por salida
}

export interface CutToBeat {
  every?: number // cortar cada N golpes (1 = en cada golpe; 2, 4 = cada compás...)
  offset?: number // empezar a contar en el golpe N
  music?: number // índice en "audio" de la música que marca el ritmo (0 por defecto)
}

export interface Recipe {
  name?: string
  fps?: number
  outputs?: (string | Output)[]
  clips: RecipeClip[]
  overlays?: RecipeOverlay[]
  texts?: RecipeText[]
  audio?: RecipeAudio[]
  subtitles?: RecipeSubtitles
  normalize?: boolean
  ducking?: boolean | number
  cutSilences?: boolean | SilenceOpts // para todos los clips principales
  /** Zoom automático en los cortes (se puede quitar luego en el editor). */
  autoZoom?: boolean | { amount?: number; every?: number; smooth?: boolean }
  /** Ajustar la duración de los clips principales para que cada corte caiga en un golpe de la música. */
  cutToBeat?: boolean | CutToBeat
  export?: RecipeExport
}

export class RecipeError extends Error {
  constructor(public errors: string[]) {
    super('Receta no válida:\n- ' + errors.join('\n- '))
  }
}

// ---------------------------------------------------------------- utilidades

/** Convierte 12.5, "12.5", "1:02.5" o "0:01:02.5" a segundos. */
export function parseTime(v: Time | undefined, where: string, errs: string[]): number | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v === 'number') return isFinite(v) ? v : (errs.push(`${where}: número no válido`), undefined)
  const s = String(v).trim()
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s)
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(s)
  if (!m) {
    errs.push(`${where}: tiempo "${s}" no válido (usa segundos o "m:ss.s")`)
    return undefined
  }
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3])
}

const ids = <T extends { id: string }>(list: T[]) => list.map((x) => x.id)

function oneOf<T extends string>(v: unknown, valid: readonly string[], where: string, errs: string[]): T | undefined {
  if (v === undefined) return undefined
  if (typeof v === 'string' && valid.includes(v)) return v as T
  errs.push(`${where}: "${String(v)}" no válido. Opciones: ${valid.join(', ')}`)
  return undefined
}

function toProp(v: Animatable | undefined, where: string, errs: string[], base?: Prop): Prop | undefined {
  if (v === undefined) return base
  if (typeof v === 'number') return { value: v }
  if (!Array.isArray(v) || !v.length) {
    errs.push(`${where}: usa un número o una lista de keyframes [[t, valor], ...] / [{ "t", "v", "ease" }]`)
    return base
  }
  const keys: Keyframe[] = []
  v.forEach((k, i) => {
    if (Array.isArray(k)) {
      const t = parseTime(k[0] as Time, `${where}[${i}]`, errs)
      if (!isFinite(Number(k[1])) || k[1] === null) errs.push(`${where}[${i}]: falta el valor del keyframe ([t, valor])`)
      else if (t !== undefined) keys.push({ t, v: Number(k[1]), ease: 'easeInOut' })
    } else if (k && typeof k === 'object') {
      const t = parseTime(k.t, `${where}[${i}].t`, errs)
      const ease = oneOf<Ease>(k.ease ?? 'easeInOut', ['linear', 'easeIn', 'easeOut', 'easeInOut', 'hold'], `${where}[${i}].ease`, errs) ?? 'easeInOut'
      if (!isFinite(Number(k.v)) || k.v === null) errs.push(`${where}[${i}].v: falta el valor del keyframe`)
      else if (t !== undefined) keys.push({ t, v: Number(k.v), ease })
    }
  })
  keys.sort((a, b) => a.t - b.t)
  return { value: keys[0]?.v ?? 0, keys }
}

function applyTransform(tr: Transform, r: RecipeTransform, where: string, errs: string[]): Transform {
  return {
    x: toProp(r.x, `${where}.x`, errs, tr.x)!,
    y: toProp(r.y, `${where}.y`, errs, tr.y)!,
    scale: toProp(r.scale, `${where}.scale`, errs, tr.scale)!,
    rotation: toProp(r.rotation, `${where}.rotation`, errs, tr.rotation)!,
    opacity: toProp(r.opacity, `${where}.opacity`, errs, tr.opacity)!
  }
}

const TRANSITION_IDS = TRANSITIONS.map((t) => t.id)
const ANIM_IN_IDS = ANIM_IN.map((a) => a.id)
const LOOP_IDS = ANIM_LOOP.map((a) => a.id)
const TEXT_ANIM_IDS = TEXT_ANIMS.map((a) => a.id)
const FONT_NAMES = FONTS.map((f) => f.name)
const EFFECT_KEYS = ['brightness', 'contrast', 'saturation', 'temperature', 'vignette', 'blur', 'sharpen', 'grayscale', 'flipH', 'flipV', 'lut', 'stabilize', 'gyro', 'blurFill']

function animSpec(v: RecipeClip['animIn'], where: string, errs: string[]) {
  if (v === undefined) return undefined
  const o = typeof v === 'string' ? { type: v } : v
  const type = oneOf<AnimInType>(o.type, ANIM_IN_IDS, where, errs)
  return type ? { type, duration: o.duration ?? 0.5 } : undefined
}

// ---------------------------------------------------------------- compilación

export interface CompileInput {
  /** Medios ya sondeados, por ruta absoluta (la CLI resuelve rutas relativas a la carpeta de la receta). */
  assets: Map<string, Asset>
  resolve: (src: string) => string
  /** Golpes de ritmo (segundos de la fuente) por ruta absoluta, para cutToBeat (los detecta la CLI). */
  beats?: Map<string, number[]>
}

export interface CompileResult {
  project: Project
  warnings: string[]
  /** Tramos de la línea de tiempo de cada clip principal de la receta (después de keep/silencios/transiciones). */
  segments: { recipeClip: number; clipId: string; src: string; start: number; end: number; in: number; out: number }[]
}

/** Construye el proyecto. Lanza RecipeError con todos los problemas encontrados. */
export function compileRecipe(r: Recipe, input: CompileInput): CompileResult {
  const errs: string[] = []
  const warnings: string[] = []
  if (!r || typeof r !== 'object') throw new RecipeError(['la receta debe ser un objeto JSON'])
  if (!Array.isArray(r.clips) || !r.clips.length) errs.push('clips: hace falta al menos un clip (lista de { "src": ... })')

  const p = newProject(r.name ?? 'Receta')
  p.fps = r.fps ?? 30

  // salidas
  if (r.outputs?.length) {
    p.outputs = []
    r.outputs.forEach((o, i) => {
      if (typeof o === 'string') {
        const pr = OUTPUT_PRESETS.find((x) => x.id === o)
        if (pr) p.outputs.push({ ...pr })
        else errs.push(`outputs[${i}]: "${o}" no existe. Opciones: ${ids(OUTPUT_PRESETS).join(', ')} (o un objeto { id, name, width, height, kind })`)
      } else if (o && o.id && o.width > 0 && o.height > 0) {
        p.outputs.push({ ...o, name: o.name ?? o.id, kind: o.kind ?? 'flat', width: Math.round(o.width / 2) * 2, height: Math.round(o.height / 2) * 2 })
      } else errs.push(`outputs[${i}]: objeto de salida incompleto (id, width, height)`)
    })
    p.activeOutput = p.outputs[0]?.id ?? 'vertical'
  }
  const outIds = p.outputs.map((o) => o.id)

  const assetFor = (src: string, where: string): Asset | undefined => {
    if (typeof src !== 'string' || !src) {
      errs.push(`${where}.src: falta la ruta del archivo`)
      return undefined
    }
    const a = input.assets.get(input.resolve(src))
    if (!a) errs.push(`${where}.src: no se pudo leer "${src}"`)
    else if (!p.assets.some((x) => x.id === a.id)) p.assets.push(a)
    return a
  }

  const configureMedia = (c: Clip, rc: Omit<RecipeClip, 'src'>, a: Asset, where: string) => {
    if (rc.speed !== undefined) {
      if (!(rc.speed > 0.05 && rc.speed <= 16)) errs.push(`${where}.speed: entre 0.05 y 16`)
      else c.speed = rc.speed
    }
    if (rc.fit) c.fit = oneOf(rc.fit, ['cover', 'contain'], `${where}.fit`, errs) ?? c.fit
    c.transform = applyTransform(c.transform, rc, where, errs)
    if (rc.framing) {
      for (const [oid, fr] of Object.entries(rc.framing)) {
        if (!outIds.includes(oid)) errs.push(`${where}.framing.${oid}: esa salida no está en outputs (${outIds.join(', ')})`)
        else c.framing[oid] = applyTransform(structuredClone(c.transform), fr, `${where}.framing.${oid}`, errs)
      }
    }
    if (rc.effects) {
      for (const k of Object.keys(rc.effects)) if (!EFFECT_KEYS.includes(k)) errs.push(`${where}.effects.${k}: desconocido. Opciones: ${EFFECT_KEYS.join(', ')}`)
      c.effects = { ...c.effects, ...rc.effects }
      if (rc.effects.lut) c.effects.lut = input.resolve(rc.effects.lut)
      const g = rc.effects.gyro as unknown
      if (g !== undefined) {
        if (g === true) c.effects.gyro = 0.5
        else if (g === false || g === 0) delete c.effects.gyro
        else if (typeof g === 'number' && g > 0 && g <= 1) c.effects.gyro = g
        else errs.push(`${where}.effects.gyro: true o un número de 0.05 a 1 (suavidad)`)
        if (c.effects.gyro && (a.is360 || a.raw360)) warnings.push(`${where}.effects.gyro: "${a.name}" es 360; Gyroflow no lo admite (exporta con FlowState desde Insta360 Studio)`)
        if (c.effects.gyro && a.kind !== 'video') errs.push(`${where}.effects.gyro: solo para vídeos`)
      }
    }
    if (rc.crop) c.crop = { ...c.crop, ...rc.crop }
    if (rc.volume !== undefined) c.audio.volume = rc.volume
    if (rc.mute !== undefined) c.audio.muted = rc.mute || !a.hasAudio
    if (rc.denoise) c.audio.denoise = true
    if (rc.cleanVoice !== undefined && rc.cleanVoice !== false) {
      const v = rc.cleanVoice === true ? 1 : rc.cleanVoice
      if (typeof v !== 'number' || !(v > 0 && v <= 1)) errs.push(`${where}.cleanVoice: true o un número de 0.1 a 1`)
      else if (!a.hasAudio) warnings.push(`${where}.cleanVoice: "${a.name}" no tiene audio`)
      else c.audio.cleanVoice = v
    }
    if (rc.fadeIn) c.audio.fadeIn = rc.fadeIn
    if (rc.fadeOut) c.audio.fadeOut = rc.fadeOut
    const ai = animSpec(rc.animIn, `${where}.animIn`, errs)
    if (ai) c.anim.in = ai
    const ao = animSpec(rc.animOut, `${where}.animOut`, errs)
    if (ao) c.anim.out = ao
    if (rc.loop !== undefined) {
      const o = typeof rc.loop === 'string' ? { type: rc.loop } : rc.loop
      const type = oneOf<LoopAnimType>(o.type, LOOP_IDS, `${where}.loop`, errs)
      if (type) c.anim.loop = { type, intensity: 'intensity' in o && o.intensity !== undefined ? o.intensity : 1, at: 'at' in o ? parseTime(o.at, `${where}.loop.at`, errs) : undefined }
    }
    if (rc.view360) {
      if (!c.view360) warnings.push(`${where}.view360: "${a.name}" no parece 360; se ignora`)
      else {
        const v = rc.view360
        if (v.mode) c.view360.mode = oneOf(v.mode, ['flat', 'tinyplanet', 'tunnel'], `${where}.view360.mode`, errs) ?? c.view360.mode
        c.view360.yaw = toProp(v.yaw, `${where}.view360.yaw`, errs, c.view360.yaw)!
        c.view360.pitch = toProp(v.pitch, `${where}.view360.pitch`, errs, c.view360.pitch)!
        c.view360.roll = toProp(v.roll, `${where}.view360.roll`, errs, c.view360.roll)!
        c.view360.fov = toProp(v.fov, `${where}.view360.fov`, errs, c.view360.fov)!
      }
    }
    if (rc.label) c.label = rc.label
  }

  /** in/out/dur de un medio, comprobando límites. */
  const range = (rc: { in?: Time; out?: Time; dur?: Time }, a: Asset, where: string) => {
    const tin = parseTime(rc.in, `${where}.in`, errs) ?? 0
    const dur = parseTime(rc.dur, `${where}.dur`, errs)
    let tout = parseTime(rc.out, `${where}.out`, errs)
    if (tout === undefined) tout = dur !== undefined ? tin + dur : a.kind === 'image' ? 5 : a.duration
    if (a.kind !== 'image') {
      if (tin < 0 || tin >= a.duration) errs.push(`${where}.in=${tin}: fuera del archivo (dura ${a.duration.toFixed(2)} s)`)
      if (tout > a.duration + 0.05) {
        warnings.push(`${where}.out=${tout}: pasa del final (${a.duration.toFixed(2)} s); se recorta`)
        tout = a.duration
      }
    }
    if (tout - tin < 0.04) errs.push(`${where}: duración demasiado corta (in=${tin}, out=${tout})`)
    return { tin, tout }
  }

  // ---- rejilla de ritmo (cutToBeat): golpes de la música en tiempo del vídeo
  let grid: number[] | null = null
  if (r.cutToBeat) {
    const o: CutToBeat = typeof r.cutToBeat === 'object' ? r.cutToBeat : {}
    const mi = o.music ?? 0
    const ra = r.audio?.[mi]
    if (!ra?.src) errs.push(`cutToBeat: hace falta la música en "audio"[${mi}] (cutToBeat.music = índice de la pista)`)
    else {
      const path = input.resolve(ra.src)
      const a = input.assets.get(path)
      const bs = input.beats?.get(path)
      if (a && !bs?.length) errs.push(`cutToBeat: no se encontró ritmo en "${ra.src}" (¿tiene percusión?). Comprueba con: editor beats "${ra.src}"`)
      else if (a && bs) {
        let at = 0
        if (typeof ra.at === 'object') warnings.push('cutToBeat: la música debe empezar en un tiempo fijo ("at": segundos); se usa 0')
        else at = parseTime(ra.at, `audio[${mi}].at`, errs) ?? 0
        const tin = parseTime(ra.in, `audio[${mi}].in`, errs) ?? 0
        const dur = parseTime(ra.dur, `audio[${mi}].dur`, errs)
        const tout = Math.min(a.duration, parseTime(ra.out, `audio[${mi}].out`, errs) ?? (dur !== undefined ? tin + dur : a.duration))
        const L = tout - tin
        const tl: number[] = []
        for (let k = 0; L > 0.5 && k < (ra.loop ? Math.ceil(7200 / L) : 1); k++) {
          for (const b of bs) if (b >= tin && b < tout) tl.push(at + k * L + (b - tin))
        }
        grid = beatGrid(tl, o.every ?? 1, o.offset ?? 0)
        if (grid.length < 2) warnings.push('cutToBeat: la música tiene muy pocos golpes en ese tramo')
      }
    }
  }

  // ---- secuencia principal (Vídeo 1, o Audio si todos son audio)
  const main = p.tracks.find((t) => t.kind === 'video' && t.name === 'Vídeo 1')!
  const segments: CompileResult['segments'] = []
  let cursor = 0
  ;(r.clips ?? []).forEach((rc, i) => {
    const where = `clips[${i}]`
    const a = assetFor(rc.src, where)
    if (!a) return
    if (a.kind === 'audio') {
      errs.push(`${where}: "${rc.src}" es solo audio; ponlo en "audio" (música, voz en off)`)
      return
    }
    const pieces: { tin: number; tout: number }[] = []
    if (rc.keep?.length) {
      rc.keep.forEach((k, j) => {
        const a0 = parseTime(k?.[0], `${where}.keep[${j}][0]`, errs)
        const b0 = parseTime(k?.[1], `${where}.keep[${j}][1]`, errs)
        if (a0 === undefined || b0 === undefined) return
        if (b0 - a0 < 0.04) return errs.push(`${where}.keep[${j}]: el final debe ser mayor que el inicio`)
        pieces.push({ tin: Math.max(0, a0), tout: Math.min(a.kind === 'image' ? b0 : a.duration, b0) })
      })
    } else pieces.push(range(rc, a, where))
    pieces.forEach((pc, j) => {
      const c = newMediaClip(a, cursor, 'video')
      c.in = pc.tin
      c.out = pc.tout
      configureMedia(c, rc, a, where)
      const d = clipDuration(c)
      if (j === 0 && rc.transition) {
        const o = typeof rc.transition === 'string' ? { type: rc.transition } : rc.transition
        const type = oneOf<TransitionType>(o.type, TRANSITION_IDS, `${where}.transition`, errs)
        if (type && main.clips.length) {
          const prev = main.clips[main.clips.length - 1]
          const td = Math.min(o.duration ?? 0.5, clipDuration(prev) * 0.9, d * 0.9)
          c.transitionIn = { type, duration: td }
          c.start = cursor - td
        } else if (type) warnings.push(`${where}.transition: no hay clip anterior; se ignora`)
      }
      if (j > 0) {
        // los trozos de keep no repiten animaciones de entrada/salida
        c.anim.in = { ...c.anim.in, type: 'none' }
        c.audio.fadeIn = 0
      }
      if (j < pieces.length - 1) {
        c.anim.out = { ...c.anim.out, type: 'none' }
        c.audio.fadeOut = 0
      }
      c.start = Math.max(0, c.start)
      if (grid && rc.beat !== false && !rc.keep?.length) {
        const end = snapEnd(c.start, c.start + d, grid, a.kind === 'image', Math.max(0.3, (c.transitionIn?.duration ?? 0) + 0.2))
        if (end !== null) c.out = c.in + (end - c.start) * c.speed
        else warnings.push(`${where}: no se ajusta al ritmo (demasiado corto para llegar a un golpe, o la música ya ha terminado)`)
      }
      main.clips.push(c)
      cursor = c.start + clipDuration(c)
      segments.push({ recipeClip: i, clipId: c.id, src: rc.src, start: c.start, end: cursor, in: c.in, out: c.out })
    })
  })
  const videoEnd = cursor

  const anchor = (v: Anchor | undefined, where: string): number => {
    if (v === undefined) return 0
    if (typeof v === 'number' || typeof v === 'string') return parseTime(v, where, errs) ?? 0
    const segs = segments.filter((s) => s.recipeClip === v.clip)
    if (!segs.length) {
      errs.push(`${where}.clip=${v.clip}: no hay clip principal con ese índice (0..${(r.clips?.length ?? 1) - 1})`)
      return 0
    }
    const off = parseTime(v.offset, `${where}.offset`, errs) ?? 0
    if (v.t === undefined) return segs[0].start + off
    // tiempo de la fuente -> tiempo del timeline (atraviesa keep / silencios)
    const ts = parseTime(v.t, `${where}.t`, errs) ?? 0
    const c = main.clips.find((x) => x.id === segs[0].clipId)!
    const seg = segs.find((s) => ts >= s.in - 1e-6 && ts <= s.out + 1e-6)
    if (!seg) {
      warnings.push(`${where}.t=${ts}: ese momento de la fuente se recortó; se usa el tramo más cercano`)
      const near = segs.reduce((b, s) => (Math.abs(s.in - ts) < Math.abs(b.in - ts) ? s : b))
      return near.start + off
    }
    return seg.start + (ts - seg.in) / c.speed + off
  }

  // ---- superposiciones (pistas de vídeo por encima de la principal)
  ;(r.overlays ?? []).forEach((ro, i) => {
    const where = `overlays[${i}]`
    const a = assetFor(ro.src, where)
    if (!a) return
    if (a.kind === 'audio') return errs.push(`${where}: es audio; ponlo en "audio"`)
    const start = anchor(ro.at, `${where}.at`)
    const c = newMediaClip(a, start, 'video')
    const rg = range(ro, a, where)
    c.in = rg.tin
    c.out = rg.tout
    c.fit = 'contain'
    c.audio.muted = ro.mute ?? true // por defecto las superposiciones no suenan
    configureMedia(c, ro, a, where)
    placeAbove(p, main, c)
  })

  // ---- textos
  ;(r.texts ?? []).forEach((rt, i) => {
    const where = `texts[${i}]`
    if (typeof rt.text !== 'string' || !rt.text.trim()) return errs.push(`${where}.text: falta el texto`)
    if (/\p{Extended_Pictographic}/u.test(rt.text)) warnings.push(`${where}.text: las fuentes no tienen emojis; se verán como cuadros. Quítalos o usa texto.`)
    const start = anchor(rt.at, `${where}.at`)
    const c = newTextClip(start, rt.text)
    const pr = rt.preset ? TEXT_PRESETS.find((x) => x.id === rt.preset) : undefined
    if (rt.preset && !pr) errs.push(`${where}.preset: "${rt.preset}" no existe. Opciones: ${TEXT_PRESETS.map((x) => x.id).join(', ')}`)
    c.text!.style = { ...defaultTextStyle(), ...(pr?.style ?? {}), ...(rt.style ?? {}) }
    if (rt.font) c.text!.style.font = rt.font
    if (rt.size) c.text!.style.size = rt.size
    if (rt.color) c.text!.style.color = rt.color
    if (!FONT_NAMES.includes(c.text!.style.font)) errs.push(`${where}.font: "${c.text!.style.font}" no instalada. Opciones: ${FONT_NAMES.join(', ')}`)
    if (pr) {
      c.text!.anim = pr.anim
      c.transform.y = { value: pr.y }
    }
    if (rt.anim) c.text!.anim = oneOf<TextAnim>(rt.anim, TEXT_ANIM_IDS, `${where}.anim`, errs) ?? c.text!.anim
    c.out = parseTime(rt.dur, `${where}.dur`, errs) ?? 3
    c.transform = applyTransform(c.transform, rt, where, errs)
    // los textos no se mueven con keyframes ni con animIn/animOut: se animan con "anim"
    if (['x', 'y', 'scale', 'rotation', 'opacity'].some((k) => Array.isArray(rt[k as keyof RecipeTransform]))) warnings.push(`${where}: los textos no admiten keyframes; se usa el primer valor (para animarlos: "anim")`)
    if (rt.animIn !== undefined || rt.animOut !== undefined) warnings.push(`${where}: animIn/animOut no hacen nada en los textos; usa "anim" (${TEXT_ANIM_IDS.join(', ')})`)
    if (rt.framing) for (const [oid, fr] of Object.entries(rt.framing)) c.framing[oid] = applyTransform(structuredClone(c.transform), fr, `${where}.framing.${oid}`, errs)
    const ai = animSpec(rt.animIn, `${where}.animIn`, errs)
    if (ai) c.anim.in = ai
    const ao = animSpec(rt.animOut, `${where}.animOut`, errs)
    if (ao) c.anim.out = ao
    placeText(p, c)
  })

  // ---- audio (música, efectos, voz en off)
  ;(r.audio ?? []).forEach((ra, i) => {
    const where = `audio[${i}]`
    const a = assetFor(ra.src, where)
    if (!a) return
    if (a.kind === 'image') return errs.push(`${where}: es una imagen`)
    let start = anchor(ra.at, `${where}.at`)
    const tin = parseTime(ra.in, `${where}.in`, errs) ?? 0
    const dur = parseTime(ra.dur, `${where}.dur`, errs)
    let tout = parseTime(ra.out, `${where}.out`, errs) ?? (dur !== undefined ? tin + dur : a.duration)
    tout = Math.min(tout, a.duration)
    const until = dur !== undefined || ra.out !== undefined ? Infinity : videoEnd // por defecto no pasa del final del vídeo
    if (tin < 0 || tin >= a.duration || tout - tin < 0.05) return errs.push(`${where}: el tramo in=${tin} out=${tout.toFixed(2)} no tiene audio (el archivo dura ${a.duration.toFixed(2)} s)`)
    let first = true
    do {
      const c = newMediaClip(a, start, 'audio')
      c.in = tin
      c.out = Math.min(tout, tin + Math.max(0.05, until - start))
      c.audio.muted = !a.hasAudio
      c.audio.volume = ra.volume ?? 1
      c.audio.fadeIn = first ? ra.fadeIn ?? 0 : 0
      c.label = a.name
      placeAudio(p, c)
      start = clipEnd(c)
      first = false
      const more = ra.loop && start < videoEnd - 0.05
      if (!more) c.audio.fadeOut = ra.fadeOut ?? 0 // el fundido final, solo en la última vuelta
      if (!more) break
    } while (true)
  })

  // ---- subtítulos (estilo; las palabras las pone la CLI)
  if (r.subtitles) {
    const st = r.subtitles.style
    const presetId = typeof st === 'string' ? st : st?.preset
    const base = presetId ? SUBTITLE_PRESETS.find((x) => x.preset === presetId) : SUBTITLE_PRESETS[0]
    if (!base) errs.push(`subtitles.style: "${presetId}" no existe. Opciones: ${SUBTITLE_PRESETS.map((x) => x.preset).join(', ')}`)
    p.subtitles.style = { ...(base ?? SUBTITLE_PRESETS[0]), ...(typeof st === 'object' ? st : {}) }
    if (r.subtitles.lang) p.subtitles.language = r.subtitles.lang
    if (r.subtitles.enabled === false) p.subtitles.enabled = false
  }

  if (r.autoZoom) {
    const o = typeof r.autoZoom === 'object' ? r.autoZoom : {}
    p.autoZoom = { ...AUTOZOOM_DEFAULT, ...o, enabled: true }
    if (!(p.autoZoom.amount > 0 && p.autoZoom.amount <= 0.5)) errs.push('autoZoom.amount: entre 0.05 y 0.5 (0.12 = 12 % más cerca)')
    if (!(p.autoZoom.every >= 0)) errs.push('autoZoom.every: segundos (0 = solo en los cortes)')
  }

  if (r.normalize !== undefined) p.audio.normalize = r.normalize
  if (r.ducking !== undefined) {
    p.audio.ducking = r.ducking !== false
    if (typeof r.ducking === 'number') p.audio.duckAmount = Math.max(0, Math.min(1, r.ducking))
  } else if (r.audio?.length) p.audio.ducking = true // con música, por defecto baja cuando se habla

  if (r.export?.preset && !EXPORT_PRESETS.some((x) => x.id === r.export!.preset))
    errs.push(`export.preset: "${r.export.preset}" no existe. Opciones: ${ids(EXPORT_PRESETS).join(', ')}`)
  for (const [oid, pid] of Object.entries(r.export?.presets ?? {})) {
    if (!outIds.includes(oid)) errs.push(`export.presets.${oid}: esa salida no está en outputs`)
    if (!EXPORT_PRESETS.some((x) => x.id === pid)) errs.push(`export.presets.${oid}: preset "${pid}" no existe`)
  }

  if (errs.length) throw new RecipeError(errs)
  for (const t of p.tracks) sortClips(t)
  return { project: p, warnings, segments }
}

/** Tramos con voz [ini, fin] (tiempos de la fuente) a partir de los silencios detectados. */
export function keepFromSilences(tin: number, tout: number, silences: { start: number; end: number }[], pad: number, minKeep = 0.3): [number, number][] {
  const keeps: [number, number][] = []
  let cur = tin
  for (const s of [...silences].sort((a, b) => a.start - b.start)) {
    const a = Math.max(tin, s.start + pad)
    const b = Math.min(tout, s.end - pad)
    if (b - a < 0.15) continue // silencio demasiado corto tras el margen
    if (a - cur > 0.05) keeps.push([round2(cur), round2(a)])
    cur = b
  }
  if (tout - cur > 0.05) keeps.push([round2(cur), round2(tout)])
  // trozos minúsculos (respiraciones, golpes) no aportan y estropean transiciones
  const kept = keeps.filter((k) => k[1] - k[0] >= minKeep)
  return kept.length ? kept : keeps
}
const round2 = (x: number) => Math.round(x * 100) / 100

// ---------------------------------------------------------------- colocación en pistas

const overlaps = (t: Track, a: number, b: number) => t.clips.some((c) => c.start < b - 1e-3 && clipEnd(c) > a + 1e-3)

function placeAbove(p: Project, main: Track, c: Clip) {
  const a = c.start
  const b = clipEnd(c)
  const mainIdx = p.tracks.indexOf(main)
  // pistas de vídeo por encima de la principal, de abajo arriba
  for (let i = mainIdx - 1; i >= 0; i--) {
    const t = p.tracks[i]
    if (t.kind === 'video' && !overlaps(t, a, b)) {
      t.clips.push(c)
      return
    }
  }
  const n = p.tracks.filter((t) => t.kind === 'video').length + 1
  const nt = newTrack('video', n)
  const firstVideo = p.tracks.findIndex((t) => t.kind === 'video')
  p.tracks.splice(firstVideo, 0, nt)
  nt.clips.push(c)
}

function placeText(p: Project, c: Clip) {
  const t = p.tracks.find((x) => x.kind === 'text' && !overlaps(x, c.start, clipEnd(c)))
  if (t) return void t.clips.push(c)
  const nt = newTrack('text', p.tracks.filter((x) => x.kind === 'text').length + 1)
  p.tracks.unshift(nt)
  nt.clips.push(c)
}

function placeAudio(p: Project, c: Clip) {
  const t = p.tracks.find((x) => x.kind === 'audio' && !overlaps(x, c.start, clipEnd(c)))
  if (t) return void t.clips.push(c)
  const nt = newTrack('audio', p.tracks.filter((x) => x.kind === 'audio').length + 1)
  p.tracks.push(nt)
  nt.clips.push(c)
}

/** Resumen legible y compacto de un proyecto (para que una IA lo entienda sin leer el JSON entero). */
export function describeProject(p: Project): string {
  const L: string[] = []
  const f = (x: number) => x.toFixed(2)
  const end = Math.max(0, ...p.tracks.flatMap((t) => t.clips.map(clipEnd)))
  L.push(`Proyecto "${p.name}" · ${p.fps} fps · duración ${f(end)} s`)
  L.push(`Salidas: ${p.outputs.map((o) => `${o.id} ${o.width}x${o.height}${o.kind === '360' ? ' (360)' : ''}`).join(', ')}`)
  const an = new Map(p.assets.map((a) => [a.id, a]))
  for (const t of p.tracks) {
    if (!t.clips.length) continue
    L.push(`Pista ${t.name} [${t.kind}]${t.hidden ? ' (oculta)' : ''}${t.muted ? ' (muda)' : ''}`)
    for (const c of t.clips) {
      const a = c.assetId ? an.get(c.assetId) : undefined
      const bits = [`  ${f(c.start)}–${f(clipEnd(c))}`]
      if (c.kind === 'text') bits.push(`texto "${c.text!.content}" (${c.text!.style.font} ${c.text!.style.size}, anim ${c.text!.anim})`)
      else bits.push(`${a?.name ?? '?'} fuente ${f(c.in)}–${f(c.out)}${c.speed !== 1 ? ` x${c.speed}` : ''}`)
      if (c.transitionIn) bits.push(`transición ${c.transitionIn.type} ${f(c.transitionIn.duration)}s`)
      if (c.anim.loop.type !== 'none') bits.push(`loop ${c.anim.loop.type}`)
      if (c.anim.in.type !== 'none') bits.push(`entra ${c.anim.in.type}`)
      if (c.anim.out.type !== 'none') bits.push(`sale ${c.anim.out.type}`)
      if (c.view360) bits.push(`360 ${c.view360.mode}`)
      if (c.effects.gyro) bits.push(`estabilizado giroscopio ${c.effects.gyro}`)
      if (c.audio.cleanVoice) bits.push(`voz limpia ${c.audio.cleanVoice}`)
      if (c.kind === 'media' && t.kind !== 'text' && c.audio.volume !== 1 && !c.audio.muted) bits.push(`vol ${c.audio.volume}`)
      if (Object.keys(c.framing).length) bits.push(`encuadre propio: ${Object.keys(c.framing).join(', ')}`)
      bits.push(`[${c.id}]`)
      L.push(bits.join(' · '))
    }
  }
  const words = p.subtitles.cues.reduce((n, c) => n + c.words.length, 0)
  L.push(`Subtítulos: ${p.subtitles.enabled ? 'sí' : 'no'} · estilo ${p.subtitles.style.preset} · ${p.subtitles.cues.length} frases, ${words} palabras`)
  if (p.autoZoom?.enabled) L.push(`Zoom automático: +${Math.round(p.autoZoom.amount * 100)}% en cada corte${p.autoZoom.every ? ` y cada ${p.autoZoom.every} s` : ''}`)
  L.push(`Audio: normalizar ${p.audio.normalize ? 'sí' : 'no'} · ducking ${p.audio.ducking ? p.audio.duckAmount : 'no'}`)
  return L.join('\n')
}
