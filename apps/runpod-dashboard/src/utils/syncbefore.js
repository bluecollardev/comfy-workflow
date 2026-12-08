/**
 * The copy before a pod is made (docs/ADR-095): the ordinary sync job of the volume, followed to its end.
 * Only files that are not on the volume are sent; nothing there is overwritten or deleted.
 */
export const syncBeforeRequest = ({ volumeId, folders, platesBy, config }) => ({
  pod_id: `volume:${volumeId}`, direction: 'push', existing: 'keep', delete_excluded: false, strict: true,
  ...(config ? { config } : {}), ...(folders ? { folders } : {}), ...(platesBy ? { plates: true, approved_by: platesBy } : {}),
})

/** Resolves { ok } | { ok: false, cancelled } | { ok: false, error }. `onStage(text)` gets what to show meanwhile. */
export function runSyncBefore(syncAPI, req, onStage = () => {}, busy = 'busy') {
  return new Promise((resolve) => {
    let sent = 0, total = 0, problem = '', off = () => {}
    const done = (r) => { off(); resolve(r) }
    const failed = (error) => done({ ok: false, error })
    off = syncAPI.onEvent((e) => {
      if (e.id !== req.pod_id) return
      if (e.kind === 'totals') total = e.total_files ?? total
      else if (e.kind === 'step') onStage(e.key)
      else if (e.kind === 'file') { sent += 1; onStage(`${e.key ? `${e.key}: ` : ''}${sent}${total ? ` / ${total}` : ''}`) }
      else if (e.kind === 'problem') problem = e.text || problem
      else if (e.kind === 'error') failed(e.text || problem)
      else if (e.kind === 'result') {
        const r = e.result || {}
        if (r.cancelled) done({ ok: false, cancelled: true })
        else if (r.failed || r.code) failed(r.message || problem || `${r.failed} / ${r.steps}`)
        else done({ ok: true })
      }
    })
    Promise.resolve(syncAPI.start(req)).then((r) => { if (!r?.ok) failed(busy) }, (err) => failed(String(err?.message || err)))
  })
}
