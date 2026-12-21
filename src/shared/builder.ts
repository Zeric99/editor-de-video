// Builder puro: Proyecto + salida + preset -> argumentos de FFmpeg y ficheros auxiliares (ASS, sendcmd, filtergraph).
// No toca disco: devuelve lo que hay que escribir. Es la pieza que garantiza la calidad del export.
//
// El tiempo se cuenta en fotogramas enteros: cada clip ocupa [inicio, fin) redondeados al fotograma, así dos clips
// pegados comparten siempre el mismo borde (redondear la duración por separado dejaba un fotograma negro en 1 de cada 8 cortes).
// Una "ventana" [f0, f1) permite renderizar solo un trozo del vídeo: la exportación se parte en tramos que se
// codifican en paralelo y se unen sin recomprimir, y un fotograma suelto no obliga a procesar todo lo anterior.
import type { Asset, Clip, ExportPreset, ExportRequest, Output, Project, Track } from './types'
import { channelExpr, clipChannels, clipEnd, evalChannel, isStatic, maxScale, view360At, windowCurves } from './anim'
import { buildAss, hasAssContent } from './ass'
import { withAutoZoom } from './autozoom'

/** Fuente sustituta de un clip (preparada antes de exportar): `offset` = segundo de la fuente original en que empieza el archivo. */
export interface SourceOverride {
  file: string
  offset: number
}

export interface BuildEnv {
  tmpDir: string // carpeta temporal (se escriben ass/sendcmd/graph)
  fontsDir: string
  rnnoiseModel: string
  jobId: string
  /** Vídeo estabilizado (Gyroflow) y audio limpio (DeepFilterNet) por id de clip. Los prepara src/main/prepare.ts. */
  sources?: { video?: Record<string, SourceOverride>; audio?: Record<string, SourceOverride> }
}

export interface SideFile {
  path: string
  content: string
}

export interface BuildResult {
  args: string[]
  files: SideFile[]
  duration: number
  graph: string
  usesNvenc: boolean
}

/** Escapa una ruta para usarla como valor de opción dentro de un filtergraph (entre comillas simples). */
export function fpath(p: string): string {
  return `'${p.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, '')}'`
}

const n = (v: number, d = 6) => (Math.abs(v) < 1e-9 ? '0' : Number(v.toFixed(d)).toString())
const join = (dir: string, f: string) => `${dir.replace(/[\\/]+$/, '')}/${f}`

export function projectDuration(p: Project): number {
  let d = 0
  for (const t of p.tracks) for (const c of t.clips) d = Math.max(d, clipEnd(c))
  if (p.subtitles.enabled) for (const c of p.subtitles.cues) d = Math.max(d, c.end)
  return Math.max(d, 0.1)
}

interface Ctx {
  p: Project
  o: Output
  fps: number
  W: number
  H: number
  inputs: string[][]
  graph: string[]
  files: SideFile[]
  env: BuildEnv
  label: number
}

/** Ventana de fotogramas [f0, f1) del vídeo final. */
export interface FrameWindow {
  f0: number
  f1: number
}

/** Trozo de un clip dentro de la ventana: `head` fotogramas después de su inicio, `n` fotogramas de largo. */
interface Piece {
  c: Clip
  a: Asset
  from: number // fotograma absoluto
  head: number
  n: number
  total: number // fotogramas del clip entero
}

/** Fotogramas [s, e) que ocupa un clip en el vídeo final. */
export function clipSpan(c: Clip, fps: number): { s: number; e: number } {
  const s = Math.round(c.start * fps)
  return { s, e: Math.max(s + 1, Math.round(clipEnd(c) * fps)) }
}

export const totalFrames = (p: Project, fps: number) => frames(projectDuration(p), fps)

const lbl = (cx: Ctx, pre: string) => `${pre}${cx.label++}`

function addInput(cx: Ctx, args: string[]): number {
  cx.inputs.push(args)
  return cx.inputs.length - 1
}

const frames = (sec: number, fps: number) => Math.max(1, Math.round(sec * fps))

/** Vuelta a YUV con la matriz de HD (sin esto FFmpeg usa la de TV antigua y los colores se desvían). */
const TO709 = 'scale=out_color_matrix=bt709:out_range=tv'
const TAG709 = 'setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709'

/** Lleva la fuente al color estándar de HD/redes (BT.709 SDR). También lo usan los proxies, para que la preview coincida. */
export function colorFilters(a: Asset): string[] {
  if (a.kind === 'image') return [TO709, TAG709]
  switch (a.color) {
    case 'bt601':
      return ['scale=in_color_matrix=bt601:out_color_matrix=bt709:out_range=tv', TAG709]
    case 'hlg':
    case 'pq':
      // HDR de móvil -> SDR (sin tonemap sale gris y lavado)
      return [
        // las etiquetas se fijan antes: muchos móviles las dejan incompletas y zscale se niega a convertir
        `setparams=color_trc=${a.color === 'hlg' ? 'arib-std-b67' : 'smpte2084'}:color_primaries=bt2020:colorspace=bt2020nc:range=tv`,
        'zscale=t=linear:npl=203',
        'format=gbrpf32le', 'zscale=p=bt709', 'tonemap=tonemap=mobius:param=0.5:desat=0:peak=5', 'zscale=t=bt709:m=bt709:r=tv', 'format=yuv420p', TAG709
      ]
    default:
      return [TAG709, TO709]
  }
}

function eqFilters(c: Clip): string[] {
  const e = c.effects
  const f: string[] = []
  if (e.flipH) f.push('hflip')
  if (e.flipV) f.push('vflip')
  if (e.brightness !== 0 || e.contrast !== 1 || e.saturation !== 1) {
    f.push(`eq=brightness=${n(e.brightness, 3)}:contrast=${n(e.contrast, 3)}:saturation=${n(e.saturation, 3)}`)
  }
  const rgb: string[] = []
  if (Math.abs(e.temperature - 6500) > 50) rgb.push(`colortemperature=temperature=${Math.round(e.temperature)}`)
  if (e.lut) rgb.push(`lut3d=file=${fpath(e.lut)}`)
  if (rgb.length) f.push(...rgb, TO709) // trabajan en RGB: la vuelta a YUV debe usar la matriz HD
  if (e.grayscale) f.push('hue=s=0')
  if (e.sharpen > 0) f.push(`unsharp=5:5:${n(e.sharpen, 2)}:5:5:0`)
  return f
}

/** Dimensiones de la fuente ya recortada / reproyectada que entra en la etapa de transformación. */
function sourceDims(cx: Ctx, c: Clip, a: Asset): { w: number; h: number; is360flat: boolean } {
  const is360flat = a.is360 && cx.o.kind === 'flat' && !!c.view360
  let w = is360flat ? cx.W : a.width
  let h = is360flat ? cx.H : a.height
  if (is360flat) {
    const k = Math.min(1, 2160 / Math.max(w, h))
    w = Math.round((w * k) / 2) * 2
    h = Math.round((h * k) / 2) * 2
  }
  const cr = c.crop
  w = Math.max(2, Math.round(w * (1 - cr.left - cr.right)))
  h = Math.max(2, Math.round(h * (1 - cr.top - cr.bottom)))
  return { w, h, is360flat }
}

function v360Filter(cx: Ctx, pc: Piece, inst: string): string {
  const { c, a } = pc
  const h0 = pc.head / cx.fps
  const v = c.view360!
  const { w, h } = sourceDims(cx, { ...c, crop: { left: 0, right: 0, top: 0, bottom: 0 } }, a)
  const out = v.mode === 'flat' ? 'flat' : 'sg'
  const st = view360At(v, h0)
  const fovs = (hf: number) => {
    if (v.mode === 'flat') {
      const hh = Math.min(hf, 170)
      const vf = (2 * Math.atan(Math.tan((hh * Math.PI) / 360) * (h / w)) * 180) / Math.PI
      return { h: hh, v: vf }
    }
    const hh = Math.min(hf, 359)
    const vf = Math.min(359, hh * (h / w))
    return { h: hh, v: vf }
  }
  const f0 = fovs(st.fov)
  const animated = [v.yaw, v.pitch, v.roll, v.fov].some((p) => p.keys && p.keys.length > 1)
  let pre = ''
  if (animated) {
    const lines: string[] = []
    // Cada comando reconstruye los mapas de v360 (caro): se envían solo los valores que cambian.
    // reset_rot=1 en las opciones hace que cada reconfiguración parta de la identidad con yaw/pitch/roll actuales
    // (sin él las rotaciones se acumulan entre comandos).
    let prev = { yaw: st.yaw, pitch: st.pitch, roll: st.roll, h: f0.h, v: f0.v }
    for (let i = 0; i <= pc.n; i++) {
      const t = i / cx.fps
      const s = view360At(v, h0 + t)
      const fv = fovs(s.fov)
      const cur = { yaw: s.yaw, pitch: s.pitch, roll: s.roll, h: fv.h, v: fv.v }
      const cmds: string[] = []
      if (Math.abs(cur.yaw - prev.yaw) > 1e-3) cmds.push(`${inst} yaw ${n(cur.yaw, 3)}`)
      if (Math.abs(cur.pitch - prev.pitch) > 1e-3) cmds.push(`${inst} pitch ${n(cur.pitch, 3)}`)
      if (Math.abs(cur.roll - prev.roll) > 1e-3) cmds.push(`${inst} roll ${n(cur.roll, 3)}`)
      if (Math.abs(cur.h - prev.h) > 1e-3 || Math.abs(cur.v - prev.v) > 1e-3) cmds.push(`${inst} h_fov ${n(cur.h, 3)}`, `${inst} v_fov ${n(cur.v, 3)}`)
      if (cmds.length) lines.push(`${n(t, 4)} ${cmds.join(', ')};`)
      prev = cur
    }
    if (lines.length) {
      const file = join(cx.env.tmpDir, `${cx.env.jobId}_${inst.replace('@', '_')}.cmd`)
      cx.files.push({ path: file, content: lines.join('\n') + '\n' })
      pre = `sendcmd=f=${fpath(file)},`
    }
  }
  return `${pre}${inst}=input=e:output=${out}:w=${w}:h=${h}:yaw=${n(st.yaw, 3)}:pitch=${n(st.pitch, 3)}:roll=${n(st.roll, 3)}:h_fov=${n(f0.h, 3)}:v_fov=${n(f0.v, 3)}:reset_rot=1:interp=lanczos`
}

/** Entrada(s) de FFmpeg de un trozo de clip. Devuelve la etiqueta de origen y los filtros de tiempo. */
function clipInput(cx: Ctx, pc: Piece): { src: string; time: string[] } {
  const { c, a } = pc
  const fps = cx.fps
  if (a.kind === 'image') {
    const k = addInput(cx, ['-loop', '1', '-framerate', String(fps), '-t', n((pc.n + 1) / fps, 4), '-i', a.raw360 && a.proxy ? a.proxy : a.path])
    return { src: `[${k}:v]`, time: [] }
  }
  const ov = a.raw360 ? undefined : cx.env.sources?.video?.[c.id]
  const at = Math.max(0, c.in + (pc.head / fps) * c.speed - (ov?.offset ?? 0))
  // dentro de un clip se lee un poco antes para que el trozo empiece con el mismo fotograma que sin partir
  const lead = pc.head > 0 ? Math.min(at, 2.5 / (a.fps || 30)) : 0
  const inp = (file: string) => {
    const threads = cx.inputs.length > 6 ? ['-threads', '2'] : [] // muchos decodificadores a la vez agotan la memoria
    return addInput(cx, [...threads, '-ss', n(at - lead), '-t', n((pc.n / fps) * c.speed + lead + 2 / fps, 4), '-i', file])
  }
  // el tiempo cuenta desde el punto de entrada (no desde el primer fotograma): si la imagen empieza tarde, no se adelanta
  const time = [
    // +1 ms: cuando un instante cae justo entre dos fotogramas de la fuente, que el desempate sea siempre el mismo
    `setpts=(PTS+(0.001-${n(lead)})/TB)/${n(c.speed)}`,
    `fps=${fps}:start_time=0`
  ]
  if (!a.raw360) return { src: `[${inp(ov?.file ?? a.path)}:v]`, time }
  const r = a.raw360
  const st = lbl(cx, 'st')
  const v360 = `v360=input=dfisheye:output=e:ih_fov=${n(r.fov)}:iv_fov=${n(r.fov)}:w=${a.width}:h=${a.height}`
  if (r.dualStream || r.files.length === 2) {
    const k = inp(r.files[0])
    const pair = r.dualStream ? [`[${k}:v:0]`, `[${k}:v:1]`] : [`[${k}:v]`, `[${inp(r.files[1])}:v]`]
    if (r.swap) pair.reverse()
    cx.graph.push(`${pair[0]}${pair[1]}hstack,${v360}[${st}]`)
  } else {
    cx.graph.push(`[${inp(r.files[0])}:v]${r.swap ? 'hflip,' : ''}${v360}[${st}]`)
  }
  return { src: `[${st}]`, time }
}

/**
 * Cadena de un trozo de clip -> lienzo WxH de `n` fotogramas exactos. Devuelve la etiqueta.
 * `opaque`: es la capa de abajo, se compone directamente sobre negro sin canal alfa (mucho más rápido).
 */
function clipVideo(cx: Ctx, pc: Piece, opaque: boolean): string {
  const { c, a, n: N } = pc
  const { W, H, fps } = cx
  const bgFmt = opaque ? 'yuv420p' : 'yuva420p'
  const bgColor = opaque ? 'black' : 'black@0.0'
  const end = `trim=end_frame=${N},setpts=PTS-STARTPTS,settb=1/${fps},setsar=1`
  const { src, time } = clipInput(cx, pc)
  const f: string[] = [...time]
  if (c.effects.stabilize && a.kind === 'video') f.push('deshake')
  f.push(...colorFilters(a))
  // si la fuente se acaba antes de tiempo se mantiene el último fotograma: el clip nunca queda corto (desincronizaría lo que sigue)
  if (a.kind !== 'image') f.push('tpad=stop=-1:stop_mode=clone')

  const id = cx.label++
  const dims = sourceDims(cx, c, a)
  const passthrough360 = a.is360 && cx.o.kind === '360'
  if (passthrough360) f.push(`scale=${W}:${H}`)
  else if (dims.is360flat) f.push(v360Filter(cx, pc, `v360@v${id}`))
  const cr = c.crop
  if (cr.left + cr.right + cr.top + cr.bottom > 0) {
    f.push(`crop=iw*${n(1 - cr.left - cr.right)}:ih*${n(1 - cr.top - cr.bottom)}:iw*${n(cr.left)}:ih*${n(cr.top)}`)
  }
  f.push(...eqFilters(c))

  // --- transformación, en el tiempo local del clip (T) y solo lo que pasa dentro del trozo
  const h0 = pc.head / fps
  const h1 = h0 + (N - 1) / fps
  const T = pc.head ? `(t+${n(h0)})` : 't'
  const all = clipChannels(c, cx.o.id)
  const ch = {
    x: windowCurves(all.x, h0, h1), y: windowCurves(all.y, h0, h1), scale: windowCurves(all.scale, h0, h1),
    rotation: windowCurves(all.rotation, h0, h1), opacity: windowCurves(all.opacity, h0, h1)
  }
  const fit = c.fit === 'cover' ? Math.max(W / dims.w, H / dims.h) : Math.min(W / dims.w, H / dims.h)
  const w0 = dims.w * fit
  const h0px = dims.h * fit
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2)
  const S = channelExpr(ch.scale, T, 'mul')
  const scaleStatic = isStatic(ch.scale)
  const s0 = evalChannel(ch.scale, h0, 'mul')
  const rot0 = evalChannel(ch.rotation, h0, 'sum')
  const hasRot = !(isStatic(ch.rotation) && Math.abs(rot0) < 1e-6)
  const posStatic = isStatic(ch.x) && isStatic(ch.y)
  const opStatic = isStatic(ch.opacity)
  const op0 = Math.max(0, Math.min(1, evalChannel(ch.opacity, h0, 'mul')))

  // efectos que dependen del tamaño de salida
  const post: string[] = []
  if (c.effects.blur > 0) post.push(`gblur=sigma=${n((c.effects.blur * Math.min(W, H)) / 1080, 2)}`)
  if (c.effects.vignette > 0) post.push(`vignette=angle=${n(0.2 + c.effects.vignette * 0.9, 3)}`)

  const out = lbl(cx, 'cv')
  const mayHaveAlpha = a.kind === 'image'
  const srcEnd = c.in + ((pc.head + N) / fps) * c.speed

  // --- camino directo: el clip tapa todo el lienzo y está quieto -> escalar y recortar, sin componer
  // (cerca del final del archivo podría no quedar ni un fotograma: ahí se compone sobre el fondo, que siempre dura lo justo)
  const enough = a.kind === 'image' || srcEnd < (a.videoDuration ?? a.duration) - 1
  if (enough && !mayHaveAlpha && !hasRot && scaleStatic && posStatic && opStatic && op0 > 0.999) {
    const w = passthrough360 ? W : even(w0 * s0)
    const h = passthrough360 ? H : even(h0px * s0)
    const x = passthrough360 ? 0 : W / 2 + evalChannel(ch.x, h0, 'sum') * W - w / 2
    const y = passthrough360 ? 0 : H / 2 + evalChannel(ch.y, h0, 'sum') * H - h / 2
    if (x <= 0 && y <= 0 && x + w >= W && y + h >= H) {
      const tf = [...f, ...post]
      if (!passthrough360) tf.push(`scale=w=${w}:h=${h}:flags=lanczos`)
      if (w !== W || h !== H) tf.push(`crop=${W}:${H}:${n(-x, 2)}:${n(-y, 2)}`)
      cx.graph.push(`${src}${tf.join(',')},format=${bgFmt},${end}[${out}]`)
      return out
    }
  }

  // --- camino general: fondo (transparente, negro o desenfocado) + clip transformado encima
  const fgIn = lbl(cx, 'fi')
  const bgLabel = lbl(cx, 'bg')
  if (c.effects.blurFill && !passthrough360) {
    const pre = lbl(cx, 'pr')
    const bgsrc = lbl(cx, 'bs')
    // desenfocar a 1/4 de tamaño se ve igual y es muchísimo más rápido
    const bw = even(W / 4)
    const bh = even(H / 4)
    cx.graph.push(`${src}${f.join(',')},split[${pre}][${bgsrc}]`)
    cx.graph.push(
      `[${bgsrc}]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},gblur=sigma=${n(Math.min(W, H) / 120, 2)},eq=brightness=-0.08,scale=${W}:${H}:flags=bicubic,format=${bgFmt},${end}[${bgLabel}]`
    )
    cx.graph.push(`[${pre}]null[${fgIn}]`)
  } else {
    cx.graph.push(`color=c=${bgColor}:s=${W}x${H}:r=${fps},format=${bgFmt},${TAG709},trim=end_frame=${N},settb=1/${fps},setsar=1[${bgLabel}]`)
    cx.graph.push(`${src}${f.join(',')}[${fgIn}]`)
  }
  const needAlpha = mayHaveAlpha || hasRot || !opStatic || op0 <= 0.999
  const fgFmt = needAlpha ? 'format=yuva420p' : 'format=yuv420p'

  if (passthrough360) {
    cx.graph.push(`[${bgLabel}][${fgIn}]overlay=0:0:format=auto:eof_action=repeat,format=${bgFmt},${end}[${out}]`)
    return out
  }

  const tf: string[] = [fgFmt, ...post]
  if (!hasRot) {
    if (scaleStatic) tf.push(`scale=w=${even(w0 * s0)}:h=${even(h0px * s0)}:flags=lanczos`)
    else tf.push(`scale=w='max(2,trunc(${n(w0)}*(${S})/2+0.001)*2)':h='max(2,trunc(${n(h0px)}*(${S})/2+0.001)*2)':eval=frame:flags=bicubic`)
  } else {
    const ms = maxScale(c, cx.o.id, fps)
    const pw = even(w0 * ms)
    const ph = even(h0px * ms)
    const diag = Math.ceil(Math.hypot(pw, ph) / 2) * 2
    tf.push(`scale=w=${pw}:h=${ph}:flags=lanczos`)
    // ojo: c=none no es transparente, es "no limpiar": al girar quedarían restos de los fotogramas anteriores
    tf.push(`rotate=a='(${channelExpr(ch.rotation, T, 'sum')})*PI/180':ow=${diag}:oh=${diag}:c=black@0`)
    if (!scaleStatic || Math.abs(s0 - ms) > 1e-6) {
      tf.push(`scale=w='max(2,trunc(iw*(${S})/${n(ms)}/2+0.001)*2)':h='max(2,trunc(ih*(${S})/${n(ms)}/2+0.001)*2)':eval=frame:flags=bicubic`)
    }
  }

  // opacidad
  if (opStatic) {
    if (op0 <= 0.999) tf.push(`lutyuv=a=val*${n(op0, 4)}`)
  } else {
    const inst = `lutyuv@op${id}`
    const lines: string[] = []
    let last = op0
    for (let i = 1; i < N; i++) {
      const v = Math.max(0, Math.min(1, evalChannel(ch.opacity, h0 + i / fps, 'mul')))
      if (Math.abs(v - last) > 0.002 || (v !== last && (v === 0 || v === 1))) {
        // medio fotograma antes: el redondeo no puede retrasar la orden al fotograma siguiente
        lines.push(`${n((i - 0.5) / fps, 5)} ${inst} a val*${n(v, 4)};`)
        last = v
      }
    }
    const file = join(cx.env.tmpDir, `${cx.env.jobId}_op${id}.cmd`)
    cx.files.push({ path: file, content: lines.join('\n') + '\n' })
    if (lines.length) tf.push(`sendcmd=f=${fpath(file)}`)
    tf.push(`${inst}=a=val*${n(op0, 4)}`)
  }

  const fg = lbl(cx, 'fg')
  cx.graph.push(`[${fgIn}]${tf.join(',')}[${fg}]`)
  const xs = isStatic(ch.x) ? n(evalChannel(ch.x, h0, 'sum')) : `(${channelExpr(ch.x, T, 'sum')})`
  const ys = isStatic(ch.y) ? n(evalChannel(ch.y, h0, 'sum')) : `(${channelExpr(ch.y, T, 'sum')})`
  cx.graph.push(
    `[${bgLabel}][${fg}]overlay=x='W/2+${xs}*W-w/2+0.01':y='H/2+${ys}*H-h/2+0.01':eval=frame:format=auto:eof_action=repeat,format=${bgFmt},${end}[${out}]`
  )
  return out
}

function gap(cx: Ctx, N: number, opaque: boolean): string {
  const l = lbl(cx, 'gp')
  cx.graph.push(`color=c=${opaque ? 'black' : 'black@0.0'}:s=${cx.W}x${cx.H}:r=${cx.fps},format=${opaque ? 'yuv420p' : 'yuva420p'},${TAG709},trim=end_frame=${N},settb=1/${cx.fps},setsar=1[${l}]`)
  return l
}

const visualClips = (p: Project, t: Track) =>
  t.clips
    .filter((c) => c.kind === 'media' && !!p.assets.find((x) => x.id === c.assetId && x.kind !== 'audio'))
    .sort((a, b) => a.start - b.start)

/** Trozos de los clips de una pista que caen dentro de la ventana. */
function trackPieces(cx: Ctx, t: Track, w: FrameWindow): Piece[] {
  const out: Piece[] = []
  for (const c of visualClips(cx.p, t)) {
    const { s, e } = clipSpan(c, cx.fps)
    if (e <= w.f0 || s >= w.f1) continue
    const from = Math.max(s, w.f0)
    out.push({ c, a: cx.p.assets.find((x) => x.id === c.assetId)!, from, head: from - s, n: Math.min(e, w.f1) - from, total: e - s })
  }
  return out
}

/** Secuencia una pista de vídeo en un único stream WxH que dura exactamente la ventana. */
function trackVideo(cx: Ctx, pieces: Piece[], w: FrameWindow, opaque: boolean): string {
  const fps = cx.fps
  let run: string[] = [] // tramos pegados pendientes de unir
  let len = 0 // fotogramas acumulados
  const flush = (): string => {
    if (run.length === 1) return run[0]
    const l = lbl(cx, 'sq')
    cx.graph.push(`${run.map((x) => `[${x}]`).join('')}concat=n=${run.length}:v=1:a=0,settb=1/${fps},fps=${fps}[${l}]`)
    return l
  }
  for (const pc of pieces) {
    const at = pc.from - w.f0
    if (at > len) {
      run.push(gap(cx, at - len, opaque))
      len = at
    }
    const cl = clipVideo(cx, pc, opaque)
    const d = Math.min(len - at, pc.n, len)
    if (d > 0) {
      const l = lbl(cx, 'xf')
      const prev = flush()
      cx.graph.push(`[${prev}][${cl}]xfade=transition=${pc.c.transitionIn?.type ?? 'fade'}:duration=${n(d / fps)}:offset=${n((len - d) / fps)},settb=1/${fps}[${l}]`)
      run = [l]
      len += pc.n - d
    } else {
      run.push(cl)
      len += pc.n
    }
  }
  const N = w.f1 - w.f0
  if (len < N) run.push(gap(cx, N - len, opaque))
  const out = lbl(cx, 'tk')
  cx.graph.push(`[${flush()}]trim=end_frame=${N}[${out}]`)
  return out
}

function atempoChain(speed: number): string[] {
  const f: string[] = []
  let s = speed
  while (s > 2) {
    f.push('atempo=2')
    s /= 2
  }
  while (s < 0.5) {
    f.push('atempo=0.5')
    s /= 0.5
  }
  if (Math.abs(s - 1) > 1e-6) f.push(`atempo=${n(s, 5)}`)
  return f
}

// ---------------------------------------------------------------- audio

/** Entrada de la mezcla: un clip, o una mezcla parcial ya renderizada. */
interface AudioItem {
  at: number // fotograma absoluto en que empieza
  input: string[]
  filters: string[]
}

/** Un proceso de FFmpeg que deja un WAV (los proyectos con cientos de cortes se mezclan por tandas). */
export interface AudioStage {
  args: string[]
  files: SideFile[]
  file: string
}

const AUDIO_BATCH = 40
/**
 * Ajusta el audio a una duración exacta. El relleno va siempre acotado: con `apad` infinito FFmpeg 9 se queda a veces
 * sin terminar (1 de cada 4 mezclas con ducking) y llena el disco de silencio.
 */
const fitAudio = (d: string) => `apad=whole_dur=${d},atrim=duration=${d}`
/** Fundido inaudible en los cortes de audio: sin él, cortar a mitad de una onda suena a "clic". */
const DECLICK = 0.004

function audioItems(p: Project, env: BuildEnv, fps: number): { voices: AudioItem[]; music: AudioItem[] } {
  const voices: AudioItem[] = []
  const music: AudioItem[] = []
  for (const t of p.tracks) {
    if (t.muted || t.kind === 'text') continue
    const sorted = t.clips.filter((c) => c.kind === 'media').sort((a, b) => a.start - b.start)
    sorted.forEach((c, i) => {
      const a = p.assets.find((x) => x.id === c.assetId)
      if (!a || !a.hasAudio || c.audio.muted || c.audio.volume <= 0) return
      const { s, e } = clipSpan(c, fps)
      const D = (e - s) / fps
      const ov = env.sources?.audio?.[c.id]
      const src = ov?.file ?? (a.raw360 ? a.raw360.files[0] : a.path)
      const input = ['-ss', n(Math.max(0, c.in - (ov?.offset ?? 0)), 4), '-t', n(D * c.speed + 0.05, 4), '-i', src]
      // async+first_pts: si el audio del archivo empieza tarde o tiene saltos, se rellena con silencio y sigue sincronizado
      const f: string[] = ['aresample=48000:async=1:first_pts=0', 'aformat=sample_fmts=fltp:channel_layouts=stereo']
      f.push(...atempoChain(c.speed))
      const clean = (c.audio.cleanVoice ?? 0) > 0
      // voz limpia: quita retumbe de viento/motor por debajo de la voz; si DeepFilterNet no está, RNNoise hace lo que puede
      if (clean) f.push('highpass=f=80')
      if (c.audio.denoise || (clean && !ov)) f.push(`arnndn=m=${fpath(env.rnnoiseModel)}`)
      if (Math.abs(c.audio.volume - 1) > 1e-3) f.push(`volume=${n(c.audio.volume, 3)}`)
      const pv = sorted[i - 1]
      const nx = sorted[i + 1]
      const joins = (x?: Clip, y?: Clip) => !!x && !!y && x.assetId === y.assetId && x.speed === y.speed && Math.abs(x.out - y.in) < 0.002 && Math.abs(clipEnd(x) - y.start) < 0.002
      let fi = Math.max(c.audio.fadeIn, joins(pv, c) ? 0 : DECLICK)
      let fo = Math.max(c.audio.fadeOut, joins(c, nx) ? 0 : DECLICK)
      if (c.transitionIn && i > 0) fi = Math.max(fi, c.transitionIn.duration)
      if (nx && nx.transitionIn && nx.start < clipEnd(c)) fo = Math.max(fo, nx.transitionIn.duration)
      if (fi > 0) f.push(`afade=t=in:st=0:d=${n(Math.min(fi, D), 4)}`)
      if (fo > 0) f.push(`afade=t=out:st=${n(Math.max(0, D - fo), 4)}:d=${n(Math.min(fo, D), 4)}`)
      f.push(fitAudio(n(D)))
      ;(t.kind === 'audio' ? music : voices).push({ at: s, input, filters: f })
    })
  }
  return { voices, music }
}

/** Mezcla `items` (retrasados respecto a `base`). Devuelve la etiqueta. */
function mixItems(cx: Ctx, items: AudioItem[], base: number): string {
  const ls = items.map((it) => {
    const k = addInput(cx, it.input)
    const smp = Math.round(((it.at - base) / cx.fps) * 48000)
    const l = lbl(cx, 'au')
    cx.graph.push(`[${k}:a]${[...it.filters, ...(smp > 0 ? [`adelay=delays=${smp}S:all=1`] : [])].join(',') || 'anull'}[${l}]`)
    return l
  })
  if (ls.length === 1) return ls[0]
  const l = lbl(cx, 'mx')
  cx.graph.push(`${ls.map((x) => `[${x}]`).join('')}amix=inputs=${ls.length}:normalize=0:duration=longest[${l}]`)
  return l
}

function audioGraph(cx: Ctx, items: { voices: AudioItem[]; music: AudioItem[] }, NT: number): string {
  const { voices, music } = items
  let final: string
  if (!voices.length && !music.length) {
    final = lbl(cx, 'sil')
    cx.graph.push(`anullsrc=r=48000:cl=stereo:d=${n(NT / cx.fps)}[${final}]`)
  } else if (cx.p.audio.ducking && voices.length && music.length) {
    const v = mixItems(cx, voices, 0)
    const m = mixItems(cx, music, 0)
    const v1 = lbl(cx, 'vs'), v2 = lbl(cx, 'vs'), dk = lbl(cx, 'dk'), l = lbl(cx, 'mx')
    // apad: el compresor termina con la entrada más corta; sin él la música se cortaba al acabar la última voz
    cx.graph.push(`[${v}]${fitAudio(n(NT / cx.fps))},asplit[${v1}][${v2}]`)
    const ratio = n(2 + cx.p.audio.duckAmount * 18, 2)
    cx.graph.push(`[${m}][${v2}]sidechaincompress=threshold=0.02:ratio=${ratio}:attack=40:release=450[${dk}]`)
    cx.graph.push(`[${v1}][${dk}]amix=inputs=2:normalize=0:duration=longest[${l}]`)
    final = l
  } else final = mixItems(cx, [...voices, ...music], 0)
  const out = lbl(cx, 'aout')
  cx.graph.push(`[${final}]${fitAudio(n(NT / cx.fps))}[${out}]`)
  return out
}

const newCtx = (p: Project, o: Output, fps: number, env: BuildEnv): Ctx => ({ p, o, fps, W: o.width, H: o.height, inputs: [], graph: [], files: [], env, label: 0 })
const WAV = ['-c:a', 'pcm_f32le', '-ar', '48000', '-ac', '2', '-rf64', 'auto']
const HEAD = ['-hide_banner', '-y', '-nostats', '-progress', 'pipe:1']

/** Mezcla completa del proyecto en un WAV (la última etapa). Las anteriores son mezclas parciales y pueden ir en paralelo. */
export function buildAudio(p: Project, fps: number, env: BuildEnv): { stages: AudioStage[]; file: string; duration: number } {
  const NT = totalFrames(p, fps)
  const items = audioItems(p, env, fps)
  const stages: AudioStage[] = []
  const stage = (name: string, fill: (cx: Ctx) => string): string => {
    const cx = newCtx(p, p.outputs[0], fps, env)
    const l = fill(cx)
    const file = join(env.tmpDir, `${env.jobId}_${name}.wav`)
    const graph = join(env.tmpDir, `${env.jobId}_${name}.graph`)
    cx.files.push({ path: graph, content: cx.graph.join(';\n') })
    stages.push({ args: [...HEAD, ...cx.inputs.flat(), '-/filter_complex', graph, '-map', `[${l}]`, '-t', n(NT / fps), ...WAV, file], files: cx.files, file })
    return file
  }
  if (items.voices.length + items.music.length > AUDIO_BATCH) {
    for (const k of ['voices', 'music'] as const) {
      const list = items[k].sort((a, b) => a.at - b.at)
      const merged: AudioItem[] = []
      for (let i = 0; i < list.length; i += AUDIO_BATCH) {
        const part = list.slice(i, i + AUDIO_BATCH)
        merged.push({ at: part[0].at, input: ['-i', stage(`${k}${i}`, (cx) => mixItems(cx, part, part[0].at))], filters: [] })
      }
      items[k] = merged
    }
  }
  const file = stage('mezcla', (cx) => audioGraph(cx, items, NT))
  return { stages, file, duration: NT / fps }
}

// ---------------------------------------------------------------- codificación

function encoderArgs(preset: ExportPreset, o: Output, fps: number): { v: string[]; a: string[]; nvenc: boolean } {
  const br = preset.bitrate ?? 16
  const big = o.width > 4096 || o.height > 4096
  let codec = preset.codec
  if (codec === 'h264' && big) codec = 'hevc'
  const g = String(Math.round(fps * 2))
  switch (codec) {
    case 'h264':
      return {
        nvenc: true,
        v: ['-c:v', 'h264_nvenc', '-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', String(preset.cq ?? 19), '-b:v', `${br}M`,
          '-maxrate', `${Math.round(br * 1.6)}M`, '-bufsize', `${br * 2}M`, '-profile:v', 'high', '-spatial-aq', '1', '-temporal-aq', '1',
          '-rc-lookahead', '32', '-bf', '3', '-g', g, '-pix_fmt', 'yuv420p'],
        a: ['-c:a', 'aac', '-b:a', `${preset.audioKbps}k`, '-ar', '48000']
      }
    case 'hevc':
      return {
        nvenc: true,
        v: ['-c:v', 'hevc_nvenc', '-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', String(preset.cq ?? 18), '-b:v', `${br}M`,
          '-maxrate', `${Math.round(br * 1.6)}M`, '-bufsize', `${br * 2}M`, '-profile:v', 'main', '-spatial-aq', '1',
          '-rc-lookahead', '32', '-g', g, '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1'],
        a: ['-c:a', 'aac', '-b:a', `${preset.audioKbps || 320}k`, '-ar', '48000']
      }
    case 'x264max':
      return { nvenc: false, v: ['-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-profile:v', 'high', '-g', g, '-pix_fmt', 'yuv420p'], a: ['-c:a', 'aac', '-b:a', '320k', '-ar', '48000'] }
    case 'x265max':
      return { nvenc: false, v: ['-c:v', 'libx265', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1'], a: ['-c:a', 'aac', '-b:a', '320k', '-ar', '48000'] }
    case 'prores':
      return { nvenc: false, v: ['-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', '-pix_fmt', 'yuv422p10le'], a: ['-c:a', 'pcm_s16le', '-ar', '48000'] }
    case 'av1':
      return { nvenc: false, v: ['-c:v', 'libsvtav1', '-preset', '6', '-crf', '28', '-g', g, '-pix_fmt', 'yuv420p'], a: ['-c:a', 'aac', '-b:a', `${preset.audioKbps}k`, '-ar', '48000'] }
    case 'webm':
      return { nvenc: false, v: ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '30', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '2', '-pix_fmt', 'yuv420p'], a: ['-c:a', 'libopus', '-b:a', `${preset.audioKbps}k`] }
    case 'gif':
      return { nvenc: false, v: [], a: [] }
  }
}

/** Sustituye NVENC por x264/x265 (para reintentar si la GPU falla). */
export function cpuFallback(args: string[]): string[] {
  const out = [...args]
  const i = out.indexOf('-c:v')
  if (i < 0) return out
  const hevc = out[i + 1] === 'hevc_nvenc'
  if (!/nvenc/.test(out[i + 1])) return out
  // elimina opciones exclusivas de nvenc
  const drop = new Set(['-preset', '-tune', '-rc', '-cq', '-spatial-aq', '-temporal-aq', '-rc-lookahead', '-bf', '-maxrate', '-bufsize', '-b:v', '-profile:v'])
  const res: string[] = []
  for (let k = 0; k < out.length; k++) {
    if (k > i && drop.has(out[k]) && k < out.length - 1) {
      k++
      continue
    }
    res.push(out[k])
  }
  const j = res.indexOf('-c:v')
  // "fast" mantiene buena calidad con CRF bajo y es ~2x más rápido que "medium" (i7-8700)
  res.splice(j, 2, '-c:v', hevc ? 'libx265' : 'libx264', '-preset', 'fast', '-crf', hevc ? '20' : '18')
  return res
}

type VideoReq = Pick<ExportRequest, 'outputId' | 'fps' | 'burnSubtitles'>

/** Grafo de vídeo (todas las pistas + textos + subtítulos) de una ventana. Devuelve la etiqueta final, en YUV 4:2:0. */
function videoGraph(cx: Ctx, req: VideoReq, w: FrameWindow): string {
  const { p, o, fps } = cx
  const N = w.f1 - w.f0
  let base = ''
  // capas de vídeo: de abajo (última pista) a arriba (primera)
  for (const t of [...p.tracks].reverse()) {
    if (t.kind !== 'video' || t.hidden) continue
    const pieces = trackPieces(cx, t, w)
    if (!pieces.length) continue
    const l = trackVideo(cx, pieces, w, !base)
    if (!base) base = l
    else {
      const nb = lbl(cx, 'base')
      cx.graph.push(`[${base}][${l}]overlay=0:0:format=auto:eof_action=pass[${nb}]`)
      base = nb
    }
  }
  if (!base) base = gap(cx, N, true)
  const hasText = p.tracks.some((t) => !t.hidden && t.clips.some((c) => c.kind === 'text'))
  if (!hasAssContent(p) || !(req.burnSubtitles || hasText)) return base
  const pp = req.burnSubtitles ? p : { ...p, subtitles: { ...p.subtitles, enabled: false } }
  const assFile = join(cx.env.tmpDir, `${cx.env.jobId}.ass`)
  cx.files.push({ path: assFile, content: buildAss(pp, o) })
  const l = lbl(cx, 'txt')
  // los textos van en tiempo del vídeo entero: se desplaza el reloj al dibujarlos
  cx.graph.push(`[${base}]settb=1/${fps},setpts=N+${w.f0},ass=filename=${fpath(assFile)}:fontsdir=${fpath(cx.env.fontsDir)},setpts=N[${l}]`)
  return l
}

function videoTail(cx: Ctx, base: string, codec: ExportPreset['codec']): string {
  const vout = lbl(cx, 'vout')
  if (codec === 'gif') {
    const s0 = lbl(cx, 'g'), s1 = lbl(cx, 'g'), pal = lbl(cx, 'g')
    cx.graph.push(`[${base}]fps=15,scale=480:-2:flags=lanczos,split[${s0}][${s1}]`)
    cx.graph.push(`[${s0}]palettegen=stats_mode=diff[${pal}]`)
    cx.graph.push(`[${s1}][${pal}]paletteuse=dither=sierra2_4a[${vout}]`)
  } else {
    // color etiquetado: sin la etiqueta, cada reproductor adivina la matriz y los tonos cambian
    cx.graph.push(`[${base}]format=${codec === 'prores' ? 'yuv422p10le' : 'yuv420p'},${TAG709}:range=tv[${vout}]`)
  }
  return vout
}

const outputOf = (p: Project, id: string): Output => {
  const o = p.outputs.find((x) => x.id === id)
  if (!o) throw new Error(`Salida no encontrada: ${id}`)
  return o
}

/** Solo vídeo de una ventana de fotogramas, a un archivo intermedio (o al GIF final). */
export function buildVideo(p: Project, req: VideoReq, preset: ExportPreset, env: BuildEnv, w: FrameWindow, file: string): BuildResult {
  p = withAutoZoom(p)
  const o = outputOf(p, req.outputId)
  const fps = req.fps || p.fps
  const cx = newCtx(p, o, fps, env)
  const vout = videoTail(cx, videoGraph(cx, req, w), preset.codec)
  const graph = cx.graph.join(';\n')
  const graphFile = join(env.tmpDir, `${env.jobId}.graph`)
  cx.files.push({ path: graphFile, content: graph })
  const enc = encoderArgs(preset, o, fps)
  const args = [...HEAD, ...cx.inputs.flat(), '-/filter_complex', graphFile, '-map', `[${vout}]`, '-an', ...enc.v]
  if (preset.codec !== 'gif') args.push('-r', String(fps))
  args.push(file)
  return { args, files: cx.files, duration: (w.f1 - w.f0) / fps, graph, usesNvenc: enc.nvenc }
}

/** Contenedor de los tramos intermedios (tiempos exactos; se copian sin recomprimir al archivo final). */
export const chunkExt = (preset: ExportPreset) => (preset.codec === 'prores' ? 'mov' : preset.codec === 'gif' ? 'gif' : 'mp4')

/** Resultado de medir la mezcla con loudnorm (print_format=json). */
export interface Loudness {
  input_i: string
  input_tp: string
  input_lra: string
  input_thresh: string
  target_offset: string
}

const LOUD = 'loudnorm=I=-14:TP=-1.0'
export const measureLoudnessArgs = (wav: string) => ['-hide_banner', '-nostats', '-i', wav, '-af', `${LOUD}:LRA=11:print_format=json`, '-f', 'null', '-']

/** Une los tramos de vídeo (lista de concat) y la mezcla de audio en el archivo final. */
export function buildMux(o: Output, preset: ExportPreset, fps: number, m: { list: string; wav: string; loud?: Loudness | null; range?: FrameWindow; frames: number }, file: string): string[] {
  const enc = encoderArgs(preset, o, fps)
  const af: string[] = []
  // la mezcla es del vídeo entero: si solo se exporta un rango, se recorta aquí
  if (m.range) af.push(`atrim=start=${n(m.range.f0 / fps)}:end=${n(m.range.f1 / fps)}`, 'asetpts=PTS-STARTPTS')
  if (m.loud) {
    // segunda pasada con lo medido: sube o baja todo por igual, sin "bombear" el volumen
    const lra = Math.min(50, Math.max(11, Math.ceil(Number(m.loud.input_lra) || 11)))
    af.push(`${LOUD}:LRA=${lra}:measured_I=${m.loud.input_i}:measured_TP=${m.loud.input_tp}:measured_LRA=${m.loud.input_lra}:measured_thresh=${m.loud.input_thresh}:offset=${m.loud.target_offset}:linear=true`, 'aresample=48000')
  }
  return [
    ...HEAD, '-f', 'concat', '-safe', '0', '-i', m.list, '-i', m.wav, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy',
    ...(preset.codec === 'hevc' || preset.codec === 'x265max' || (preset.codec === 'h264' && Math.max(o.width, o.height) > 4096) ? ['-tag:v', 'hvc1'] : []),
    ...(af.length ? ['-af', af.join(',')] : []), ...enc.a, '-t', n(m.frames / fps),
    ...(preset.container === 'mp4' || preset.container === 'mov' ? ['-movflags', '+faststart'] : []), file
  ]
}

/**
 * Parte [w.f0, w.f1) en tramos de unos `target` fotogramas para codificarlos en paralelo. Prefiere partir en los cortes;
 * nunca dentro de una transición ni de un clip con estabilización básica (deshake necesita ver el clip seguido).
 */
export function planChunks(p: Project, fps: number, w: FrameWindow, target: number, maxClips = 24): FrameWindow[] {
  const spans: { s: number; e: number }[] = []
  const locked: { s: number; e: number }[] = []
  for (const t of p.tracks) {
    if (t.kind !== 'video' || t.hidden) continue
    let prevEnd = -1
    for (const c of visualClips(p, t)) {
      const sp = clipSpan(c, fps)
      spans.push(sp)
      if (sp.s < prevEnd) locked.push({ s: sp.s, e: Math.min(prevEnd, sp.e) })
      if (c.effects.stabilize) locked.push(sp)
      prevEnd = Math.max(prevEnd, sp.e)
    }
  }
  const lockAt = (f: number) => locked.find((l) => f > l.s && f < l.e)
  const count = (a: number, b: number) => spans.reduce((k, x) => k + (x.s < b && x.e > a ? 1 : 0), 0)
  const edges = [...new Set(spans.flatMap((x) => [x.s, x.e]))].filter((f) => !lockAt(f)).sort((a, b) => a - b)
  const out: FrameWindow[] = []
  let pos = w.f0
  while (pos < w.f1) {
    let lim = Math.min(w.f1, pos + Math.round(target * 1.5))
    // demasiados clips a la vez = demasiados decodificadores: tramo más corto
    while (count(pos, lim) > maxClips) {
      const shorter = edges.filter((f) => f > pos && f < lim).pop()
      if (shorter === undefined) break
      lim = shorter
    }
    let cut = lim
    if (lim < w.f1) {
      const want = pos + target
      const near = edges.filter((f) => f > pos && f >= Math.min(lim, pos + target * 0.5) && f <= lim)
      if (near.length) cut = near.reduce((b, f) => (Math.abs(f - want) < Math.abs(b - want) ? f : b))
      else {
        cut = Math.min(want, lim)
        for (let l = lockAt(cut); l; l = lockAt(cut)) cut = l.e
        cut = Math.min(cut, w.f1)
      }
    }
    out.push({ f0: pos, f1: cut })
    pos = cut
  }
  return out
}

/** Fotograma exacto renderizado por FFmpeg (para comparar con la preview o exportar miniaturas). */
export function buildFrame(p: Project, outputId: string, t: number, file: string, env: BuildEnv): BuildResult {
  p = withAutoZoom(p)
  const o = outputOf(p, outputId)
  const fps = p.fps
  const f = Math.max(0, Math.min(totalFrames(p, fps) - 1, Math.floor(t * fps + 1e-4)))
  // solo ese fotograma; si cae en una transición, la transición entera
  const w: FrameWindow = { f0: f, f1: f + 1 }
  for (const tk of p.tracks) {
    if (tk.kind !== 'video' || tk.hidden) continue
    const act = visualClips(p, tk).map((c) => clipSpan(c, fps)).filter((s) => f >= s.s && f < s.e)
    if (act.length < 2) continue
    w.f0 = Math.min(w.f0, act[act.length - 1].s)
    w.f1 = Math.max(w.f1, Math.min(act[act.length - 2].e, act[act.length - 1].e))
  }
  const cx = newCtx(p, o, fps, env)
  const base = videoGraph(cx, { outputId, fps, burnSubtitles: true }, w)
  const vout = lbl(cx, 'vout')
  cx.graph.push(`[${base}]trim=start_frame=${f - w.f0}:end_frame=${f - w.f0 + 1},scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgb24[${vout}]`)
  const graph = cx.graph.join(';\n')
  const graphFile = join(env.tmpDir, `${env.jobId}.graph`)
  cx.files.push({ path: graphFile, content: graph })
  const args = ['-hide_banner', '-y', '-nostats', ...cx.inputs.flat(), '-/filter_complex', graphFile, '-map', `[${vout}]`, '-frames:v', '1', '-update', '1', file]
  return { args, files: cx.files, duration: 1 / fps, graph, usesNvenc: false }
}
