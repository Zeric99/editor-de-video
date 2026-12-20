import { describe, it, expect, beforeAll } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, existsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { buildExport, buildFrame, cpuFallback } from '../src/shared/builder'
import { newProject, newMediaClip, newTextClip, EXPORT_PRESETS, OUTPUT_PRESETS, P } from '../src/shared/defaults'
import { buildAss, paginate } from '../src/shared/ass'
import type { Asset, Project } from '../src/shared/types'

const DIR = join(tmpdir(), 'editor-video-tests')
const FONTS = resolve(__dirname, '../resources/fonts')
const RNN = resolve(__dirname, '../resources/rnnoise/std.rnnn')

function ff(args: string[]) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(r.stderr)
}

function probe(file: string) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' })
  return JSON.parse(out)
}

function asset(id: string, kind: Asset['kind'], path: string, w: number, h: number, dur: number, hasAudio: boolean, is360 = false): Asset {
  return { id, kind, name: id, path, duration: dur, width: w, height: h, fps: 30, hasAudio, is360, status: 'ready' }
}

function run(p: Project, outputId: string, presetId: string, file: string, extra: Partial<{ burn: boolean }> = {}) {
  const preset = EXPORT_PRESETS.find((x) => x.id === presetId)!
  const env = { tmpDir: DIR, fontsDir: FONTS, rnnoiseModel: RNN, jobId: `t_${outputId}_${presetId}` }
  const r = buildExport(p, { outputId, presetId, fps: 30, file, burnSubtitles: extra.burn ?? true, sidecarSrt: false, normalizeAudio: true }, preset, env)
  for (const f of r.files) writeFileSync(f.path, f.content)
  let res = spawnSync('ffmpeg', r.args, { encoding: 'utf8' })
  if (res.status !== 0 && r.usesNvenc) res = spawnSync('ffmpeg', cpuFallback(r.args), { encoding: 'utf8' })
  if (res.status !== 0) throw new Error(res.stderr.slice(-3000) + '\n\nGRAPH:\n' + r.graph)
  return r
}

beforeAll(() => {
  mkdirSync(DIR, { recursive: true })
  if (!existsSync(join(DIR, 'a.mp4')))
    ff(['-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30:d=6', '-f', 'lavfi', '-i', 'sine=f=440:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(DIR, 'a.mp4')])
  if (!existsSync(join(DIR, 'b.mp4')))
    ff(['-f', 'lavfi', '-i', 'smptehdbars=s=1280x720:r=25:d=5', '-f', 'lavfi', '-i', 'sine=f=660:d=5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(DIR, 'b.mp4')])
  if (!existsSync(join(DIR, 'img.png'))) ff(['-f', 'lavfi', '-i', 'mandelbrot=s=800x800', '-frames:v', '1', join(DIR, 'img.png')])
  if (!existsSync(join(DIR, 'music.mp3'))) ff(['-f', 'lavfi', '-i', 'sine=f=220:d=12', '-c:a', 'libmp3lame', join(DIR, 'music.mp3')])
  if (!existsSync(join(DIR, 'eq.mp4'))) {
    // equirectangular de prueba: rejilla + marcas de dirección (F=frente al centro, R=derecha 90º, B=detrás, L=izquierda)
    const font = (FONTS + '/Anton-Regular.ttf').replace(/\\/g, '/').replace(/:/g, '\\:')
    const dt = (txt: string, x: string, col: string) => `drawtext=fontfile='${font}':text=${txt}:fontsize=260:fontcolor=${col}:x=${x}-tw/2:y=(h-th)/2`
    ff(['-f', 'lavfi', '-i', 'color=c=0x204060:s=3840x1920:r=30:d=4', '-vf',
      `drawgrid=w=240:h=240:t=4:c=white@0.5,drawbox=x=0:y=0:w=3840:h=200:c=red:t=fill,drawbox=x=0:y=1720:w=3840:h=200:c=green:t=fill,${dt('F', 'w/2', 'yellow')},${dt('R', 'w*3/4', 'cyan')},${dt('L', 'w/4', 'magenta')},${dt('B', 'w*0.03', 'white')}`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(DIR, 'eq.mp4')])
  }
}, 120000)

function baseProject(): Project {
  const p = newProject('test')
  const A = asset('A', 'video', join(DIR, 'a.mp4'), 1920, 1080, 6, true)
  const B = asset('B', 'video', join(DIR, 'b.mp4'), 1280, 720, 5, true)
  const I = asset('I', 'image', join(DIR, 'img.png'), 800, 800, 0, false)
  const M = asset('M', 'audio', join(DIR, 'music.mp3'), 0, 0, 12, true)
  p.assets.push(A, B, I, M)
  const v1 = p.tracks.find((t) => t.kind === 'video' && t.name.endsWith('1'))!
  const v2 = p.tracks.find((t) => t.kind === 'video' && t.name.endsWith('2'))!
  const a1 = p.tracks.find((t) => t.kind === 'audio')!
  const tx = p.tracks.find((t) => t.kind === 'text')!
  const c1 = newMediaClip(A, 0, 'video')
  c1.out = 4
  c1.anim.in = { type: 'fade', duration: 0.5 }
  c1.anim.loop = { type: 'kenBurnsIn', intensity: 1 }
  const c2 = newMediaClip(B, 3.5, 'video') // se solapa 0.5 s con c1 -> transición
  c2.out = 3
  c2.transitionIn = { type: 'slideleft', duration: 0.5 }
  c2.effects.blurFill = true
  c2.fit = 'contain'
  v1.clips.push(c1, c2)
  const ov = newMediaClip(I, 1, 'video')
  ov.out = 2.5
  ov.transform.scale = { value: 0.3, keys: [{ t: 0, v: 0.2, ease: 'easeOut' }, { t: 1, v: 0.35, ease: 'linear' }] }
  ov.transform.rotation = { value: 0, keys: [{ t: 0, v: 0, ease: 'linear' }, { t: 2.5, v: 360, ease: 'linear' }] }
  ov.transform.x = P(0.2)
  ov.transform.y = P(-0.2)
  ov.transform.opacity = { value: 1, keys: [{ t: 0, v: 0, ease: 'linear' }, { t: 0.5, v: 1, ease: 'linear' }, { t: 2, v: 1, ease: 'linear' }, { t: 2.5, v: 0, ease: 'linear' }] }
  v2.clips.push(ov)
  const mu = newMediaClip(M, 0, 'audio')
  mu.out = 6.5
  mu.audio.volume = 0.5
  a1.clips.push(mu)
  const t = newTextClip(0.5, 'Título de prueba ñ')
  t.text!.anim = 'pop'
  tx.clips.push(t)
  p.subtitles.cues = [
    { id: 'c1', start: 0.2, end: 2, words: [{ text: 'Hola', start: 0.2, end: 0.6 }, { text: 'a', start: 0.6, end: 0.7 }, { text: 'todos,', start: 0.7, end: 1.2 }, { text: 'hoy', start: 1.2, end: 1.5 }, { text: 'pescamos', start: 1.5, end: 2 }] }
  ]
  p.audio.ducking = true
  return p
}

describe('ASS', () => {
  it('pagina palabras', () => {
    const p = baseProject()
    const pages = paginate(p.subtitles.cues, 3)
    expect(pages.length).toBe(2)
    expect(pages[0].words.map((w) => w.text)).toEqual(['Hola', 'a', 'todos,'])
    const ass = buildAss(p, p.outputs[0])
    expect(ass).toContain('PlayResX: 1080')
    expect(ass).toContain('HOLA')
  })
})

describe('export real con FFmpeg', () => {
  it('vertical 9:16 con transición, keyframes, texto, subtítulos y ducking', () => {
    const p = baseProject()
    const out = join(DIR, 'out_vertical.mp4')
    const r = run(p, 'vertical', 'social', out)
    const pr = probe(out)
    const v = pr.streams.find((s: any) => s.codec_type === 'video')
    expect(v.width).toBe(1080)
    expect(v.height).toBe(1920)
    expect(pr.streams.some((s: any) => s.codec_type === 'audio')).toBe(true)
    expect(Math.abs(+pr.format.duration - r.duration)).toBeLessThan(0.15)
    expect(r.duration).toBeCloseTo(6.5, 1)
  })

  it('horizontal 16:9 con encuadre independiente', () => {
    const p = baseProject()
    const c = p.tracks.find((t) => t.kind === 'video' && t.name.endsWith('1'))!.clips[0]
    c.framing['horizontal'] = { ...c.transform, scale: P(0.8), x: P(-0.1) }
    const out = join(DIR, 'out_horizontal.mp4')
    run(p, 'horizontal', 'youtube_hq', out)
    const v = probe(out).streams.find((s: any) => s.codec_type === 'video')
    expect(v.width).toBe(1920)
    expect(v.codec_name).toBe('hevc')
  })

  it('360 -> plano con yaw animado y tiny planet', () => {
    const p = newProject('360')
    const E = asset('E', 'video', join(DIR, 'eq.mp4'), 3840, 1920, 4, false, true)
    p.assets.push(E)
    const v1 = p.tracks.find((t) => t.kind === 'video')!
    const c = newMediaClip(E, 0, 'video')
    c.out = 2
    c.view360!.yaw = { value: 0, keys: [{ t: 0, v: 0, ease: 'linear' }, { t: 2, v: 90, ease: 'linear' }] }
    const c2 = newMediaClip(E, 2, 'video')
    c2.out = 1.5
    c2.view360!.mode = 'tinyplanet'
    c2.view360!.pitch = P(-90)
    c2.view360!.fov = P(300)
    v1.clips.push(c, c2)
    p.subtitles.cues = []
    const out = join(DIR, 'out_360.mp4')
    run(p, 'vertical', 'social', out)
    expect(probe(out).streams[0].height).toBe(1920)
  })

  it('concat con fondo desenfocado y clips de distinto aspecto (SAR)', () => {
    const p = baseProject()
    const v1 = p.tracks.find((t) => t.kind === 'video' && t.name.endsWith('1'))!
    const [c1, c2] = v1.clips
    c1.effects.blurFill = true
    c1.fit = 'contain'
    c2.transitionIn = undefined
    c2.start = 4
    const out = join(DIR, 'out_sar.mp4')
    run(p, 'vertical', 'social', out)
    expect(existsSync(out)).toBe(true)
  })

  it('corte + corte + transición (concat seguido de xfade)', () => {
    const p = baseProject()
    const v1 = p.tracks.find((t) => t.kind === 'video' && t.name.endsWith('1'))!
    const A = p.assets.find((a) => a.id === 'A')!
    const B = p.assets.find((a) => a.id === 'B')!
    const c1 = newMediaClip(A, 0, 'video'); c1.out = 2
    const c2 = newMediaClip(B, 2, 'video'); c2.out = 2
    const c3 = newMediaClip(A, 3.6, 'video'); c3.in = 1; c3.out = 3; c3.transitionIn = { type: 'circleopen', duration: 0.4 }
    v1.clips = [c1, c2, c3]
    const out = join(DIR, 'out_concat_xfade.mp4')
    run(p, 'vertical', 'social', out)
    expect(existsSync(out)).toBe(true)
  })

  it('export 360 nativo', () => {
    const p = newProject('360n')
    p.outputs.push({ ...OUTPUT_PRESETS.find((o) => o.id === 'v360')! })
    const E = asset('E', 'video', join(DIR, 'eq.mp4'), 3840, 1920, 4, false, true)
    p.assets.push(E)
    const c = newMediaClip(E, 0, 'video')
    c.out = 1
    p.tracks.find((t) => t.kind === 'video')!.clips.push(c)
    const out = join(DIR, 'out_360native.mp4')
    run(p, 'v360', 'youtube_hq', out)
    const v = probe(out).streams[0]
    expect(v.width).toBe(3840)
    expect(v.height).toBe(1920)
  })

  it('360 animado (yaw+pitch+fov) coincide con v360 estático en un instante', () => {
    const p = newProject('360b')
    const E = asset('E', 'video', join(DIR, 'eq.mp4'), 3840, 1920, 4, false, true)
    p.assets.push(E)
    p.subtitles.cues = []
    const v1 = p.tracks.find((t) => t.kind === 'video')!
    const c = newMediaClip(E, 0, 'video')
    c.out = 2
    c.view360!.yaw = { value: 0, keys: [{ t: 0, v: 0, ease: 'linear' }, { t: 2, v: 90, ease: 'linear' }] }
    c.view360!.pitch = { value: 0, keys: [{ t: 0, v: 0, ease: 'linear' }, { t: 2, v: 20, ease: 'linear' }] }
    c.view360!.fov = { value: 100, keys: [{ t: 0, v: 100, ease: 'linear' }, { t: 2, v: 70, ease: 'linear' }] }
    v1.clips.push(c)
    const got = join(DIR, 'f360_anim.png')
    const env = { tmpDir: DIR, fontsDir: FONTS, rnnoiseModel: RNN, jobId: 'f360' }
    const r = buildFrame(p, 'vertical', 1.0, got, env)
    for (const f of r.files) writeFileSync(f.path, f.content)
    const res = spawnSync('ffmpeg', r.args, { encoding: 'utf8' })
    if (res.status !== 0) throw new Error(res.stderr.slice(-2000))
    // en t=1: yaw 45, pitch 10, fov 85
    const vf = (2 * Math.atan(Math.tan((85 * Math.PI) / 360) * (1920 / 1080)) * 180) / Math.PI
    const ref = join(DIR, 'f360_ref.png')
    ff(['-ss', '1.0', '-i', join(DIR, 'eq.mp4'), '-frames:v', '1', '-vf', `v360=input=e:output=flat:w=1080:h=1920:yaw=45:pitch=10:h_fov=85:v_fov=${vf.toFixed(3)}:interp=lanczos`, ref])
    const cmp = spawnSync('ffmpeg', ['-hide_banner', '-i', got, '-i', ref, '-lavfi', '[0:v]format=yuv420p[a];[1:v]format=yuv420p[b];[a][b]psnr', '-f', 'null', '-'], { encoding: 'utf8' })
    const m = /average:([\d.]+|inf)/.exec(cmp.stderr)
    const psnr = m ? (m[1] === 'inf' ? 99 : Number(m[1])) : 0
    expect(psnr).toBeGreaterThan(32)
  })

  it('fotograma PNG', () => {
    const p = baseProject()
    const out = join(DIR, 'frame.png')
    const env = { tmpDir: DIR, fontsDir: FONTS, rnnoiseModel: RNN, jobId: 'frame' }
    const r = buildFrame(p, 'vertical', 1.2, out, env)
    for (const f of r.files) writeFileSync(f.path, f.content)
    const res = spawnSync('ffmpeg', r.args, { encoding: 'utf8' })
    if (res.status !== 0) throw new Error(res.stderr.slice(-2000))
    expect(existsSync(out)).toBe(true)
  })

  it('GIF', () => {
    const p = baseProject()
    p.outputs.push({ ...OUTPUT_PRESETS.find((o) => o.id === 'square')! })
    const out = join(DIR, 'out.gif')
    run(p, 'square', 'gif', out)
    expect(existsSync(out)).toBe(true)
  }, 180000)
})
