import type { TransitionType } from '@shared/types'

/**
 * Dibuja la transición entre dos capas (lienzos del tamaño de salida) imitando xfade de FFmpeg.
 * q: 0 = solo A, 1 = solo B.
 */
export function drawTransition(ctx: CanvasRenderingContext2D, A: HTMLCanvasElement, B: HTMLCanvasElement, type: TransitionType, q: number) {
  const W = ctx.canvas.width
  const H = ctx.canvas.height
  q = Math.max(0, Math.min(1, q))
  const clipRect = (x: number, y: number, w: number, h: number, img: HTMLCanvasElement) => {
    ctx.save()
    ctx.beginPath()
    ctx.rect(x, y, w, h)
    ctx.clip()
    ctx.drawImage(img, 0, 0)
    ctx.restore()
  }
  const z = Math.hypot(W / 2, H / 2)
  switch (type) {
    case 'fade':
    case 'dissolve':
      ctx.drawImage(A, 0, 0)
      ctx.globalAlpha = q
      ctx.drawImage(B, 0, 0)
      ctx.globalAlpha = 1
      break
    case 'fadeblack':
    case 'fadewhite': {
      ctx.drawImage(q < 0.5 ? A : B, 0, 0)
      ctx.fillStyle = type === 'fadeblack' ? '#000' : '#fff'
      ctx.globalAlpha = q < 0.5 ? q * 2 : (1 - q) * 2
      ctx.fillRect(0, 0, W, H)
      ctx.globalAlpha = 1
      break
    }
    case 'wipeleft':
    case 'smoothleft':
      ctx.drawImage(A, 0, 0)
      clipRect((1 - q) * W, 0, W, H, B)
      break
    case 'wiperight':
    case 'smoothright':
      ctx.drawImage(A, 0, 0)
      clipRect(0, 0, q * W, H, B)
      break
    case 'wipeup':
      ctx.drawImage(A, 0, 0)
      clipRect(0, (1 - q) * H, W, H, B)
      break
    case 'wipedown':
      ctx.drawImage(A, 0, 0)
      clipRect(0, 0, W, q * H, B)
      break
    case 'slideleft':
      ctx.drawImage(A, -q * W, 0)
      ctx.drawImage(B, (1 - q) * W, 0)
      break
    case 'slideright':
      ctx.drawImage(A, q * W, 0)
      ctx.drawImage(B, -(1 - q) * W, 0)
      break
    case 'slideup':
      ctx.drawImage(A, 0, -q * H)
      ctx.drawImage(B, 0, (1 - q) * H)
      break
    case 'slidedown':
      ctx.drawImage(A, 0, q * H)
      ctx.drawImage(B, 0, -(1 - q) * H)
      break
    case 'circleopen': {
      ctx.drawImage(A, 0, 0)
      const r = Math.max(0, (3 * q - 1) * z)
      ctx.save()
      ctx.beginPath()
      ctx.arc(W / 2, H / 2, r, 0, Math.PI * 2)
      ctx.clip()
      ctx.drawImage(B, 0, 0)
      ctx.restore()
      break
    }
    case 'circleclose': {
      ctx.drawImage(B, 0, 0)
      const r = Math.max(0, (2 - 3 * q) * z)
      ctx.save()
      ctx.beginPath()
      ctx.arc(W / 2, H / 2, r, 0, Math.PI * 2)
      ctx.clip()
      ctx.drawImage(A, 0, 0)
      ctx.restore()
      break
    }
    case 'zoomin': {
      ctx.drawImage(B, 0, 0)
      const s = 1 + q
      ctx.globalAlpha = 1 - q
      ctx.drawImage(A, (W - W * s) / 2, (H - H * s) / 2, W * s, H * s)
      ctx.globalAlpha = 1
      break
    }
    case 'radial': {
      ctx.drawImage(A, 0, 0)
      ctx.save()
      ctx.beginPath()
      ctx.moveTo(W / 2, H / 2)
      ctx.arc(W / 2, H / 2, z * 2, -Math.PI / 2, -Math.PI / 2 + q * Math.PI * 2)
      ctx.closePath()
      ctx.clip()
      ctx.drawImage(B, 0, 0)
      ctx.restore()
      break
    }
    default:
      ctx.drawImage(q < 0.5 ? A : B, 0, 0)
  }
}
