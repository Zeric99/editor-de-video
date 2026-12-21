// Las operaciones de edición viven en shared/ops (también las usa la CLI).
export * from '@shared/ops'
import { clipEnd } from '@shared/anim'
import { splitClip } from '@shared/ops'
import { getState } from './store'

/** Divide en el cabezal: los clips seleccionados que toca o, si no toca ninguno, todos los que haya debajo. */
export function splitAtPlayhead() {
  const s = getState()
  const t = s.time
  s.commit((p) => {
    const under = p.tracks.filter((tr) => !tr.locked).flatMap((tr) => tr.clips.filter((c) => t > c.start && t < clipEnd(c)).map((c) => c.id))
    const sel = under.filter((id) => s.selection.includes(id))
    for (const id of sel.length ? sel : under) splitClip(p, id, t)
  })
}
