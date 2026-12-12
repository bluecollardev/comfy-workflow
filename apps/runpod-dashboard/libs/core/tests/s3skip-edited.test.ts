import { describe, expect, it } from 'vitest'
import * as s3skip from '../src/s3skip.js'

// A push over S3 compared files by name and size only (docs/ADR-081): a graph edited to the same size (one digit changed) was "already there" and never sent. Small files are now also
// compared by time: written on this PC after the target's copy was, they go again. Big files stay size-only, and `keep` never overwrites.
const at = (iso: string) => new Date(iso).getTime()
const T0 = at('2026-12-13T01:00:00')   // the target's copy, in this PC's local time like `aws s3 ls`
const file = (rel: string, size: number, mtimeMs?: number) => ({ rel, size, ...(mtimeMs === undefined ? {} : { mtimeMs }) })

describe('a push over S3 and a small file edited to the same size', () => {
  it('parseLs gives the time each file was last written, in local time, beside its size', () => {
    const times = new Map<string, number>()
    const sizes = s3skip.parseLs(['2026-12-13 01:00:00      46197 workflows/canalv2/v051a/nf-41/nf-41__v051a.json', '2026-12-13 01:00:05   13667731 workflows/x y.exr'], 'workflows/', times)
    expect([...sizes]).toEqual([['canalv2/v051a/nf-41/nf-41__v051a.json', 46197], ['x y.exr', 13667731]])
    expect(times.get('canalv2/v051a/nf-41/nf-41__v051a.json')).toBe(new Date(2026, 11, 13, 1, 0, 0).getTime())
    expect(times.get('x y.exr')).toBe(new Date(2026, 11, 13, 1, 0, 5).getTime())
  })
  it('same size, written here after the target\'s copy: sent again; written before: skipped', () => {
    const remote = new Map([['new.json', 100], ['old.json', 100]]), times = new Map([['new.json', T0], ['old.json', T0]])
    const p = s3skip.plan([file('new.json', 100, T0 + 60_000), file('old.json', 100, T0 - 60_000)], remote, 20_000, false, times)
    expect(p.send.map((f) => f.rel)).toEqual(['new.json']); expect(p).toMatchObject({ skipped: 1, edited: 1 })
  })
  it('the clock slack: a file written a second after the target\'s copy is the same file', () => {
    const p = s3skip.plan([file('a.json', 100, T0 + 1000)], new Map([['a.json', 100]]), 20_000, false, new Map([['a.json', T0]]))
    expect(p.send).toEqual([]); expect(p.edited).toBeUndefined()
  })
  it('a big file is size-only however new it looks, so frames are never sent again for their time', () => {
    const big = s3skip.EDITED_MAX_BYTES + 1
    const p = s3skip.plan([file('a.dpx', big, T0 + 3_600_000)], new Map([['a.dpx', big]]), 20_000, false, new Map([['a.dpx', T0]]))
    expect(p.send).toEqual([]); expect(p.skipped).toBe(1)
  })
  it('keep never overwrites: a newer file of the same size is left, and so is any other size', () => {
    const p = s3skip.plan([file('a.json', 100, T0 + 60_000), file('b.json', 50, T0 + 60_000)], new Map([['a.json', 100], ['b.json', 7]]), 20_000, true, new Map([['a.json', T0], ['b.json', T0]]))
    expect(p.send).toEqual([]); expect(p.skipped).toBe(2); expect(p.edited).toBeUndefined()
  })
  it('without a time for either side nothing changes: the same size is skipped, a different size sent', () => {
    const p = s3skip.plan([file('a.json', 100), file('b.json', 100, T0 + 60_000), file('c.json', 5, T0 + 60_000)], new Map([['a.json', 100], ['b.json', 100], ['c.json', 4]]))
    expect(p.send.map((f) => f.rel)).toEqual(['c.json']); expect(p.skipped).toBe(2)
  })
  it('the unchanged files of a folder are still skipped one by one, and the edited ones are in what is sent', () => {
    const files = Array.from({ length: 20 }, (_, i) => file(`g${i}.json`, 1000, i === 3 ? T0 + 60_000 : T0 - 60_000))
    const p = s3skip.plan(files, new Map(files.map((f) => [f.rel, 1000])), 20_000, false, new Map(files.map((f) => [f.rel, T0])))
    expect(p.send.map((f) => f.rel)).toEqual(['g3.json']); expect(p).toMatchObject({ skipped: 19, edited: 1, per_file: true })
  })
})
