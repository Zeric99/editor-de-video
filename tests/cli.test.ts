// Prueba la CLI compilada de punta a punta (sondeo, receta, fotogramas, exportación, errores).
import { describe, it, expect, beforeAll } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = resolve(__dirname, '..')
const HAS_TOOLS = existsSync(join(ROOT, 'tools', 'deepfilter', 'deep-filter.exe')) && existsSync(join(ROOT, 'tools', 'gyroflow', 'Gyroflow.exe'))
const CLI = join(ROOT, 'out', 'cli', 'index.mjs')
const DIR = join(tmpdir(), 'editor-video-tests', 'cli')

function cli(...args: string[]) {
  const r = spawnSync('node', [CLI, ...args], { encoding: 'utf8', cwd: DIR })
  return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) }
}

beforeAll(() => {
  execFileSync('npx', ['vite', 'build', '-c', 'vite.cli.config.mts', '--logLevel', 'error'], { cwd: ROOT, shell: true })
  mkdirSync(DIR, { recursive: true })
  const ff = (args: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...args])
  if (!existsSync(join(DIR, 'h.mp4')))
    ff(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=6', '-f', 'lavfi', '-i', 'sine=f=300:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(DIR, 'h.mp4')])
  if (!existsSync(join(DIR, 'v.mp4')))
    ff(['-f', 'lavfi', '-i', 'smptebars=s=720x1280:r=30:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(DIR, 'v.mp4')])
  // música con bombo a 120 BPM (primer golpe en 0.25 s) y vídeo tembloroso con ruido de viento
  if (!existsSync(join(DIR, 'drums.wav')))
    ff(['-f', 'lavfi', '-i', "aevalsrc='gte(t,0.25)*0.8*exp(-22*mod(t-0.25,0.5))*sin(2*PI*60*mod(t-0.25,0.5))':s=22050:d=12", '-f', 'lavfi', '-i', 'anoisesrc=c=pink:a=0.02:r=22050:d=12', '-filter_complex', 'amix=inputs=2:normalize=0', join(DIR, 'drums.wav')])
  if (!existsSync(join(DIR, 'shaky.mp4')))
    ff(['-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=5', '-f', 'lavfi', '-i', 'sine=f=220:r=48000:d=5', '-f', 'lavfi', '-i', 'anoisesrc=c=brown:a=0.3:r=48000:d=5',
      '-filter_complex', "[0:v]crop=1100:620:x='90+70*sin(t*9)':y='50+40*sin(t*13)':exact=1,scale=1280:720[v];[1:a][2:a]amix=inputs=2:normalize=0[a]",
      '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(DIR, 'shaky.mp4')])
  writeFileSync(join(DIR, 'subs.srt'), '1\n00:00:00,300 --> 00:00:02,000\nHola desde la receta\n\n2\n00:00:02,200 --> 00:00:03,500\nSegunda frase\n')
  writeFileSync(
    join(DIR, 'receta.json'),
    JSON.stringify({
      name: 'cli',
      outputs: ['vertical', 'horizontal'],
      clips: [
        { src: 'h.mp4', keep: [[0.5, 2.5], [3, 4.5]], fit: 'contain', effects: { blurFill: true } },
        { src: 'v.mp4', out: 2, transition: 'slideleft', framing: { horizontal: { scale: 1 } } }
      ],
      texts: [{ text: 'TÍTULO', preset: 'titulo', at: 0.1, dur: 2 }],
      subtitles: { srt: 'subs.srt', style: 'clasico' }
    })
  )
}, 180000)

describe('cli', () => {
  it('probe', () => {
    const r = cli('probe', 'h.mp4', 'v.mp4', '--json')
    expect(r.code).toBe(0)
    const [h, v] = r.json()
    expect(h.width).toBe(1280)
    expect(h.audio).toBe(true)
    expect(v.height).toBe(1280)
  })

  it('build + describe', () => {
    const r = cli('build', 'receta.json', '--json')
    expect(r.code, r.err).toBe(0)
    const j = r.json()
    expect(existsSync(j.project)).toBe(true)
    expect(j.segments.length).toBe(3)
    const d = cli('describe', j.project)
    expect(d.out).toMatch(/transición slideleft/)
    expect(d.out).toMatch(/2 frases/)
  })

  it('frames exactos con hoja', () => {
    const r = cli('frames', 'receta.json', '--t', '0.5,3.6', '--output', 'horizontal', '--json')
    expect(r.code, r.err).toBe(0)
    const j = r.json()
    expect(j.files.length).toBe(2)
    for (const f of j.files) expect(existsSync(f)).toBe(true)
    expect(existsSync(j.sheet)).toBe(true)
  })

  it('render de un tramo', () => {
    const r = cli('render', 'receta.json', '--outputs', 'vertical', '--range', '0-2', '--json')
    expect(r.code, r.err).toBe(0)
    const [res] = r.json()
    const p = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', res.file], { encoding: 'utf8' }))
    expect(p.streams[0].height).toBe(1920)
    expect(Number(p.format.duration)).toBeCloseTo(2, 0)
  }, 180000)

  it('BOM, tiempos "m:ss" con cutSilences y música en bucle', () => {
    writeFileSync(join(DIR, 'bom.json'), '\uFEFF' + JSON.stringify({
      outputs: ['vertical'],
      clips: [{ src: 'h.mp4', in: '0:01', out: '0:03', cutSilences: true, fadeOut: 0.3 }],
      audio: [{ src: 'drums.wav', in: 0, out: 0.8, loop: true, fadeOut: 0.2 }]
    }))
    const r = cli('build', 'bom.json', '--json')
    expect(r.code, r.err).toBe(0)
    const j = r.json()
    expect(j.segments[0].in).toBeGreaterThanOrEqual(1)
    expect(j.segments[j.segments.length - 1].out).toBeLessThanOrEqual(3)
    const p = JSON.parse(readFileSync(j.project, 'utf8'))
    const fades = p.tracks.filter((t: any) => t.kind === 'audio').flatMap((t: any) => t.clips).map((c: any) => c.audio.fadeOut)
    expect(fades.length).toBeGreaterThan(1)
    expect(fades.filter((x: number) => x > 0)).toEqual([0.2])
  })

  it('música que empieza después de acabar el archivo: error, no bucle infinito', () => {
    writeFileSync(join(DIR, 'bucle.json'), JSON.stringify({ clips: [{ src: 'h.mp4', out: 2 }], audio: [{ src: 'drums.wav', in: 999, loop: true }] }))
    const r = cli('build', 'bucle.json')
    expect(r.code).toBe(1)
    expect(r.err).toMatch(/audio\[0\]: el tramo/)
  })

  it('receta con errores: código 1 y mensaje útil', () => {
    writeFileSync(join(DIR, 'mala.json'), JSON.stringify({ clips: [{ src: 'h.mp4', transition: 'zas' }, { src: 'falta.mp4' }] }))
    const r = cli('build', 'mala.json')
    expect(r.code).toBe(1)
    expect(r.err).toMatch(/clips\[0\]\.transition: "zas" no válido/)
    expect(r.err).toMatch(/clips\[1\]\.src: no se pudo leer/)
  })

  it('beats: tempo y golpes', () => {
    const r = cli('beats', 'drums.wav', '--json')
    expect(r.code, r.err).toBe(0)
    const j = r.json()
    expect(Math.abs(j.bpm - 120)).toBeLessThan(2)
    for (const b of j.beats) expect(Math.abs(((b - 0.25) / 0.5) - Math.round((b - 0.25) / 0.5)) * 0.5).toBeLessThan(0.03)
  })

  it('cutToBeat + autoZoom: los cortes caen en golpes', () => {
    writeFileSync(join(DIR, 'ritmo.json'), JSON.stringify({
      outputs: ['vertical'],
      clips: [{ src: 'h.mp4', out: 1.9 }, { src: 'v.mp4', out: 1.3 }, { src: 'h.mp4', in: 2, out: 5.2 }],
      audio: [{ src: 'drums.wav' }],
      cutToBeat: { every: 2 },
      autoZoom: { amount: 0.2 }
    }))
    const r = cli('build', 'ritmo.json', '--json')
    expect(r.code, r.err).toBe(0)
    const ends = r.json().segments.map((s: { end: number }) => s.end)
    // rejilla cada 2 golpes: 0.25, 1.25, 2.25, 3.25...
    for (const e of ends) expect(Math.abs(e - 0.25 - Math.round(e - 0.25))).toBeLessThan(0.03)
    expect(ends.length).toBe(3)
    const d = cli('describe', r.json().project)
    expect(d.out).toMatch(/Zoom automático: \+20%/)
  })

  it.skipIf(!HAS_TOOLS)('voz limpia + estabilización con giroscopio', () => {
    writeFileSync(join(DIR, 'extras.json'), JSON.stringify({
      outputs: ['horizontal'],
      clips: [{ src: 'shaky.mp4', in: 0.5, out: 4.5, cleanVoice: true, effects: { gyro: 0.7 } }]
    }))
    const r = cli('render', 'extras.json', '--json')
    expect(r.code, r.err).toBe(0)
    expect(r.err).not.toMatch(/falló|no pudo/)
    const [res] = r.json()
    const p = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', res.file], { encoding: 'utf8' }))
    expect(p.streams.map((s: { codec_type: string }) => s.codec_type).sort()).toEqual(['audio', 'video'])
    expect(Number(p.format.duration)).toBeCloseTo(4, 0)
    const d = cli('describe', 'extras.json')
    expect(d.out).toMatch(/estabilizado giroscopio 0.7/)
    expect(d.out).toMatch(/voz limpia 1/)
    // la segunda exportación usa la caché: no vuelve a limpiar ni a estabilizar
    const again = cli('render', 'extras.json')
    expect(again.code, again.err).toBe(0)
    expect(again.err).not.toMatch(/Limpiando|Estabilizando|Gyroflow mide/)
  }, 300000)
})
