// Subtítulos y textos en la preview con JASSUB (libass en WebAssembly): mismo motor que el filtro ass de FFmpeg.
import JASSUB from 'jassub'
import { FONTS } from '@shared/defaults'
import { resUrl } from '../api'

export class SubsOverlay {
  inst: JASSUB | null = null
  ready = false
  last = ''
  failed = false

  // JASSUB transfiere el canvas a un worker (OffscreenCanvas): nunca cambiar canvas.width/height desde aquí.
  // Cuando cambia el tamaño en pantalla, se le pide que recalcule su resolución de render.
  private ro = new ResizeObserver(() => {
    if (this.inst && this.ready) void this.inst.resize(true).catch(() => {})
  })

  constructor(public canvas: HTMLCanvasElement) {
    this.ro.observe(canvas)
  }

  private ensure(initial: string) {
    if (this.inst || this.failed) return
    try {
      const availableFonts: Record<string, string> = {}
      for (const f of FONTS) availableFonts[f.name.toLowerCase()] = resUrl(`resources/fonts/${f.file}`)
      availableFonts['poppins bold'] = resUrl('resources/fonts/Poppins-Bold.ttf')
      availableFonts['montserrat black'] = resUrl('resources/fonts/Montserrat-Black.ttf')
      // Nota: libass en WASM no carga fuentes variables; usar siempre TTF estáticos por peso.
      this.inst = new JASSUB({
        canvas: this.canvas,
        subContent: initial,
        availableFonts,
        // precarga de todas las fuentes: con carga perezosa el primer fotograma sale con la fuente de reserva
        fonts: [...new Set(Object.values(availableFonts))],
        defaultFont: 'montserrat',
        queryFonts: false
      })
      this.inst.ready.then(() => {
        this.ready = true
      })
      this.last = initial
    } catch (e) {
      console.error('JASSUB', e)
      this.failed = true
    }
  }

  async setContent(ass: string) {
    if (!this.inst) {
      this.ensure(ass)
      return
    }
    if (ass === this.last) return
    this.last = ass
    await this.inst.ready
    await this.inst.renderer.setTrack(ass)
  }

  render(t: number, w: number, h: number) {
    if (!this.inst || !this.ready) return
    void this.inst.manualRender({ mediaTime: t, width: w, height: h, expectedDisplayTime: performance.now() }, true).catch(() => {})
  }

  destroy() {
    this.ro.disconnect()
    void this.inst?.destroy()
    this.inst = null
  }
}
