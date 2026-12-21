// Regresiones del motor de exportación: cortes limpios, muchos cortes, tramos en paralelo, color y sincronía.
import { describe, it, expect, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { buildFrame, planChunks, totalFrames, type BuildEnv } from '../src/shared/builder'
import { evalKeys, keysExpr } from '../src/shared/anim'
import { moveFile, renderProject, type RenderOpts } from '../src/main/render'
import { EXPORT_PRESETS, newMediaClip, newProject, newTextClip, OUTPUT_PRESETS } from '../src/shared/defaults'
import type { Asset, ExportRequest, Keyframe, Project } from '../src/shared/types'

const DIR = join(tmpdir(), 'editor-video-tests', 'render')
const env = (jobId: string): BuildEnv => ({ tmpDir: DIR, fontsDir: resolve('resources/fonts'), rnnoiseModel: resolve('resources/rnnoise/std.rnnn'), jobId })
const ff = (...a: string[]) => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-y', ...a], { encoding: 'utf8', maxBuffer: 1e9 })
  if (r.status !== 0) throw new Error(r.stderr.slice(-2000))
  return r.stderr
}
const raw = (...a: string[]) => {
  const r = spawnSync('ffmpeg', ['-v', 'error', ...a, '-f', 'rawvideo', '-'], { maxBuffer: 1e9 })
  if (r.status !== 0) throw new Error(String(r.stderr))
  return r.stdout
}
const fprobe = (file: string, ...a: string[]) => spawnSync('ffprobe', ['-v', 'error', ...a, '-of', 'default=nk=1:nw=1', file], { encoding: 'utf8' }).stdout.trim().split(/\s+/)
const countFrames = (file: string) => Number(fprobe(file, '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames')[0])
const asset = (id: string, kind: Asset['kind'], path: string, w: number, h: number, duration: number, hasAudio: boolean): Asset => ({ id, kind, name: id, path, duration, width: w, height: h, fps: 30, hasAudio, is360: false, status: 'ready' })

const LONG = join(DIR, 'largo.mp4')
let L: Asset
/** Proyecto pequeño (270x480) para que las pruebas sean rápidas. */
function small(): Project {
  const p = newProject('r')
  p.outputs = [{ ...OUTPUT_PRESETS.find((o) => o.id === 'vertical')!, width: 270, height: 480 }]
  p.assets.push(L)
  return p
}
const main = (p: Project) => p.tracks.filter((t) => t.kind === 'video').pop()!
const music = (p: Project) => p.tracks.find((t) => t.kind === 'audio')!
async function exp(p: Project, id: string, req: Partial<ExportRequest> = {}, opts: RenderOpts = {}) {
  const preset = EXPORT_PRESETS.find((x) => x.id === (req.presetId ?? 'social'))!
  const file = join(DIR, `${id}.mp4`)
  const r = await renderProject(p, { outputId: 'vertical', presetId: preset.id, fps: 30, file, burnSubtitles: true, sidecarSrt: false, normalizeAudio: false, ...req }, preset, env(id), opts)
  return { file, ...r }
}
function psnr(a: string, b: string): number {
  const e = spawnSync('ffmpeg', ['-hide_banner', '-i', a, '-i', b, '-lavfi', '[0:v][1:v]psnr=stats_file=-', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1e9 })
  const all = [...e.stdout.matchAll(/psnr_avg:(inf|[\d.]+)/g)].map((m) => (m[1] === 'inf' ? 99 : Number(m[1])))
  return Math.min(...all)
}

beforeAll(() => {
  mkdirSync(DIR, { recursive: true })
  // fondo claro: cualquier fotograma negro es un fallo
  if (!existsSync(LONG))
    ff('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=120', '-f', 'lavfi', '-i', 'sine=f=440:d=120', '-vf', 'lutyuv=y=val/2+110', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', LONG)
  L = asset('L', 'video', LONG, 640, 360, 120, true)
}, 120000)

describe('cortes', () => {
  it('no deja fotogramas negros ni mezclados entre clips pegados', async () => {
    const p = small()
    let cur = 0
    for (let i = 0; i < 40; i++) {
      const c = newMediaClip(L, cur, 'video')
      c.in = 1 + i * 2.5
      c.out = c.in + 0.41 + (i % 7) * 0.0137
      cur += c.out - c.in
      main(p).clips.push(c)
    }
    const { file } = await exp(p, 'cortes')
    expect(ff('-i', file, '-vf', 'blackdetect=d=0.01:pix_th=0.12', '-an', '-f', 'null', '-')).not.toMatch(/black_start/)
    expect(countFrames(file)).toBe(totalFrames(p, 30))
  })

  it('200 cortes con música y ducking', async () => {
    const p = small()
    for (let i = 0; i < 200; i++) {
      const c = newMediaClip(L, i * 0.5, 'video')
      c.in = i * 0.55
      c.out = c.in + 0.5
      main(p).clips.push(c)
    }
    const m = newMediaClip({ ...L, id: 'L' }, 0, 'audio')
    m.out = 100
    music(p).clips.push(m)
    p.audio.ducking = true
    const { file, chunks } = await exp(p, 'muchos', { normalizeAudio: true })
    expect(chunks).toBeGreaterThan(3)
    expect(countFrames(file)).toBe(3000)
    expect(Math.abs(Number(fprobe(file, '-select_streams', 'a:0', '-show_entries', 'stream=duration')[0]) - 100)).toBeLessThan(0.05)
  })

  it('no deja archivos temporales y no destruye una exportación previa si falla', async () => {
    const p = small()
    const c = newMediaClip(L, 0, 'video')
    c.out = 1
    main(p).clips.push(c)
    const { file } = await exp(p, 'previa')
    const n = countFrames(file)
    const bad = structuredClone(p)
    bad.assets[0].path = join(DIR, 'no-existe.mp4')
    await expect(exp(bad, 'previa')).rejects.toThrow(/no-existe/i)
    expect(countFrames(file)).toBe(n)
    expect(readdirSync(DIR).filter((f) => f.startsWith('previa') && f !== 'previa.mp4')).toEqual([])
  })
})

describe('tramos', () => {
  it('partir el vídeo da los mismos fotogramas que hacerlo entero', async () => {
    const p = small()
    const c1 = newMediaClip(L, 0, 'video')
    c1.in = 3.3
    c1.out = 7.3
    c1.transform.scale = { value: 1, keys: [{ t: 0, v: 1.2, ease: 'easeInOut' }, { t: 3.7, v: 1.8, ease: 'linear' }] }
    c1.transform.x = { value: 0, keys: [{ t: 0.5, v: -0.1, ease: 'easeOut' }, { t: 3, v: 0.1, ease: 'linear' }] }
    const c2 = newMediaClip(L, 3.6, 'video')
    c2.in = 20
    c2.out = 26
    c2.speed = 1.5
    c2.transitionIn = { type: 'slideleft', duration: 0.4 }
    c2.anim.loop = { type: 'shake', intensity: 1 }
    c2.anim.out = { type: 'fade', duration: 0.7 }
    const c3 = newMediaClip(L, 7.6, 'video')
    c3.in = 50
    c3.out = 53
    c3.effects.blurFill = true
    c3.fit = 'contain'
    main(p).clips.push(c1, c2, c3)
    const t = newTextClip(0.7, 'Prueba')
    t.out = 8
    t.text!.anim = 'pop'
    p.tracks.find((x) => x.kind === 'text')!.clips.push(t)
    const q = { presetId: 'youtube_hq' }
    const one = await exp(p, 'entero', q, { parallel: 1, chunkFrames: 100000 })
    const many = await exp(p, 'partido', q, { parallel: 3, chunkFrames: 25 })
    expect(one.chunks).toBe(1)
    expect(many.chunks).toBeGreaterThan(6)
    expect(countFrames(one.file)).toBe(totalFrames(p, 30))
    expect(countFrames(many.file)).toBe(totalFrames(p, 30))
    expect(psnr(one.file, many.file)).toBeGreaterThan(27) // hasta 1 px de redondeo en algún borde; otro fotograma daría ~15
  })

  it('un rango es exactamente ese trozo', async () => {
    const p = small()
    const c = newMediaClip(L, 0, 'video')
    c.out = 20
    main(p).clips.push(c)
    const all = await exp(p, 'todo')
    const part = await exp(p, 'rango', { range: { start: 7, end: 9 } })
    expect(countFrames(part.file)).toBe(60)
    const ref = join(DIR, 'rango_ref.mp4')
    ff('-i', all.file, '-vf', 'trim=start_frame=210:end_frame=270,setpts=PTS-STARTPTS', '-an', '-c:v', 'libx264', '-crf', '8', ref)
    expect(psnr(ref, part.file)).toBeGreaterThan(30)
  })

  it('nunca parte una transición ni un clip estabilizado, y cubre todo', () => {
    const p = small()
    for (let i = 0; i < 12; i++) {
      const c = newMediaClip(L, i * 2.7, 'video')
      c.out = 3
      if (i) c.transitionIn = { type: 'fade', duration: 0.3 }
      if (i === 5) c.effects.stabilize = true
      main(p).clips.push(c)
    }
    const N = totalFrames(p, 30)
    const ws = planChunks(p, 30, { f0: 0, f1: N }, 40)
    expect(ws[0].f0).toBe(0)
    expect(ws[ws.length - 1].f1).toBe(N)
    ws.slice(1).forEach((w, i) => {
      expect(w.f0).toBe(ws[i].f1)
      for (let k = 1; k < 12; k++) expect(w.f0 > Math.round(k * 81) && w.f0 < k * 81 + 9, `parte la transición ${k}`).toBe(false)
      expect(w.f0 > 5 * 81 && w.f0 < 5 * 81 + 90).toBe(false)
    })
  })

  it('un fotograma tardío no procesa todo lo anterior', () => {
    const p = small()
    main(p).clips.push(newMediaClip(L, 0, 'video'))
    const out = join(DIR, 'tarde.png')
    const b = buildFrame(p, 'vertical', 100, out, env('tarde'))
    for (const f of b.files) writeFileSync(f.path, f.content)
    const t0 = Date.now()
    ff(...b.args.slice(2))
    expect(Date.now() - t0).toBeLessThan(5000)
    const ref = join(DIR, 'tarde_ref.png')
    ff('-ss', '100', '-i', LONG, '-frames:v', '1', '-vf', 'scale=854:480:flags=lanczos:in_color_matrix=bt709,crop=270:480,format=rgb24', ref)
    expect(psnr(out, ref)).toBeGreaterThan(30)
  })
})

describe('movimiento', () => {
  it('temblor y pulso no destapan los bordes', async () => {
    for (const type of ['shake', 'pulse'] as const) {
      const p = small()
      const c = newMediaClip(L, 0, 'video')
      c.out = 2
      c.anim.loop = { type, intensity: 1 }
      main(p).clips.push(c)
      const { file } = await exp(p, `borde_${type}`)
      const px = raw('-i', file, '-vf', 'crop=4:4:0:0,scale=1:1,format=gray')
      const px2 = raw('-i', file, '-vf', 'crop=4:4:266:476,scale=1:1,format=gray')
      expect(Math.min(...px, ...px2)).toBeGreaterThan(80)
    }
  })
})

describe('keyframes', () => {
  it('la expresión de 500 keyframes no anida más de ~10 niveles y FFmpeg la acepta', async () => {
    const keys: Keyframe[] = Array.from({ length: 500 }, (_, i) => ({ t: i * 0.004, v: 1.2 + Math.sin(i / 9) * 0.1, ease: 'easeInOut' }))
    let depth = 0
    let max = 0
    for (const ch of keysExpr(keys, 't')) {
      if (ch === '(') max = Math.max(max, ++depth)
      if (ch === ')') depth--
    }
    expect(max).toBeLessThan(30)
    const p = small()
    const c = newMediaClip(L, 0, 'video')
    c.out = 2
    c.transform.scale = { value: 1, keys }
    main(p).clips.push(c)
    expect(countFrames((await exp(p, 'claves')).file)).toBe(60)
    expect(evalKeys(keys, 0)).toBeCloseTo(1.2)
  })
})

describe('color', () => {
  it('una imagen roja sale roja en BT.709 y el archivo va etiquetado', async () => {
    const png = join(DIR, 'rojo.png')
    ff('-f', 'lavfi', '-i', 'color=c=0xff0000:s=270x480,format=rgb24', '-frames:v', '1', png)
    const p = small()
    const a = asset('R', 'image', png, 270, 480, 5, false)
    p.assets.push(a)
    const c = newMediaClip(a, 0, 'video')
    c.out = 0.5
    main(p).clips.push(c)
    const { file } = await exp(p, 'rojo')
    const px = [...raw('-i', file, '-frames:v', '1', '-vf', 'crop=2:2:100:200,format=yuv444p')]
    expect(Math.abs(px[0] - 63)).toBeLessThan(4)
    expect(Math.abs(px[4] - 102)).toBeLessThan(4)
    expect(fprobe(file, '-select_streams', 'v:0', '-show_entries', 'stream=color_space,color_range')).toEqual(expect.arrayContaining(['bt709', 'tv']))
  })

  it('un vídeo HDR (HLG) se convierte a SDR con los blancos en su sitio', async () => {
    const hlg = join(DIR, 'hlg.mp4')
    if (!existsSync(hlg))
      ff('-f', 'lavfi', '-i', 'color=c=0xbfbfbf:s=640x360:r=30:d=2,format=yuv420p10le', '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error', '-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc', hlg)
    const p = small()
    const a: Asset = { ...asset('H', 'video', hlg, 640, 360, 2, false), color: 'hlg' }
    p.assets.push(a)
    const c = newMediaClip(a, 0, 'video')
    c.out = 1
    main(p).clips.push(c)
    const { file } = await exp(p, 'hdr')
    const y = raw('-i', file, '-frames:v', '1', '-vf', 'crop=2:2:100:200,format=yuv444p')[0]
    // 75 % de señal HLG es el "blanco de referencia": en SDR debe quedar claro (no gris apagado ni quemado)
    expect(y).toBeGreaterThan(185)
    expect(y).toBeLessThanOrEqual(235)
  })
})

describe('audio', () => {
  const rms = (file: string, from: number, to: number) => {
    const e = ff('-i', file, '-af', `atrim=${from}:${to},volumedetect`, '-vn', '-f', 'null', '-')
    return Number(/mean_volume: (-?[\d.]+|-inf)/.exec(e)?.[1] ?? -99)
  }

  it('con ducking la música sigue sonando cuando acaba la voz', async () => {
    const p = small()
    const v = newMediaClip(L, 0, 'video')
    v.out = 2
    main(p).clips.push(v)
    const m = newMediaClip(L, 0, 'audio')
    m.out = 6
    music(p).clips.push(m)
    p.audio.ducking = true
    const { file } = await exp(p, 'ducking')
    expect(rms(file, 4, 6)).toBeGreaterThan(-35)
  })

  it('si el audio de la fuente empieza tarde, sigue sincronizado', async () => {
    const late = join(DIR, 'tarde.mp4')
    ff('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=4', '-itsoffset', '1', '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-map', '0', '-map', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', late)
    const p = small()
    const a = asset('T', 'video', late, 640, 360, 4, true)
    p.assets.push(a)
    main(p).clips.push(newMediaClip(a, 0, 'video'))
    const { file } = await exp(p, 'sinc')
    expect(rms(file, 0, 0.9)).toBeLessThan(-60)
    expect(rms(file, 1.1, 2)).toBeGreaterThan(-35)
  })

  it('normaliza a -14 LUFS', async () => {
    const p = small()
    const v = newMediaClip(L, 0, 'video')
    v.out = 8
    v.audio.volume = 0.2
    main(p).clips.push(v)
    const { file } = await exp(p, 'sonoridad', { normalizeAudio: true })
    const e = ff('-i', file, '-af', 'ebur128', '-vn', '-f', 'null', '-')
    const i = Number([...e.matchAll(/I:\s+(-?[\d.]+) LUFS/g)].pop()![1])
    expect(Math.abs(i + 14)).toBeLessThan(1)
  })

  it('un clip que gira no deja restos de los fotogramas anteriores', async () => {
    const png = join(DIR, 'blanco.png')
    ff('-f', 'lavfi', '-i', 'color=white:s=200x200', '-frames:v', '1', png)
    const p = small()
    const a = asset('W', 'image', png, 200, 200, 5, false)
    p.assets.push(a)
    const c = newMediaClip(a, 0, 'video')
    c.out = 2
    c.fit = 'contain'
    c.transform.scale = { value: 0.5 }
    c.transform.rotation = { value: 0, keys: [{ t: 0, v: 0, ease: 'linear' }, { t: 2, v: 180, ease: 'linear' }] }
    main(p).clips.push(c)
    const { file } = await exp(p, 'giro')
    const area = (t: number) => raw('-ss', String(t), '-i', file, '-frames:v', '1', '-pix_fmt', 'gray').reduce((n, v) => n + (v > 128 ? 1 : 0), 0)
    const start = area(0)
    expect(start).toBeGreaterThan(130 * 130)
    for (const t of [0.5, 1, 1.7]) expect(Math.abs(area(t) / start - 1), `t=${t}`).toBeLessThan(0.05) // girar no cambia el área
  })

  it('si el destino no se puede sustituir, el vídeo nuevo se guarda con otro nombre', () => {
    const d = join(DIR, 'ocupado')
    rmSync(d, { recursive: true, force: true })
    mkdirSync(join(d, 'v.mp4', 'x'), { recursive: true }) // una carpeta con ese nombre: tampoco se puede sustituir
    writeFileSync(join(d, 'v.parcial.mp4'), 'nuevo')
    expect(() => moveFile(join(d, 'v.parcial.mp4'), join(d, 'v.mp4'))).toThrow(/El vídeo nuevo está en/)
    const other = readdirSync(d).find((f) => /^v \(.*\)\.mp4$/.test(f))!
    expect(readFileSync(join(d, other), 'utf8')).toBe('nuevo')
  })
})
