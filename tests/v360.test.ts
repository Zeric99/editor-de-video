import { describe, it, expect, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync } from 'node:fs'
import { rayFor, rotate, toEquirect, fovsFor } from '../src/shared/v360'

const EQ = join(tmpdir(), 'editor-video-tests', 'eq.mp4')
const EW = 3840, EH = 1920
let src: Buffer

function raw(vf: string, w: number, h: number): Buffer {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', EQ, '-frames:v', '1', '-vf', vf, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) throw new Error(String(r.stderr))
  expect(r.stdout.length).toBe(w * h * 3)
  return r.stdout
}

beforeAll(() => {
  if (!existsSync(EQ)) throw new Error('Ejecuta primero builder.test.ts (genera eq.mp4)')
  src = raw('null', EW, EH)
})

const cases: [string, number, number, number, 'flat' | 'tinyplanet' | 'tunnel', number][] = [
  ['yaw', 60, 0, 0, 'flat', 100],
  ['pitch', 0, 35, 0, 'flat', 100],
  ['roll', 0, 0, 25, 'flat', 100],
  ['combo', 120, -30, 15, 'flat', 90],
  ['combo2', -70, 50, -40, 'flat', 120],
  ['tiny', 0, -90, 0, 'tinyplanet', 300],
  ['tinyrot', 45, -80, 10, 'tinyplanet', 250]
]

describe('v360 JS == FFmpeg', () => {
  for (const [name, yaw, pitch, roll, mode, fov] of cases) {
    it(name, () => {
      const w = 96, h = 160
      const f = fovsFor(mode, fov, w, h)
      const out = mode === 'flat' ? 'flat' : 'sg'
      const ff = raw(`v360=input=e:output=${out}:w=${w}:h=${h}:yaw=${yaw}:pitch=${pitch}:roll=${roll}:h_fov=${f.h}:v_fov=${f.v}:interp=near`, w, h)
      let diff = 0
      for (let j = 0; j < h; j++)
        for (let i = 0; i < w; i++) {
          const X = (2 * i + 1) / w - 1
          const Y = (2 * j + 1) / h - 1
          const [u, v] = toEquirect(rotate(rayFor(X, Y, mode, f.h, f.v), yaw, pitch, roll))
          const sx = Math.min(EW - 1, Math.floor(u * EW))
          const sy = Math.min(EH - 1, Math.floor(v * EH))
          for (let c = 0; c < 3; c++) diff += Math.abs(src[(sy * EW + sx) * 3 + c] - ff[(j * w + i) * 3 + c])
        }
      const mean = diff / (w * h * 3)
      expect(mean).toBeLessThan(6)
    })
  }
})
