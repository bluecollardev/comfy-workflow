import { errorText } from '../stores/toast'
// ADR-091: a run refused because it would write over files is asked about, and only a yes sends it again.
export const NEEDS_APPROVAL = 'Needs your approval before it runs.'
export async function withOverwriteYes(send) {
  try { return await send(false) } catch (e) {
    const text = errorText(e)
    if (!text.includes(NEEDS_APPROVAL) || !window.confirm(`${text}\n\nRun anyway?`)) throw e
    return send(true)
  }
}
