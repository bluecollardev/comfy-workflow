/**
 * Skip what is already on the target (docs/ADR-081). `aws s3 cp --recursive` sends every file again on every push; an interrupted push of 18 GB sent the first 18 GB again.
 * The target's files are listed once (`aws s3 ls --recursive`, with sizes), set against the local walk, and a file that is there with the same size is not sent.
 * Pure helpers; syncrun.ts runs the listing and the per-file copies.
 */
import type { LocalFile } from './localcount.js'

/** `aws s3 ls --recursive` lines (`2026-12-05 08:53:04   13667731 project/a b.exr`) as key below `prefix` -> size. A key may hold spaces. `times`, when given, is filled with the key -> when it was last
 *  written (ms): `aws s3 ls` prints it in this PC's local time, to the second. */
export function parseLs(lines: string[], prefix: string, times?: Map<string, number>): Map<string, number> {
  const out = new Map<string, number>()
  for (const raw of lines) {
    const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\s+(\d+) (.+)$/.exec(raw.replace(/\r$/, ''))
    if (!m || !m[8].startsWith(prefix)) continue
    const key = m[8].slice(prefix.length)
    out.set(key, Number(m[7]))
    if (times) times.set(key, new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime())
  }
  return out
}

/** Files up to this size that have the same size on the target are still compared by time: a graph, a node's Python file or a config edited to the same size (one digit changed) is not a file that is "already there". Bigger files (frames, videos) stay size-only: they are never edited in place, and one that merely looks newer must not send gigabytes again. */
export const EDITED_MAX_BYTES = 1024 * 1024
/** Slack for the clock of the target against this PC's, and for `aws s3 ls` rounding to the second. */
export const EDITED_SLACK_MS = 2000

export interface SkipPlan { send: LocalFile[]; skipped: number; skipped_bytes: number; total_bytes: number; /** files with the same size on the target that were sent again because this PC's copy was written after the target's (small files only) */ edited?: number; /** with `keep`: how many of the skipped files have another size on the target and were left as they are */ differ?: number; /** copy file by file (the skipped files are worth it), else the whole folder goes as one recursive copy */ per_file: boolean }
/** Per file: send it unless the target has it at the same size. Going file by file costs a process each, so it is done only when it saves at least a tenth of the bytes and at most `maxFiles` are left to send; else the folder goes whole (what it did before). */
export function plan(local: LocalFile[], remote: Map<string, number>, maxFiles = 20_000, /** docs/ADR-095: whatever is on the target under a name stays, whatever its size; then going whole is only for a target that has none of them */ keep = false, /** key -> when the target's copy was written (parseLs): a small file of the same size written here after that is sent again */ remoteTimes?: Map<string, number>): SkipPlan {
  const send: LocalFile[] = []
  let skipped = 0, skipped_bytes = 0, total_bytes = 0, differ = 0, edited = 0
  for (const f of local) {
    total_bytes += f.size
    const there = remote.get(f.rel)
    // same size, small, and written on this PC after the target's copy was: an edit that did not change the size. Never with `keep` (nothing there is overwritten), and only when both times are known.
    const at = remoteTimes?.get(f.rel)
    const editedSince = !keep && there === f.size && f.size <= EDITED_MAX_BYTES && f.mtimeMs !== undefined && at !== undefined && f.mtimeMs > at + EDITED_SLACK_MS
    if (editedSince) { edited++; send.push(f); continue }
    if (keep ? there !== undefined : there === f.size) { skipped++; skipped_bytes += f.size; if (there !== f.size) differ++ } else send.push(f)
  }
  const worth = keep ? skipped > 0 : skipped > 0 && skipped_bytes >= total_bytes / 10 && send.length <= maxFiles
  return { send, skipped, skipped_bytes, total_bytes, per_file: worth, ...(keep ? { differ } : {}), ...(edited ? { edited } : {}) }
}
