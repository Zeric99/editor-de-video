// Operaciones de edición puras sobre un borrador (immer) del proyecto.
import type { Asset, Clip, Project, Track, TrackKind, TransitionType } from './types'
import { clipDuration, clipEnd } from './anim'
import { newMediaClip, newTextClip, newTrack, uid } from './defaults'

export const EPS = 1e-3

export function findClip(p: Project, id: string): { track: Track; clip: Clip; index: number } | null {
  for (const track of p.tracks) {
    const index = track.clips.findIndex((c) => c.id === id)
    if (index >= 0) return { track, clip: track.clips[index], index }
  }
  return null
}

export const sortClips = (t: Track) => t.clips.sort((a, b) => a.start - b.start)

export function snapFrame(t: number, fps: number) {
  return Math.round(t * fps) / fps
}

/** ¿Cabe un clip [start, start+dur) en la pista sin solapar (ignorando `ignore`)? */
export function fits(t: Track, start: number, dur: number, ignore: string[] = []): boolean {
  return t.clips.every((c) => ignore.includes(c.id) || clipEnd(c) <= start + EPS || c.start >= start + dur - EPS)
}

/** Primera posición libre >= start en la pista. */
export function freeSpot(t: Track, start: number, dur: number, ignore: string[] = []): number {
  let s = Math.max(0, start)
  const others = t.clips.filter((c) => !ignore.includes(c.id)).sort((a, b) => a.start - b.start)
  for (let guard = 0; guard < 500; guard++) {
    const hit = others.find((c) => clipEnd(c) > s + EPS && c.start < s + dur - EPS)
    if (!hit) return s
    s = clipEnd(hit)
  }
  return s
}

export function trackFor(p: Project, kind: TrackKind, start: number, dur: number): Track {
  const cands = p.tracks.filter((t) => t.kind === kind && !t.locked)
  // pistas de vídeo: preferimos la de más abajo (capa base)
  const ordered = kind === 'video' ? [...cands].reverse() : cands
  const ok = ordered.find((t) => fits(t, start, dur))
  if (ok) return ok
  const nt = newTrack(kind, p.tracks.filter((t) => t.kind === kind).length + 1)
  const idx = kind === 'audio' ? p.tracks.length : kind === 'video' ? p.tracks.findIndex((t) => t.kind === 'video') : 0
  p.tracks.splice(Math.max(0, idx), 0, nt)
  return nt
}

export function addAssetClip(p: Project, a: Asset, start: number, trackId?: string): Clip {
  const kind: TrackKind = a.kind === 'audio' ? 'audio' : 'video'
  let track = trackId ? p.tracks.find((t) => t.id === trackId) : undefined
  if (track && ((track.kind === 'audio') !== (kind === 'audio') || track.kind === 'text')) track = undefined
  const c = newMediaClip(a, start, kind)
  c.audio.muted = !a.hasAudio
  const dur = clipDuration(c)
  if (!track) track = trackFor(p, kind, start, dur)
  c.start = freeSpot(track, start, dur)
  track.clips.push(c)
  sortClips(track)
  return c
}

export function addText(p: Project, start: number, content?: string): Clip {
  const c = newTextClip(start, content)
  let track = p.tracks.find((t) => t.kind === 'text' && !t.locked && fits(t, start, clipDuration(c)))
  if (!track) {
    track = newTrack('text', p.tracks.filter((t) => t.kind === 'text').length + 1)
    p.tracks.unshift(track)
  }
  track.clips.push(c)
  sortClips(track)
  return c
}

/** Aplica `fn` al tiempo de todos los keyframes de un clip (transformación, encuadres por salida y cámara 360). */
export function mapKeys(c: Clip, fn: (t: number) => number) {
  const each = (o: object | undefined) => {
    for (const pr of Object.values(o ?? {})) {
      if (pr && Array.isArray(pr.keys)) for (const kf of pr.keys) kf.t = fn(kf.t)
    }
  }
  each(c.transform)
  for (const fr of Object.values(c.framing)) each(fr)
  each(c.view360)
}

/** El clip empieza `d` segundos más tarde (o antes, si es negativo): los keyframes siguen sobre la misma imagen. */
function shiftHead(c: Clip, d: number) {
  mapKeys(c, (t) => t - d)
  if (c.anim.loop.type === 'punchIn' && c.anim.loop.at !== undefined) c.anim.loop.at -= d
}

/** Fija el instante del punch-in (por defecto, la mitad del clip) antes de cambiar la duración. */
function pinLoop(c: Clip) {
  if (c.anim.loop.type === 'punchIn') c.anim.loop = { ...c.anim.loop, at: c.anim.loop.at ?? clipDuration(c) / 2 }
}

/** Mueve el borde izquierdo de un clip al instante `start` del timeline sin mover la imagen. */
export function trimStart(c: Clip, start: number, still = c.kind === 'text') {
  const d = start - c.start
  pinLoop(c)
  if (still) c.out -= d * c.speed // texto o foto: solo cambia lo que dura
  else c.in = Math.max(0, c.in + d * c.speed)
  c.start = start
  shiftHead(c, d)
}

/** Divide un clip en el instante t del timeline. Devuelve el id de la segunda mitad. */
export function splitClip(p: Project, id: string, t: number): string | null {
  const f = findClip(p, id)
  if (!f) return null
  const c = f.clip
  if (t <= c.start + EPS || t >= clipEnd(c) - EPS) return null
  pinLoop(c)
  const src = c.in + (t - c.start) * c.speed
  const b: Clip = structuredClone(c)
  b.id = uid('clp')
  b.start = t
  b.in = src
  b.transitionIn = undefined
  // animación y fundido de entrada solo en la primera mitad; los de salida, solo en la segunda
  b.anim.in = { ...b.anim.in, type: 'none' }
  b.audio.fadeIn = 0
  shiftHead(b, t - c.start)
  c.out = src
  c.anim.out = { ...c.anim.out, type: 'none' }
  c.audio.fadeOut = 0
  f.track.clips.splice(f.index + 1, 0, b)
  return b.id
}

/** Ajusta las transiciones de una pista a lo que de verdad se solapan los clips (y quita las que ya no tocan). */
export function fixTransitions(t: Track) {
  sortClips(t)
  t.clips.forEach((c, i) => {
    if (!c.transitionIn) return
    const prev = t.clips[i - 1]
    const over = prev ? clipEnd(prev) - c.start : 0
    if (over < 0.05) c.transitionIn = undefined
    else if (Math.abs(over - c.transitionIn.duration) > EPS) c.transitionIn = { ...c.transitionIn, duration: Math.min(over, clipDuration(c)) }
  })
}

export function deleteClips(p: Project, ids: string[], ripple: boolean) {
  for (const t of p.tracks) {
    if (!t.clips.some((c) => ids.includes(c.id))) continue
    sortClips(t)
    for (let i = t.clips.length - 1; i >= 0; i--) {
      const r = t.clips[i]
      if (!ids.includes(r.id)) continue
      const prev = t.clips[i - 1]
      const next = t.clips[i + 1]
      // lo que se solapaba con los vecinos por las transiciones no es hueco: al cerrar, los vecinos quedan pegados
      const over = (prev ? Math.max(0, clipEnd(prev) - r.start) : 0) + (next ? Math.max(0, clipEnd(r) - next.start) : 0)
      t.clips.splice(i, 1)
      if (next?.transitionIn) next.transitionIn = undefined
      if (ripple) for (const c of t.clips.slice(i)) c.start = Math.max(0, c.start - (clipDuration(r) - over))
    }
    fixTransitions(t)
  }
}

/** Cambia la velocidad: los keyframes se estiran con el clip y los siguientes se recolocan para no solaparse. */
export function setSpeed(p: Project, clipId: string, speed: number) {
  const f = findClip(p, clipId)
  if (!f || f.clip.kind === 'text' || !(speed > 0)) return
  const { clip: c, track: t } = f
  sortClips(t)
  const oldEnd = clipEnd(c)
  const ratio = c.speed / speed
  pinLoop(c)
  c.speed = speed
  mapKeys(c, (x) => x * ratio)
  if (c.anim.loop.type === 'punchIn' && c.anim.loop.at !== undefined) c.anim.loop.at *= ratio
  const next = t.clips[t.clips.findIndex((x) => x.id === c.id) + 1]
  if (!next) return
  const end = clipEnd(c)
  const d = next.start <= oldEnd + EPS ? end - oldEnd : Math.max(0, end - next.start)
  if (d) shiftFrom(t, next.start, d, c.id)
  fixTransitions(t)
}

/** Mueve los clips de una pista a partir de `from` (ripple). */
export function shiftFrom(t: Track, from: number, delta: number, except?: string) {
  for (const c of t.clips) if (c.id !== except && c.start >= from - EPS) c.start = Math.max(0, c.start + delta)
}

export function setTransition(p: Project, clipId: string, type: TransitionType | null, duration = 0.5): string | null {
  const f = findClip(p, clipId)
  if (!f) return 'Clip no encontrado'
  const t = f.track
  sortClips(t)
  const i = t.clips.findIndex((c) => c.id === clipId)
  const c = t.clips[i]
  const prev = t.clips[i - 1]
  if (type === null) {
    if (c.transitionIn) {
      const d = c.transitionIn.duration
      c.transitionIn = undefined
      shiftFrom(t, c.start, d)
    }
    return null
  }
  if (t.kind !== 'video') return 'Las transiciones son para clips de vídeo o imagen'
  if (!prev) return 'Necesita un clip justo antes en la misma pista'
  const old = c.transitionIn?.duration ?? 0
  const baseStart = c.start + old // posición sin transición
  if (Math.abs(baseStart - clipEnd(prev)) > 0.05) return 'Los dos clips tienen que estar pegados (sin hueco) para añadir una transición'
  const d = Math.min(duration, clipDuration(prev) * 0.9, clipDuration(c) * 0.9)
  shiftFrom(t, c.start, old - d)
  c.transitionIn = { type, duration: d }
  return null
}

/** Quita silencios de un clip: lo parte en trozos con voz y los junta (ripple). */
export function applySilenceCut(p: Project, clipId: string, silences: { start: number; end: number }[], pad: number): number {
  const f = findClip(p, clipId)
  if (!f) return 0
  const c = f.clip
  const keeps: { a: number; b: number }[] = []
  let cur = c.in
  for (const s of silences) {
    const a = Math.max(c.in, s.start + pad)
    const b = Math.min(c.out, s.end - pad)
    if (b - a < 0.15) continue
    if (a > cur) keeps.push({ a: cur, b: a })
    cur = b
  }
  if (cur < c.out) keeps.push({ a: cur, b: c.out })
  if (keeps.length <= 1 && keeps[0] && keeps[0].a === c.in && keeps[0].b === c.out) return 0
  const origDur = clipDuration(c)
  const t = f.track
  // si el clip siguiente entra con transición empieza antes de que acabe este
  sortClips(t)
  const at = t.clips.findIndex((x) => x.id === c.id)
  const later = t.clips.slice(at + 1)
  pinLoop(c)
  const parts: Clip[] = []
  let pos = c.start
  keeps.forEach((k, i) => {
    const nc: Clip = structuredClone(c)
    nc.id = i === 0 ? c.id : uid('clp')
    nc.in = k.a
    nc.out = k.b
    nc.start = pos
    // cada trozo sigue enseñando lo mismo que antes; entradas, salidas y fundidos solo en los extremos
    shiftHead(nc, (k.a - c.in) / c.speed)
    if (i > 0) {
      nc.transitionIn = undefined
      nc.anim.in = { ...nc.anim.in, type: 'none' }
      nc.audio.fadeIn = 0
    }
    if (i < keeps.length - 1) {
      nc.anim.out = { ...nc.anim.out, type: 'none' }
      nc.audio.fadeOut = 0
    }
    pos += (k.b - k.a) / c.speed
    parts.push(nc)
  })
  const newDur = pos - c.start
  t.clips.splice(at, 1, ...parts)
  for (const x of later) x.start = Math.max(0, x.start + newDur - origDur)
  fixTransitions(t)
  return origDur - newDur
}

export function splitAtTimes(p: Project, clipId: string, timelineTimes: number[]) {
  let id = clipId
  for (const tt of [...timelineTimes].sort((a, b) => a - b)) {
    const nid = splitClip(p, id, tt)
    if (nid) id = nid
  }
}

export function projectEnd(p: Project): number {
  let d = 0
  for (const t of p.tracks) for (const c of t.clips) d = Math.max(d, clipEnd(c))
  return d
}
