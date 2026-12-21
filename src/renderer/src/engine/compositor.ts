// Compositor de la preview: dibuja el timeline en un canvas a partir de los proxies,
// usando la misma matemática de animación (shared/anim) que el export.
import type { Asset, Clip, Effects, Output, Project } from '@shared/types'
import { clipDuration, clipEnd, clipStateAt, view360At } from '@shared/anim'
import { withAutoZoom } from '@shared/autozoom'
import { mediaUrl } from '../api'
import { V360Renderer } from './v360gl'
import { drawTransition } from './transitions'

interface MediaEl {
  el: HTMLVideoElement | HTMLAudioElement
  clipId: string
  lastSeek: number
  used: number // última vez que hizo falta
}

/** Vídeos que se conservan abiertos aunque el cabezal ya no esté cerca (cada uno ocupa un decodificador). */
const KEEP = 6
/** Cuánto se mantiene la imagen anterior mientras un vídeo carga o busca, en vez de un destello negro. */
const HOLD_MS = 1000

export class Compositor {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  layerA = document.createElement('canvas')
  layerB = document.createElement('canvas')
  media = new Map<string, MediaEl>()
  images = new Map<string, HTMLImageElement>()
  gl: V360Renderer | null = null
  onNeedRedraw: () => void = () => {}
  out!: Output
  W = 0
  H = 0
  k = 1
  private zoomed: { from: Project; to: Project } | null = null
  private holdSince = 0
  private holdTimer = 0

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d', { alpha: false })!
  }

  setOutput(o: Output, quality: number) {
    this.out = o
    const longSide = Math.round(1920 * quality)
    this.k = Math.min(1, longSide / Math.max(o.width, o.height))
    const W = Math.max(2, Math.round(o.width * this.k))
    const H = Math.max(2, Math.round(o.height * this.k))
    if (W !== this.W || H !== this.H) {
      this.holdSince = -HOLD_MS // al cambiar de tamaño el lienzo se borra: no hay imagen que mantener
      this.W = W
      this.H = H
      for (const c of [this.canvas, this.layerA, this.layerB]) {
        c.width = W
        c.height = H
      }
    }
  }

  private gl360(): V360Renderer | null {
    if (!this.gl) {
      try {
        this.gl = new V360Renderer()
      } catch {
        this.gl = null
      }
    }
    return this.gl
  }

  private image(path: string): HTMLImageElement {
    let im = this.images.get(path)
    if (!im) {
      im = new Image()
      im.crossOrigin = 'anonymous'
      im.onload = () => this.onNeedRedraw()
      im.src = mediaUrl(path)
      this.images.set(path, im)
    }
    return im
  }

  private mediaFor(c: Clip, a: Asset): MediaEl {
    let m = this.media.get(c.id)
    const src = mediaUrl(a.kind === 'audio' ? a.path : a.proxy ?? a.path)
    if (m && (m.el as any).__src !== src) {
      m.el.pause()
      m.el.removeAttribute('src')
      m.el.load()
      this.media.delete(c.id)
      m = undefined
    }
    if (!m) {
      const el = a.kind === 'audio' ? new Audio() : document.createElement('video')
      el.crossOrigin = 'anonymous'
      el.preload = 'auto'
      ;(el as any).__src = src
      el.src = src
      if (el instanceof HTMLVideoElement) {
        el.playsInline = true
        el.addEventListener('seeked', () => this.onNeedRedraw())
        el.addEventListener('loadeddata', () => this.onNeedRedraw())
        el.addEventListener('error', () => this.onNeedRedraw())
      }
      m = { el, clipId: c.id, lastSeek: 0, used: 0 }
      this.media.set(c.id, m)
    }
    return m
  }

  /** Sincroniza reproducción/búsqueda de todos los elementos con el tiempo del timeline. */
  sync(p: Project, t: number, playing: boolean) {
    const seen = new Set<string>()
    for (const track of p.tracks) {
      for (const c of track.clips) {
        if (c.kind !== 'media') continue
        const a = p.assets.find((x) => x.id === c.assetId)
        if (!a || a.kind === 'image') continue
        const end = clipEnd(c)
        const near = t >= c.start - 1.5 && t < end + 0.2
        if (!near) continue
        seen.add(c.id)
        const m = this.mediaFor(c, a)
        m.used = performance.now()
        const el = m.el
        const active = t >= c.start && t < end
        const target = c.in + (Math.max(0, t - c.start)) * c.speed
        // volumen con fundidos
        const tl = t - c.start
        const D = clipDuration(c)
        let g = c.audio.volume
        if (c.audio.fadeIn > 0) g *= Math.min(1, tl / c.audio.fadeIn)
        if (c.audio.fadeOut > 0) g *= Math.min(1, (D - tl) / c.audio.fadeOut)
        el.volume = Math.max(0, Math.min(1, g))
        el.muted = track.muted || c.audio.muted || !a.hasAudio
        el.playbackRate = Math.max(0.0625, Math.min(16, c.speed))
        if (active && playing) {
          // buscar vacía el decodificador (parón visible): solo si de verdad está fuera de sitio. Antes de cada corte el
          // clip siguiente ya está colocado en su inicio, así que arranca sin buscar.
          const off = Math.abs(el.currentTime - target)
          if (off > (el.paused ? 0.06 : 0.25) && !el.seeking) el.currentTime = target
          if (el.paused) void el.play().catch(() => {})
        } else {
          if (!el.paused) el.pause()
          const want = active ? target : c.in
          if (Math.abs(el.currentTime - want) > 0.02 && performance.now() - m.lastSeek > 30) {
            m.lastSeek = performance.now()
            el.currentTime = want
          }
        }
      }
    }
    const idle = [...this.media].filter(([id]) => !seen.has(id)).sort((x, y) => y[1].used - x[1].used)
    idle.forEach(([id, m], i) => {
      m.el.pause()
      if (i >= KEEP || !p.tracks.some((tr) => tr.clips.some((c) => c.id === id))) {
        m.el.removeAttribute('src')
        m.el.load()
        this.media.delete(id)
      }
    })
  }

  stopAll() {
    for (const m of this.media.values()) m.el.pause()
  }

  /** Proyecto con el zoom automático aplicado (se recalcula solo si el proyecto cambia). */
  private withZoom(p: Project): Project {
    if (this.zoomed?.from !== p) this.zoomed = { from: p, to: withAutoZoom(p) }
    return this.zoomed.to
  }

  /** ¿Algún vídeo que toca dibujar todavía no tiene imagen? (cargando o buscando) */
  private waiting(p: Project, t: number): boolean {
    for (const track of p.tracks) {
      if (track.kind !== 'video' || track.hidden) continue
      for (const c of track.clips) {
        if (c.kind !== 'media' || t < c.start || t >= clipEnd(c)) continue
        const el = this.media.get(c.id)?.el
        if (el instanceof HTMLVideoElement && el.readyState < 2 && !el.error) return true
      }
    }
    return false
  }

  draw(p: Project, t: number) {
    p = this.withZoom(p)
    if (this.waiting(p, t)) {
      const now = performance.now()
      if (!this.holdSince) this.holdSince = now
      if (now - this.holdSince < HOLD_MS) {
        clearTimeout(this.holdTimer)
        this.holdTimer = window.setTimeout(() => this.onNeedRedraw(), HOLD_MS)
        return
      }
    } else this.holdSince = 0
    const { ctx, W, H } = this
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    ctx.filter = 'none'
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, W, H)
    for (const track of [...p.tracks].reverse()) {
      if (track.kind !== 'video' || track.hidden) continue
      const act = track.clips.filter((c) => c.kind === 'media' && t >= c.start && t < clipEnd(c)).sort((a, b) => a.start - b.start)
      if (act.length >= 2) {
        const A = act[act.length - 2]
        const B = act[act.length - 1]
        const d = B.transitionIn?.duration ?? Math.max(0.001, clipEnd(A) - B.start)
        const la = this.layerA.getContext('2d')!
        const lb = this.layerB.getContext('2d')!
        la.clearRect(0, 0, W, H)
        lb.clearRect(0, 0, W, H)
        this.drawClip(la, p, A, t - A.start)
        this.drawClip(lb, p, B, t - B.start)
        drawTransition(ctx, this.layerA, this.layerB, B.transitionIn?.type ?? 'fade', (t - B.start) / d)
      } else if (act.length === 1) {
        this.drawClip(ctx, p, act[0], t - act[0].start)
      }
    }
  }

  private cssFilter(e: Effects): string {
    const f: string[] = []
    if (e.brightness) f.push(`brightness(${(1 + e.brightness * 1.4).toFixed(3)})`)
    if (e.contrast !== 1) f.push(`contrast(${e.contrast})`)
    if (e.saturation !== 1) f.push(`saturate(${e.saturation})`)
    if (e.grayscale) f.push('grayscale(1)')
    if (e.blur > 0) f.push(`blur(${((e.blur * Math.min(this.out.width, this.out.height)) / 1080) * this.k}px)`)
    return f.length ? f.join(' ') : 'none'
  }

  drawClip(ctx: CanvasRenderingContext2D, p: Project, c: Clip, tl: number) {
    const a = p.assets.find((x) => x.id === c.assetId)
    if (!a || a.kind === 'audio') return
    const { W, H, k } = this
    const OW = this.out.width
    const OH = this.out.height
    let src: CanvasImageSource
    let nw: number
    let nh: number
    if (a.kind === 'image') {
      const im = this.image(a.proxy ?? a.path)
      if (!im.complete || !im.naturalWidth) return
      src = im
      nw = im.naturalWidth
      nh = im.naturalHeight
    } else {
      const m = this.media.get(c.id)
      const v = m?.el as HTMLVideoElement | undefined
      if (!v || v.readyState < 2 || !v.videoWidth) return
      src = v
      nw = v.videoWidth
      nh = v.videoHeight
    }
    let lw = a.width || nw
    let lh = a.height || nh
    if (a.is360 && this.out.kind === '360') {
      ctx.drawImage(src, 0, 0, W, H)
      return
    }
    if (a.is360 && c.view360) {
      const gl = this.gl360()
      if (gl) {
        const v = view360At(c.view360, tl)
        src = gl.render(src as TexImageSource, W, H, c.view360.mode, v.yaw, v.pitch, v.roll, v.fov)
        nw = W
        nh = H
        lw = OW
        lh = OH
      }
    }
    const cr = c.crop
    const sx = cr.left * nw
    const sy = cr.top * nh
    const sW = nw * (1 - cr.left - cr.right)
    const sH = nh * (1 - cr.top - cr.bottom)
    const dw = lw * (1 - cr.left - cr.right)
    const dh = lh * (1 - cr.top - cr.bottom)
    if (sW <= 1 || sH <= 1) return
    const e = c.effects
    if (e.blurFill) {
      const cover = Math.max(OW / dw, OH / dh) * k
      const bw = dw * cover
      const bh = dh * cover
      ctx.save()
      ctx.filter = `blur(${((Math.min(OW, OH) / 30) * k).toFixed(1)}px) brightness(0.85)`
      ctx.drawImage(src, sx, sy, sW, sH, (W - bw) / 2, (H - bh) / 2, bw, bh)
      ctx.restore()
    }
    const fit = c.fit === 'cover' ? Math.max(OW / dw, OH / dh) : Math.min(OW / dw, OH / dh)
    const st = clipStateAt(c, this.out.id, tl)
    const w = dw * fit * st.scale * k
    const h = dh * fit * st.scale * k
    ctx.save()
    ctx.globalAlpha = st.opacity
    ctx.translate(W / 2 + st.x * W, H / 2 + st.y * H)
    ctx.rotate((st.rotation * Math.PI) / 180)
    ctx.scale(e.flipH ? -1 : 1, e.flipV ? -1 : 1)
    ctx.filter = this.cssFilter(e)
    ctx.drawImage(src, sx, sy, sW, sH, -w / 2, -h / 2, w, h)
    ctx.filter = 'none'
    if (Math.abs(e.temperature - 6500) > 50) {
      const warm = e.temperature < 6500
      const amt = Math.min(0.5, Math.abs(e.temperature - 6500) / 9000)
      ctx.globalCompositeOperation = 'soft-light'
      ctx.globalAlpha = st.opacity * amt * 1.6
      ctx.fillStyle = warm ? '#ff8a00' : '#0077ff'
      ctx.fillRect(-w / 2, -h / 2, w, h)
      ctx.globalCompositeOperation = 'source-over'
    }
    if (e.vignette > 0) {
      const g = ctx.createRadialGradient(0, 0, Math.min(w, h) * 0.25, 0, 0, Math.hypot(w, h) / 2)
      g.addColorStop(0, 'rgba(0,0,0,0)')
      g.addColorStop(1, `rgba(0,0,0,${0.35 + e.vignette * 0.6})`)
      ctx.globalAlpha = st.opacity
      ctx.fillStyle = g
      ctx.fillRect(-w / 2, -h / 2, w, h)
    }
    ctx.restore()
  }

  /** Rectángulo (en píxeles de preview) que ocupa un clip, para el gizmo de transformación. */
  clipRect(p: Project, c: Clip, tl: number) {
    p = this.withZoom(p)
    c = p.tracks.flatMap((t) => t.clips).find((x) => x.id === c.id) ?? c
    const a = p.assets.find((x) => x.id === c.assetId)
    if (!a || a.kind === 'audio') return null
    const OW = this.out.width
    const OH = this.out.height
    const is360flat = a.is360 && !!c.view360 && this.out.kind === 'flat'
    const lw = is360flat ? OW : a.width
    const lh = is360flat ? OH : a.height
    const dw = lw * (1 - c.crop.left - c.crop.right)
    const dh = lh * (1 - c.crop.top - c.crop.bottom)
    const fit = c.fit === 'cover' ? Math.max(OW / dw, OH / dh) : Math.min(OW / dw, OH / dh)
    const st = clipStateAt(c, this.out.id, tl)
    return { cx: this.W / 2 + st.x * this.W, cy: this.H / 2 + st.y * this.H, w: dw * fit * st.scale * this.k, h: dh * fit * st.scale * this.k, rot: st.rotation }
  }
}
