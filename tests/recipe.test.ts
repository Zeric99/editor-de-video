import { describe, it, expect } from 'vitest'
import type { Asset } from '../src/shared/types'
import { compileRecipe, keepFromSilences, parseTime, RecipeError, type Recipe } from '../src/shared/recipe'
import { clipEnd } from '../src/shared/anim'

const A = (id: string, kind: Asset['kind'], duration: number, extra: Partial<Asset> = {}): Asset => ({
  id, kind, name: `${id}.x`, path: `/m/${id}`, duration, width: 1920, height: 1080, fps: 30, hasAudio: kind !== 'image', is360: false, status: 'ready', ...extra
})
const assets = new Map<string, Asset>([
  ['/m/v1', A('v1', 'video', 20)],
  ['/m/v2', A('v2', 'video', 10)],
  ['/m/eq', A('eq', 'video', 8, { is360: true, width: 3840, height: 1920 })],
  ['/m/img', A('img', 'image', 0)],
  ['/m/mus', A('mus', 'audio', 4)]
])
const input = { assets, resolve: (s: string) => (s.startsWith('/') ? s : `/m/${s}`) }
const compile = (r: Recipe) => compileRecipe(r, input)
const errorsOf = (r: Recipe) => {
  try {
    compile(r)
  } catch (e) {
    return (e as RecipeError).errors
  }
  return []
}

describe('receta', () => {
  it('tiempos en segundos y m:ss', () => {
    const e: string[] = []
    expect(parseTime('1:02.5', 'x', e)).toBe(62.5)
    expect(parseTime('0:01:00', 'x', e)).toBe(60)
    expect(parseTime(3, 'x', e)).toBe(3)
    expect(parseTime('abc', 'x', e)).toBeUndefined()
    expect(e.length).toBe(1)
  })

  it('secuencia con keep, transición y velocidad', () => {
    const { project: p, segments } = compile({
      clips: [
        { src: 'v1', keep: [[1, 3], [5, 6.5]] },
        { src: 'v2', in: 2, out: 6, transition: { type: 'fade', duration: 0.5 }, speed: 2 }
      ]
    })
    const main = p.tracks.find((t) => t.name === 'Vídeo 1')!
    expect(main.clips.map((c) => [c.start, c.in, c.out])).toEqual([[0, 1, 3], [2, 5, 6.5], [3, 2, 6]])
    expect(main.clips[2].transitionIn).toEqual({ type: 'fade', duration: 0.5 })
    expect(clipEnd(main.clips[2])).toBeCloseTo(5) // 3 + 4/2
    expect(segments.length).toBe(3)
  })

  it('ancla por tiempo de la fuente atraviesa los cortes', () => {
    const { project: p } = compile({
      clips: [{ src: 'v1', keep: [[1, 3], [5, 6.5]] }],
      texts: [{ text: 'A', at: { clip: 0, t: 5.5 } }, { text: 'B', at: { clip: 0, offset: 0.25 } }]
    })
    const texts = p.tracks.filter((t) => t.kind === 'text').flatMap((t) => t.clips)
    expect(texts.find((c) => c.text!.content === 'A')!.start).toBeCloseTo(2.5) // tramo 2 empieza en 2.0, +0.5
    expect(texts.find((c) => c.text!.content === 'B')!.start).toBeCloseTo(0.25)
  })

  it('superposiciones van por encima de la principal y textos solapados en pistas distintas', () => {
    const { project: p } = compile({
      clips: [{ src: 'v1', out: 10 }],
      overlays: [{ src: 'img', at: 1, dur: 3 }, { src: 'img', at: 2, dur: 3 }],
      texts: [{ text: 'uno', at: 0, dur: 5 }, { text: 'dos', at: 1, dur: 2 }]
    })
    const vids = p.tracks.filter((t) => t.kind === 'video')
    const mainIdx = p.tracks.findIndex((t) => t.name === 'Vídeo 1')
    const ovTracks = p.tracks.filter((t, i) => t.kind === 'video' && i < mainIdx && t.clips.length)
    expect(ovTracks.length).toBe(2)
    expect(vids[vids.length - 1].name).toBe('Vídeo 1')
    expect(p.tracks.filter((t) => t.kind === 'text' && t.clips.length).length).toBe(2)
  })

  it('música en bucle hasta el final del vídeo, con ducking por defecto', () => {
    const { project: p } = compile({ clips: [{ src: 'v1', out: 10 }], audio: [{ src: 'mus', loop: true, volume: 0.3 }] })
    const mus = p.tracks.filter((t) => t.kind === 'audio').flatMap((t) => t.clips)
    expect(mus.length).toBe(3)
    expect(Math.max(...mus.map(clipEnd))).toBeCloseTo(10)
    expect(p.audio.ducking).toBe(true)
  })

  it('360 con keyframes, salidas y encuadre por salida', () => {
    const { project: p } = compile({
      outputs: ['vertical', 'horizontal', 'v360'],
      clips: [{ src: 'eq', view360: { yaw: [[0, 0], [4, 90]], fov: 110 }, framing: { horizontal: { scale: 1.2 } } }]
    })
    const c = p.tracks.find((t) => t.name === 'Vídeo 1')!.clips[0]
    expect(c.view360!.yaw.keys!.length).toBe(2)
    expect(c.view360!.fov.value).toBe(110)
    expect(c.framing.horizontal.scale.value).toBe(1.2)
    expect(p.outputs.map((o) => o.id)).toEqual(['vertical', 'horizontal', 'v360'])
  })

  it('reúne todos los errores con opciones válidas', () => {
    const errs = errorsOf({
      outputs: ['tiktok'],
      clips: [{ src: 'nope' }, { src: 'v2', transition: 'fadee' as any, loop: 'zoom' as any }, { src: 'mus' }],
      texts: [{ text: 'x', at: 0, preset: 'grande', font: 'Arial' }],
      export: { preset: 'ultra' }
    })
    const all = errs.join('\n')
    expect(all).toMatch(/outputs\[0\].*tiktok/)
    expect(all).toMatch(/clips\[0\].src/)
    expect(all).toMatch(/clips\[1\].transition.*fadee.*Opciones: fade/)
    expect(all).toMatch(/clips\[1\].loop/)
    expect(all).toMatch(/clips\[2\].*audio/)
    expect(all).toMatch(/texts\[0\].preset/)
    expect(all).toMatch(/texts\[0\].font.*Arial/)
    expect(all).toMatch(/export.preset/)
  })

  it('tramos con voz a partir de silencios (sin trozos minúsculos)', () => {
    const k = keepFromSilences(0, 10, [{ start: 2, end: 4 }, { start: 9.6, end: 9.9 }, { start: 9.95, end: 10 }], 0.1)
    expect(k).toEqual([[0, 2.1], [3.9, 10]])
    const k2 = keepFromSilences(0, 10, [{ start: 2, end: 4 }, { start: 4.2, end: 9 }], 0.1)
    expect(k2).toEqual([[0, 2.1], [3.9, 4.3], [8.9, 10]])
    // con un hueco de voz de solo 0.2 s, ese trozo se descarta
    expect(keepFromSilences(0, 10, [{ start: 2, end: 4 }, { start: 4.1, end: 9 }], 0.05)).toEqual([[0, 2.05], [8.95, 10]])
  })
})
