import { useEffect } from 'react'
import type { Clip } from '@shared/types'
import { clipDuration, clipEnd } from '@shared/anim'
import { uid } from '@shared/defaults'
import { getState, useStore } from './store'
import { api } from './api'
import { TopBar, openProject, refreshAssets, saveProject } from './components/TopBar'
import { LeftPanel, MEDIA_FILTERS, importPaths } from './components/LeftPanel'
import { Preview } from './components/Preview'
import { Inspector } from './components/Inspector'
import { Timeline } from './components/Timeline'
import { ExportDialog } from './components/ExportDialog'
import { deleteClips, findClip, freeSpot, projectEnd, sortClips, splitClip } from './ops'

let clipboard: { clip: Clip; trackId: string }[] = []

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement
  return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
}

function onKey(e: KeyboardEvent) {
  if (isTyping(e)) return
  const s = getState()
  const ctrl = e.ctrlKey || e.metaKey
  const k = e.key.toLowerCase()
  const fps = s.project.fps
  if (ctrl && k === 'z' && !e.shiftKey) { e.preventDefault(); s.undo(); return }
  if ((ctrl && k === 'y') || (ctrl && e.shiftKey && k === 'z')) { e.preventDefault(); s.redo(); return }
  if (ctrl && k === 's') { e.preventDefault(); void saveProject(e.shiftKey); return }
  if (ctrl && k === 'o') { e.preventDefault(); void openProject(); return }
  if (ctrl && k === 'e') { e.preventDefault(); s.set({ showExport: true }); return }
  if (ctrl && k === 'i') { e.preventDefault(); void api.openDialog({ title: 'Importar', filters: MEDIA_FILTERS, multi: true }).then(importPaths); return }
  if (ctrl && k === 'c') {
    clipboard = s.selection.map((id) => findClip(s.project, id)).filter(Boolean).map((f) => ({ clip: structuredClone(f!.clip), trackId: f!.track.id }))
    return
  }
  if (ctrl && (k === 'v' || k === 'd')) {
    e.preventDefault()
    const items = k === 'd' ? s.selection.map((id) => findClip(s.project, id)).filter(Boolean).map((f) => ({ clip: structuredClone(f!.clip), trackId: f!.track.id })) : clipboard
    if (!items.length) return
    const base = Math.min(...items.map((i) => i.clip.start))
    const at = k === 'd' ? Math.max(...items.map((i) => clipEnd(i.clip))) : s.time
    const ids: string[] = []
    s.commit((p) => {
      for (const it of items) {
        const t = p.tracks.find((x) => x.id === it.trackId)
        if (!t) continue
        const c: Clip = { ...structuredClone(it.clip), id: uid('clp'), transitionIn: undefined }
        c.start = freeSpot(t, at + (it.clip.start - base), clipDuration(c))
        t.clips.push(c)
        sortClips(t)
        ids.push(c.id)
      }
    })
    s.select(ids)
    return
  }
  if (ctrl) return
  switch (e.key) {
    case ' ':
      e.preventDefault()
      if (!s.playing && s.time >= projectEnd(s.project) - 0.01) s.setTime(0)
      s.setPlaying(!s.playing)
      break
    case 'ArrowLeft':
      e.preventDefault()
      s.setPlaying(false)
      s.setTime(Math.round((s.time - (e.shiftKey ? 1 : 1 / fps)) * fps) / fps)
      break
    case 'ArrowRight':
      e.preventDefault()
      s.setPlaying(false)
      s.setTime(Math.round((s.time + (e.shiftKey ? 1 : 1 / fps)) * fps) / fps)
      break
    case 'Home':
      s.setTime(0)
      break
    case 'End':
      s.setTime(projectEnd(s.project))
      break
    case 'Delete':
    case 'Backspace':
      if (s.selection.length) {
        s.commit((p) => deleteClips(p, s.selection, e.shiftKey))
        s.select([])
      }
      break
    case 'Escape':
      s.select([])
      break
    case '+':
      s.set({ zoom: Math.min(600, s.zoom * 1.3) })
      break
    case '-':
      s.set({ zoom: Math.max(4, s.zoom / 1.3) })
      break
    default:
      if (k === 's') {
        const t = s.time
        s.commit((p) => {
          const targets = s.selection.length ? s.selection : p.tracks.filter((tr) => !tr.locked).flatMap((tr) => tr.clips.filter((c) => t > c.start && t < clipEnd(c)).map((c) => c.id))
          for (const id of targets) splitClip(p, id, t)
        })
      } else if (k === 'k') s.setPlaying(false)
      else if (k === 'l') s.setPlaying(true)
      else if (k === 'j') { s.setPlaying(false); s.setTime(s.time - 1) }
      else if (k === 'i' || k === 'o') {
        // recorta el clip seleccionado: I = inicio en el cabezal, O = final en el cabezal
        if (s.selection.length !== 1) return
        const id = s.selection[0]
        s.commit((p) => {
          const f = findClip(p, id)
          if (!f) return
          const c = f.clip
          if (s.time <= c.start || s.time >= clipEnd(c)) return
          if (k === 'o') c.out = c.in + (s.time - c.start) * c.speed
          else {
            c.in = c.in + (s.time - c.start) * c.speed
            c.start = s.time
          }
        })
      }
  }
}

export function App() {
  const showExport = useStore((s) => s.showExport)
  const toasts = useStore((s) => s.toasts)
  const busy = useStore((s) => s.busy)

  useEffect(() => {
    void api.env().then((env) => {
      getState().set({ env })
      if (!env.ok) getState().toast(`FFmpeg: faltan filtros (${env.missing.join(', ')}). Algunas funciones no irán.`, 'error')
    })
    const openExternal = (f: { path: string; data: string }, ask: boolean) => {
      const s = getState()
      if (ask && s.dirty && !confirm(`Se va a abrir ${f.path}. Hay cambios sin guardar. ¿Continuar?`)) return
      const p = JSON.parse(f.data)
      s.setProject(p, f.path)
      void refreshAssets(p.assets ?? [])
    }
    void (async () => {
      const init = await api.initialFile()
      if (init) return openExternal(init, false)
      const data = await api.recover()
      if (!data) return
      try {
        const p = JSON.parse(data)
        const hasContent = p.tracks?.some((t: any) => t.clips?.length) || p.assets?.length
        if (hasContent && confirm('Hay un proyecto guardado automáticamente de la última sesión. ¿Recuperarlo?')) {
          getState().setProject(p, null)
          void refreshAssets(p.assets ?? [])
        }
      } catch {
        /* noop */
      }
    })()
    // el archivo abierto en la app solo se vigila mientras tenga ruta
    let watchedPath: string | null = null
    const unsubWatch = useStore.subscribe((st) => {
      if (st.filePath !== watchedPath) {
        watchedPath = st.filePath
        void api.watchProject(watchedPath)
      }
    })
    const offs = [
      api.on('project:open-file', (f) => openExternal(f, true)),
      api.on('project:external-change', (f) => {
        const s = getState()
        if (f.path !== s.filePath) return
        if (s.dirty && !confirm('El proyecto se ha modificado fuera del editor (p. ej. por una IA). ¿Recargarlo? Perderás tus cambios sin guardar.')) return
        const p = JSON.parse(f.data)
        const { time, selection } = s
        s.commit(() => p) // se puede deshacer con Ctrl+Z
        s.set({ dirty: false, time, selection: selection.filter((id) => p.tracks.some((t: any) => t.clips.some((c: any) => c.id === id))) })
        void refreshAssets(p.assets ?? [])
        s.toast('Proyecto actualizado desde fuera del editor', 'ok')
      }),
      api.on('asset:update', (a) => {
        getState().updateAsset(a)
        if (a.status === 'error') getState().toast(`Error procesando ${a.name}: ${a.error?.slice(0, 200)}`, 'error')
      }),
      api.on('asset:progress', ({ id, progress }) => getState().set({ assetProgress: { ...getState().assetProgress, [id]: progress } })),
      api.on('job:update', (j) => {
        const jobs = getState().jobs
        const i = jobs.findIndex((x) => x.id === j.id)
        getState().set({ jobs: i >= 0 ? jobs.map((x) => (x.id === j.id ? j : x)) : [...jobs, j] })
        if (j.status === 'done') getState().toast(`Exportado: ${j.file}`, 'ok')
        if (j.status === 'error') getState().toast(`Error exportando ${j.label}`, 'error')
      }),
      api.on('ai:progress', ({ progress }) => getState().set({ busyProgress: progress })),
      api.on('toast', (t) => getState().toast(t.text, t.kind)),
      api.on('app:before-close', async () => {
        const s = getState()
        if (s.dirty && s.project.tracks.some((t) => t.clips.length)) {
          if (!confirm('Hay cambios sin guardar. ¿Salir igualmente? (queda una copia de autoguardado)')) return
        }
        await api.autosave(JSON.stringify(s.project))
        void api.closeNow()
      })
    ]
    window.addEventListener('keydown', onKey)
    const autosave = setInterval(() => {
      const s = getState()
      if (s.dirty) void api.autosave(JSON.stringify(s.project))
    }, 30000)
    return () => {
      offs.forEach((o) => o())
      unsubWatch()
      window.removeEventListener('keydown', onKey)
      clearInterval(autosave)
    }
  }, [])

  return (
    <div className="app">
      <TopBar />
      <div className="main">
        <LeftPanel />
        <Preview />
        <Inspector />
      </div>
      <Timeline />
      {showExport && <ExportDialog />}
      {busy && <div className="busy-float">{busy}</div>}
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>
        ))}
      </div>
    </div>
  )
}
