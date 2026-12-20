import { describe, expect, it } from 'vitest'
import { BEAT_SR, beatGrid, clipBeats, detectBeatsPcm, snapEnd, snapTrackToBeats } from '../src/shared/beats'
import { autoZoomKeys, withAutoZoom } from '../src/shared/autozoom'
import { clipChannels, evalChannel } from '../src/shared/anim'
import { newMediaClip, newProject } from '../src/shared/defaults'
import type { Asset } from '../src/shared/types'

/** Pista sintética: bombo cada golpe, caja a contratiempo y ruido de fondo. */
function drumLoop(bpm: number, sec: number, lead = 0.37): Float32Array {
  const x = new Float32Array(Math.round(sec * BEAT_SR))
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
  for (let i = 0; i < x.length; i++) x[i] = 0.02 * rnd()
  const P = 60 / bpm
  for (let t = lead, k = 0; t < sec - 0.3; t += P, k++) {
    const s0 = Math.round(t * BEAT_SR)
    for (let i = 0; i < 0.18 * BEAT_SR && s0 + i < x.length; i++) {
      const tt = i / BEAT_SR
      x[s0 + i] += 0.8 * Math.exp(-tt * 22) * Math.sin(2 * Math.PI * (55 + 90 * Math.exp(-tt * 30)) * tt)
    }
    const h = Math.round((t + P / 2) * BEAT_SR)
    for (let i = 0; i < 0.05 * BEAT_SR && h + i < x.length; i++) x[h + i] += 0.15 * Math.exp((-i / BEAT_SR) * 60) * rnd()
  }
  return x
}

const asset = (id: string, kind: Asset['kind'], duration: number): Asset => ({
  id, kind, name: id, path: `C:/x/${id}`, duration, width: 1920, height: 1080, fps: 30, hasAudio: kind !== 'image', is360: false, status: 'ready'
})

describe('ritmo', () => {
  for (const bpm of [96, 128, 150]) {
    it(`detecta ${bpm} BPM y los golpes`, () => {
      const r = detectBeatsPcm(drumLoop(bpm, 20))
      expect(Math.abs(r.bpm - bpm)).toBeLessThan(2)
      const P = 60 / bpm
      // cada golpe detectado cae a menos de 30 ms de un bombo real
      for (const b of r.beats) {
        const k = Math.round((b - 0.37) / P)
        expect(Math.abs(b - (0.37 + k * P))).toBeLessThan(0.03)
      }
      expect(r.beats.length).toBeGreaterThan((20 / P) * 0.85)
    })
  }

  it('silencio: sin golpes', () => {
    expect(detectBeatsPcm(new Float32Array(BEAT_SR * 5)).beats.length).toBe(0)
  })

  it('rejilla, golpes de un clip y ajuste del final', () => {
    expect(beatGrid([0, 1, 2, 3, 4, 5], 2, 1)).toEqual([1, 3, 5])
    const c = newMediaClip(asset('m', 'audio', 60), 10, 'audio')
    c.in = 5
    c.out = 8
    expect(clipBeats(c, [4, 5.5, 7, 9])).toEqual([10.5, 12])
    expect(snapEnd(0, 2.7, [0.5, 1, 1.5, 2, 2.5, 3], false)).toBe(2.5) // vídeo: no se alarga
    expect(snapEnd(0, 2.8, [0.5, 1, 1.5, 2, 2.5, 3], true)).toBe(3) // imagen: el más cercano
    expect(snapEnd(0, 0.2, [0.5, 1], false)).toBeNull()
    expect(snapEnd(0, 5, [0.5, 1, 1.5], false)).toBeNull() // la música termina antes que el clip
  })

  it('ajusta los cortes de una pista al ritmo', () => {
    const p = newProject('t')
    const v = asset('v', 'video', 30)
    const img = asset('i', 'image', 5)
    p.assets.push(v, img)
    const tr = p.tracks.find((t) => t.kind === 'video')!
    const a = newMediaClip(v, 0, 'video')
    a.out = 2.3
    const b = newMediaClip(img, 2.3, 'video')
    b.out = 1.2
    const c = newMediaClip(v, 3.5, 'video')
    c.in = 10
    c.out = 13.9
    tr.clips.push(a, b, c)
    const grid = Array.from({ length: 20 }, (_, i) => i * 0.5)
    expect(snapTrackToBeats(p, tr.id, grid)).toBe(3)
    expect(a.out).toBeCloseTo(2)
    expect(b.start).toBeCloseTo(2)
    expect(b.out).toBeCloseTo(1) // imagen: 1 s (más cerca de 1.2 que 1.5)
    expect(c.start).toBeCloseTo(3)
    expect(c.start + (c.out - c.in)).toBeCloseTo(6.5)
  })
})

describe('zoom automático', () => {
  const setup = () => {
    const p = newProject('z')
    const v = asset('v', 'video', 60)
    p.assets.push(v)
    const tr = p.tracks.find((t) => t.kind === 'video' && t.name === 'Vídeo 1')!
    const cuts = [[0, 2], [3, 5], [6, 8], [20, 30]]
    let at = 0
    for (const [i, o] of cuts) {
      const c = newMediaClip(v, at, 'video')
      c.in = i
      c.out = o
      at += o - i
      tr.clips.push(c)
    }
    return { p, tr }
  }

  it('alterna en cada corte y se puede quitar', () => {
    const { p, tr } = setup()
    expect(withAutoZoom(p)).toBe(p) // desactivado: no cambia nada
    p.autoZoom = { enabled: true, amount: 0.15, every: 0, smooth: false }
    const z = withAutoZoom(p)
    const t2 = z.tracks.find((t) => t.id === tr.id)!
    const scaleAt = (i: number, t: number) => evalChannel(clipChannels(t2.clips[i], 'vertical').scale, t, 'mul')
    expect(scaleAt(0, 1)).toBeCloseTo(1)
    expect(scaleAt(1, 1)).toBeCloseTo(1.15)
    expect(scaleAt(2, 1)).toBeCloseTo(1)
    expect(scaleAt(3, 1)).toBeCloseTo(1.15)
    expect(tr.clips[1].autoZoom).toBeUndefined() // el proyecto original no se toca
    const off = { ...p, autoZoom: { ...p.autoZoom, enabled: false } }
    expect(withAutoZoom({ ...z, autoZoom: off.autoZoom }).tracks.flatMap((t) => t.clips).some((c) => c.autoZoom)).toBe(false)
  })

  it('cada N segundos dentro de un clip largo', () => {
    const { p, tr } = setup()
    const k = autoZoomKeys(p, { enabled: true, amount: 0.1, every: 3, smooth: false })
    const long = k.get(tr.clips[3].id)!
    expect(long.map((x) => x.t)).toEqual([0, 3, 6])
    expect(long.map((x) => x.v)).toEqual([1.1, 1, 1.1])
  })
})
