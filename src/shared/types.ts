// Modelo de proyecto: fuente de verdad compartida por la preview (renderer) y el export (main/FFmpeg).
// Todos los tiempos en segundos. Las posiciones son fracciones del lienzo de salida.

export type Ease = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'hold'

export interface Keyframe {
  t: number // segundos relativos al inicio del clip en el timeline
  v: number
  ease: Ease // curva hacia el siguiente keyframe
}

/** Propiedad animable: valor fijo o, si hay keyframes, curva. */
export interface Prop {
  value: number
  keys?: Keyframe[]
}

export interface Transform {
  x: Prop // desplazamiento del centro respecto al centro del lienzo, en fracción del ancho (0 = centrado)
  y: Prop // ídem en fracción del alto
  scale: Prop // 1 = ajuste base (cover/contain)
  rotation: Prop // grados
  opacity: Prop // 0..1
}

export type Fit = 'cover' | 'contain'

export type AnimInType = 'none' | 'fade' | 'zoomIn' | 'zoomOut' | 'slideLeft' | 'slideRight' | 'slideUp' | 'slideDown' | 'pop' | 'spin'
export type AnimOutType = AnimInType
export type LoopAnimType = 'none' | 'kenBurnsIn' | 'kenBurnsOut' | 'punchIn' | 'shake' | 'pulse'

export interface ClipAnim {
  in: { type: AnimInType; duration: number }
  out: { type: AnimOutType; duration: number }
  loop: { type: LoopAnimType; intensity: number; at?: number } // punchIn usa `at` (segundo local)
}

export type TransitionType =
  | 'fade' | 'fadeblack' | 'fadewhite' | 'dissolve'
  | 'wipeleft' | 'wiperight' | 'wipeup' | 'wipedown'
  | 'slideleft' | 'slideright' | 'slideup' | 'slidedown'
  | 'circleopen' | 'circleclose' | 'zoomin' | 'smoothleft' | 'smoothright' | 'radial'

export interface Transition {
  type: TransitionType
  duration: number
}

export interface Effects {
  brightness: number // -1..1 (0 neutro)
  contrast: number // 0..3 (1 neutro)
  saturation: number // 0..3 (1 neutro)
  temperature: number // kelvin 2000..12000 (6500 neutro)
  vignette: number // 0..1
  blur: number // 0..30 (sigma en px de salida 1080p)
  sharpen: number // 0..2
  grayscale: boolean
  flipH: boolean
  flipV: boolean
  lut?: string // ruta a .cube
  lutName?: string
  stabilize: boolean
  /** Estabilización con giroscopio (Gyroflow): 0 o ausente = no; 0.05..1 = suavidad. Solo en export. */
  gyro?: number
  blurFill: boolean // fondo desenfocado detrás (para vídeos horizontales en lienzo vertical)
}

export interface AudioSettings {
  volume: number // 0..2
  fadeIn: number
  fadeOut: number
  denoise: boolean
  /** Voz limpia con DeepFilterNet (viento, mar, motor): 0 o ausente = no; 0.1..1 = intensidad. Solo en export. */
  cleanVoice?: number
  muted: boolean
}

export type Mode360 = 'flat' | 'tinyplanet' | 'tunnel'

export interface View360 {
  mode: Mode360
  yaw: Prop // grados -180..180
  pitch: Prop // grados -90..90
  roll: Prop
  fov: Prop // FOV horizontal en grados
}

export interface Crop {
  left: number
  right: number
  top: number
  bottom: number
}

export type TextAnim = 'none' | 'fade' | 'pop' | 'slideUp' | 'typewriter' | 'bounce' | 'zoom'

export interface TextStyle {
  font: string
  size: number // px sobre 1080 de ancho de referencia (se escala con el lienzo)
  color: string // #rrggbb
  bold: boolean
  outline: number
  outlineColor: string
  shadow: number
  box: boolean
  boxColor: string
  align: 'left' | 'center' | 'right'
  uppercase: boolean
}

export interface TextData {
  content: string
  style: TextStyle
  anim: TextAnim
  animDuration: number
}

export interface Clip {
  id: string
  kind: 'media' | 'text'
  assetId?: string
  start: number // inicio en el timeline
  in: number // segundo de inicio en el archivo fuente
  out: number // segundo final en el archivo fuente (para texto/imagen: in=0, out=duración)
  speed: number
  fit: Fit
  transform: Transform
  /** Encuadre independiente por salida (id de salida -> transform). Si no hay, se usa `transform`. */
  framing: Record<string, Transform>
  crop: Crop
  anim: ClipAnim
  transitionIn?: Transition // transición desde el clip anterior de la misma pista (se solapan `duration` s)
  effects: Effects
  audio: AudioSettings
  view360?: View360
  text?: TextData
  label?: string
  color?: string
  /** Calculado por withAutoZoom() al dibujar/exportar (factor de escala extra). No se edita a mano. */
  autoZoom?: Keyframe[]
}

export type TrackKind = 'video' | 'audio' | 'text'

export interface Track {
  id: string
  kind: TrackKind
  name: string
  clips: Clip[]
  muted: boolean
  hidden: boolean
  locked: boolean
}

export type AssetKind = 'video' | 'image' | 'audio'

export interface Asset {
  id: string
  kind: AssetKind
  name: string
  path: string
  duration: number
  width: number
  height: number
  fps: number
  hasAudio: boolean
  vcodec?: string
  /** Segundos con imagen, si el vídeo dura bastante menos que el archivo (audio más largo). */
  videoDuration?: number
  /** Color de la fuente cuando no es el estándar HD (BT.709): hay que convertirlo para que no salga lavado o virado. */
  color?: 'bt601' | 'hlg' | 'pq'
  is360: boolean
  /** Crudo Insta360 de doble ojo de pez: se cose al vuelo. */
  raw360?: { files: string[]; dualStream: boolean; fov: number; swap: boolean }
  proxy?: string
  thumb?: string
  waveform?: string // ruta a JSON de picos
  status: 'ready' | 'processing' | 'error'
  error?: string
  /** Golpes de ritmo detectados (segundos de la fuente) y tempo, para cortar al ritmo. */
  beats?: number[]
  bpm?: number
}

export interface Word {
  text: string
  start: number
  end: number
  highlight?: boolean
}

export interface Cue {
  id: string
  start: number
  end: number
  words: Word[]
}

export type SubtitleAnim = 'karaoke' | 'pop' | 'wordByWord' | 'line'

export interface SubtitleStyle {
  preset: string
  font: string
  size: number // px sobre referencia 1080 de ancho
  color: string
  highlight: string
  outline: number
  outlineColor: string
  shadow: number
  box: boolean
  boxColor: string
  uppercase: boolean
  maxWords: number
  posY: number // 0 = abajo del todo, 1 = arriba (centro de la línea), respetando zona segura
  anim: SubtitleAnim
  emphasisScale: number
}

export interface Subtitles {
  enabled: boolean
  style: SubtitleStyle
  cues: Cue[]
  language: string
}

export type OutputKind = 'flat' | '360'

export interface Output {
  id: string
  name: string
  width: number
  height: number
  kind: OutputKind
}

export interface ProjectAudio {
  normalize: boolean // loudnorm -14 LUFS
  ducking: boolean // bajar música (pistas de audio) cuando hay voz (audio de vídeos)
  duckAmount: number // 0..1
}

/** Zoom automático: alterna encuadre normal / acercado en cada corte (y cada `every` s si se indica). */
export interface AutoZoom {
  enabled: boolean
  amount: number // 0.05..0.5 (0.12 = 12 % más cerca)
  every: number // 0 = solo en los cortes; si no, también cada N segundos dentro de un clip largo
  smooth: boolean // false = salto seco (estilo TikTok); true = acercamiento suave dentro del clip
}

export interface Project {
  version: 1
  id: string
  name: string
  fps: number
  outputs: Output[]
  activeOutput: string
  tracks: Track[] // orden visual: el primero es la capa superior
  assets: Asset[]
  subtitles: Subtitles
  audio: ProjectAudio
  autoZoom?: AutoZoom
  brand?: { watermark?: string; watermarkOpacity: number }
}

export type Codec = 'h264' | 'hevc' | 'prores' | 'x264max' | 'x265max' | 'av1' | 'gif' | 'webm'

export interface ExportPreset {
  id: string
  name: string
  codec: Codec
  bitrate?: number // Mbps (NVENC VBR)
  cq?: number
  audioKbps: number
  container: 'mp4' | 'mov' | 'gif' | 'webm'
}

export interface ExportRequest {
  outputId: string
  presetId: string
  fps: number
  file: string
  burnSubtitles: boolean
  sidecarSrt: boolean
  normalizeAudio: boolean
  inject360?: boolean
  range?: { start: number; end: number }
}

export interface JobInfo {
  id: string
  label: string
  file: string
  progress: number // 0..1
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled'
  error?: string
  etaSec?: number
  log?: string
}
