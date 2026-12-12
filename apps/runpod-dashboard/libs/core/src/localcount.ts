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

export interface LocalFile { rel: string; size: number; /** when it was last written (ms): a push over S3 tells a small file edited to the same size by it (docs/ADR-081 amendment 2026-12-13) */ mtimeMs?: number }
/** The files a push would send from `root` (path below the folder, size), and how many were looked at. */
export async function listLocal(root: string, globs: string[], signal?: AbortSignal, onFiles?: (files: number, bytes: number) => void): Promise<{ files: LocalFile[]; scanned: number }> {
  const res = globs.map(globToRegExp), files: LocalFile[] = []
  let scanned = 0, bytes = 0
  const walk = async (dir: string, rel: string): Promise<void> => {
    let d
    try { d = await opendir(dir) } catch { return }
    const here: { name: string; path: string }[] = [], dirs: { path: string; rel: string }[] = []
    for await (const e of d) {
      if (signal?.aborted) return
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isSymbolicLink()) continue
      let isDir = e.isDirectory(), isFile = e.isFile()
      if (!isDir && !isFile) { try { const st = await lstat(join(dir, e.name)); if (st.isSymbolicLink()) continue; isDir = st.isDirectory(); isFile = st.isFile() } catch { continue } }   // some filesystems (exFAT, NTFS, network disks) give no entry type: ask, never skip
      if (isDir) dirs.push({ path: join(dir, e.name), rel: r }); else if (isFile) here.push({ name: r, path: join(dir, e.name) })
    }
    for (let i = 0; i < here.length; i += 64) {
      await Promise.all(here.slice(i, i + 64).map(async (f) => {
        scanned++
        if (res.some((re) => re.test(f.name))) return
        try { const st = await lstat(f.path), size = st.size; files.push({ rel: f.name, size, mtimeMs: st.mtimeMs }); bytes += size } catch { /* gone while counting */ }
      }))
      onFiles?.(files.length, bytes)
    }
    for (const sub of dirs) { if (signal?.aborted) return; await walk(sub.path, sub.rel) }
  }
  await walk(root, '')
  return { files, scanned }
}

export async function countLocal(root: string, globs: string[], signal?: AbortSignal): Promise<LocalCount> {
  const { files, scanned } = await listLocal(root, globs, signal)
  return { total_files: files.length, total_bytes: files.reduce((a, f) => a + f.size, 0), scanned_files: scanned }
}
