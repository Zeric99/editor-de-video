// Genera un único fichero ASS por salida con los subtítulos y los clips de texto.
// Se usa el mismo ASS en la preview (JASSUB = libass en WASM) y en el export (filtro ass de FFmpeg).
import type { Clip, Cue, Output, Project, SubtitleStyle, TextData, Word } from './types'
import { clipDuration, clipEnd, transformFor, evalProp } from './anim'

export const assColor = (hex: string, alpha = 0) => {
  const h = hex.replace('#', '').padEnd(6, '0')
  const r = h.slice(0, 2), g = h.slice(2, 4), b = h.slice(4, 6)
  return `&H${alpha.toString(16).padStart(2, '0').toUpperCase()}${b}${g}${r}`.toUpperCase()
}

export function assTime(s: number): string {
  const cs = Math.max(0, Math.round(s * 100))
  const h = Math.floor(cs / 360000)
  const m = Math.floor((cs % 360000) / 6000)
  const sec = Math.floor((cs % 6000) / 100)
  const c = cs % 100
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(c).padStart(2, '0')}`
}

const esc = (s: string) => s.replace(/\{/g, '(').replace(/\}/g, ')').replace(/\r?\n/g, '\\N')

export interface Page {
  start: number
  end: number
  words: Word[]
}

/** Divide los cues en "páginas" de como mucho maxWords palabras. */
export function paginate(cues: Cue[], maxWords: number): Page[] {
  const pages: Page[] = []
  const all = cues.flatMap((c) => normalizeWords(c))
  // Whisper da a veces la misma hora (o una anterior) a palabras seguidas: sin esto se dibujarían una encima de otra
  for (let i = 1; i < all.length; i++) {
    const w = all[i]
    const prev = all[i - 1]
    if (w.start < prev.start + 0.05) w.start = prev.start + 0.05
    if (w.end < w.start + 0.05) w.end = w.start + 0.05
    if (prev.end > w.start) prev.end = w.start
  }
  let cur: Word[] = []
  const flush = (end?: number) => {
    if (!cur.length) return
    pages.push({ start: cur[0].start, end: end ?? cur[cur.length - 1].end, words: cur })
    cur = []
  }
  for (let i = 0; i < all.length; i++) {
    const w = all[i]
    const prev = cur[cur.length - 1]
    if (prev && w.start - prev.end > 0.6) flush(prev.end + 0.15)
    cur.push(w)
    const endsSentence = /[.!?…]$/.test(w.text)
    if (cur.length >= maxWords || endsSentence) {
      const next = all[i + 1]
      const end = next && next.start - w.end < 0.6 ? next.start : w.end + 0.15
      flush(end)
    }
  }
  flush()
  // evita solapes
  for (let i = 0; i < pages.length - 1; i++) pages[i].end = Math.min(pages[i].end, pages[i + 1].start)
  return pages.filter((p) => p.end > p.start)
}

/** Corrige palabras con duración 0 (whisper las da a veces) repartiendo el tiempo del cue. */
export function normalizeWords(c: Cue): Word[] {
  const ws = c.words.length ? c.words.map((w) => ({ ...w })) : [{ text: '', start: c.start, end: c.end }]
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i]
    if (w.end - w.start < 0.05) {
      const next = ws.slice(i + 1).find((x) => x.end - x.start >= 0.05)
      const limit = next ? next.start : c.end
      let j = i
      while (j < ws.length && ws[j].end - ws[j].start < 0.05) j++
      const n = j - i
      const span = Math.max(0.05 * n, limit - w.start)
      for (let q = 0; q < n; q++) {
        ws[i + q].start = w.start + (span * q) / n
        ws[i + q].end = w.start + (span * (q + 1)) / n
      }
    }
  }
  return ws.filter((w) => w.text.trim().length > 0)
}

const fontScale = (o: Output) => Math.min(o.width, o.height) / 1080

function subStyleLine(s: SubtitleStyle, o: Output): string {
  const k = fontScale(o)
  const box = s.box
  const outlineCol = box ? assColor(s.boxColor, 0x40) : assColor(s.outlineColor)
  const back = box ? assColor(s.boxColor, 0x40) : assColor('#000000', 0x80)
  return `Style: Sub,${s.font},${Math.round(s.size * k)},${assColor(s.color)},${assColor(s.highlight)},${outlineCol},${back},${/Black|Anton|Bebas/.test(s.font) ? 0 : -1},0,0,0,100,100,0,0,${box ? 3 : 1},${box ? Math.round(14 * k) : (s.outline * k).toFixed(1)},${(s.shadow * k).toFixed(1)},5,${Math.round(40 * k)},${Math.round(40 * k)},0,1`
}

function header(o: Output, styles: string[]): string {
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${o.width}
PlayResY: ${o.height}
WrapStyle: 0
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Montserrat,${Math.round(60 * fontScale(o))},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,5,40,40,40,1
${styles.join('\n')}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`
}

const dlg = (layer: number, a: number, b: number, style: string, text: string) =>
  `Dialogue: ${layer},${assTime(a)},${assTime(b)},${style},,0,0,0,,${text}`

// La preview reconstruye el ASS en cada cambio del proyecto; con miles de palabras conviene no repetir los subtítulos si no cambian.
let memo: { cues: Cue[]; style: SubtitleStyle; w: number; h: number; out: string[] } | null = null

export function subtitleEvents(p: Project, o: Output): string[] {
  if (!p.subtitles.enabled || !p.subtitles.cues.length) return []
  const { cues, style } = p.subtitles
  if (memo && memo.cues === cues && memo.style === style && memo.w === o.width && memo.h === o.height) return memo.out
  const out = makeSubtitleEvents(p, o)
  memo = { cues, style, w: o.width, h: o.height, out }
  return out
}

function makeSubtitleEvents(p: Project, o: Output): string[] {
  const s = p.subtitles.style
  const x = Math.round(o.width / 2)
  const y = Math.round(o.height * (1 - s.posY))
  const pos = `\\an5\\pos(${x},${y})`
  const hl = assColor(s.highlight)
  const base = assColor(s.color)
  const up = (t: string) => esc(s.uppercase ? t.toLocaleUpperCase('es-ES') : t)
  const sc = Math.round(s.emphasisScale * 100)
  const out: string[] = []
  for (const pg of paginate(p.subtitles.cues, Math.max(1, s.maxWords))) {
    const ws = pg.words
    if (s.anim === 'line') {
      const txt = ws.map((w) => (w.highlight ? `{\\c${hl}}${up(w.text)}{\\c${base}}` : up(w.text))).join(' ')
      out.push(dlg(1, pg.start, pg.end, 'Sub', `{${pos}\\fad(60,60)}${txt}`))
      continue
    }
    for (let i = 0; i < ws.length; i++) {
      const a = i === 0 ? pg.start : ws[i].start
      const b = i < ws.length - 1 ? ws[i + 1].start : pg.end
      if (b <= a) continue
      let txt = ''
      if (s.anim === 'karaoke') {
        txt = ws
          .map((w, j) => {
            const t = up(w.text)
            if (j === i) return `{\\c${hl}\\fscx${sc}\\fscy${sc}}${t}{\\c${base}\\fscx100\\fscy100}`
            if (w.highlight) return `{\\c${hl}}${t}{\\c${base}}`
            return t
          })
          .join(' ')
        out.push(dlg(1, a, b, 'Sub', `{${pos}}${txt}`))
      } else if (s.anim === 'wordByWord') {
        txt = ws
          .map((w, j) => {
            const t = up(w.text)
            if (j > i) return `{\\alpha&HFF&}${t}{\\alpha&H00&}`
            if (j === i || w.highlight) return `{\\c${hl}}${t}{\\c${base}}`
            return t
          })
          .join(' ')
        out.push(dlg(1, a, b, 'Sub', `{${pos}}${txt}`))
      } else if (s.anim === 'pop') {
        const w = ws[i]
        const col = w.highlight || i % 2 === 1 ? hl : base
        out.push(dlg(1, a, b, 'Sub', `{${pos}\\c${col}\\fscx60\\fscy60\\t(0,90,\\fscx112\\fscy112)\\t(90,160,\\fscx100\\fscy100)}${up(w.text)}`))
      }
    }
  }
  return out
}

function textEvent(c: Clip, o: Output, layer: number): string {
  const td = c.text as TextData
  const st = td.style
  const k = fontScale(o)
  const tr = transformFor(c, o.id)
  const x = Math.round(o.width / 2 + evalProp(tr.x, 0) * o.width)
  const y = Math.round(o.height / 2 + evalProp(tr.y, 0) * o.height)
  const rot = evalProp(tr.rotation, 0)
  const op = Math.max(0, Math.min(1, evalProp(tr.opacity, 0)))
  const sc = Math.round(evalProp(tr.scale, 0) * 100)
  const an = st.align === 'left' ? 4 : st.align === 'right' ? 6 : 5
  const D = clipDuration(c)
  const d = Math.round(Math.min(td.animDuration, D / 2) * 1000)
  const content = st.uppercase ? td.content.toLocaleUpperCase('es-ES') : td.content
  const box = st.box
  let tags =
    `\\an${an}\\fn${st.font}\\fs${Math.round(st.size * k)}\\b${st.bold ? 1 : 0}\\c${assColor(st.color)}` +
    `\\3c${box ? assColor(st.boxColor) : assColor(st.outlineColor)}\\4c${assColor('#000000')}` +
    `\\bord${box ? Math.round(14 * k) : (st.outline * k).toFixed(1)}\\shad${(st.shadow * k).toFixed(1)}` +
    `\\fscx${sc}\\fscy${sc}` +
    (rot ? `\\frz${(-rot).toFixed(1)}` : '') +
    (op < 1 ? `\\alpha&H${Math.round((1 - op) * 255).toString(16).padStart(2, '0').toUpperCase()}&` : '')
  let body = esc(content)
  const posTag = `\\pos(${x},${y})`
  switch (td.anim) {
    case 'none':
      tags += posTag
      break
    case 'fade':
      tags += posTag + `\\fad(${d},${d})`
      break
    case 'pop':
      tags += posTag + `\\fscx0\\fscy0\\t(0,${Math.round(d * 0.7)},\\fscx${Math.round(sc * 1.12)}\\fscy${Math.round(sc * 1.12)})\\t(${Math.round(d * 0.7)},${d},\\fscx${sc}\\fscy${sc})\\fad(0,120)`
      break
    case 'zoom':
      tags += posTag + `\\fscx${sc * 2.5}\\fscy${sc * 2.5}\\t(0,${d},0.6,\\fscx${sc}\\fscy${sc})\\fad(${Math.round(d * 0.6)},120)`
      break
    case 'slideUp':
      tags += `\\move(${x},${Math.round(y + 0.08 * o.height)},${x},${y},0,${d})\\fad(${Math.round(d * 0.6)},120)`
      break
    case 'bounce':
      tags +=
        `\\move(${x},${Math.round(y - 0.15 * o.height)},${x},${y},0,${Math.round(d * 0.6)})` +
        `\\t(${Math.round(d * 0.6)},${Math.round(d * 0.8)},\\fscx${Math.round(sc * 1.2)}\\fscy${Math.round(sc * 0.8)})` +
        `\\t(${Math.round(d * 0.8)},${d},\\fscx${sc}\\fscy${sc})`
      break
    case 'typewriter': {
      tags += posTag
      const chars = Array.from(content)
      const per = Math.min(60, Math.max(20, Math.round((D * 1000 * 0.6) / Math.max(1, chars.length))))
      body = chars
        .map((ch, i) => (ch === '\n' ? '\\N' : `{\\alpha&HFF&\\t(${i * per},${i * per + 1},\\alpha&H00&)}${esc(ch)}`))
        .join('')
      break
    }
  }
  return dlg(layer, c.start, clipEnd(c), 'Default', `{${tags}}${body}`)
}

export function buildAss(p: Project, o: Output): string {
  const events: string[] = []
  // pistas de texto visibles; la primera pista (arriba) va en la capa más alta
  const textTracks = p.tracks.filter((t) => !t.hidden)
  textTracks.forEach((t, ti) => {
    for (const c of t.clips) if (c.kind === 'text' && c.text) events.push(textEvent(c, o, 10 + (textTracks.length - ti)))
  })
  events.push(...subtitleEvents(p, o))
  return header(o, [subStyleLine(p.subtitles.style, o)]) + events.join('\n') + '\n'
}

export function hasAssContent(p: Project): boolean {
  return (p.subtitles.enabled && p.subtitles.cues.length > 0) || p.tracks.some((t) => !t.hidden && t.clips.some((c) => c.kind === 'text'))
}

export function srtTime(s: number) {
  const ms = Math.max(0, Math.round(s * 1000))
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), sec = Math.floor((ms % 60000) / 1000)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`
}

export function buildSrt(p: Project, range?: { start: number; end: number }): string {
  let pages = paginate(p.subtitles.cues, Math.max(p.subtitles.style.maxWords, 6))
  if (range) {
    pages = pages
      .filter((g) => g.end > range.start && g.start < range.end)
      .map((g) => ({ ...g, start: Math.max(0, g.start - range.start), end: Math.min(range.end, g.end) - range.start }))
  }
  return pages.map((pg, i) => `${i + 1}\n${srtTime(pg.start)} --> ${srtTime(pg.end)}\n${pg.words.map((w) => w.text).join(' ')}\n`).join('\n')
}

/** Parser SRT/VTT sencillo (import). */
export function parseSrt(text: string): Cue[] {
  const blocks = text.replace(/\r/g, '').split(/\n\n+/)
  const cues: Cue[] = []
  const toS = (t: string) => {
    const m = t.trim().replace(',', '.').match(/(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)/)
    if (!m) return 0
    return (m[1] ? +m[1] : 0) * 3600 + +m[2] * 60 + +m[3]
  }
  for (const b of blocks) {
    const lines = b.split('\n').filter(Boolean)
    const ti = lines.findIndex((l) => l.includes('-->'))
    if (ti < 0) continue
    const [a, z] = lines[ti].split('-->')
    const start = toS(a), end = toS(z)
    const txt = lines.slice(ti + 1).join(' ').replace(/<[^>]+>/g, '').trim()
    const words = txt.split(/\s+/).filter(Boolean)
    const dur = (end - start) / Math.max(1, words.length)
    cues.push({
      id: `cue_${cues.length}_${Math.round(start * 1000)}`,
      start, end,
      words: words.map((w, i) => ({ text: w, start: start + i * dur, end: start + (i + 1) * dur }))
    })
  }
  return cues
}
