import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import type { Asset } from '../shared/types'
import { uid } from '../shared/defaults'
import { ffprobe, run, runBuffer } from './ffmpeg'
import { cacheDir } from './paths'

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif', '.heic', '.tif', '.tiff', '.insp'])
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus', '.wma'])

function fpsOf(s: any): number {
  const r = (s?.avg_frame_rate || s?.r_frame_rate || '30/1').split('/')
  const v = Number(r[0]) / Number(r[1] || 1)
  return Number.isFinite(v) && v > 0 && v < 1000 ? v : 30
}

function rotationOf(s: any): number {
  const sd = (s?.side_data_list || []).find((d: any) => d.rotation !== undefined)
  const r = sd ? Number(sd.rotation) : Number(s?.tags?.rotate || 0)
  return ((Math.round(r) % 360) + 360) % 360
}

export function assetCacheDir(path: string): string {
  let key = path
  try {
    const st = statSync(path)
    key += `|${st.size}|${st.mtimeMs}`
  } catch {
    /* noop */
  }
  const h = createHash('sha1').update(key).digest('hex').slice(0, 16)
  const d = join(cacheDir(), h)
  mkdirSync(d, { recursive: true })
  return d
}

/** Lee metadatos y devuelve el Asset (sin proxy todavía). */
export async function probeAsset(path: string): Promise<Asset> {
  const ext = extname(path).toLowerCase()
  const info = await ffprobe(path)
  const vstreams = (info.streams || []).filter((s: any) => s.codec_type === 'video' && !(s.disposition?.attached_pic === 1))
  const astreams = (info.streams || []).filter((s: any) => s.codec_type === 'audio')
  const v = vstreams[0]
  const duration = Number(info.format?.duration || v?.duration || 0)
  let kind: Asset['kind'] = 'video'
  if (!v || AUDIO_EXT.has(ext)) kind = 'audio'
  else if (IMAGE_EXT.has(ext) || (Number(v.nb_frames) === 1 && duration < 0.1) || ['png', 'mjpeg', 'webp', 'bmp', 'tiff'].includes(v.codec_name) && !(duration > 0.5)) kind = 'image'
  let width = Number(v?.width || 0)
  let height = Number(v?.height || 0)
  if (v && [90, 270].includes(rotationOf(v))) [width, height] = [height, width]
  const spherical = (v?.side_data_list || []).some((d: any) => /spherical/i.test(d.side_data_type || ''))
  let is360 = spherical || (width > 0 && Math.abs(width / height - 2) < 0.01 && width >= 2000)
  const asset: Asset = {
    id: uid('ast'),
    kind,
    name: basename(path),
    path,
    duration: kind === 'image' ? 5 : duration,
    width,
    height,
    fps: fpsOf(v),
    hasAudio: astreams.length > 0,
    vcodec: v?.codec_name,
    is360,
    status: 'processing'
  }
  // Crudo Insta360 (.insv / .insp): doble ojo de pez
  if (ext === '.insv' || ext === '.insp') {
    const files = [path]
    let dualStream = vstreams.length >= 2
    if (!dualStream && /_00_/.test(basename(path))) {
      const sib = join(dirname(path), basename(path).replace('_00_', '_10_'))
      if (existsSync(sib)) files.push(sib)
    }
    const sideBySide = !dualStream && files.length === 1
    const lensW = sideBySide ? width / 2 : width
    asset.is360 = true
    asset.raw360 = { files, dualStream, fov: 193, swap: false }
    asset.width = Math.round(lensW * 2)
    asset.height = Math.round(lensW)
    if (sideBySide) asset.raw360.files = [path]
    is360 = true
  }
  return asset
}

/** Filtro de cosido para un .insv: devuelve [inputs, filter] para ffmpeg. */
export function stitchArgs(a: Asset, ss?: number, t?: number): { inputs: string[]; filter: string } {
  const r = a.raw360!
  const pre = [...(ss !== undefined ? ['-ss', String(ss)] : []), ...(t !== undefined ? ['-t', String(t)] : [])]
  const v360 = `v360=input=dfisheye:output=e:ih_fov=${r.fov}:iv_fov=${r.fov}:w=${a.width}:h=${a.height}`
  if (r.dualStream) {
    const pair = r.swap ? '[0:v:1][0:v:0]' : '[0:v:0][0:v:1]'
    return { inputs: [...pre, '-i', r.files[0]], filter: `${pair}hstack,${v360}` }
  }
  if (r.files.length === 2) {
    const pair = r.swap ? '[1:v][0:v]' : '[0:v][1:v]'
    return { inputs: [...pre, '-i', r.files[0], ...pre, '-i', r.files[1]], filter: `${pair}hstack,${v360}` }
  }
  return { inputs: [...pre, '-i', r.files[0]], filter: `[0:v]${r.swap ? 'hflip,' : ''}${v360}` }
}

export interface ProcessCallbacks {
  onProgress?: (p: number) => void
}

/** Genera proxy de edición (H.264 ligero, GOP corto), miniatura, tira de fotogramas y forma de onda. */
export async function processAsset(a: Asset, nvenc: boolean, cb: ProcessCallbacks = {}): Promise<Asset> {
  const dir = assetCacheDir(a.path + (a.raw360 ? `|${a.raw360.fov}|${a.raw360.swap}` : ''))
  const out: Asset = { ...a }
  try {
    if (a.kind === 'video') {
      const proxy = join(dir, 'proxy.mp4')
      if (!existsSync(proxy)) {
        const tmp = join(dir, 'proxy.tmp.mp4')
        const scale = a.is360 ? 'scale=1920:960' : a.width >= a.height ? 'scale=-2:720' : 'scale=720:-2'
        let inputs: string[]
        let vf: string
        if (a.raw360) {
          const s = stitchArgs(a)
          inputs = s.inputs
          vf = `${s.filter},${scale}`
        } else {
          inputs = ['-i', a.path]
          vf = scale
        }
        const venc = nvenc
          ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '27', '-g', '15', '-bf', '0']
          : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-g', '15', '-bf', '0']
        const args = ['-hide_banner', '-y', '-nostats', '-progress', 'pipe:1', ...inputs, '-filter_complex', `${vf.startsWith('[') ? vf : `[0:v]${vf}`},fps=${Math.min(60, Math.round(a.fps))},format=yuv420p[v]`, '-map', '[v]', '-map', '0:a:0?', ...venc, '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-movflags', '+faststart', tmp]
        let r = await run('ffmpeg', args, { duration: a.duration, onProgress: (p) => cb.onProgress?.(p * 0.9) })
        if (r.code !== 0 && nvenc) {
          const cpu = args.map((x) => x)
          const i = cpu.indexOf('h264_nvenc')
          cpu.splice(i - 1, 10, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-g', '15', '-bf', '0')
          r = await run('ffmpeg', cpu, { duration: a.duration, onProgress: (p) => cb.onProgress?.(p * 0.9) })
        }
        if (r.code !== 0) throw new Error(r.stderr.slice(-1500))
        const { renameSync } = await import('node:fs')
        renameSync(tmp, proxy)
      }
      out.proxy = proxy
      const strip = join(dir, 'strip.jpg')
      if (!existsSync(strip)) {
        const step = Math.max(0.1, a.duration / 10)
        await run('ffmpeg', ['-hide_banner', '-y', '-i', proxy, '-vf', `fps=1/${step.toFixed(3)},scale=160:90:force_original_aspect_ratio=increase,crop=160:90,tile=10x1`, '-frames:v', '1', '-q:v', '4', strip])
      }
      out.thumb = strip
    } else if (a.kind === 'image') {
      const thumb = join(dir, 'thumb.jpg')
      if (!existsSync(thumb)) {
        if (a.raw360) {
          const s = stitchArgs(a)
          const flat = join(dir, 'stitched.jpg')
          await run('ffmpeg', ['-hide_banner', '-y', ...s.inputs, '-filter_complex', s.filter, '-frames:v', '1', '-q:v', '2', flat])
          out.proxy = flat
        }
        await run('ffmpeg', ['-hide_banner', '-y', '-i', out.proxy ?? a.path, '-vf', 'scale=320:-2', '-frames:v', '1', thumb])
      }
      if (a.raw360) out.proxy = join(dir, 'stitched.jpg')
      out.thumb = thumb
    }
    if (a.hasAudio) {
      const wf = join(dir, 'wave.json')
      if (!existsSync(wf)) {
        const src = a.raw360 ? a.raw360.files[0] : a.path
        const pcm = await runBuffer('ffmpeg', ['-hide_banner', '-v', 'error', '-i', src, '-map', '0:a:0', '-ac', '1', '-ar', '2000', '-f', 's16le', '-'])
        const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.length / 2))
        const per = 20 // 100 picos por segundo
        const peaks: number[] = []
        for (let i = 0; i < samples.length; i += per) {
          let m = 0
          for (let j = i; j < Math.min(samples.length, i + per); j++) m = Math.max(m, Math.abs(samples[j]))
          peaks.push(Math.round((m / 32768) * 1000) / 1000)
        }
        writeFileSync(wf, JSON.stringify(peaks))
      }
      out.waveform = wf
    }
    out.status = 'ready'
  } catch (e) {
    out.status = 'error'
    out.error = String((e as Error).message || e).slice(-800)
  }
  cb.onProgress?.(1)
  return out
}
