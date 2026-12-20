import { V360_FRAG, fovsFor } from '@shared/v360'

const VERT = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`

/** Renderiza un fotograma equirectangular a vista plana o estereográfica (misma matemática que v360). */
export class V360Renderer {
  canvas: HTMLCanvasElement
  gl: WebGL2RenderingContext
  prog: WebGLProgram
  tex: WebGLTexture
  loc: Record<string, WebGLUniformLocation | null> = {}

  constructor() {
    this.canvas = document.createElement('canvas')
    const gl = this.canvas.getContext('webgl2', { premultipliedAlpha: false, preserveDrawingBuffer: true })
    if (!gl) throw new Error('WebGL2 no disponible')
    this.gl = gl
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader')
      return s
    }
    const prog = gl.createProgram()!
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT))
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, V360_FRAG))
    gl.linkProgram(prog)
    this.prog = prog
    gl.useProgram(prog)
    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    const pl = gl.getAttribLocation(prog, 'p')
    gl.enableVertexAttribArray(pl)
    gl.vertexAttribPointer(pl, 2, gl.FLOAT, false, 0, 0)
    this.tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, this.tex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    for (const u of ['tex', 'res', 'hfov', 'vfov', 'ypr', 'mode']) this.loc[u] = gl.getUniformLocation(prog, u)
  }

  render(src: TexImageSource, w: number, h: number, mode: 'flat' | 'tinyplanet' | 'tunnel', yaw: number, pitch: number, roll: number, fov: number): HTMLCanvasElement {
    const gl = this.gl
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
    gl.viewport(0, 0, w, h)
    gl.useProgram(this.prog)
    gl.bindTexture(gl.TEXTURE_2D, this.tex)
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src)
    } catch {
      /* fotograma no listo */
    }
    const f = fovsFor(mode, fov, w, h)
    gl.uniform1i(this.loc.tex, 0)
    gl.uniform2f(this.loc.res, w, h)
    gl.uniform1f(this.loc.hfov, f.h)
    gl.uniform1f(this.loc.vfov, f.v)
    gl.uniform3f(this.loc.ypr, yaw, pitch, roll)
    gl.uniform1i(this.loc.mode, mode === 'flat' ? 0 : 1)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    return this.canvas
  }
}
