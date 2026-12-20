// Auto-reencuadre: detecta la cara principal con MediaPipe y crea keyframes de posición X/Y
// para el formato activo, de forma que la cara quede centrada en el lienzo.
import { FaceDetector, FilesetResolver } from '@mediapipe/tasks-vision'
import type { Keyframe } from '@shared/types'
import { clipDuration } from '@shared/anim'
import { getState } from '../store'
import { findClip } from '../ops'
import { mediaUrl, resUrl } from '../api'

let detector: FaceDetector | null = null

async function getDetector() {
  if (detector) return detector
  const fileset = await FilesetResolver.forVisionTasks(resUrl('node_modules/@mediapipe/tasks-vision/wasm'))
  detector = await FaceDetector.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: resUrl('resources/models/blaze_face_short_range.tflite'), delegate: 'GPU' },
    runningMode: 'IMAGE',
    minDetectionConfidence: 0.5
  })
  return detector
}

function seek(v: HTMLVideoElement, t: number) {
  return new Promise<void>((res) => {
    const h = () => {
      v.removeEventListener('seeked', h)
      res()
    }
    v.addEventListener('seeked', h)
    v.currentTime = t
  })
}

export async function autoReframe(clipId: string, onProgress: (x: number) => void): Promise<number> {
  const s = getState()
  const f = findClip(s.project, clipId)
  if (!f) return 0
  const c = f.clip
  const a = s.project.assets.find((x) => x.id === c.assetId)
  if (!a || a.kind !== 'video') return 0
  const out = s.project.outputs.find((o) => o.id === s.project.activeOutput)!
  const det = await getDetector()
  const v = document.createElement('video')
  v.crossOrigin = 'anonymous'
  v.muted = true
  v.src = mediaUrl(a.proxy ?? a.path)
  await new Promise<void>((res, rej) => {
    v.onloadeddata = () => res()
    v.onerror = () => rej(new Error('No se pudo abrir el vídeo'))
  })
  const canvas = document.createElement('canvas')
  canvas.width = v.videoWidth
  canvas.height = v.videoHeight
  const g = canvas.getContext('2d')!
  const D = clipDuration(c)
  const step = 0.4
  const samples: { t: number; cx: number; cy: number } | any[] = []
  for (let tl = 0; tl <= D; tl += step) {
    await seek(v, c.in + tl * c.speed)
    g.drawImage(v, 0, 0)
    const r = det.detect(canvas)
    const best = r.detections.sort((x, y) => (y.boundingBox!.width * y.boundingBox!.height) - (x.boundingBox!.width * x.boundingBox!.height))[0]
    if (best?.boundingBox) {
      const b = best.boundingBox
      samples.push({ t: tl, cx: (b.originX + b.width / 2) / canvas.width, cy: (b.originY + b.height * 0.45) / canvas.height })
    }
    onProgress(Math.min(1, tl / D))
  }
  v.removeAttribute('src')
  if (!samples.length) return 0
  // suavizado (media móvil) y conversión a desplazamiento del lienzo
  const sm = samples.map((p: any, i: number) => {
    const w = samples.slice(Math.max(0, i - 2), i + 3)
    return { t: p.t, cx: w.reduce((a: number, q: any) => a + q.cx, 0) / w.length, cy: w.reduce((a: number, q: any) => a + q.cy, 0) / w.length }
  })
  const lw = a.width * (1 - c.crop.left - c.crop.right)
  const lh = a.height * (1 - c.crop.top - c.crop.bottom)
  const keysX: Keyframe[] = []
  const keysY: Keyframe[] = []
  let lastX = Infinity
  s.commit((p) => {
    const cl = findClip(p, clipId)!.clip
    if (!cl.framing[out.id]) cl.framing[out.id] = structuredClone(cl.transform)
    const tr = cl.framing[out.id]
    cl.fit = 'cover'
    const sc = tr.scale.value || 1
    const fit = Math.max(out.width / lw, out.height / lh) * sc
    const w = lw * fit
    const h = lh * fit
    // límites para no dejar bordes negros
    const maxX = Math.max(0, (w - out.width) / 2 / out.width)
    const maxY = Math.max(0, (h - out.height) / 2 / out.height)
    for (const q of sm) {
      const x = Math.max(-maxX, Math.min(maxX, ((0.5 - q.cx) * w) / out.width))
      const y = Math.max(-maxY, Math.min(maxY, ((0.5 - q.cy) * h) / out.height))
      if (Math.abs(x - lastX) < 0.01 && keysX.length) continue
      lastX = x
      keysX.push({ t: q.t, v: Math.round(x * 1000) / 1000, ease: 'easeInOut' })
      keysY.push({ t: q.t, v: Math.round(y * 1000) / 1000, ease: 'easeInOut' })
    }
    tr.x = { value: keysX[0].v, keys: keysX }
    tr.y = { value: keysY[0].v, keys: keysY }
  })
  return keysX.length
}
