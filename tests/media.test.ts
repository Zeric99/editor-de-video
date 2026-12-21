// Importación: geometría de las fotos giradas, color de la fuente y proxies pedidos a la vez.
import { beforeAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { configurePaths } from '../src/main/paths'
import { probeAsset, processAsset } from '../src/main/media'
import { detectSilences } from '../src/main/ai'

const DIR = join(tmpdir(), 'editor-video-tests', 'media')
const ff = (...a: string[]) => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...a], { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(r.stderr)
}

beforeAll(() => {
  mkdirSync(DIR, { recursive: true })
  configurePaths({ root: resolve('.'), userData: DIR })
  const jpg = join(DIR, 'plana.jpg')
  ff('-f', 'lavfi', '-i', 'testsrc2=s=400x200', '-frames:v', '1', jpg)
  // EXIF mínimo con Orientation=6 (móvil en vertical)
  const tiff = Buffer.from('49492a000800000001001201030001000000060000000000000000', 'hex')
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]), body])
  const b = readFileSync(jpg)
  writeFileSync(join(DIR, 'movil.jpg'), Buffer.concat([b.subarray(0, 2), app1, b.subarray(2)]))
  ff('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=3', '-f', 'lavfi', '-i', 'sine=d=3', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(DIR, 'sd.mp4'))
}, 60000)

describe('importar', () => {
  it('una foto de móvil girada mide lo que se ve', async () => {
    const a = await probeAsset(join(DIR, 'movil.jpg'))
    expect([a.kind, a.width, a.height]).toEqual(['image', 200, 400])
    const b = await probeAsset(join(DIR, 'plana.jpg'))
    expect([b.width, b.height]).toEqual([400, 200])
  })

  it('un vídeo SD sin etiquetar se trata como BT.601 y su proxy sale en BT.709; dos peticiones a la vez no chocan', async () => {
    const a = await probeAsset(join(DIR, 'sd.mp4'))
    expect(a.color).toBe('bt601')
    const [x, y] = await Promise.all([processAsset(a, false), processAsset(a, false)])
    expect([x.status, y.status]).toEqual(['ready', 'ready'])
    expect(x.proxy).toBe(y.proxy)
    expect(existsSync(x.thumb!)).toBe(true)
    const tag = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_space', '-of', 'default=nk=1:nw=1', x.proxy!], { encoding: 'utf8' })
    expect(tag.stdout.trim()).toBe('bt709')
  })

  it('un archivo ilegible da un error, no "sin silencios"', async () => {
    await expect(detectSilences(join(DIR, 'nada.mp4'), 0, 1, -35, 0.5)).rejects.toThrow(/No se pudo leer/)
  })
})
