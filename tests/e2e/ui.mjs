// Interfaz con ratón y teclado de verdad (eventos de entrada, no llamadas internas): escribir, atajos, recortar, arrastrar, reproducir.
// Lo lanza `npm run e2e` después de run.mjs. Usa los medios que ese guion ya dejó en caché.
import { existsSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const DIR = join(tmpdir(), 'editor-video-tests')
const OUT = process.env.EDITOR_E2E_OUT || join(DIR, 'e2e')
mkdirSync(OUT, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let bad = 0
const check = (name, ok, extra = '') => {
  if (!ok) bad++
  console.log(`[ui] ${ok ? 'ok   ' : 'FALLO'} ${name} ${extra}`)
}

export default async function (win) {
  win.unmaximize()
  win.setSize(1600, 980)
  win.show()
  win.focus()
  const wc = win.webContents
  wc.setBackgroundThrottling(false)
  wc.on('console-message', (e) => { if (e.level === 'error') { bad++; console.log('[ui] consola', String(e.message).slice(0, 300)) } })
  const js = (code) => wc.executeJavaScript(code, true)
  const shot = async (name) => { await sleep(500); writeFileSync(join(OUT, `${name}.png`), (await wc.capturePage()).toPNG()) }
  const mouse = (type, p, o = {}) => wc.sendInputEvent({ type, x: Math.round(p.x), y: Math.round(p.y), button: 'left', clickCount: 1, ...o })
  const click = async (p) => { mouse('mouseMove', p); mouse('mouseDown', p); mouse('mouseUp', p); await sleep(120) }
  const drag = async (a, b) => {
    mouse('mouseMove', a); mouse('mouseDown', a)
    for (let i = 1; i <= 8; i++) { mouse('mouseMove', { x: a.x + ((b.x - a.x) * i) / 8, y: a.y + ((b.y - a.y) * i) / 8 }, { modifiers: ['leftButtonDown'] }); await sleep(16) }
    mouse('mouseUp', b); await sleep(150)
  }
  const key = async (keyCode, modifiers = []) => { wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); await sleep(80) }
  const type = async (t) => { for (const ch of t) wc.sendInputEvent({ type: 'char', keyCode: ch }); await sleep(120) }
  /** Punto dentro de un elemento (fx, fy = 0..1). */
  const at = (sel, fx = 0.5, fy = 0.5) => js(`(() => { const e = ${sel}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width * ${fx}, y: r.top + r.height * ${fy} } })()`)
  const row = (label, inner) => `[...document.querySelectorAll('.inspector .row')].find(r => r.querySelector('.row-l').textContent === ${JSON.stringify(label)})?.querySelector(${JSON.stringify(inner)})`
  const st = (expr) => js(`(() => { const s = window.__editor.getState(); const V = s.project.tracks.filter(t => t.kind === 'video').pop(); const ops = window.__editor.ops; return ${expr} })()`)

  await sleep(1200)
  const files = ['a.mp4', 'b.mp4'].map((f) => join(DIR, f).replace(/\\/g, '/'))
  await js(`(async () => { const a = await window.api.importMedia(${JSON.stringify(files)}); window.__editor.getState().commit(p => { p.assets.push(...a) }) })()`)
  for (let i = 0; i < 60 && (await st(`s.project.assets.some(a => a.status === 'processing')`)); i++) await sleep(250)
  await js(`(() => { const E = window.__editor, s = E.getState(); s.commit(p => {
    const [A, B] = p.assets
    const c1 = E.ops.addAssetClip(p, A, 0); c1.in = 1; c1.out = 3
    const c2 = E.ops.addAssetClip(p, B, 2); c2.out = 2
    const c3 = E.ops.addAssetClip(p, A, 4); c3.in = 1; c3.out = 3
    const t = E.ops.addText(p, 0.5, 'Antes'); t.out = 3
  }) })()`)
  await sleep(300)
  const ids = await st(`V.clips.map(c => c.id)`)
  const textId = await st(`s.project.tracks.find(t => t.kind === 'text').clips[0].id`)
  const clip = (id) => `document.querySelector('[data-clip="${id}"]')`

  // --- escribir un texto y pinchar otro clip sin salir antes del campo
  await click(await at(clip(textId)))
  await click(await at(`document.querySelector('.inspector textarea')`))
  await key('a', ['control'])
  await type('Hola pescadores')
  await shot('20_texto_en_vivo')
  await click(await at(clip(ids[1])))
  const content = () => st(`s.project.tracks.find(t => t.kind === 'text').clips[0].text.content`)
  check('el texto escrito no se pierde al pinchar otro clip', (await content()) === 'Hola pescadores', await content())
  await key('z', ['control'])
  check('una ráfaga de teclas es un solo Ctrl+Z', (await content()) === 'Antes', await content())
  await key('y', ['control'])

  // --- Ctrl+S mientras se escribe
  const proj = join(OUT, 'ui.vproj').replace(/\\/g, '/')
  rmSync(proj, { force: true })
  await js(`window.__editor.getState().set({ filePath: '${proj}' })`)
  await click(await at(clip(textId)))
  await click(await at(`document.querySelector('.inspector textarea')`))
  await type('!')
  await key('s', ['control'])
  await sleep(500)
  check('Ctrl+S guarda aunque se esté escribiendo', existsSync(proj) && readFileSync(proj, 'utf8').includes('!') && !(await st('s.dirty')))

  // --- deslizador: el teclado vuelve a los atajos
  await click(await at(clip(ids[0])))
  await click(await at(row('Escala', 'input[type=range]'), 0.6))
  const sc = await st(`V.clips[0].transform.scale.value`)
  check('el deslizador cambia la escala', sc > 1.2, sc)
  await key('Space')
  check('Espacio reproduce después de usar un deslizador', await st('s.playing'))
  await sleep(300)
  await key('Space')
  check('Espacio pausa', !(await st('s.playing')))
  // --- campo numérico: entrar y salir no cambia nada; flecha sí
  const past = await st('s.past.length')
  await click(await at(row('Posición X', 'input.num')))
  await key('Tab')
  check('entrar y salir de un número no crea un paso de deshacer', (await st('s.past.length')) === past)
  await click(await at(row('Posición X', 'input.num')))
  await key('Up'); await key('Up')
  await click(await at(clip(ids[2])))
  const px = await st(`V.clips[0].transform.x.value`)
  check('las flechas del número se conservan al salir', Math.abs(px - 0.02) < 1e-6, px)

  // --- recortar no pisa al vecino
  await drag(await at(clip(ids[0]) + `.querySelector('[data-trim=R]')`), { ...(await at(clip(ids[1]))), })
  const o1 = await st(`[V.clips[0].start + (V.clips[0].out - V.clips[0].in), V.clips[1].start]`)
  check('alargar un clip se para en el siguiente', o1[0] <= o1[1] + 1e-3, o1)
  const before = await st(`V.clips[1].in`)
  const p2 = await at(clip(ids[1]) + `.querySelector('[data-trim=L]')`)
  await drag(p2, { x: p2.x + 40, y: p2.y })
  check('recortar por la izquierda', (await st(`V.clips[1].in`)) > before)
  // --- grupo contra el principio
  await js(`(() => { const s = window.__editor.getState(); s.select(${JSON.stringify(ids.slice(1))}) })()`)
  const gap0 = await st(`V.clips[2].start - V.clips[1].start`)
  const g = await at(clip(ids[1]))
  await drag(g, { x: g.x - 30, y: g.y })
  check('un grupo conserva sus distancias', Math.abs((await st(`V.clips.at(-1).start - V.clips.at(-2).start`)) - gap0) < 1e-3)

  // --- velocidad: lo siguiente se recoloca
  await js(`(() => { const s = window.__editor.getState(); s.commit(p => { const V = p.tracks.filter(t => t.kind === 'video').pop(); let t = 0; for (const c of V.clips) { c.start = t; t += c.out - c.in } }); s.select([V0()]); function V0() { return s.project.tracks.filter(t => t.kind === 'video').pop().clips[0].id } })()`)
  await js(`window.__editor.getState().commit(p => window.__editor.ops.setSpeed(p, '${ids[0]}', 0.5))`)
  const sp = await st(`[V.clips[0].start + (V.clips[0].out - V.clips[0].in) / V.clips[0].speed, V.clips[1].start]`)
  check('cámara lenta empuja lo que sigue', Math.abs(sp[0] - sp[1]) < 1e-3, sp)

  // --- reproducir cruzando cortes: nunca un destello negro
  await js(`(() => { const E = window.__editor, s = E.getState(); s.commit(p => {
    const V = p.tracks.filter(t => t.kind === 'video').pop(); V.clips = []
    for (const t of p.tracks) if (t.kind === 'text') t.clips = []
    for (let i = 0; i < 8; i++) { const c = E.ops.addAssetClip(p, p.assets[i % 2], i * 0.7, V.id); c.in = 0.2 + (i % 4); c.out = c.in + 0.7 }
  }); s.select([]); s.setTime(0) })()`)
  await sleep(1200)
  const flashes = await js(`new Promise((res) => {
    const s = window.__editor.getState(), cv = document.querySelector('.surface canvas.layer'), t = document.createElement('canvas'); t.width = t.height = 8
    const g = t.getContext('2d', { willReadFrequently: true }); let n = 0, black = 0
    s.setPlaying(true)
    const f = () => { g.drawImage(cv, 0, 0, 8, 8); const d = g.getImageData(0, 0, 8, 8).data; let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2]; n++; if (sum < 64 * 30) black++
      if (window.__editor.getState().playing && n < 1200) requestAnimationFrame(f); else res({ n, black }) }
    requestAnimationFrame(f)
  })`)
  check('sin destellos negros al cruzar 7 cortes', flashes.black === 0 && flashes.n > 60, JSON.stringify(flashes))
  await shot('21_final')
  console.log(`[ui] ${bad ? `${bad} FALLOS` : 'todo bien'}`)
  if (bad) process.exitCode = 1
}
