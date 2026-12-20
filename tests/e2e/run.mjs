// Prueba de extremo a extremo dentro de Electron:
//   $env:EDITOR_E2E="<ruta a este fichero>"; npx electron-vite preview
// Importa medios de prueba, monta un proyecto, transcribe, captura pantallas y exporta.
import { writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const DIR = join(tmpdir(), 'editor-video-tests')
const OUT = process.env.EDITOR_E2E_OUT || join(DIR, 'e2e')
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log('[e2e]', ...a)

export default async function (win) {
  win.webContents.on('console-message', (e) => { const m = e.message ?? e; if (e.level === 'error' || e.level === 3 || /error/i.test(String(m))) log('consola', String(m).slice(0, 400)) })
  win.webContents.on('render-process-gone', (_e, d) => log('RENDERER CAÍDO', JSON.stringify(d)))
  win.unmaximize()
  win.setSize(1600, 980)
  win.show()
  win.focus()
  win.webContents.setBackgroundThrottling(false)
  const js = (code) => win.webContents.executeJavaScript(code, true)
  const shot = async (name) => {
    await sleep(700)
    win.webContents.invalidate()
    await js(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`)
    const img = await win.webContents.capturePage()
    writeFileSync(join(OUT, `${name}.png`), img.toPNG())
    log('captura', name)
  }
  await sleep(1500)
  log('DOM', await js(`document.body.innerText.slice(0, 200).replace(/\\n/g, ' | ')`))
  const files = ['talk.mp4', 'a.mp4', 'b.mp4', 'img.png', 'music.mp3', 'eq.mp4'].map((f) => join(DIR, f).replace(/\\/g, '/'))
  for (const f of files) if (!existsSync(f)) throw new Error('Falta ' + f + ' (ejecuta npm test antes)')
  await js(`(async () => {
    const E = window.__editor
    const assets = await window.api.importMedia(${JSON.stringify(files)})
    E.getState().commit((p) => { for (const a of assets) p.assets.push(a) })
    return assets.length
  })()`)
  // esperar proxies
  for (let i = 0; i < 120; i++) {
    const st = await js(`window.__editor.getState().project.assets.map(a => a.status).join(',')`)
    if (!st.includes('processing')) { log('proxies', st); break }
    if (i === 119) log('PROXIES SIN TERMINAR', st)
    await sleep(1000)
  }
  await shot('01_medios')

  // montar proyecto
  await js(`(() => {
    const E = window.__editor, s = E.getState()
    const byName = (n) => s.project.assets.find(a => a.name === n)
    s.commit((p) => {
      const talk = E.ops.addAssetClip(p, byName('talk.mp4'), 0)
      talk.fit = 'contain'; talk.effects.blurFill = true
      const a = E.ops.addAssetClip(p, byName('a.mp4'), talk.out)
      a.out = 3; a.anim.loop = { type: 'kenBurnsIn', intensity: 1 }
      const b = E.ops.addAssetClip(p, byName('b.mp4'), a.start + 3)
      b.out = 3
      E.ops.setTransition(p, b.id, 'circleopen', 0.6)
      const img = E.ops.addAssetClip(p, byName('img.png'), 1, p.tracks.find(t => t.kind === 'video').id)
      img.out = 3
      img.transform.scale = { value: 0.3 }
      img.transform.x = { value: 0.25 }
      img.transform.y = { value: -0.3 }
      img.transform.rotation = { value: 0, keys: [{ t: 0, v: -20, ease: 'easeInOut' }, { t: 3, v: 20, ease: 'linear' }] }
      img.anim.in = { type: 'pop', duration: 0.5 }
      const mu = E.ops.addAssetClip(p, byName('music.mp3'), 0)
      mu.out = 12; mu.audio.volume = 0.3
      const tx = E.ops.addText(p, 0.3, '¡A pescar!')
      tx.text.style.font = 'Anton'; tx.text.style.size = 140; tx.text.anim = 'pop'
      tx.transform.y = { value: -0.32 }
      const eq = E.ops.addAssetClip(p, byName('eq.mp4'), b.start + 3)
      eq.out = 3
      eq.view360.yaw = { value: 0, keys: [{ t: 0, v: 0, ease: 'easeInOut' }, { t: 3, v: 120, ease: 'linear' }] }
      p.audio.ducking = true
      p.name = 'Prueba E2E'
    })
  })()`)
  await shot('02_montado')

  // transcripción
  const t0 = Date.now()
  const n = await js(`(async () => {
    const s = window.__editor.getState()
    const cues = await window.api.transcribe(s.project, null, 'es')
    s.commit((p) => { p.subtitles.cues = cues })
    return cues.map(c => c.words.map(w => w.text).join(' ')).join(' | ')
  })()`)
  log('transcripción', ((Date.now() - t0) / 1000).toFixed(1) + 's', n)

  const at = async (t, name, extra = '') => {
    await js(`(() => { const s = window.__editor.getState(); ${extra}; s.setTime(${t}) })()`)
    await sleep(1200)
    await shot(name)
  }
  await at(1.6, '03_vertical_t1.6', `s.select([s.project.tracks.find(t => t.kind === 'video').clips[0]?.id].filter(Boolean))`)
  const bStart = await js(`window.__editor.getState().project.tracks.flatMap(t => t.clips).find(c => c.transitionIn)?.start ?? 0`)
  await at(bStart + 0.3, '04_transicion')
  const eqStart = await js(`window.__editor.getState().project.tracks.flatMap(t => t.clips).find(c => c.view360)?.start ?? 0`)
  await at(eqStart + 1.5, '05_360', `s.select([s.project.tracks.flatMap(t => t.clips).find(c => c.view360).id])`)
  await at(1.6, '06_horizontal', `s.select([]); s.commit(p => { p.activeOutput = 'horizontal' })`)

  // comparación preview vs FFmpeg en el mismo instante
  for (const [t, out] of [[1.6, 'vertical'], [eqStart + 1.5, 'vertical']]) {
    const f = join(OUT, `ff_${out}_${t.toFixed(2)}.png`).replace(/\\/g, '/')
    try {
      await js(`window.api.renderFrame(window.__editor.getState().project, '${out}', ${t}, '${f}')`)
      log('fotograma ffmpeg', f)
    } catch (e) { log('ERROR fotograma', String(e).slice(0, 500)) }
  }
  await js(`(() => { const s = window.__editor.getState(); s.commit(p => { p.activeOutput = 'vertical' }); s.set({ previewQuality: 1 }); s.setTime(${eqStart + 1.5}) })()`)
  await sleep(1500)
  const pv = await js(`(() => { try { return document.querySelector('.surface canvas.layer').toDataURL('image/png') } catch (e) { return 'ERR:' + e } })()`)
  if (pv.startsWith('ERR')) log('toDataURL', pv)
  else writeFileSync(join(OUT, `pv_vertical_${(eqStart + 1.5).toFixed(2)}.png`), Buffer.from(pv.split(',')[1], 'base64'))

  // herramientas: zoom automático, estabilización, voz limpia y ritmo (con los botones reales)
  const click = (txt) => js(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.includes(${JSON.stringify(txt)})); if (!b) return 'NO ENCONTRADO: ' + ${JSON.stringify(txt)}; b.click(); return 'ok' })()`)
  await js(`(() => { const s = window.__editor.getState(); s.select([]); s.setTime(2.2) })()`)
  await sleep(400)
  log('zoom auto', await js(`(() => { const sec = [...document.querySelectorAll('.section')].find(x => x.querySelector('.section-h').textContent.includes('Zoom automático')); const t = sec && sec.querySelector('.section-h .toggle'); if (!t) return 'sin interruptor'; t.click(); return JSON.stringify(window.__editor.getState().project.autoZoom) })()`))
  await shot('09_zoom_auto')
  await js(`(() => {
    const s = window.__editor.getState()
    const v = s.project.tracks.filter(t => t.kind === 'video').pop()
    s.commit(p => {
      const tk = p.tracks.find(t => t.id === v.id)
      tk.clips[0].audio.cleanVoice = 1
      tk.clips[1].effects.gyro = 0.6
    })
    s.select([v.clips[0].id]); s.setTime(1)
  })()`)
  await sleep(500)
  await js(`document.querySelector('.inspector').scrollTop = 99999`)
  await shot('10_voz_limpia')
  await js(`(() => { const s = window.__editor.getState(); s.select([s.project.tracks.filter(t => t.kind === 'video').pop().clips[1].id]) })()`)
  await sleep(400)
  await js(`(() => { const i = document.querySelector('.inspector'); const r = [...i.querySelectorAll('.row')].find(x => x.querySelector('.row-l').textContent === 'Estabilizar'); if (r) r.scrollIntoView() })()`)
  await shot('11_giroscopio')
  // ritmo: la música de prueba es un tono (sin golpes); luego se usan los golpes de la batería de la prueba de la CLI
  await js(`(() => { const s = window.__editor.getState(); s.select([s.project.tracks.find(t => t.kind === 'audio' && t.clips.length).clips[0].id]) })()`)
  await sleep(400)
  log('detectar ritmo', await click('Detectar ritmo'))
  await sleep(3000)
  const drums = join(DIR, 'cli', 'drums.wav').replace(/\\/g, '/')
  if (existsSync(drums)) {
    log('golpes batería', await js(`(async () => {
      const s = window.__editor.getState()
      const mu = s.project.assets.find(a => a.name === 'music.mp3')
      const r = await window.api.beats('${drums}')
      s.updateAsset({ ...mu, beats: r.beats, bpm: r.bpm })
      return r.bpm + ' BPM, ' + r.beats.length
    })()`))
    await sleep(500)
    log('ajustar', await click('Ajustar cortes al ritmo'))
    await sleep(600)
    log('cortes', await js(`window.__editor.getState().project.tracks.filter(t => t.kind === 'video').pop().clips.map(c => (c.start + (c.out - c.in) / c.speed).toFixed(2)).join(', ')`))
    await shot('12_ritmo')
  } else log('falta', drums, '(ejecuta npm test antes)')

  // guardar proyecto y exportar ambos formatos
  const proj = join(OUT, 'prueba.vproj').replace(/\\/g, '/')
  await js(`window.api.saveProject('${proj}', JSON.stringify(window.__editor.getState().project))`)
  if (process.env.E2E_NOEXPORT) { log('fin (sin exportar)'); return }
  const outDir = OUT.replace(/\\/g, '/')
  await js(`(async () => {
    const s = window.__editor.getState()
    const reqs = [
      { outputId: 'vertical', presetId: 'social', fps: 30, file: '${outDir}/export_vertical.mp4', burnSubtitles: true, sidecarSrt: true, normalizeAudio: true },
      { outputId: 'horizontal', presetId: 'youtube_hq', fps: 30, file: '${outDir}/export_horizontal.mp4', burnSubtitles: true, sidecarSrt: false, normalizeAudio: true }
    ]
    const infos = await window.api.exportStart(s.project, reqs)
    s.set({ jobs: infos, showExport: true })
  })()`)
  const te = Date.now()
  for (let i = 0; i < 600; i++) {
    const st = await js(`window.__editor.getState().jobs.map(j => j.status + ':' + Math.round(j.progress*100)).join(',')`)
    if (st && !/queued|running/.test(st)) { log('export', st, ((Date.now() - te) / 1000).toFixed(1) + 's'); break }
    if (i === 10) await shot('07_exportando')
    await sleep(1000)
  }
  const errs = await js(`window.__editor.getState().jobs.filter(j => j.error).map(j => j.error).join('\\n')`)
  if (errs) log('ERRORES EXPORT', errs)
  await shot('08_export_fin')
  log('fin')
}
