import type {
  AnimInType, Asset, Clip, Effects, ExportPreset, LoopAnimType, Output, Project, Prop, SubtitleStyle,
  TextAnim, TextStyle, Track, TrackKind, Transform, TransitionType, View360
} from './types'

export const uid = (p = 'id') => `${p}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`

export const P = (value: number): Prop => ({ value })

export const defaultTransform = (): Transform => ({ x: P(0), y: P(0), scale: P(1), rotation: P(0), opacity: P(1) })

export const defaultEffects = (): Effects => ({
  brightness: 0, contrast: 1, saturation: 1, temperature: 6500, vignette: 0, blur: 0, sharpen: 0,
  grayscale: false, flipH: false, flipV: false, stabilize: false, blurFill: false
})

export const OUTPUT_PRESETS: Output[] = [
  { id: 'vertical', name: 'TikTok / Reels / Shorts 9:16', width: 1080, height: 1920, kind: 'flat' },
  { id: 'horizontal', name: 'YouTube 16:9', width: 1920, height: 1080, kind: 'flat' },
  { id: 'square', name: 'Cuadrado 1:1', width: 1080, height: 1080, kind: 'flat' },
  { id: 'portrait', name: 'Instagram 4:5', width: 1080, height: 1350, kind: 'flat' },
  { id: 'yt4k', name: 'YouTube 4K 16:9', width: 3840, height: 2160, kind: 'flat' },
  { id: 'v360', name: 'YouTube 360 (equirectangular 4K)', width: 3840, height: 1920, kind: '360' },
  { id: 'v360_57', name: 'YouTube 360 (5.7K)', width: 5760, height: 2880, kind: '360' },
  { id: 'v360_8k', name: 'YouTube 360 (8K, HEVC)', width: 7680, height: 3840, kind: '360' }
]

export const EXPORT_PRESETS: ExportPreset[] = [
  { id: 'social', name: 'Redes (H.264 NVENC, rápido)', codec: 'h264', bitrate: 16, cq: 19, audioKbps: 320, container: 'mp4' },
  { id: 'youtube_hq', name: 'YouTube alta calidad (HEVC NVENC)', codec: 'hevc', bitrate: 45, cq: 18, audioKbps: 320, container: 'mp4' },
  { id: 'max_h264', name: 'Calidad máxima H.264 (x264, lento)', codec: 'x264max', audioKbps: 320, container: 'mp4' },
  { id: 'max_hevc', name: 'Calidad máxima HEVC (x265, muy lento)', codec: 'x265max', audioKbps: 320, container: 'mp4' },
  { id: 'master', name: 'Máster ProRes 422 HQ', codec: 'prores', audioKbps: 0, container: 'mov' },
  { id: 'av1', name: 'AV1 (SVT-AV1, software)', codec: 'av1', audioKbps: 256, container: 'mp4' },
  { id: 'webm', name: 'WebM VP9', codec: 'webm', audioKbps: 192, container: 'webm' },
  { id: 'gif', name: 'GIF animado (480px)', codec: 'gif', audioKbps: 0, container: 'gif' }
]

export const FONTS: { name: string; file: string; boldable: boolean }[] = [
  { name: 'Montserrat', file: 'Montserrat-Bold.ttf', boldable: true },
  { name: 'Anton', file: 'Anton-Regular.ttf', boldable: false },
  { name: 'Bebas Neue', file: 'BebasNeue-Regular.ttf', boldable: false },
  { name: 'Poppins', file: 'Poppins-Regular.ttf', boldable: true },
  { name: 'Poppins Black', file: 'Poppins-Black.ttf', boldable: false }
]

export const TRANSITIONS: { id: TransitionType; name: string }[] = [
  { id: 'fade', name: 'Fundido' },
  { id: 'dissolve', name: 'Disolver' },
  { id: 'fadeblack', name: 'Fundido a negro' },
  { id: 'fadewhite', name: 'Fundido a blanco' },
  { id: 'wipeleft', name: 'Barrido ←' },
  { id: 'wiperight', name: 'Barrido →' },
  { id: 'wipeup', name: 'Barrido ↑' },
  { id: 'wipedown', name: 'Barrido ↓' },
  { id: 'slideleft', name: 'Deslizar ←' },
  { id: 'slideright', name: 'Deslizar →' },
  { id: 'slideup', name: 'Deslizar ↑' },
  { id: 'slidedown', name: 'Deslizar ↓' },
  { id: 'smoothleft', name: 'Suave ←' },
  { id: 'smoothright', name: 'Suave →' },
  { id: 'circleopen', name: 'Círculo abrir' },
  { id: 'circleclose', name: 'Círculo cerrar' },
  { id: 'zoomin', name: 'Zoom' },
  { id: 'radial', name: 'Radial (reloj)' }
]

export const ANIM_IN: { id: AnimInType; name: string }[] = [
  { id: 'none', name: 'Ninguna' },
  { id: 'fade', name: 'Fundido' },
  { id: 'zoomIn', name: 'Zoom (crece)' },
  { id: 'zoomOut', name: 'Zoom (encoge)' },
  { id: 'slideLeft', name: 'Deslizar ←' },
  { id: 'slideRight', name: 'Deslizar →' },
  { id: 'slideUp', name: 'Deslizar ↑' },
  { id: 'slideDown', name: 'Deslizar ↓' },
  { id: 'pop', name: 'Pop (rebote)' },
  { id: 'spin', name: 'Girar' }
]

export const ANIM_LOOP: { id: LoopAnimType; name: string }[] = [
  { id: 'none', name: 'Ninguna' },
  { id: 'kenBurnsIn', name: 'Ken Burns (acercar)' },
  { id: 'kenBurnsOut', name: 'Ken Burns (alejar)' },
  { id: 'punchIn', name: 'Punch-in (zoom de golpe)' },
  { id: 'shake', name: 'Temblor' },
  { id: 'pulse', name: 'Latido' }
]

export const TEXT_ANIMS: { id: TextAnim; name: string }[] = [
  { id: 'none', name: 'Ninguna' },
  { id: 'fade', name: 'Fundido' },
  { id: 'pop', name: 'Pop' },
  { id: 'zoom', name: 'Zoom' },
  { id: 'slideUp', name: 'Subir' },
  { id: 'typewriter', name: 'Máquina de escribir' },
  { id: 'bounce', name: 'Rebote' }
]

export const SUBTITLE_PRESETS: SubtitleStyle[] = [
  {
    preset: 'tiktok', font: 'Montserrat', size: 74, color: '#FFFFFF', highlight: '#FFE600', outline: 6, outlineColor: '#000000',
    shadow: 2, box: false, boxColor: '#000000', uppercase: true, maxWords: 3, posY: 0.32, anim: 'karaoke', emphasisScale: 1.12
  },
  {
    preset: 'pop', font: 'Poppins Black', size: 96, color: '#FFFFFF', highlight: '#00E5FF', outline: 7, outlineColor: '#000000',
    shadow: 3, box: false, boxColor: '#000000', uppercase: true, maxWords: 1, posY: 0.38, anim: 'pop', emphasisScale: 1.0
  },
  {
    preset: 'impacto', font: 'Anton', size: 104, color: '#FFFFFF', highlight: '#22FF55', outline: 8, outlineColor: '#000000',
    shadow: 4, box: false, boxColor: '#000000', uppercase: true, maxWords: 2, posY: 0.4, anim: 'karaoke', emphasisScale: 1.18
  },
  {
    preset: 'palabra', font: 'Bebas Neue', size: 110, color: '#FFFFFF', highlight: '#FF3B3B', outline: 5, outlineColor: '#000000',
    shadow: 2, box: false, boxColor: '#000000', uppercase: true, maxWords: 4, posY: 0.3, anim: 'wordByWord', emphasisScale: 1.0
  },
  {
    preset: 'clasico', font: 'Poppins', size: 56, color: '#FFFFFF', highlight: '#FFFFFF', outline: 0, outlineColor: '#000000',
    shadow: 0, box: true, boxColor: '#000000', uppercase: false, maxWords: 8, posY: 0.12, anim: 'line', emphasisScale: 1.0
  },
  {
    preset: 'minimal', font: 'Montserrat', size: 60, color: '#FFFFFF', highlight: '#FFFFFF', outline: 2, outlineColor: '#000000',
    shadow: 1, box: false, boxColor: '#000000', uppercase: false, maxWords: 6, posY: 0.15, anim: 'line', emphasisScale: 1.0
  }
]

export const SUBTITLE_PRESET_NAMES: Record<string, string> = {
  tiktok: 'TikTok karaoke', pop: 'Pop palabra', impacto: 'Impacto (MrBeast)', palabra: 'Palabra a palabra', clasico: 'Clásico con caja', minimal: 'Minimal'
}

export const defaultTextStyle = (): TextStyle => ({
  font: 'Montserrat', size: 90, color: '#FFFFFF', bold: true, outline: 5, outlineColor: '#000000', shadow: 2,
  box: false, boxColor: '#000000', align: 'center', uppercase: false
})

/** Estilos de texto rápidos (panel Texto y recetas: `"preset": "titulo"`). */
export const TEXT_PRESETS: { id: string; name: string; content: string; style: Partial<TextStyle>; y: number; anim: TextAnim }[] = [
  { id: 'titulo', name: 'Título grande', content: 'TÍTULO', style: { font: 'Anton', size: 150, outline: 7, uppercase: true }, y: -0.25, anim: 'pop' },
  { id: 'gancho', name: 'Gancho (hook)', content: '¿Sabías que...?', style: { font: 'Poppins Black', size: 92, color: '#FFE600', outline: 6 }, y: -0.3, anim: 'bounce' },
  { id: 'subtitulo', name: 'Subtítulo simple', content: 'Texto', style: { font: 'Montserrat', size: 64, outline: 3 }, y: 0.25, anim: 'fade' },
  { id: 'rotulo', name: 'Rótulo con caja', content: 'Nombre · Lugar', style: { font: 'Poppins', size: 54, box: true, boxColor: '#000000', outline: 0, shadow: 0 }, y: 0.3, anim: 'slideUp' },
  { id: 'cta', name: 'Llamada a la acción', content: '¡SÍGUEME PARA MÁS!', style: { font: 'Montserrat', size: 80, color: '#FFFFFF', box: true, boxColor: '#FF2D55', outline: 0 }, y: 0.15, anim: 'zoom' },
  { id: 'maquina', name: 'Máquina de escribir', content: 'Escribiendo...', style: { font: 'Montserrat', size: 70, outline: 4 }, y: 0, anim: 'typewriter' },
  { id: 'impacto', name: 'Bebas impacto', content: 'IMPACTO', style: { font: 'Bebas Neue', size: 170, color: '#FFFFFF', outline: 6 }, y: -0.1, anim: 'zoom' }
]

export function newTrack(kind: TrackKind, n: number): Track {
  const names: Record<TrackKind, string> = { video: 'Vídeo', audio: 'Audio', text: 'Texto' }
  return { id: uid('trk'), kind, name: `${names[kind]} ${n}`, clips: [], muted: false, hidden: false, locked: false }
}

export function newProject(name = 'Proyecto sin título'): Project {
  return {
    version: 1,
    id: uid('prj'),
    name,
    fps: 30,
    outputs: [OUTPUT_PRESETS[0], OUTPUT_PRESETS[1]].map((o) => ({ ...o })),
    activeOutput: 'vertical',
    tracks: [newTrack('text', 1), newTrack('video', 2), newTrack('video', 1), newTrack('audio', 1), newTrack('audio', 2)],
    assets: [],
    subtitles: { enabled: true, style: { ...SUBTITLE_PRESETS[0] }, cues: [], language: 'es' },
    audio: { normalize: true, ducking: false, duckAmount: 0.7 }
  }
}

export function default360(): View360 {
  return { mode: 'flat', yaw: P(0), pitch: P(0), roll: P(0), fov: P(100) }
}

export function newMediaClip(asset: Asset, start: number, trackKind: TrackKind): Clip {
  const dur = asset.kind === 'image' ? 5 : asset.duration
  return {
    id: uid('clp'),
    kind: 'media',
    assetId: asset.id,
    start,
    in: 0,
    out: dur,
    speed: 1,
    fit: 'cover',
    transform: defaultTransform(),
    framing: {},
    crop: { left: 0, right: 0, top: 0, bottom: 0 },
    anim: { in: { type: 'none', duration: 0.5 }, out: { type: 'none', duration: 0.5 }, loop: { type: 'none', intensity: 1 } },
    effects: defaultEffects(),
    audio: { volume: 1, fadeIn: 0, fadeOut: 0, denoise: false, muted: trackKind !== 'audio' && !asset.hasAudio },
    view360: asset.is360 ? default360() : undefined,
    label: asset.name
  }
}

export function newTextClip(start: number, content = 'Tu texto aquí'): Clip {
  return {
    id: uid('clp'),
    kind: 'text',
    start,
    in: 0,
    out: 3,
    speed: 1,
    fit: 'contain',
    transform: { ...defaultTransform(), y: P(-0.25) },
    framing: {},
    crop: { left: 0, right: 0, top: 0, bottom: 0 },
    anim: { in: { type: 'none', duration: 0.5 }, out: { type: 'none', duration: 0.5 }, loop: { type: 'none', intensity: 1 } },
    effects: defaultEffects(),
    audio: { volume: 0, fadeIn: 0, fadeOut: 0, denoise: false, muted: true },
    text: { content, style: defaultTextStyle(), anim: 'pop', animDuration: 0.4 },
    label: content
  }
}

/** Zonas seguras aproximadas (fracciones) que tapan la UI de cada red. */
export const SAFE_ZONES = {
  vertical: { top: 0.08, bottom: 0.2, left: 0.04, right: 0.14 },
  horizontal: { top: 0.05, bottom: 0.05, left: 0.05, right: 0.05 }
}
