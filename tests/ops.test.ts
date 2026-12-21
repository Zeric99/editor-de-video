// Operaciones de edición: lo que se ve no cambia al dividir, recortar, acelerar o quitar silencios.
import { describe, expect, it } from 'vitest'
import { applySilenceCut, deleteClips, findClip, fixTransitions, setSpeed, setTransition, splitClip, trimStart } from '../src/shared/ops'
import { clipEnd, clipStateAt } from '../src/shared/anim'
import { subtitleEvents } from '../src/shared/ass'
import { newMediaClip, newProject, newTextClip } from '../src/shared/defaults'
import type { Asset, Clip, Project } from '../src/shared/types'

const A: Asset = { id: 'A', kind: 'video', name: 'A', path: 'C:/x/a.mp4', duration: 60, width: 1920, height: 1080, fps: 30, hasAudio: true, is360: false, status: 'ready' }
const track = (p: Project) => p.tracks.filter((t) => t.kind === 'video').pop()!
function project(n: number, dur = 10): { p: Project; ids: string[] } {
  const p = newProject()
  p.assets.push(A)
  for (let i = 0; i < n; i++) {
    const c = newMediaClip(A, i * dur, 'video')
    c.in = 5
    c.out = 5 + dur
    track(p).clips.push(c)
  }
  return { p, ids: track(p).clips.map((c) => c.id) }
}
const animate = (c: Clip) => {
  c.transform.x = { value: 0, keys: [{ t: 0, v: 0, ease: 'linear' }, { t: 10, v: 1, ease: 'linear' }] }
}
/** Posición X que se ve en el instante t de la fuente. */
const xAtSource = (p: Project, src: number) => {
  const c = track(p).clips.find((k) => src >= k.in - 1e-6 && src < k.out)!
  return clipStateAt(c, 'vertical', (src - c.in) / c.speed).x
}

describe('dividir y recortar', () => {
  it('dividir reparte fundidos y conserva el movimiento', () => {
    const { p, ids } = project(1)
    const c = track(p).clips[0]
    animate(c)
    c.audio.fadeIn = 1
    c.audio.fadeOut = 2
    splitClip(p, ids[0], 4)
    const [a, b] = track(p).clips
    expect([a.audio.fadeIn, a.audio.fadeOut, b.audio.fadeIn, b.audio.fadeOut]).toEqual([1, 0, 0, 2])
    expect(xAtSource(p, 7)).toBeCloseTo(0.2)
    expect(xAtSource(p, 12)).toBeCloseTo(0.7)
  })

  it('recortar por la izquierda no mueve los keyframes respecto a la imagen', () => {
    const { p } = project(1)
    const c = track(p).clips[0]
    animate(c)
    trimStart(c, 3)
    expect([c.start, c.in, c.out]).toEqual([3, 8, 15])
    expect(xAtSource(p, 10)).toBeCloseTo(0.5)
  })

  it('recortar por la izquierda un texto solo lo acorta', () => {
    const t = newTextClip(2, 'hola')
    const end = clipEnd(t)
    trimStart(t, 3)
    expect(clipEnd(t)).toBeCloseTo(end)
    expect(t.in).toBe(0)
  })
})

describe('quitar silencios', () => {
  it('cada trozo sigue con su parte de la animación y los fundidos quedan en los extremos', () => {
    const { p, ids } = project(2)
    const c = track(p).clips[0]
    animate(c)
    c.audio.fadeIn = 0.5
    c.audio.fadeOut = 0.5
    c.anim.out = { type: 'fade', duration: 0.5 }
    const cut = applySilenceCut(p, ids[0], [{ start: 7, end: 9 }, { start: 11, end: 12 }], 0)
    expect(cut).toBeCloseTo(3)
    const parts = track(p).clips.slice(0, 3)
    expect(parts.map((x) => [x.audio.fadeIn, x.audio.fadeOut])).toEqual([[0.5, 0], [0, 0], [0, 0.5]])
    expect(parts.map((x) => x.anim.out.type)).toEqual(['none', 'none', 'fade'])
    for (const src of [6, 10, 13]) expect(xAtSource(p, src)).toBeCloseTo((src - 5) / 10)
    expect(findClip(p, ids[1])!.clip.start).toBeCloseTo(7)
  })

  it('conserva la transición con el clip siguiente', () => {
    const { p, ids } = project(2)
    setTransition(p, ids[1], 'fade', 0.5)
    applySilenceCut(p, ids[0], [{ start: 7, end: 9 }], 0)
    const next = findClip(p, ids[1])!.clip
    expect(next.start).toBeCloseTo(7.5)
    expect(next.transitionIn?.duration).toBeCloseTo(0.5)
  })
})

describe('borrar, transiciones y velocidad', () => {
  it('borrar cerrando el hueco deja los vecinos pegados aunque hubiera transiciones', () => {
    const { p, ids } = project(3)
    setTransition(p, ids[1], 'fade', 0.5)
    setTransition(p, ids[2], 'fade', 0.5)
    deleteClips(p, [ids[1]], true)
    const [a, c] = track(p).clips
    expect(c.start).toBeCloseTo(clipEnd(a))
    expect(c.transitionIn).toBeUndefined()
  })

  it('fixTransitions ajusta la duración al solape real', () => {
    const { p, ids } = project(2)
    setTransition(p, ids[1], 'fade', 1)
    track(p).clips[0].out -= 0.6
    fixTransitions(track(p))
    expect(track(p).clips[1].transitionIn?.duration).toBeCloseTo(0.4)
    track(p).clips[0].out -= 1
    fixTransitions(track(p))
    expect(track(p).clips[1].transitionIn).toBeUndefined()
  })

  it('cambiar la velocidad estira los keyframes y recoloca lo que sigue', () => {
    const { p, ids } = project(3)
    animate(track(p).clips[0])
    setTransition(p, ids[1], 'fade', 0.5)
    setSpeed(p, ids[0], 0.5)
    const [a, b, c] = track(p).clips
    expect(clipEnd(a)).toBeCloseTo(20)
    expect(b.start).toBeCloseTo(19.5)
    expect(b.transitionIn?.duration).toBeCloseTo(0.5)
    expect(c.start).toBeCloseTo(clipEnd(b))
    expect(xAtSource(p, 10)).toBeCloseTo(0.5)
    setSpeed(p, ids[0], 2)
    expect(track(p).clips[1].start).toBeCloseTo(4.5)
  })
})

describe('subtítulos', () => {
  it('palabras con la misma hora no se dibujan una encima de otra', () => {
    const w = (text: string, start: number, end: number) => ({ text, start, end })
    const toS = (t: string) => t.split(':').reduce((n, x) => n * 60 + Number(x), 0)
    for (const anim of ['karaoke', 'wordByWord', 'pop', 'line'] as const) {
      const p = newProject()
      p.subtitles.style.anim = anim
      p.subtitles.style.maxWords = 3
      p.subtitles.cues = [
        { id: '1', start: 4.2, end: 6.28, words: [w('Mirad', 4.2, 4.25), w('qué', 4.2, 4.25), w('pedazo', 4.2, 4.32), w('de', 4.32, 4.42), w('lubina', 4.42, 4.87)] },
        { id: '2', start: 4.8, end: 6, words: [w('otra', 4.8, 5.2), w('frase', 5.1, 5.1), w('más', 5.1, 6)] }
      ]
      const ev = subtitleEvents(p, p.outputs[0]).map((l) => l.split(',')).map((x) => [toS(x[1]), toS(x[2])])
      expect(ev.length).toBeGreaterThan(2)
      for (let i = 1; i < ev.length; i++) expect(ev[i][0], `${anim} ${i}`).toBeGreaterThanOrEqual(ev[i - 1][1] - 1e-6)
      if (anim !== 'line') expect(ev.length).toBe(8) // ninguna palabra se salta
    }
  })
})
