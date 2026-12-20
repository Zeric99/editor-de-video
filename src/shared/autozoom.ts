// Zoom automático: en vídeos hablados con muchos cortes (quitar silencios), alternar encuadre normal y
// acercado en cada corte hace que los saltos parezcan intencionados. Es un ajuste del proyecto que se puede
// activar y desactivar: no toca los clips, se calcula al dibujar la preview y al exportar.
import type { AutoZoom, Clip, Keyframe, Project, Track } from './types'
import { clipDuration, clipEnd } from './anim'

export const AUTOZOOM_DEFAULT: AutoZoom = { enabled: true, amount: 0.12, every: 0, smooth: false }

/** Pista a la que se aplica: la pista de vídeo más baja (la principal) que tenga clips. */
export function autoZoomTrack(p: Project): Track | undefined {
  const video = p.tracks.filter((t) => t.kind === 'video' && t.clips.length)
  return video[video.length - 1]
}

/** Keyframes de escala extra para cada clip de la pista principal. Pura: no modifica el proyecto. */
export function autoZoomKeys(p: Project, az: AutoZoom): Map<string, Keyframe[]> {
  const res = new Map<string, Keyframe[]>()
  const t = autoZoomTrack(p)
  if (!t || !az.enabled || !(az.amount > 0)) return res
  const amount = Math.min(0.6, az.amount)
  const level = (z: number) => (z ? 1 + amount : 1)
  const clips = t.clips
    .filter((c) => c.kind === 'media' && p.assets.find((a) => a.id === c.assetId)?.kind !== 'audio')
    .sort((a, b) => a.start - b.start)
  let z = 0
  let prevEnd = -Infinity
  for (const c of clips) {
    // un hueco o una transición empiezan una tanda nueva (no es un corte seco)
    if (c.start > prevEnd + 0.05 || c.transitionIn) z = 0
    else z ^= 1
    const D = clipDuration(c)
    const keys: Keyframe[] = [{ t: 0, v: level(z), ease: 'hold' }]
    if (az.every > 0 && D > az.every * 1.5) {
      const ramp = az.smooth ? Math.min(0.6, az.every / 3) : 0
      for (let x = az.every; x < D - az.every * 0.5; x += az.every) {
        const prev = level(z)
        z ^= 1
        if (ramp > 0) {
          keys.push({ t: x, v: prev, ease: 'easeInOut' }, { t: x + ramp, v: level(z), ease: 'hold' })
        } else keys.push({ t: x, v: level(z), ease: 'hold' })
      }
    }
    if (keys.some((k) => k.v !== 1)) res.set(c.id, keys)
    prevEnd = clipEnd(c)
  }
  return res
}

const cache = new WeakMap<Project, { az: AutoZoom | undefined; out: Project }>()

/** Proyecto con `clip.autoZoom` rellenado según `p.autoZoom` (o limpio si está desactivado). Memoizado por referencia. */
export function withAutoZoom(p: Project): Project {
  const hit = cache.get(p)
  if (hit && hit.az === p.autoZoom) return hit.out
  const keys = p.autoZoom ? autoZoomKeys(p, p.autoZoom) : new Map<string, Keyframe[]>()
  const stale = p.tracks.some((t) => t.clips.some((c) => c.autoZoom && !keys.has(c.id)))
  let out = p
  if (keys.size || stale) {
    const fix = (c: Clip): Clip => {
      const k = keys.get(c.id)
      if (k) return { ...c, autoZoom: k }
      if (!c.autoZoom) return c
      const { autoZoom: _drop, ...rest } = c
      return rest
    }
    out = { ...p, tracks: p.tracks.map((t) => ({ ...t, clips: t.clips.map(fix) })) }
  }
  cache.set(p, { az: p.autoZoom, out })
  return out
}
