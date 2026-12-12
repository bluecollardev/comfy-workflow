/**
 * One owner for the queue (docs/ADR-088). The app window and an MCP server (or a script) are separate processes over one queue.json; two of them
 * scheduling it overwrote each other's changes and could each create pods. Exactly one process now OWNS the queue: it alone schedules and writes.
 * The others read the file, and send their actions to the owner as small request files that it answers.
 *
 * `<queue file>.owner` names the owner (pid, kind, heartbeat). `<queue file>.requests/` holds the requests and their answers.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync, linkSync } from 'node:fs'
import { join } from 'node:path'
import { queueFile } from './paths.js'
import { CoreError } from './errors.js'

export type OwnerKind = 'window' | 'process'
export interface Owner { pid: number; kind: OwnerKind; at: string; beat: string }
export interface OwnerDeps { pid: () => number; alive: (pid: number) => boolean; now: () => number; /** how long a follower waits for an answer */ timeoutMs: number; pollMs: number; /** how long a heartbeat that has gone stale is watched before the queue is taken from its owner */ graceMs: number }
const defaults = (): OwnerDeps => ({ pid: () => process.pid, alive: (pid) => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }, now: () => Date.now(), timeoutMs: 120_000, pollMs: 200, graceMs: 15_000 })
let deps = defaults()
export const setDeps = (d: Partial<OwnerDeps> | null) => { deps = d ? { ...deps, ...d } : defaults(); quietBeat = ''; quietSince = 0 }

/**
 * A live pid with a heartbeat this old is not an owner: the number was given to some other program after a crash or a restart, or the owner is wedged (a hung
 * call that never returns stops both its passes and its answers). Just over `TAKEN_MS`, the longest a request may take, so a slow round is never taken over.
 * It was 6 hours, and then Brynley's window, 4.7 hours after its owner stopped, waited on pid 604 for every action and gave up each time (2026-12-13).
 */
const STALE_MS = 20 * 60_000
/** The stale heartbeat this process is watching, and since when (this process's own clock). A computer that slept wakes with its owner beating again within seconds, so the queue is taken only from a heartbeat that stays the same for `graceMs` of watching. */
let quietBeat = '', quietSince = 0

const ownerFile = () => `${queueFile()}.owner`
const requestDir = () => `${queueFile()}.requests`

export function owner(): Owner | null {
  try { const o = JSON.parse(readFileSync(ownerFile(), 'utf8')) as Owner; return o && typeof o.pid === 'number' ? o : null } catch { return null }
}
const living = (o: Owner) => {
  if (!deps.alive(o.pid)) return false
  if (deps.now() - Date.parse(o.beat) < STALE_MS) return true
  if (quietBeat !== o.beat) { quietBeat = o.beat; quietSince = deps.now() }   // first look at this heartbeat since it went stale
  return deps.now() - quietSince < deps.graceMs
}
export const mine = () => owner()?.pid === deps.pid()
/** The live owner that is not this process, if there is one. */
export function other(): Owner | null { const o = owner(); return o && o.pid !== deps.pid() && living(o) ? o : null }

const record = (kind: OwnerKind, at?: string): Owner => ({ pid: deps.pid(), kind, at: at ?? new Date(deps.now()).toISOString(), beat: new Date(deps.now()).toISOString() })

/**
 * Own the queue if nobody alive does. Atomic: two processes asking at once get one owner.
 * `fresh` is true when this call made this process the owner (it must then read the file again).
 */
export function claim(kind: OwnerKind): { owned: boolean; fresh: boolean } {
  const cur = owner()
  if (cur?.pid === deps.pid()) {
    if (deps.now() - Date.parse(cur.beat) > 1000) write(ownerFile(), record(cur.kind, cur.at))
    return { owned: true, fresh: false }
  }
  if (cur && living(cur)) return { owned: false, fresh: false }
  mkdirSync(join(ownerFile(), '..'), { recursive: true })
  if (existsSync(ownerFile())) {   // a dead owner's file: only one process wins the rename that removes it
    const gone = `${ownerFile()}.${deps.pid()}.dead`
    try { renameSync(ownerFile(), gone); unlinkSync(gone) } catch { return { owned: false, fresh: false } }
  }
  const tmp = `${ownerFile()}.${deps.pid()}.tmp`
  writeFileSync(tmp, JSON.stringify(record(kind)))
  try { linkSync(tmp, ownerFile()) } catch { return { owned: false, fresh: false } } finally { try { unlinkSync(tmp) } catch { /* gone */ } }
  return { owned: true, fresh: true }
}

export function release(): void { if (mine()) { try { unlinkSync(ownerFile()) } catch { /* already gone */ } } }

function write(file: string, value: unknown): void {
  const tmp = `${file}.${deps.pid()}.tmp`
  writeFileSync(tmp, JSON.stringify(value))
  renameSync(tmp, file)
}

interface Request { fn: string; args: unknown[] }
interface Answer { ok: boolean; value?: unknown; error?: string; status?: number }

/** The owner went away before it picked a request up: nothing was changed, and the caller may do it itself. */
export class OwnerGone extends CoreError {}

let seq = 0
/** How long a request the owner has taken may take to be answered. Picking it up is quick (`timeoutMs`), doing it is not: queueing a round of 49 shots reads the round from the volume and prices every card, which took longer than the pick-up time over a far-away connection, and the window gave up on work the owner was doing (Lucas, 2026-12-13: "queueing is taking a long time" and then "did not answer"). */
export const TAKEN_MS = 15 * 60_000
/** Send an action to the owner and wait for its answer. Nothing is changed when it is not picked up in time; once it is picked up, it is waited for up to `TAKEN_MS`. */
export async function ask(fn: string, args: unknown[], timeoutMs = deps.timeoutMs): Promise<unknown> {
  const dir = requestDir(); mkdirSync(dir, { recursive: true })
  const id = `${deps.now()}-${deps.pid()}-${++seq}`, req = join(dir, `${id}.req.json`), res = join(dir, `${id}.res.json`), taken = join(dir, `${id}.taken.json`)
  write(req, { fn, args } satisfies Request)
  const asked = Date.now()
  let until = asked + timeoutMs
  for (;;) {
    if (existsSync(taken)) until = Math.max(until, asked + TAKEN_MS + timeoutMs)
    if (existsSync(res)) {
      const a = JSON.parse(readFileSync(res, 'utf8')) as Answer
      try { unlinkSync(res) } catch { /* gone */ }
      if (!a.ok) throw new CoreError(a.status ?? 500, a.error ?? 'The queue refused this.')
      return a.value
    }
    const gone = !other()
    if (gone || Date.now() > until) {
      let untouched = false
      try { unlinkSync(req); untouched = true } catch { /* taken */ }
      if (!untouched && existsSync(res)) continue
      const o = owner(), who = o ? ` (${o.kind === 'window' ? 'the app window' : 'a background process, such as the MCP server'}, pid ${o.pid}, last sign of life ${Math.max(0, Math.round((deps.now() - Date.parse(o.beat)) / 1000))} s ago)` : ''   // which process, and whether it is beating: what to quit when it hangs
      if (untouched && gone) throw new OwnerGone(503, `The process that runs the queue${who} stopped: nothing was changed. Try again.`)
      throw new CoreError(503, untouched
        ? `The process that runs the queue${who} did not answer: nothing was changed. Try again.`
        : 'The process that runs the queue took this but has not answered: check the Queue before trying again.')
    }
    await new Promise((r) => setTimeout(r, deps.pollMs))
  }
}

/** The owner's side: carry out every waiting request, oldest first. */
export async function serve(handle: (fn: string, args: unknown[]) => Promise<unknown>): Promise<number> {
  if (!mine()) return 0
  let names: string[]
  try { names = readdirSync(requestDir()).filter((n) => n.endsWith('.req.json')).sort() } catch { return 0 }
  let n = 0
  for (const name of names) {
    const req = join(requestDir(), name), taken = req.replace(/\.req\.json$/, '.taken.json'), res = req.replace(/\.req\.json$/, '.res.json')
    let r: Request
    try { renameSync(req, taken); r = JSON.parse(readFileSync(taken, 'utf8')) as Request } catch { continue }
    let a: Answer
    try { a = { ok: true, value: await handle(r.fn, r.args) } } catch (e) { a = { ok: false, error: (e as Error).message, status: (e as { status?: number }).status } }
    write(res, a)
    try { unlinkSync(taken) } catch { /* gone */ }
    n++
  }
  return n
}
