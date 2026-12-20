// Builder puro: Proyecto + salida + preset -> argumentos de FFmpeg y ficheros auxiliares (ASS, sendcmd, filtergraph).
// No toca disco: devuelve lo que hay que escribir. Es la pieza que garantiza la calidad del export.
import type { Asset, Clip, ExportPreset, ExportRequest, Output, Project, Track } from './types'
import {
  channelExpr, clipChannels, clipDuration, clipEnd, evalChannel, isStatic, maxScale, view360At, EPS
} from './anim'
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

const lbl = (cx: Ctx, pre: string) => `${pre}${cx.label++}`

function addInput(cx: Ctx, args: string[]): number {
  cx.inputs.push(args)
  return cx.inputs.length - 1
}

const frames = (sec: number, fps: number) => Math.max(1, Math.round(sec * fps))

function eqFilters(c: Clip): string[] {
  const e = c.effects
  const f: string[] = []
  if (e.flipH) f.push('hflip')
  if (e.flipV) f.push('vflip')
  if (e.brightness !== 0 || e.contrast !== 1 || e.saturation !== 1) {
    f.push(`eq=brightness=${n(e.brightness, 3)}:contrast=${n(e.contrast, 3)}:saturation=${n(e.saturation, 3)}`)
  }
  if (Math.abs(e.temperature - 6500) > 50) f.push(`colortemperature=temperature=${Math.round(e.temperature)}`)
  if (e.lut) f.push(`lut3d=file=${fpath(e.lut)}`)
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

function v360Filter(cx: Ctx, c: Clip, a: Asset, inst: string): string {
  const v = c.view360!
  const { w, h } = { w: sourceDims(cx, { ...c, crop: { left: 0, right: 0, top: 0, bottom: 0 } }, a).w, h: sourceDims(cx, { ...c, crop: { left: 0, right: 0, top: 0, bottom: 0 } }, a).h }
  const out = v.mode === 'flat' ? 'flat' : 'sg'
  const st = view360At(v, 0)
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
    const D = clipDuration(c)
    const lines: string[] = []
    const N = frames(D, cx.fps)
    // Cada comando reconstruye los mapas de v360 (caro): se envían solo los valores que cambian.
    // reset_rot=1 en las opciones hace que cada reconfiguración parta de la identidad con yaw/pitch/roll actuales
    // (sin él las rotaciones se acumulan entre comandos).
    let prev = { yaw: st.yaw, pitch: st.pitch, roll: st.roll, h: f0.h, v: f0.v }
    for (let i = 0; i <= N; i++) {
      const t = i / cx.fps
      const s = view360At(v, t)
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

/** Cadena de un clip visual -> lienzo WxH transparente de su duración exacta. Devuelve la etiqueta. */
function clipVideo(cx: Ctx, c: Clip, a: Asset): string {
  const D = clipDuration(c)
  const N = frames(D, cx.fps)
  const Dq = N / cx.fps
  const { W, H, fps } = cx
  const f: string[] = []
  let src: string

  // --- entrada
  if (a.kind === 'image') {
    const k = addInput(cx, ['-loop', '1', '-framerate', String(fps), '-t', n(Dq + 1 / fps, 4), '-i', a.raw360 && a.proxy ? a.proxy : a.path])
    src = `[${k}:v]`
  } else if (a.raw360) {
    const r = a.raw360
    const lenSec = n((c.out - c.in) + 2 / fps, 4)
    const st = lbl(cx, 'st')
    const v360 = `v360=input=dfisheye:output=e:ih_fov=${n(r.fov)}:iv_fov=${n(r.fov)}:w=${a.width}:h=${a.height}`
    if (r.dualStream || r.files.length === 2) {
      let pair: string[]
      if (r.dualStream) {
        const k = addInput(cx, ['-ss', n(c.in, 4), '-t', lenSec, '-i', r.files[0]])
        pair = [`[${k}:v:0]`, `[${k}:v:1]`]
      } else {
        const k1 = addInput(cx, ['-ss', n(c.in, 4), '-t', lenSec, '-i', r.files[0]])
        const k2 = addInput(cx, ['-ss', n(c.in, 4), '-t', lenSec, '-i', r.files[1]])
        pair = [`[${k1}:v]`, `[${k2}:v]`]
      }
      if (r.swap) pair.reverse()
      cx.graph.push(`${pair[0]}${pair[1]}hstack,${v360}[${st}]`)
    } else {
      const k = addInput(cx, ['-ss', n(c.in, 4), '-t', lenSec, '-i', r.files[0]])
      cx.graph.push(`[${k}:v]${r.swap ? 'hflip,' : ''}${v360}[${st}]`)
    }
    src = `[${st}]`
  } else {
    const ov = cx.env.sources?.video?.[c.id]
    const k = addInput(cx, ['-ss', n(Math.max(0, c.in - (ov?.offset ?? 0)), 4), '-t', n(c.out - c.in + 2 / fps, 4), '-i', ov?.file ?? a.path])
    src = `[${k}:v]`
  }

  f.push(`setpts=(PTS-STARTPTS)/${n(c.speed)}`)
  f.push(`fps=${fps}`)
  if (c.effects.stabilize) f.push('deshake')

  const id = cx.label++
  const dims = sourceDims(cx, c, a)
  if (a.is360 && cx.o.kind === '360') {
    f.push(`scale=${W}:${H}`)
  } else if (dims.is360flat) {
    f.push(v360Filter(cx, c, a, `v360@v${id}`))
  }
  const cr = c.crop
  if (cr.left + cr.right + cr.top + cr.bottom > 0) {
    f.push(`crop=iw*${n(1 - cr.left - cr.right)}:ih*${n(1 - cr.top - cr.bottom)}:iw*${n(cr.left)}:ih*${n(cr.top)}`)
  }
  f.push(...eqFilters(c))

  // fondo (transparente o desenfocado)
  const passthrough360 = a.is360 && cx.o.kind === '360'
  let bgLabel = ''
  const fgIn = lbl(cx, 'fi')
  if (c.effects.blurFill && !passthrough360) {
    const pre = lbl(cx, 'pr')
    const bgsrc = lbl(cx, 'bs')
    bgLabel = lbl(cx, 'bg')
    cx.graph.push(`${src}${f.join(',')},split[${pre}][${bgsrc}]`)
    cx.graph.push(
      `[${bgsrc}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},gblur=sigma=${Math.round(Math.min(W, H) / 30)},eq=brightness=-0.08,format=yuva420p,setsar=1,trim=end_frame=${N},setpts=PTS-STARTPTS[${bgLabel}]`
    )
    cx.graph.push(`[${pre}]format=yuva420p[${fgIn}]`)
  } else {
    bgLabel = lbl(cx, 'bg')
    cx.graph.push(`color=c=black@0.0:s=${W}x${H}:r=${fps},format=yuva420p,setsar=1,trim=end_frame=${N}[${bgLabel}]`)
    cx.graph.push(`${src}${f.join(',')},format=yuva420p[${fgIn}]`)
  }

  // efectos que dependen del tamaño de salida
  const post: string[] = []
  if (c.effects.blur > 0) post.push(`gblur=sigma=${n((c.effects.blur * Math.min(W, H)) / 1080, 2)}`)
  if (c.effects.vignette > 0) post.push(`vignette=angle=${n(0.2 + c.effects.vignette * 0.9, 3)}`)

  const out = lbl(cx, 'cv')
  if (passthrough360) {
    cx.graph.push(`[${bgLabel}][${fgIn}]overlay=0:0:format=auto,setsar=1,trim=end_frame=${N},setpts=PTS-STARTPTS,settb=1/${fps}[${out}]`)
    return out
  }

  const ch = clipChannels(c, cx.o.id)
  const fit = c.fit === 'cover' ? Math.max(W / dims.w, H / dims.h) : Math.min(W / dims.w, H / dims.h)
  const w0 = dims.w * fit
  const h0 = dims.h * fit
  const S = channelExpr(ch.scale, 't', 'mul')
  const R = channelExpr(ch.rotation, 't', 'sum')
  const X = channelExpr(ch.x, 't', 'sum')
  const Y = channelExpr(ch.y, 't', 'sum')
  const scaleStatic = isStatic(ch.scale)
  const rotStatic = isStatic(ch.rotation)
  const rot0 = evalChannel(ch.rotation, 0, 'sum')
  const hasRot = !(rotStatic && Math.abs(rot0) < 1e-6)
  const tf: string[] = [...post]

  if (!hasRot) {
    if (scaleStatic) {
      const s = evalChannel(ch.scale, 0, 'mul')
      tf.push(`scale=w=${Math.max(2, Math.round((w0 * s) / 2) * 2)}:h=${Math.max(2, Math.round((h0 * s) / 2) * 2)}:flags=lanczos`)
    } else {
      tf.push(`scale=w='max(2,trunc(${n(w0)}*(${S})/2)*2)':h='max(2,trunc(${n(h0)}*(${S})/2)*2)':eval=frame:flags=bicubic`)
    }
  } else {
    const ms = maxScale(c, cx.o.id, fps)
    const pw = Math.max(2, Math.round((w0 * ms) / 2) * 2)
    const ph = Math.max(2, Math.round((h0 * ms) / 2) * 2)
    const diag = Math.ceil(Math.hypot(pw, ph) / 2) * 2
    tf.push(`scale=w=${pw}:h=${ph}:flags=lanczos`)
    tf.push(`rotate=a='(${R})*PI/180':ow=${diag}:oh=${diag}:c=none`)
    if (!scaleStatic || Math.abs(evalChannel(ch.scale, 0, 'mul') - ms) > 1e-6) {
      tf.push(`scale=w='max(2,trunc(iw*(${S})/${n(ms)}/2)*2)':h='max(2,trunc(ih*(${S})/${n(ms)}/2)*2)':eval=frame:flags=bicubic`)
    }
  }

  // opacidad
  if (isStatic(ch.opacity)) {
    const o = evalChannel(ch.opacity, 0, 'mul')
    if (o < 0.999) tf.push(`colorchannelmixer=aa=${n(Math.max(0, o), 4)}`)
  } else {
    const inst = `colorchannelmixer@op${id}`
    const lines: string[] = []
    let last = -1
    for (let i = 0; i <= N; i++) {
      const t = i / fps
      const v = Math.max(0, Math.min(1, evalChannel(ch.opacity, t, 'mul')))
      if (Math.abs(v - last) > 0.002) {
        lines.push(`${n(t, 4)} ${inst} aa ${n(v, 4)};`)
        last = v
      }
    }
    const file = join(cx.env.tmpDir, `${cx.env.jobId}_op${id}.cmd`)
    cx.files.push({ path: file, content: lines.join('\n') + '\n' })
    tf.push(`sendcmd=f=${fpath(file)}`)
    tf.push(`${inst}=aa=${n(evalChannel(ch.opacity, 0, 'mul'), 4)}`)
  }

  const fg = lbl(cx, 'fg')
  cx.graph.push(`[${fgIn}]${tf.length ? tf.join(',') : 'null'}[${fg}]`)
  const xs = isStatic(ch.x) ? n(evalChannel(ch.x, 0, 'sum')) : `(${X})`
  const ys = isStatic(ch.y) ? n(evalChannel(ch.y, 0, 'sum')) : `(${Y})`
  cx.graph.push(
    `[${bgLabel}][${fg}]overlay=x='W/2+${xs}*W-w/2':y='H/2+${ys}*H-h/2':eval=frame:format=auto:eof_action=repeat,setsar=1,trim=end_frame=${N},setpts=PTS-STARTPTS,settb=1/${fps}[${out}]`
  )
  void Dq
  return out
}

function gap(cx: Ctx, sec: number): { label: string; dur: number } {
  const N = frames(sec, cx.fps)
  const l = lbl(cx, 'gp')
  cx.graph.push(`color=c=black@0.0:s=${cx.W}x${cx.H}:r=${cx.fps},format=yuva420p,setsar=1,trim=end_frame=${N},settb=1/${cx.fps}[${l}]`)
  return { label: l, dur: N / cx.fps }
}

/** Secuencia una pista de vídeo en un único stream WxH con alfa y duración total. */
function trackVideo(cx: Ctx, t: Track, total: number): string | null {
  const clips = t.clips.filter((c) => c.kind === 'media').sort((a, b) => a.start - b.start)
  const media = clips.filter((c) => {
    const a = cx.p.assets.find((x) => x.id === c.assetId)
    return a && a.kind !== 'audio'
  })
  if (!media.length) return null
  let seq: string | null = null
  let seqDur = 0
  let cursor = 0
  let prevEnd = 0
  const fps = cx.fps
  const snap = (s: number) => Math.round(s * fps) / fps
  for (const c of media) {
    const a = cx.p.assets.find((x) => x.id === c.assetId)!
    const start = snap(c.start)
    const overlap = seq !== null ? snap(prevEnd - start) : 0
    if (start - cursor > 0.5 / fps && !(overlap > EPS)) {
      const g = gap(cx, start - cursor)
      if (seq === null) {
        seq = g.label
        seqDur = g.dur
      } else {
        const l = lbl(cx, 'sq')
        cx.graph.push(`[${seq}][${g.label}]concat=n=2:v=1:a=0,settb=1/${cx.fps}[${l}]`)
        seq = l
        seqDur += g.dur
      }
    }
    const cl = clipVideo(cx, c, a)
    const cd = frames(clipDuration(c), fps) / fps
    if (seq === null) {
      seq = cl
      seqDur = cd
    } else if (overlap > 0.5 / fps) {
      const tr = c.transitionIn?.type ?? 'fade'
      const l = lbl(cx, 'xf')
      const d = Math.min(overlap, cd, seqDur)
      cx.graph.push(`[${seq}][${cl}]xfade=transition=${tr}:duration=${n(d, 4)}:offset=${n(seqDur - d, 4)},settb=1/${fps}[${l}]`)
      seq = l
      seqDur = seqDur + cd - d
    } else {
      const l = lbl(cx, 'sq')
      cx.graph.push(`[${seq}][${cl}]concat=n=2:v=1:a=0,settb=1/${cx.fps}[${l}]`)
      seq = l
      seqDur += cd
    }
    cursor = snap(start + cd)
    prevEnd = cursor
  }
  const NT = frames(total, fps)
  const tail = NT / fps - seqDur
  if (tail > 0.5 / fps) {
    const g = gap(cx, tail)
    const l = lbl(cx, 'sq')
    cx.graph.push(`[${seq}][${g.label}]concat=n=2:v=1:a=0,settb=1/${cx.fps}[${l}]`)
    seq = l
  }
  const out = lbl(cx, 'tk')
  cx.graph.push(`[${seq}]setsar=1,trim=end_frame=${NT},setpts=PTS-STARTPTS[${out}]`)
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

function audioGraph(cx: Ctx, total: number, normalize: boolean): string {
  const voices: string[] = []
  const music: string[] = []
  const fps = cx.fps
  for (const t of cx.p.tracks) {
    if (t.muted || t.kind === 'text') continue
    const sorted = t.clips.filter((c) => c.kind === 'media').sort((a, b) => a.start - b.start)
    sorted.forEach((c, i) => {
      const a = cx.p.assets.find((x) => x.id === c.assetId)
      if (!a || !a.hasAudio || c.audio.muted || c.audio.volume <= 0) return
      const D = clipDuration(c)
      const len = c.out - c.in
      const ov = cx.env.sources?.audio?.[c.id]
      const src = ov?.file ?? (a.raw360 ? a.raw360.files[0] : a.path)
      const k = addInput(cx, ['-ss', n(Math.max(0, c.in - (ov?.offset ?? 0)), 4), '-t', n(len + 0.05, 4), '-i', src])
      const f: string[] = ['asetpts=PTS-STARTPTS', 'aresample=48000', 'aformat=channel_layouts=stereo']
      f.push(...atempoChain(c.speed))
      const clean = (c.audio.cleanVoice ?? 0) > 0
      // voz limpia: quita retumbe de viento/motor por debajo de la voz; si DeepFilterNet no está, RNNoise hace lo que puede
      if (clean) f.push('highpass=f=80')
      if (c.audio.denoise || (clean && !ov)) f.push(`arnndn=m=${fpath(cx.env.rnnoiseModel)}`)
      if (Math.abs(c.audio.volume - 1) > 1e-3) f.push(`volume=${n(c.audio.volume, 3)}`)
      let fi = c.audio.fadeIn
      let fo = c.audio.fadeOut
      if (c.transitionIn && i > 0) fi = Math.max(fi, c.transitionIn.duration)
      const nx = sorted[i + 1]
      if (nx && nx.transitionIn && nx.start < clipEnd(c)) fo = Math.max(fo, nx.transitionIn.duration)
      if (fi > 0) f.push(`afade=t=in:st=0:d=${n(Math.min(fi, D), 3)}`)
      if (fo > 0) f.push(`afade=t=out:st=${n(Math.max(0, D - fo), 3)}:d=${n(Math.min(fo, D), 3)}`)
      f.push(`apad,atrim=duration=${n(D, 4)}`)
      const ms = Math.max(0, Math.round(Math.round(c.start * fps) / fps * 1000))
      if (ms > 0) f.push(`adelay=delays=${ms}:all=1`)
      const l = lbl(cx, 'au')
      cx.graph.push(`[${k}:a]${f.join(',')}[${l}]`)
      ;(t.kind === 'audio' ? music : voices).push(l)
    })
  }
  const mix = (ls: string[]): string => {
    if (ls.length === 1) return ls[0]
    const l = lbl(cx, 'mx')
    cx.graph.push(`${ls.map((x) => `[${x}]`).join('')}amix=inputs=${ls.length}:normalize=0:duration=longest[${l}]`)
    return l
  }
  let final: string
  const silent = !voices.length && !music.length
  if (silent) {
    final = lbl(cx, 'sil')
    cx.graph.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${n(total, 4)}[${final}]`)
  } else if (cx.p.audio.ducking && voices.length && music.length) {
    const v = mix(voices)
    const m = mix(music)
    const v1 = lbl(cx, 'vs'), v2 = lbl(cx, 'vs')
    cx.graph.push(`[${v}]asplit[${v1}][${v2}]`)
    const dk = lbl(cx, 'dk')
    const ratio = n(2 + cx.p.audio.duckAmount * 18, 2)
    cx.graph.push(`[${m}][${v2}]sidechaincompress=threshold=0.02:ratio=${ratio}:attack=40:release=450[${dk}]`)
    final = mix([v1, dk])
  } else {
    final = mix([...voices, ...music])
  }
  const out = lbl(cx, 'aout')
  const tail: string[] = []
  if (normalize && !silent) tail.push('loudnorm=I=-14:TP=-1.0:LRA=11', 'aresample=48000')
  tail.push(`apad,atrim=duration=${n(frames(total, fps) / fps, 4)}`)
  cx.graph.push(`[${final}]${tail.join(',')}[${out}]`)
  return out
}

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

export function buildExport(p: Project, req: ExportRequest, preset: ExportPreset, env: BuildEnv, opts: { noAudio?: boolean } = {}): BuildResult {
  const o = p.outputs.find((x) => x.id === req.outputId)
  if (!o) throw new Error(`Salida no encontrada: ${req.outputId}`)
  const fps = req.fps || p.fps
  p = withAutoZoom(p)
  const cx: Ctx = { p, o, fps, W: o.width, H: o.height, inputs: [], graph: [], files: [], env, label: 0 }
  const total = projectDuration(p)
  const NT = frames(total, fps)

  // capas de vídeo: de abajo (última pista) a arriba (primera)
  const layers: string[] = []
  for (const t of [...p.tracks].reverse()) {
    if (t.kind !== 'video' || t.hidden) continue
    const l = trackVideo(cx, t, total)
    if (l) layers.push(l)
  }
  let base = lbl(cx, 'base')
  cx.graph.push(`color=c=black:s=${o.width}x${o.height}:r=${fps},format=yuv420p,setsar=1,trim=end_frame=${NT}[${base}]`)
  for (const l of layers) {
    const nb = lbl(cx, 'base')
    cx.graph.push(`[${base}][${l}]overlay=0:0:format=auto:eof_action=pass[${nb}]`)
    base = nb
  }
  const vpost: string[] = []
  if (hasAssContent(p) && (req.burnSubtitles || p.tracks.some((t) => !t.hidden && t.clips.some((c) => c.kind === 'text')))) {
    const pp = req.burnSubtitles ? p : { ...p, subtitles: { ...p.subtitles, enabled: false } }
    const assFile = join(env.tmpDir, `${env.jobId}.ass`)
    cx.files.push({ path: assFile, content: buildAss(pp, o) })
    vpost.push(`ass=filename=${fpath(assFile)}:fontsdir=${fpath(env.fontsDir)}`)
  }
  const isGif = preset.codec === 'gif'
  const vout = lbl(cx, 'vout')
  if (isGif) {
    const s0 = lbl(cx, 'g'), s1 = lbl(cx, 'g'), pal = lbl(cx, 'g')
    cx.graph.push(`[${base}]${vpost.length ? vpost.join(',') + ',' : ''}fps=15,scale=480:-2:flags=lanczos,split[${s0}][${s1}]`)
    cx.graph.push(`[${s0}]palettegen=stats_mode=diff[${pal}]`)
    cx.graph.push(`[${s1}][${pal}]paletteuse=dither=sierra2_4a[${vout}]`)
  } else {
    const pf = preset.codec === 'prores' ? 'yuv422p10le' : 'yuv420p'
    cx.graph.push(`[${base}]${vpost.length ? vpost.join(',') + ',' : ''}format=${pf}[${vout}]`)
  }
  const aout = isGif || opts.noAudio ? null : audioGraph(cx, total, req.normalizeAudio)

  const graph = cx.graph.join(';\n')
  const graphFile = join(env.tmpDir, `${env.jobId}.graph`)
  cx.files.push({ path: graphFile, content: graph })
  const enc = encoderArgs(preset, o, fps)
  const args: string[] = ['-hide_banner', '-y', '-nostats', '-progress', 'pipe:1']
  for (const i of cx.inputs) args.push(...i)
  args.push('-/filter_complex', graphFile)
  args.push('-map', `[${vout}]`)
  if (aout) args.push('-map', `[${aout}]`)
  args.push(...enc.v, ...enc.a)
  if (!isGif) args.push('-r', String(fps))
  if (req.range) args.push('-ss', n(req.range.start, 4), '-t', n(req.range.end - req.range.start, 4))
  if (preset.container === 'mp4' || preset.container === 'mov') args.push('-movflags', '+faststart')
  args.push(req.file)
  return { args, files: cx.files, duration: req.range ? req.range.end - req.range.start : NT / fps, graph, usesNvenc: enc.nvenc }
}

/** Fotograma exacto renderizado por FFmpeg (para comparar con la preview o exportar miniaturas). */
export function buildFrame(p: Project, outputId: string, t: number, file: string, env: BuildEnv): BuildResult {
  const preset: ExportPreset = { id: 'frame', name: 'frame', codec: 'h264', audioKbps: 0, container: 'mp4' }
  const r = buildExport(p, { outputId, presetId: 'frame', fps: p.fps, file, burnSubtitles: true, sidecarSrt: false, normalizeAudio: false }, preset, env, { noAudio: true })
  // Reemplaza la salida: un solo fotograma PNG en el instante t
  const idx = r.args.indexOf('-map')
  const head = r.args.slice(0, idx)
  return { ...r, args: [...head, '-map', r.args[idx + 1], '-ss', n(t, 4), '-frames:v', '1', '-update', '1', file], duration: t }
}
