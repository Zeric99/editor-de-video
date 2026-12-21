import { create } from 'zustand'
import { produce, setAutoFreeze } from 'immer'
import type { Asset, JobInfo, Project } from '@shared/types'
import { newProject } from '@shared/defaults'
import type { Env } from './api'

setAutoFreeze(false)

export type LeftTab = 'media' | 'text' | 'transitions' | 'subtitles' | 'tools'

export interface Toast {
  id: number
  kind: 'info' | 'error' | 'ok'
  text: string
}

interface State {
  project: Project
  past: Project[]
  future: Project[]
  gestureBase: Project | null
  filePath: string | null
  dirty: boolean
  selection: string[]
  time: number
  playing: boolean
  zoom: number // px por segundo
  leftTab: LeftTab
  assetProgress: Record<string, number>
  jobs: JobInfo[]
  toasts: Toast[]
  env: Env | null
  showSafe: boolean
  showExport: boolean
  busy: string | null
  busyProgress: number
  previewQuality: number // 0.25..1
  kfTarget: string | null

  commit: (fn: (d: Project) => void) => void
  /** Los commits hechos dentro de `fn` con la misma clave y seguidos (teclear, selector de color, rueda) son un solo paso de deshacer. */
  merging: (key: string, fn: () => void) => void
  /** Igual que commit, pero si hay un gesto en curso (arrastre) no crea entrada de historial. */
  edit: (fn: (d: Project) => void) => void
  beginGesture: () => void
  live: (fn: (d: Project) => void) => void
  endGesture: () => void
  undo: () => void
  redo: () => void
  setProject: (p: Project, path?: string | null) => void
  select: (ids: string[]) => void
  setTime: (t: number) => void
  setPlaying: (b: boolean) => void
  toast: (text: string, kind?: Toast['kind']) => void
  updateAsset: (a: Asset) => void
  set: (s: Partial<State>) => void
}

const MAX_HISTORY = 200
const MERGE_MS = 1500
let mergeKey: string | null = null
let last: { key: string | null; at: number } = { key: null, at: 0 }
let toastId = 1

// Actualizaciones de medios (proxy listo, error...) que llegan antes de que el medio esté en el proyecto.
// Pasa con archivos ya cacheados: el proceso termina antes de que el renderer haga commit del import.
const pendingAssets = new Map<string, Asset>()
function applyPending(p: Project): Project {
  if (!pendingAssets.size) return p
  return produce(p, (d) => {
    for (const [id, a] of pendingAssets) {
      const i = d.assets.findIndex((x) => x.id === id)
      if (i >= 0) {
        d.assets[i] = { ...d.assets[i], ...a }
        pendingAssets.delete(id)
      }
    }
  })
}

export const useStore = create<State>((set, get) => ({
  project: newProject(),
  past: [],
  future: [],
  gestureBase: null,
  filePath: null,
  dirty: false,
  selection: [],
  time: 0,
  playing: false,
  zoom: 80,
  leftTab: 'media',
  assetProgress: {},
  jobs: [],
  toasts: [],
  env: null,
  showSafe: true,
  showExport: false,
  busy: null,
  busyProgress: 0,
  previewQuality: 0.5,
  kfTarget: null,

  commit: (fn) => {
    const { project, past } = get()
    const next = applyPending(produce(project, fn))
    if (next === project) return
    const now = performance.now()
    const same = mergeKey !== null && last.key === mergeKey && now - last.at < MERGE_MS && past.length > 0
    last = { key: mergeKey, at: now }
    if (same) return set({ project: next, future: [], dirty: true })
    set({ project: next, past: [...past.slice(-MAX_HISTORY), project], future: [], dirty: true })
  },
  merging: (key, fn) => {
    mergeKey = key
    try {
      fn()
    } finally {
      mergeKey = null
    }
  },
  edit: (fn) => (get().gestureBase ? get().live(fn) : get().commit(fn)),
  beginGesture: () => set({ gestureBase: get().project }),
  live: (fn) => {
    const next = produce(get().project, fn)
    set({ project: next })
  },
  endGesture: () => {
    const { gestureBase, project, past } = get()
    if (gestureBase && gestureBase !== project) set({ past: [...past.slice(-MAX_HISTORY), gestureBase], future: [], dirty: true })
    set({ gestureBase: null })
  },
  undo: () => {
    const { past, project, future, gestureBase } = get()
    if (!past.length || gestureBase) return
    last.key = null
    set({ project: past[past.length - 1], past: past.slice(0, -1), future: [project, ...future], dirty: true })
  },
  redo: () => {
    const { past, project, future, gestureBase } = get()
    if (!future.length || gestureBase) return
    last.key = null
    set({ project: future[0], future: future.slice(1), past: [...past, project], dirty: true })
  },
  setProject: (p, path = null) => set({ project: p, past: [], future: [], filePath: path, dirty: false, selection: [], time: 0, playing: false, gestureBase: null }),
  select: (ids) => set({ selection: ids }),
  setTime: (t) => set({ time: Math.max(0, t) }),
  setPlaying: (b) => set({ playing: b }),
  toast: (text, kind = 'info') => {
    const id = toastId++
    set({ toasts: [...get().toasts, { id, kind, text }] })
    setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), kind === 'error' ? 9000 : 4000)
  },
  updateAsset: (a) => {
    // actualiza sin historial (proxies, miniaturas)
    const p = get().project
    if (!p.assets.some((x) => x.id === a.id)) {
      pendingAssets.set(a.id, a)
      return
    }
    const next = produce(p, (d) => {
      const i = d.assets.findIndex((x) => x.id === a.id)
      if (i >= 0) d.assets[i] = { ...d.assets[i], ...a }
    })
    const fix = (q: Project) =>
      produce(q, (d) => {
        const i = d.assets.findIndex((x) => x.id === a.id)
        if (i >= 0) d.assets[i] = { ...d.assets[i], ...a }
      })
    const { past, future, gestureBase } = get()
    set({ project: next, past: past.map(fix), future: future.map(fix), gestureBase: gestureBase && fix(gestureBase) })
  },
  set: (s) => set(s)
}))

export const getState = () => useStore.getState()
