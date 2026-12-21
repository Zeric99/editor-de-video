// Matemática de animación compartida. La preview evalúa estas curvas en JS y el export
// las convierte en expresiones de FFmpeg: así ambos usan exactamente la misma definición.
import type { Clip, Ease, Keyframe, Prop, Transform, View360 } from './types'

export type Curve =
  | { kind: 'const'; v: number }
  | { kind: 'keys'; keys: Keyframe[] }
  | { kind: 'osc'; amp: number; freq: number; phase: number; from: number; to: number } // amp*sin(2π f (t) + phase) en [from,to]

export interface Channels {
  x: Curve[] // suma
  y: Curve[] // suma
  scale: Curve[] // producto
  rotation: Curve[] // suma
  opacity: Curve[] // producto
}

export const EPS = 1e-4

export function easeFn(e: Ease, p: number): number {
  switch (e) {
    case 'linear':
      return p
    case 'easeIn':
      return p * p * p
    case 'easeOut':
      return 1 - Math.pow(1 - p, 3)
    case 'easeInOut':
      return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2
    case 'hold':
      return 0
  }
}

export function evalKeys(keys: Keyframe[], t: number): number {
  if (keys.length === 0) return 0
  if (t <= keys[0].t) return keys[0].v
  const last = keys[keys.length - 1]
  if (t >= last.t) return last.v
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]
    const b = keys[i + 1]
    if (t >= a.t && t < b.t) {
      const span = b.t - a.t
      const p = span <= 0 ? 1 : (t - a.t) / span
      return a.v + (b.v - a.v) * easeFn(a.ease, p)
    }
  }
  return last.v
}

export function evalProp(p: Prop, t: number): number {
  return p.keys && p.keys.length > 0 ? evalKeys(p.keys, t) : p.value
}

export function propCurve(p: Prop): Curve {
  return p.keys && p.keys.length > 0 ? { kind: 'keys', keys: [...p.keys].sort((a, b) => a.t - b.t) } : { kind: 'const', v: p.value }
}

export function evalCurve(c: Curve, t: number): number {
  switch (c.kind) {
    case 'const':
      return c.v
    case 'keys':
      return evalKeys(c.keys, t)
    case 'osc':
      return t >= c.from && t <= c.to ? c.amp * Math.sin(2 * Math.PI * c.freq * t + c.phase) : 0
  }
}

export function isStatic(cs: Curve[]): boolean {
  return cs.every((c) => c.kind === 'const')
}

export function clipDuration(c: Clip): number {
  return (c.out - c.in) / c.speed
}

export function clipEnd(c: Clip): number {
  return c.start + clipDuration(c)
}

export function transformFor(c: Clip, outputId: string): Transform {
  return c.framing[outputId] ?? c.transform
}

const k = (t: number, v: number, ease: Ease = 'linear'): Keyframe => ({ t, v, ease })

/** Construye los canales de animación de un clip (keyframes del usuario + animaciones predefinidas). */
export function clipChannels(c: Clip, outputId: string): Channels {
  const tr = transformFor(c, outputId)
  const D = clipDuration(c)
  const ch: Channels = {
    x: [propCurve(tr.x)],
    y: [propCurve(tr.y)],
    scale: [propCurve(tr.scale)],
    rotation: [propCurve(tr.rotation)],
    opacity: [propCurve(tr.opacity)]
  }
  const ai = c.anim.in
  const di = Math.min(ai.duration, D)
  if (ai.type !== 'none' && di > 0) {
    switch (ai.type) {
      case 'fade':
        ch.opacity.push({ kind: 'keys', keys: [k(0, 0), k(di, 1)] })
        break
      case 'zoomIn':
        ch.scale.push({ kind: 'keys', keys: [k(0, 0.5, 'easeOut'), k(di, 1)] })
        ch.opacity.push({ kind: 'keys', keys: [k(0, 0), k(di * 0.6, 1)] })
        break
      case 'zoomOut':
        ch.scale.push({ kind: 'keys', keys: [k(0, 1.6, 'easeOut'), k(di, 1)] })
        ch.opacity.push({ kind: 'keys', keys: [k(0, 0), k(di * 0.6, 1)] })
        break
      case 'slideLeft':
        ch.x.push({ kind: 'keys', keys: [k(0, 1, 'easeOut'), k(di, 0)] })
        break
      case 'slideRight':
        ch.x.push({ kind: 'keys', keys: [k(0, -1, 'easeOut'), k(di, 0)] })
        break
      case 'slideUp':
        ch.y.push({ kind: 'keys', keys: [k(0, 1, 'easeOut'), k(di, 0)] })
        break
      case 'slideDown':
        ch.y.push({ kind: 'keys', keys: [k(0, -1, 'easeOut'), k(di, 0)] })
        break
      case 'pop':
        ch.scale.push({ kind: 'keys', keys: [k(0, 0.01, 'easeOut'), k(di * 0.7, 1.12, 'easeInOut'), k(di, 1)] })
        break
      case 'spin':
        ch.rotation.push({ kind: 'keys', keys: [k(0, -180, 'easeOut'), k(di, 0)] })
        ch.scale.push({ kind: 'keys', keys: [k(0, 0.01, 'easeOut'), k(di, 1)] })
        break
    }
  }
  const ao = c.anim.out
  const dout = Math.min(ao.duration, D)
  const s = D - dout
  if (ao.type !== 'none' && dout > 0) {
    switch (ao.type) {
      case 'fade':
        ch.opacity.push({ kind: 'keys', keys: [k(s, 1), k(D, 0)] })
        break
      case 'zoomIn':
        ch.scale.push({ kind: 'keys', keys: [k(s, 1, 'easeIn'), k(D, 1.6)] })
        ch.opacity.push({ kind: 'keys', keys: [k(s + dout * 0.4, 1), k(D, 0)] })
        break
      case 'zoomOut':
        ch.scale.push({ kind: 'keys', keys: [k(s, 1, 'easeIn'), k(D, 0.5)] })
        ch.opacity.push({ kind: 'keys', keys: [k(s + dout * 0.4, 1), k(D, 0)] })
        break
      case 'slideLeft':
        ch.x.push({ kind: 'keys', keys: [k(s, 0, 'easeIn'), k(D, -1)] })
        break
      case 'slideRight':
        ch.x.push({ kind: 'keys', keys: [k(s, 0, 'easeIn'), k(D, 1)] })
        break
      case 'slideUp':
        ch.y.push({ kind: 'keys', keys: [k(s, 0, 'easeIn'), k(D, -1)] })
        break
      case 'slideDown':
        ch.y.push({ kind: 'keys', keys: [k(s, 0, 'easeIn'), k(D, 1)] })
        break
      case 'pop':
        ch.scale.push({ kind: 'keys', keys: [k(s, 1, 'easeInOut'), k(s + dout * 0.3, 1.12, 'easeIn'), k(D, 0.01)] })
        break
      case 'spin':
        ch.rotation.push({ kind: 'keys', keys: [k(s, 0, 'easeIn'), k(D, 180)] })
        ch.scale.push({ kind: 'keys', keys: [k(s, 1, 'easeIn'), k(D, 0.01)] })
        break
    }
  }
  if (c.autoZoom?.length) ch.scale.push({ kind: 'keys', keys: c.autoZoom })
  const lp = c.anim.loop
  const I = lp.intensity
  switch (lp.type) {
    case 'kenBurnsIn':
      ch.scale.push({ kind: 'keys', keys: [k(0, 1), k(D, 1 + 0.25 * I)] })
      break
    case 'kenBurnsOut':
      ch.scale.push({ kind: 'keys', keys: [k(0, 1 + 0.25 * I), k(D, 1)] })
      break
    case 'punchIn': {
      const at = Math.max(0, Math.min(D, lp.at ?? D / 2))
      ch.scale.push({ kind: 'keys', keys: [k(0, 1, 'hold'), k(at, 1 + 0.3 * I, 'hold')] })
      break
    }
    case 'shake':
      ch.scale.push({ kind: 'const', v: 1 + 0.07 * I }) // margen para que el temblor no destape los bordes
      ch.x.push({ kind: 'osc', amp: 0.012 * I, freq: 9, phase: 0, from: 0, to: D })
      ch.y.push({ kind: 'osc', amp: 0.01 * I, freq: 7, phase: 1.3, from: 0, to: D })
      ch.rotation.push({ kind: 'osc', amp: 1.2 * I, freq: 5, phase: 0.4, from: 0, to: D })
      break
    case 'pulse':
      ch.scale.push({ kind: 'const', v: 1 + 0.045 * I })
      ch.scale.push({ kind: 'osc', amp: 0.04 * I, freq: 1.5, phase: 0, from: 0, to: D })
      break
    case 'none':
      break
  }
  return ch
}

export interface VisualState {
  x: number
  y: number
  scale: number
  rotation: number
  opacity: number
}

/** Los osc en canales multiplicativos (scale/opacity) actúan como factor (1 + osc). */
export function evalChannel(cs: Curve[], t: number, mode: 'sum' | 'mul'): number {
  if (mode === 'sum') return cs.reduce((a, c) => a + evalCurve(c, t), 0)
  return cs.reduce((a, c) => a * (c.kind === 'osc' ? 1 + evalCurve(c, t) : evalCurve(c, t)), 1)
}

export function clipStateAt(c: Clip, outputId: string, tLocal: number): VisualState {
  const ch = clipChannels(c, outputId)
  return {
    x: evalChannel(ch.x, tLocal, 'sum'),
    y: evalChannel(ch.y, tLocal, 'sum'),
    scale: Math.max(0.001, evalChannel(ch.scale, tLocal, 'mul')),
    rotation: evalChannel(ch.rotation, tLocal, 'sum'),
    opacity: Math.max(0, Math.min(1, evalChannel(ch.opacity, tLocal, 'mul')))
  }
}

export function maxScale(c: Clip, outputId: string, fps: number): number {
  const ch = clipChannels(c, outputId)
  const D = clipDuration(c)
  let m = 0
  const steps = Math.max(2, Math.ceil(D * fps))
  for (let i = 0; i <= steps; i++) m = Math.max(m, evalChannel(ch.scale, (D * i) / steps, 'mul'))
  return Math.max(m, 0.01)
}

export function view360At(v: View360, t: number) {
  return { yaw: evalProp(v.yaw, t), pitch: evalProp(v.pitch, t), roll: evalProp(v.roll, t), fov: evalProp(v.fov, t) }
}

// ---------- Expresiones FFmpeg ----------

const num = (n: number) => (Math.abs(n) < 1e-9 ? '0' : Number(n.toFixed(6)).toString())

function easeExpr(e: Ease, P: string): string {
  switch (e) {
    case 'linear':
      return P
    case 'easeIn':
      return `pow(${P},3)`
    case 'easeOut':
      return `(1-pow(1-${P},3))`
    case 'easeInOut':
      return `if(lt(${P},0.5),4*pow(${P},3),1-pow(-2*${P}+2,3)/2)`
    case 'hold':
      return '0'
  }
}

/**
 * Expresión por tramos de una curva. Los tramos van en un árbol binario de if(): FFmpeg no admite más de
 * ~100 niveles de anidamiento, y así 1000 keyframes son solo 10.
 */
export function keysExpr(keys: Keyframe[], T: string): string {
  if (keys.length === 1) return num(keys[0].v)
  const segs: { until: number; expr: string }[] = [{ until: keys[0].t, expr: num(keys[0].v) }]
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]
    const b = keys[i + 1]
    const span = b.t - a.t
    segs.push({
      until: b.t,
      expr: span <= 0 || a.v === b.v
        ? num(a.v)
        : `(${num(a.v)}+(${num(b.v - a.v)})*${easeExpr(a.ease, `clip((${T}-${num(a.t)})/${num(span)},0,1)`)})`
    })
  }
  segs.push({ until: Infinity, expr: num(keys[keys.length - 1].v) })
  const tree = (lo: number, hi: number): string => {
    if (lo === hi) return segs[lo].expr
    const mid = (lo + hi) >> 1
    return `if(lt(${T},${num(segs[mid].until)}),${tree(lo, mid)},${tree(mid + 1, hi)})`
  }
  return tree(0, segs.length - 1)
}

/** Reduce las curvas a lo que se ve entre t0 y t1: quita keyframes de fuera y convierte en constante lo que no cambia. */
export function windowCurves(cs: Curve[], t0: number, t1: number): Curve[] {
  return cs.map((c) => {
    if (c.kind !== 'keys' || c.keys.length === 0) return c
    const ks = c.keys
    const e = 1e-6
    let i0 = 0
    while (i0 < ks.length - 1 && ks[i0 + 1].t <= t0 + e) i0++
    let i1 = i0
    while (i1 < ks.length - 1 && ks[i1].t < t1 - e) i1++
    const cut = ks.slice(i0, i1 + 1)
    const v0 = evalKeys(cut, t0)
    const still = cut.every((k, i) => {
      const next = cut[i + 1]
      if (i > 0 && k.t <= t1 + e && k.v !== v0) return false
      return !next || k.ease === 'hold' || k.v === next.v || k.t >= t1 - e || t1 - t0 < e
    })
    return still ? { kind: 'const', v: v0 } : { kind: 'keys', keys: cut }
  })
}

export function curveExpr(c: Curve, T: string): string {
  switch (c.kind) {
    case 'const':
      return num(c.v)
    case 'keys':
      return keysExpr(c.keys, T)
    case 'osc':
      return `if(between(${T},${num(c.from)},${num(c.to)}),${num(c.amp)}*sin(${num(2 * Math.PI * c.freq)}*${T}+${num(c.phase)}),0)`
  }
}

export function channelExpr(cs: Curve[], T: string, mode: 'sum' | 'mul'): string {
  if (mode === 'sum') {
    const parts = cs.filter((c) => !(c.kind === 'const' && c.v === 0)).map((c) => curveExpr(c, T))
    return parts.length ? parts.map((p) => `(${p})`).join('+') : '0'
  }
  const parts = cs
    .filter((c) => !(c.kind === 'const' && c.v === 1))
    .map((c) => (c.kind === 'osc' ? `(1+${curveExpr(c, T)})` : `(${curveExpr(c, T)})`))
  return parts.length ? parts.join('*') : '1'
}
