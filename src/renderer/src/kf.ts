import type { Clip, Ease, Prop, Transform } from '@shared/types'
import { evalProp } from '@shared/anim'

export const KF_EPS = 1 / 120

/** Transform editable (draft) según la salida activa: si el clip tiene encuadre propio para esa salida se usa ese. */
export function editableTransform(c: Clip, outputId: string): Transform {
  return c.framing[outputId] ?? c.transform
}

export function keyAt(p: Prop, t: number) {
  return p.keys?.findIndex((k) => Math.abs(k.t - t) < KF_EPS) ?? -1
}

/** Cambia el valor: si la propiedad está animada, crea/actualiza el keyframe en t; si no, el valor fijo. */
export function setPropAt(p: Prop, t: number, v: number) {
  if (p.keys && p.keys.length) {
    const i = keyAt(p, t)
    if (i >= 0) p.keys[i].v = v
    else {
      p.keys.push({ t, v, ease: 'easeInOut' })
      p.keys.sort((a, b) => a.t - b.t)
    }
  } else p.value = v
}

export function toggleKey(p: Prop, t: number) {
  const cur = evalProp(p, t)
  if (!p.keys || !p.keys.length) {
    p.keys = [{ t, v: cur, ease: 'easeInOut' }]
    return
  }
  const i = keyAt(p, t)
  if (i >= 0) {
    p.keys.splice(i, 1)
    if (!p.keys.length) {
      p.value = cur
      p.keys = undefined
    }
  } else {
    p.keys.push({ t, v: cur, ease: 'easeInOut' })
    p.keys.sort((a, b) => a.t - b.t)
  }
}

export function setEaseAt(p: Prop, t: number, ease: Ease) {
  const i = keyAt(p, t)
  if (i >= 0 && p.keys) p.keys[i].ease = ease
}

export function clearKeys(p: Prop, t: number) {
  p.value = evalProp(p, t)
  p.keys = undefined
}
