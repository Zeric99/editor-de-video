// Prueba la CLI compilada de punta a punta (sondeo, receta, fotogramas, exportación, errores).
import { describe, it, expect, beforeAll } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = resolve(__dirname, '..')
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

  it('receta con errores: código 1 y mensaje útil', () => {
    writeFileSync(join(DIR, 'mala.json'), JSON.stringify({ clips: [{ src: 'h.mp4', transition: 'zas' }, { src: 'falta.mp4' }] }))
    const r = cli('build', 'mala.json')
    expect(r.code).toBe(1)
    expect(r.err).toMatch(/clips\[0\]\.transition: "zas" no válido/)
    expect(r.err).toMatch(/clips\[1\]\.src: no se pudo leer/)
  })
})
