// CLI del editor: edición sin ventana, pensada para IAs y scripts.
//   editor <comando> [args]   (editor.cmd en la raíz del proyecto, o: node out/cli/index.mjs)
// Salida: datos en stdout (JSON con --json, si no texto compacto); progreso y avisos en stderr.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import type { Asset, ExportRequest, Project } from '../shared/types'
import { EXPORT_PRESETS, OUTPUT_PRESETS, newMediaClip, newProject } from '../shared/defaults'
import { buildFrame, fpath, projectDuration } from '../shared/builder'
import { parseSrt } from '../shared/ass'
import { RecipeError, compileRecipe, describeProject, keepFromSilences, parseTime, type Recipe, type SilenceOpts } from '../shared/recipe'
import { configurePaths, deepFilterBin, fontsDir, gyroflowBin, jobsDir, rnnoiseModel, whisperModel, appRoot } from '../main/paths'
import { checkEnv, ffmpegDir, killAll, run, setFfmpegDir } from '../main/ffmpeg'
import { probeAsset, processAsset } from '../main/media'
import { detectBeats, detectScenes, detectSilences, transcribe } from '../main/ai'
import { beatGrid } from '../shared/beats'
import { cleanTemp, exportProject, setJobsNvenc } from '../main/jobs'
import { parallel } from '../main/render'
import { prepareSources } from '../main/prepare'

// ------------------------------------------------------------ arranque

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
configurePaths({ root: ROOT })
{
  const ffDir = process.env.EDITOR_FFMPEG_DIR || join(ROOT, 'tools', 'ffmpeg', 'bin')
  if (existsSync(join(ffDir, 'ffmpeg.exe'))) setFfmpegDir(ffDir)
}

// si se corta la CLI (Ctrl+C, límite de tiempo de una IA), FFmpeg no se queda trabajando solo
process.on('exit', killAll)
for (const sg of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sg, () => process.exit(130))

/** JSON de un archivo (admite el BOM que añaden el Bloc de notas y PowerShell). */
const readJson = (f: string) => JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, ''))

const argv = process.argv.slice(2)
const cmd = argv[0]
const pos: string[] = []
const flags: Record<string, string | true> = {}
for (let i = 1; i < argv.length; i++) {
  const a = argv[i]
  if (a.startsWith('--')) {
    const eq = a.indexOf('=')
    const k = eq < 0 ? a.slice(2) : a.slice(2, eq)
    const v = eq < 0 ? undefined : a.slice(eq + 1) // el valor puede llevar "="
    if (v !== undefined) flags[k] = v
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) flags[k] = argv[++i]
    else flags[k] = true
  } else pos.push(a)
}
const flag = (k: string, def?: string) => (typeof flags[k] === 'string' ? (flags[k] as string) : def)
/** Número o tiempo ("12.5", "1:02.5"). */
function num(k: string, def: number): number {
  if (flags[k] === undefined) return def
  const errs: string[] = []
  const v = parseTime(flags[k] === true ? '' : (flags[k] as string), `--${k}`, errs)
  return v ?? fail(errs[0])
}
const JSON_OUT = !!flags.json
const log = (...m: unknown[]) => process.stderr.write(m.map(String).join(' ') + '\n')
const out = (data: unknown, text?: string) => {
  process.stdout.write((JSON_OUT || text === undefined ? JSON.stringify(data, null, 1) : text) + '\n')
}
const f2 = (x: number) => x.toFixed(2)

let lastPct = -1
const progress = (label: string) => (p: number) => {
  const pct = Math.floor(p * 100)
  if (pct >= lastPct + 10 || (pct === 100 && lastPct < 100)) {
    lastPct = pct
    log(`${label} ${pct}%`)
  }
}

function fail(msg: string): never {
  log('ERROR: ' + msg)
  process.exit(1)
}

// ------------------------------------------------------------ medios

const probed = new Map<string, Asset>()
async function probe(path: string): Promise<Asset> {
  const abs = resolve(path)
  if (probed.has(abs)) return probed.get(abs)!
  if (!existsSync(abs)) throw new Error(`no existe: ${abs}`)
  let a = await probeAsset(abs)
  // las fotos Insta360 crudas necesitan coserse a una imagen antes de usarse
  if (a.raw360 && a.kind === 'image') a = await processAsset(a, false)
  probed.set(abs, a)
  return a
}

/** Proyecto mínimo con un solo clip (para transcribir/analizar un archivo suelto). */
async function singleClipProject(file: string, from?: number, to?: number): Promise<Project> {
  const a = await probe(file)
  const p = newProject(basename(file))
  p.assets.push(a)
  const c = newMediaClip(a, 0, 'video')
  if (from !== undefined) c.in = from
  if (to !== undefined) c.out = Math.min(to, a.duration)
  p.tracks.find((t) => t.kind === 'video' && t.name === 'Vídeo 1')!.clips.push(c)
  return p
}

// ------------------------------------------------------------ recetas y proyectos

interface Loaded {
  project: Project
  recipe?: Recipe
  baseDir: string
  warnings: string[]
  segments?: ReturnType<typeof compileRecipe>['segments']
}

async function loadRecipe(file: string, opts: { transcribe: boolean }): Promise<Loaded> {
  const baseDir = dirname(resolve(file))
  let r: Recipe
  try {
    r = readJson(file)
  } catch (e) {
    fail(`no se pudo leer la receta ${file}: ${(e as Error).message}`)
  }
  const res = (src: string) => (isAbsolute(src) ? resolve(src) : resolve(baseDir, src))
  // sondear todos los medios citados
  const srcs = new Set<string>()
  for (const c of r.clips ?? []) c?.src && srcs.add(res(c.src))
  for (const c of r.overlays ?? []) c?.src && srcs.add(res(c.src))
  for (const c of r.audio ?? []) c?.src && srcs.add(res(c.src))
  const assets = new Map<string, Asset>()
  const missing: string[] = []
  for (const s of srcs) {
    try {
      assets.set(s, await probe(s))
    } catch (e) {
      missing.push(`${s}: ${(e as Error).message}`)
    }
  }
  if (missing.length) log('Medios que no se pudieron leer:\n  ' + missing.join('\n  '))

  // quitar silencios -> tramos keep
  for (const [i, c] of (r.clips ?? []).entries()) {
    const opt = c.cutSilences ?? r.cutSilences
    if (!opt || c.keep) continue
    const a = assets.get(res(c.src))
    if (!a || !a.hasAudio) continue
    const o: SilenceOpts = typeof opt === 'object' ? opt : {}
    const bad: string[] = []
    const tin = Math.max(0, parseTime(c.in, `clips[${i}].in`, bad) ?? 0)
    const dur = parseTime(c.dur, `clips[${i}].dur`, bad)
    const tout = Math.min(a.duration, parseTime(c.out, `clips[${i}].out`, bad) ?? (dur !== undefined ? tin + dur : a.duration))
    if (bad.length || tout - tin < 0.1) continue // compileRecipe explica el error
    const sil = await detectSilences(a.raw360 ? a.raw360.files[0] : a.path, tin, tout, o.thresholdDb ?? -35, o.minSilence ?? 0.5)
    c.keep = keepFromSilences(tin, tout, sil, o.padding ?? 0.12)
    log(`clips[${i}]: ${sil.length} silencios → ${c.keep.length} tramos`)
  }

  // cortar al ritmo: golpes de la música
  const beats = new Map<string, number[]>()
  if (r.cutToBeat) {
    const mi = typeof r.cutToBeat === 'object' ? r.cutToBeat.music ?? 0 : 0
    const src = r.audio?.[mi]?.src
    const a = src ? assets.get(res(src)) : undefined
    if (a) {
      const b = await detectBeats(a.path)
      beats.set(a.path, b.beats)
      log(`${basename(a.path)}: ${b.bpm} BPM, ${b.beats.length} golpes`)
    }
  }

  let compiled
  try {
    compiled = compileRecipe(r, { assets, resolve: res, beats })
  } catch (e) {
    if (e instanceof RecipeError) fail(e.message)
    throw e
  }
  const p = compiled.project
  if (r.subtitles?.srt) {
    p.subtitles.cues = parseSrt(readFileSync(res(r.subtitles.srt), 'utf8'))
  } else if (r.subtitles?.auto && opts.transcribe) {
    log('Transcribiendo con Whisper...')
    p.subtitles.cues = await transcribe(p, null, r.subtitles.lang ?? 'es', progress('transcripción'))
  }
  return { project: p, recipe: r, baseDir, warnings: compiled.warnings, segments: compiled.segments }
}

async function load(file: string, opts = { transcribe: true }): Promise<Loaded> {
  if (!file) fail('falta el archivo (receta .json o proyecto .vproj)')
  if (!existsSync(file)) fail(`no existe: ${file}`)
  const ext = extname(file).toLowerCase()
  if (ext === '.vproj') return { project: readJson(file), baseDir: dirname(resolve(file)), warnings: [] }
  return loadRecipe(file, opts)
}

const buildEnv = (jobId: string) => ({ tmpDir: jobsDir(), fontsDir: fontsDir(), rnnoiseModel: rnnoiseModel(), jobId })

async function renderFrames(p: Project, outputId: string, times: number[], dir: string, prefix: string): Promise<string[]> {
  mkdirSync(dir, { recursive: true })
  // usa el vídeo estabilizado si ya está en caché (no lanza Gyroflow para un fotograma)
  const prep = await prepareSources(structuredClone(p), { cachedOnly: true })
  const files = times.map((t) => join(dir, `${prefix}_${outputId}_${t.toFixed(2).replace('.', '_')}.png`))
  await parallel(times, 3, async (t, i) => {
    const b = buildFrame(p, outputId, t, files[i], { ...buildEnv(`frame_${process.pid}_${Date.now()}_${i}`), sources: { video: prep.video } })
    for (const sf of b.files) writeFileSync(sf.path, sf.content, 'utf8')
    const r = await run('ffmpeg', b.args)
    for (const sf of b.files) rmSync(sf.path, { force: true })
    if (r.code !== 0) throw new Error(`fotograma t=${t}: ${r.stderr.split('\n').filter((l) => /error|invalid/i.test(l)).slice(-3).join(' ')}`)
  })
  return files
}

/** Hoja de contactos con la marca de tiempo en cada miniatura. */
async function tileImages(files: string[], times: number[], outFile: string, cols: number, width: number) {
  const font = fpath(join(fontsDir(), 'Montserrat-Bold.ttf'))
  const inputs = files.flatMap((f) => ['-i', f])
  const parts = files.map((_, i) => {
    const t = times[i]
    const label = `${Math.floor(t / 60)}\\:${(t % 60).toFixed(1).padStart(4, '0')}`
    return `[${i}:v]scale=${width}:-2,setsar=1,format=yuv420p,drawtext=fontfile=${font}:text='${label}':x=6:y=6:fontsize=${Math.max(12, Math.round(width / 11))}:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=4[t${i}]`
  })
  const rows = Math.ceil(files.length / cols)
  const graph = parts.join(';') + ';' + files.map((_, i) => `[t${i}]`).join('') + `concat=n=${files.length}:v=1:a=0,tile=${cols}x${rows}:padding=4:margin=4[o]`
  const r = await run('ffmpeg', ['-hide_banner', '-y', '-v', 'error', ...inputs, '-filter_complex', graph, '-map', '[o]', '-frames:v', '1', '-q:v', '3', outFile])
  if (r.code !== 0) throw new Error('hoja de contactos: ' + r.stderr.slice(-600))
}

function timeArg(s: string): number {
  const errs: string[] = []
  return parseTime(s.trim(), 'tiempo', errs) ?? fail(errs[0])
}

function spread(from: number, to: number, n: number): number[] {
  if (n <= 1) return [(from + to) / 2]
  const step = (to - from) / n
  return Array.from({ length: n }, (_, i) => Math.round((from + step * (i + 0.5)) * 100) / 100)
}

// ------------------------------------------------------------ comandos

const HELP = `Editor de vídeo · CLI (para IAs y scripts). Tiempos en segundos o "m:ss.s".

  doctor                         Comprueba FFmpeg, GPU, Whisper y fuentes.
  probe <archivos...>            Datos de cada medio (duración, tamaño, fps, audio, 360).
  look <vídeo> [--n 12] [--cols 4] [--from a --to b] [--width 360] [--out hoja.jpg]
                                 Hoja de contactos con marcas de tiempo: para "ver" un vídeo.
  transcribe <vídeo> [--lang es] [--from a --to b] [--words] [--out palabras.json]
                                 Transcripción con tiempos (líneas "[ini-fin] frase"; --words = palabra a palabra).
  silences <vídeo> [--db -35] [--min 0.5] [--pad 0.12]
                                 Silencios y tramos con voz (para "keep").
  scenes <vídeo> [--threshold 0.3]  Cambios de plano.
  beats <música> [--every 1] [--from a --to b]
                                 Tempo (BPM) y golpes de ritmo (para "cutToBeat" o para cortar a mano).
  build <receta.json> [--out proyecto.vproj] [--no-subs]
                                 Compila la receta (sondea, quita silencios, transcribe) y guarda el proyecto.
  describe <receta.json|proyecto.vproj>   Resumen legible del montaje (pistas, clips, tiempos).
  frames <receta|vproj> [--t 1,3.5,8 | --n 8] [--output vertical] [--dir carpeta] [--sheet]
                                 Renderiza fotogramas EXACTOS del resultado final (para revisar antes de exportar).
  render <receta|vproj> [--outputs vertical,horizontal] [--preset social] [--dir carpeta] [--name base]
                        [--range a-b] [--srt] [--no-subs]
                                 Exporta. Por defecto: todas las salidas, junto a la receta, en ./export.
  open <proyecto.vproj>          Abre el proyecto en el editor (la persona lo retoca a mano).
  recipe-help                    Referencia completa del formato de receta.

  Opciones comunes: --json (salida JSON)
`

async function main() {
  switch (cmd) {
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      return void process.stdout.write(HELP)

    case 'recipe-help': {
      const f = join(ROOT, 'docs', 'RECETAS.md')
      return void process.stdout.write(existsSync(f) ? readFileSync(f, 'utf8') : 'Falta docs/RECETAS.md\n')
    }

    case 'doctor': {
      const env = await checkEnv()
      const res = {
        ffmpeg: env.version || 'NO ENCONTRADO',
        ffmpegDir: ffmpegDir() ?? '(PATH)',
        filtrosQueFaltan: env.missing.length ? env.missing : 'ninguno',
        gpu: env.nvenc ? 'NVENC disponible' : `solo CPU (${env.nvencError || 'sin NVENC'})`,
        whisper: existsSync(whisperModel()) ? 'ok' : `falta ${whisperModel()}`,
        vozLimpia: existsSync(deepFilterBin()) ? 'DeepFilterNet ok' : 'falta DeepFilterNet (Instalar.bat); se usará RNNoise',
        giroscopio: existsSync(gyroflowBin()) ? 'Gyroflow ok' : 'falta Gyroflow (Instalar.bat); se usará deshake',
        fuentes: fontsDir(),
        raiz: appRoot(),
        salidas: OUTPUT_PRESETS.map((o) => `${o.id} (${o.width}x${o.height}${o.kind === '360' ? ', 360' : ''})`),
        presets: EXPORT_PRESETS.map((p) => `${p.id}: ${p.name}`)
      }
      return out(res, Object.entries(res).map(([k, v]) => `${k}: ${Array.isArray(v) ? '\n  ' + v.join('\n  ') : v}`).join('\n'))
    }

    case 'probe': {
      if (!pos.length) fail('uso: probe <archivos...>')
      const list = []
      for (const f of pos) {
        try {
          const a = await probe(f)
          list.push({ file: a.path, kind: a.kind, duration: Number(a.duration.toFixed(3)), width: a.width, height: a.height, fps: Number(a.fps.toFixed(3)), audio: a.hasAudio, is360: a.is360, raw360: !!a.raw360, codec: a.vcodec })
        } catch (e) {
          list.push({ file: f, error: (e as Error).message })
        }
      }
      return out(list, list.map((a: any) => (a.error ? `${a.file}: ERROR ${a.error}` : `${a.file}: ${a.kind} ${a.duration}s ${a.width}x${a.height} ${a.fps}fps${a.audio ? ' audio' : ''}${a.is360 ? ' 360' : ''}`)).join('\n'))
    }

    case 'look': {
      const file = pos[0] ?? fail('uso: look <vídeo>')
      const a = await probe(file)
      const n = num('n', 12)
      const from = num('from', 0)
      const to = Math.min(num('to', a.duration), a.duration)
      const times = a.kind === 'image' ? [0] : spread(from, to, n)
      const dir = join(jobsDir(), `look_${Date.now()}`)
      mkdirSync(dir, { recursive: true })
      const shots = times.map((t, i) => ({ t, f: join(dir, `f${i}.jpg`), ok: false }))
      await parallel(shots, 4, async (x) => {
        const vf = a.is360 ? 'v360=input=e:output=flat:h_fov=100:v_fov=70:w=640:h=448,' : ''
        const r = await run('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-ss', String(x.t), '-i', a.raw360 ? a.raw360.files[0] : a.path, '-frames:v', '1', '-vf', `${vf}scale=640:-2`, '-q:v', '4', x.f])
        x.ok = r.code === 0 && existsSync(x.f)
      })
      const good = shots.filter((x) => x.ok) // si un fotograma falla, los demás conservan su tiempo
      if (!good.length) fail('no se pudo leer ningún fotograma del vídeo')
      const outFile = resolve(flag('out') ?? join(dirname(resolve(file)), `${basename(file, extname(file))}_hoja.jpg`))
      await tileImages(good.map((x) => x.f), good.map((x) => x.t), outFile, Math.min(num('cols', 4), good.length), num('width', 360))
      rmSync(dir, { recursive: true, force: true })
      return out({ sheet: outFile, times }, `Hoja: ${outFile}\nTiempos: ${times.join(', ')}`)
    }

    case 'transcribe': {
      const file = pos[0] ?? fail('uso: transcribe <vídeo>')
      const from = flags.from !== undefined ? num('from', 0) : undefined
      const to = flags.to !== undefined ? num('to', 0) : undefined
      const isProj = /\.vproj$/i.test(file)
      const p = isProj ? (readJson(resolve(file)) as Project) : await singleClipProject(file, from, to)
      const off = isProj ? 0 : (from ?? 0)
      const cues = (await transcribe(p, null, flag('lang', 'es')!, progress('transcripción'))).map((c) => ({
        start: c.start + off,
        end: c.end + off,
        text: c.words.map((w) => w.text).join(' '),
        words: c.words.map((w) => ({ t: w.text, s: Number((w.start + off).toFixed(2)), e: Number((w.end + off).toFixed(2)) }))
      }))
      if (flag('out')) writeFileSync(resolve(flag('out')!), JSON.stringify(cues, null, 1), 'utf8')
      const text = cues
        .map((c) => (flags.words ? `[${f2(c.start)}-${f2(c.end)}] ` + c.words.map((w) => `${w.t}@${w.s}`).join(' ') : `[${f2(c.start)}-${f2(c.end)}] ${c.text}`))
        .join('\n')
      return out(cues, text + (isProj ? '\n(tiempos del vídeo FINAL)' : '\n(tiempos en segundos de la FUENTE: úsalos en "in"/"out"/"keep" de la receta)'))
    }

    case 'silences': {
      const file = pos[0] ?? fail('uso: silences <vídeo>')
      const a = await probe(file)
      if (!a.hasAudio) fail('el archivo no tiene audio')
      const sil = await detectSilences(a.path, 0, a.duration, num('db', -35), num('min', 0.5))
      const keep = keepFromSilences(0, a.duration, sil, num('pad', 0.12))
      const kept = keep.reduce((s, k) => s + (k[1] - k[0]), 0)
      const res = { duration: a.duration, silences: sil.map((s) => [Number(s.start.toFixed(2)), Number(s.end.toFixed(2))]), keep, keptDuration: Number(kept.toFixed(2)) }
      return out(res, `Silencios: ${res.silences.map((s) => s.join('-')).join(', ') || 'ninguno'}\nTramos con voz (keep): ${JSON.stringify(keep)}\nDuración: ${f2(a.duration)} s → ${f2(kept)} s`)
    }

    case 'scenes': {
      const file = pos[0] ?? fail('uso: scenes <vídeo>')
      const a = await probe(file)
      const times = (await detectScenes(a.path, 0, a.duration, num('threshold', 0.3))).map((t) => Number(t.toFixed(2)))
      return out({ cuts: times }, `Cambios de plano: ${times.join(', ') || 'ninguno'}`)
    }

    case 'beats': {
      const file = pos[0] ?? fail('uso: beats <música>')
      const a = await probe(file)
      if (!a.hasAudio) fail('el archivo no tiene audio')
      const from = num('from', 0)
      const to = Math.min(num('to', a.duration), a.duration)
      const r = await detectBeats(a.path, from, to)
      const grid = beatGrid(r.beats, num('every', 1))
      const res = { bpm: r.bpm, beatSeconds: r.bpm ? Number((60 / r.bpm).toFixed(3)) : 0, count: grid.length, beats: grid }
      return out(res, r.beats.length
        ? `Tempo: ${r.bpm} BPM (un golpe cada ${res.beatSeconds} s)\nGolpes${num('every', 1) > 1 ? ` (1 de cada ${num('every', 1)})` : ''}: ${grid.map(f2).join(', ')}`
        : 'No se encontró ritmo (¿música sin percusión?)')
    }

    case 'build': {
      const file = pos[0] ?? fail('uso: build <receta.json>')
      const L = await load(file, { transcribe: !flags['no-subs'] })
      const dest = resolve(flag('out') ?? join(L.baseDir, `${basename(file, extname(file))}.vproj`))
      writeFileSync(dest, JSON.stringify(L.project), 'utf8')
      for (const w of L.warnings) log('aviso: ' + w)
      return out({ project: dest, warnings: L.warnings, segments: L.segments }, `Proyecto: ${dest}\n${describeProject(L.project)}`)
    }

    case 'describe': {
      const L = await load(pos[0], { transcribe: false })
      for (const w of L.warnings) log('aviso: ' + w)
      return out({ project: L.project, segments: L.segments }, describeProject(L.project))
    }

    case 'frames': {
      const L = await load(pos[0], { transcribe: !flags['no-subs'] })
      const p = L.project
      const o = flag('output', p.outputs[0].id)!
      if (!p.outputs.some((x) => x.id === o)) fail(`salida "${o}" no está en el proyecto (${p.outputs.map((x) => x.id).join(', ')})`)
      const dur = projectDuration(p)
      const times = flag('t') ? flag('t')!.split(',').map(timeArg) : spread(0, dur, num('n', 6))
      const dir = resolve(flag('dir') ?? join(L.baseDir, 'frames'))
      const files = await renderFrames(p, o, times, dir, basename(pos[0], extname(pos[0])))
      let sheet: string | undefined
      if (flags.sheet || files.length > 1) {
        sheet = join(dir, `hoja_${o}.jpg`)
        await tileImages(files, times, sheet, Math.min(num('cols', 4), files.length), num('width', o === 'vertical' ? 240 : 400))
      }
      return out({ files, sheet, times }, `${files.join('\n')}${sheet ? `\nHoja: ${sheet}` : ''}`)
    }

    case 'render': {
      const L = await load(pos[0], { transcribe: !flags['no-subs'] })
      const p = L.project
      for (const w of L.warnings) log('aviso: ' + w)
      cleanTemp()
      const env = await checkEnv()
      setJobsNvenc(env.nvenc)
      if (!env.nvenc) log(`GPU no disponible, se codifica por CPU (${env.nvencError.slice(0, 120)})`)
      const ex = L.recipe?.export ?? {}
      const outs = (flag('outputs') ?? p.outputs.map((o) => o.id).join(',')).split(',').map((s) => s.trim()).filter(Boolean)
      const dir = resolve(flag('dir') ?? (ex.dir ? resolve(L.baseDir, ex.dir) : join(L.baseDir, 'export')))
      mkdirSync(dir, { recursive: true })
      const base = (flag('name') ?? ex.name ?? p.name).replace(/[\\/:*?"<>|]/g, '_')
      const range = flag('range')?.split('-').map(timeArg)
      if (range && (range.length !== 2 || range[1] <= range[0])) fail('--range: usa inicio-fin, p. ej. --range 5-12.5')
      const results = []
      for (const oid of outs) {
        const o = p.outputs.find((x) => x.id === oid)
        if (!o) fail(`salida "${oid}" no está en el proyecto (${p.outputs.map((x) => x.id).join(', ')})`)
        const presetId = flag('preset') ?? ex.presets?.[oid] ?? ex.preset ?? (o.kind === '360' || o.width >= 2560 ? 'youtube_hq' : 'social')
        const preset = EXPORT_PRESETS.find((x) => x.id === presetId) ?? fail(`preset "${presetId}" no existe`)
        const file = join(dir, `${base}_${oid}.${preset.container}`)
        const req: ExportRequest = {
          outputId: oid, presetId, fps: p.fps, file,
          burnSubtitles: !flags['no-subs'] && (ex.burnSubtitles ?? true),
          sidecarSrt: !!flags.srt || !!ex.srt,
          normalizeAudio: p.audio.normalize,
          inject360: o.kind === '360',
          range: range && range.length === 2 ? { start: range[0], end: range[1] } : undefined
        }
        log(`Exportando ${oid} (${preset.name}) → ${file}`)
        lastPct = -1
        const t0 = Date.now()
        const msg = await exportProject(p, req, { onProgress: progress(oid), onLog: (m) => log(m) })
        if (msg) log(msg)
        results.push({ output: oid, preset: presetId, file, seconds: Math.round((Date.now() - t0) / 100) / 10 })
      }
      return out(results, results.map((r) => `${r.output}: ${r.file} (${r.seconds}s)`).join('\n'))
    }

    case 'open': {
      const file = resolve(pos[0] ?? fail('uso: open <proyecto.vproj>'))
      if (!existsSync(file)) fail(`no existe: ${file}${/\.json$/i.test(file) ? ' (para una receta: build y luego open del .vproj)' : ''}`)
      const exe = join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
      if (!existsSync(join(ROOT, 'out', 'main', 'index.js'))) fail('compila antes la app: npm run build')
      const child = spawn(exe, [ROOT, file], { detached: true, stdio: 'ignore' })
      child.unref()
      return out({ opened: file }, `Abriendo ${file} en el editor`)
    }

    default:
      fail(`comando desconocido "${cmd}". Usa: help`)
  }
}

main().catch((e) => {
  log('ERROR: ' + ((e as Error).message ?? e))
  process.exit(1)
})
