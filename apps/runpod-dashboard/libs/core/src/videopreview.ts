/**
 * Make Preview (docs/ADR-083): a video the viewer's player rejects (ProRes, an HEVC the OS cannot decode, a file whose index sits at the end) is re-encoded by ffmpeg on THIS PC
 * to an H.264 `+faststart` mp4 in the preview cache, and the viewer plays that copy (`localfile://v/<hash>.mp4`). The original is only read, never changed or uploaded.
 * The source is read where it is: a volume's or storage's object (signed here, the signature never leaves this process), a pod's /view, or this PC's output folder.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { CoreError, bad } from './errors.js'
import * as localoutputs from './localoutputs.js'
import * as outputsources from './outputsources.js'
import * as paths from './paths.js'
import * as renders from './renders.js'
import * as storagebrowse from './storagebrowse.js'

export const dir = () => join(process.env.VIDEO_PREVIEWS_DIR || paths.configDir(), 'video-previews')
export const MAX_MS = 20 * 60_000
const NAME = /^[0-9a-f]{32}\.mp4$/
export interface PreviewResult { ok: true; name: string; url: string; bytes: number; cached: boolean }
export interface Source { input: string[]; stamp: string }

/** ffmpeg's input for an address the viewer shows: s3file:// (signed), a pod's /view, or localfile://o/ (this PC's output folder). Anything else is refused. */
export async function sourceOf(url: string, o: { signGet?: typeof outputsources.signGet; signStorage?: typeof storagebrowse.signGet } = {}): Promise<Source> {
  const u = String(url || '')
  if (/^s3file:/i.test(u)) {
    const s = await (/^s3file:\/\/storage\./i.test(u) ? (o.signStorage ?? storagebrowse.signGet) : (o.signGet ?? outputsources.signGet))(u, {})
    const hdr = Object.entries(s.headers || {}).map(([k, v]) => `${k}: ${v}\r\n`).join('')
    return { input: [...(hdr ? ['-headers', hdr] : []), '-i', s.url], stamp: u }
  }
  if (/^localfile:\/\/o\//i.test(u)) {
    const f = await localoutputs.resolveFile(new URL(u).pathname)
    if (!f.ok) throw new CoreError(f.status, f.message)
    return { input: ['-i', f.path], stamp: `${f.path}:${f.size}` }
  }
  let p: URL | null = null
  try { p = new URL(u) } catch { /* below */ }
  if (p && p.pathname === '/view' && ((p.protocol === 'https:' && /\.proxy\.runpod\.net$/i.test(p.hostname)) || (p.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(p.hostname)))) return { input: ['-i', p.href], stamp: p.href }
  throw bad("A preview can be made from a volume's or storage's file, a pod's file or a file of this PC's output folder.")
}
export const hashOf = (stamp: string, extra = ''): string => createHash('sha256').update(`${stamp}|${extra}`).digest('hex').slice(0, 32)

/** The ffmpeg arguments: the first video stream (and audio when there is one), even size, H.264 yuv420p, the index first. Colour is kept as tagged (BT.709). */
export const ffmpegArgs = (input: string[], out: string): string[] => ['-nostdin', '-y', '-loglevel', 'error', ...input, '-map', '0:v:0', '-map', '0:a:0?', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out]

export interface Deps { ffmpeg?: () => Promise<{ path: string | null; broken?: string }>; run?: (bin: string, args: string[], signal: AbortSignal) => Promise<{ code: number; stderr: string }>; source?: (url: string) => Promise<Source> }
const runFfmpeg = (bin: string, args: string[], signal: AbortSignal) => new Promise<{ code: number; stderr: string }>((res, rej) => {
  const c = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] }); let err = ''
  c.stderr.on('data', (d) => { err = (err + d).slice(-4000) }); c.on('error', rej); c.on('close', (code) => res({ code: code ?? 1, stderr: err }))
  signal.addEventListener('abort', () => c.kill('SIGKILL'), { once: true })
})
const inflight = new Map<string, Promise<PreviewResult>>()

/** Make (or find) the preview copy of the file at `url`. `stamp` (size and time of the source, from the listing) makes a changed file a new preview. */
export function make(url: string, o: { stamp?: string; signal?: AbortSignal } = {}, deps: Deps = {}): Promise<PreviewResult> {
  const key = `${url}|${o.stamp || ''}`
  const going = inflight.get(key); if (going) return going
  const p = (async (): Promise<PreviewResult> => {
    const src = await (deps.source ?? sourceOf)(url)
    const name = `${hashOf(src.stamp, o.stamp || '')}.mp4`, out = join(dir(), name)
    try { const st = await stat(out); if (st.size > 0) return { ok: true, name, url: `localfile://v/${name}`, bytes: st.size, cached: true } } catch { /* made below */ }
    const ff = await (deps.ffmpeg ?? renders.ffmpegState)()
    if (!ff.path) throw new CoreError(409, renders.NO_FFMPEG)
    if (ff.broken) throw new CoreError(409, `ffmpeg does not run on this PC: ${ff.broken}`)
    await mkdir(dir(), { recursive: true })
    const tmp = `${out}.part.mp4`, ac = new AbortController(), t = setTimeout(() => ac.abort(), MAX_MS)
    o.signal?.addEventListener('abort', () => ac.abort(), { once: true })
    try {
      const r = await (deps.run ?? runFfmpeg)(ff.path, ffmpegArgs(src.input, tmp), ac.signal)
      if (ac.signal.aborted) throw new CoreError(499, o.signal?.aborted ? 'The preview was cancelled.' : 'The preview took more than 20 minutes and was stopped.')
      if (r.code !== 0) throw new CoreError(502, `ffmpeg could not make the preview: ${(r.stderr.trim().split('\n').pop() || `exit ${r.code}`).slice(0, 300)}`)
      await rename(tmp, out)
    } catch (e) { await rm(tmp, { force: true }); throw e } finally { clearTimeout(t) }
    const st = await stat(out)
    return { ok: true, name, url: `localfile://v/${name}`, bytes: st.size, cached: false }
  })().finally(() => inflight.delete(key))
  inflight.set(key, p); return p
}
/** The file behind `localfile://v/<hash>.mp4`: only a name this module makes, inside its own folder. */
export async function resolveFile(urlPath: string): Promise<{ ok: true; path: string; size: number } | { ok: false; status: number; message: string }> {
  const n = String(urlPath).replace(/^\/+/, '')
  if (!NAME.test(n)) return { ok: false, status: 400, message: 'Bad address.' }
  try { const abs = join(dir(), n), st = await stat(abs); return st.isFile() ? { ok: true, path: abs, size: st.size } : { ok: false, status: 404, message: 'Not a file.' } } catch { return { ok: false, status: 404, message: 'No such preview.' } }
}
/** The previews on this PC (count, bytes) and a way to clear them: the cache is only a copy. */
export async function clear(): Promise<{ removed: number }> {
  const { readdir } = await import('node:fs/promises'); let n = 0
  try { for (const f of await readdir(dir())) { await rm(join(dir(), f), { force: true }); n++ } } catch { /* no folder */ }
  return { removed: n }
}
