/**
 * What a push over RunPod's S3 API is about to send, counted on this PC (docs/ADR-080): `aws s3 cp --recursive` has no dry-run count worth waiting for, so the run
 * started with "N of 0 files" and 0% all the way. The files are local, so they are counted here: a walk of the folder (symbolic links skipped, as the push skips
 * them) that leaves out what the command's own `--exclude` globs leave out (`*` crosses '/', as in the AWS CLI; matched against the path below the folder).
 */
import { opendir, lstat } from 'node:fs/promises'
import { join } from 'node:path'

export interface LocalCount { total_files: number; total_bytes: number; scanned_files: number }

/** The AWS CLI's glob as a RegExp: `*` any run of characters (slashes too), `?` one character, the rest literal. */
export const globToRegExp = (g: string): RegExp => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$')
/** The values of every `--exclude` in an `aws` argument list. */
export const excludesOf = (cmd: string[]): string[] => cmd.flatMap((a, i) => (a === '--exclude' ? [cmd[i + 1]] : []))

export async function countLocal(root: string, globs: string[], signal?: AbortSignal): Promise<LocalCount> {
  const res = globs.map(globToRegExp), out: LocalCount = { total_files: 0, total_bytes: 0, scanned_files: 0 }
  const walk = async (dir: string, rel: string): Promise<void> => {
    let d
    try { d = await opendir(dir) } catch { return }
    const files: { name: string; path: string }[] = [], dirs: { path: string; rel: string }[] = []
    for await (const e of d) {
      if (signal?.aborted) return
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isSymbolicLink()) continue
      let isDir = e.isDirectory(), isFile = e.isFile()
      if (!isDir && !isFile) { try { const st = await lstat(join(dir, e.name)); if (st.isSymbolicLink()) continue; isDir = st.isDirectory(); isFile = st.isFile() } catch { continue } }   // some filesystems (exFAT, NTFS, network disks) give no entry type: ask, never skip
      if (isDir) dirs.push({ path: join(dir, e.name), rel: r }); else if (isFile) files.push({ name: r, path: join(dir, e.name) })
    }
    for (let i = 0; i < files.length; i += 64) {
      await Promise.all(files.slice(i, i + 64).map(async (f) => {
        out.scanned_files++
        if (res.some((re) => re.test(f.name))) return
        try { out.total_bytes += (await lstat(f.path)).size; out.total_files++ } catch { /* gone while counting */ }
      }))
    }
    for (const sub of dirs) { if (signal?.aborted) return; await walk(sub.path, sub.rel) }
  }
  await walk(root, '')
  return out
}
