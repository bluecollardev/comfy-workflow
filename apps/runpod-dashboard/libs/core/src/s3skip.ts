/**
 * Skip what is already on the target (docs/ADR-081). `aws s3 cp --recursive` sends every file again on every push; an interrupted push of 18 GB sent the first 18 GB again.
 * The target's files are listed once (`aws s3 ls --recursive`, with sizes), set against the local walk, and a file that is there with the same size is not sent.
 * Pure helpers; syncrun.ts runs the listing and the per-file copies.
 */
import type { LocalFile } from './localcount.js'

/** `aws s3 ls --recursive` lines (`2026-12-05 08:53:04   13667731 project/a b.exr`) as key below `prefix` -> size. A key may hold spaces. */
export function parseLs(lines: string[], prefix: string): Map<string, number> {
  const out = new Map<string, number>()
  for (const raw of lines) {
    const m = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\s+(\d+) (.+)$/.exec(raw.replace(/\r$/, ''))
    if (!m || !m[2].startsWith(prefix)) continue
    out.set(m[2].slice(prefix.length), Number(m[1]))
  }
  return out
}

export interface SkipPlan { send: LocalFile[]; skipped: number; skipped_bytes: number; total_bytes: number; /** with `keep`: how many of the skipped files have another size on the target and were left as they are */ differ?: number; /** copy file by file (the skipped files are worth it), else the whole folder goes as one recursive copy */ per_file: boolean }
/** Per file: send it unless the target has it at the same size. Going file by file costs a process each, so it is done only when it saves at least a tenth of the bytes and at most `maxFiles` are left to send; else the folder goes whole (what it did before). */
export function plan(local: LocalFile[], remote: Map<string, number>, maxFiles = 20_000, /** docs/ADR-095: whatever is on the target under a name stays, whatever its size; then going whole is only for a target that has none of them */ keep = false): SkipPlan {
  const send: LocalFile[] = []
  let skipped = 0, skipped_bytes = 0, total_bytes = 0, differ = 0
  for (const f of local) {
    total_bytes += f.size
    const there = remote.get(f.rel)
    if (keep ? there !== undefined : there === f.size) { skipped++; skipped_bytes += f.size; if (there !== f.size) differ++ } else send.push(f)
  }
  const worth = keep ? skipped > 0 : skipped > 0 && skipped_bytes >= total_bytes / 10 && send.length <= maxFiles
  return { send, skipped, skipped_bytes, total_bytes, per_file: worth, ...(keep ? { differ } : {}) }
}
