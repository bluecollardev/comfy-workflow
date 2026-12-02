import { afterEach, describe, expect, it } from 'vitest'
import * as autosync from '../src/autosync.js'
import * as store from '../src/autosyncstore.js'
import * as syncrules from '../src/syncrules.js'

const T = Date.parse('2026-11-29T12:00:00Z')
const row = (path: string, modified = '2026-11-29T11:00:00') => ({ path, bytes: 10, modified })
afterEach(() => autosync.reset())

describe('Auto Sync on change to a storage', () => {
  it('starts from now, sends new files under output, resends a rewritten one, and keeps the cursor on a failure', async () => {
    const sent: { files: string[]; again: string[] }[] = []
    let fail = false, now = T
    autosync.setDeps({
      now: () => now, tail: async () => 'c0',
      feed: async () => ({ volume_id: 'volx', cursor: 'c1', more: false, events: [
        { seq: 'a', ts: '', writer: 'reconciler', op: 'created', paths: ['output/p/new.exr', 'input/in.exr', 'output/.cache/x'] },
        { seq: 'b', ts: '', writer: 'reconciler', op: 'modified', path: 'output/p/redone.exr' },
        { seq: 'c', ts: '', writer: 'reconciler', op: 'deleted', path: 'output/p/gone.exr' }] }),
      files: async () => [row('output/p/new.exr'), row('output/p/redone.exr')],
      toStorages: async (_v, _s, files, again) => { sent.push({ files: files.map((f) => f.key), again: [...again] }); return fail ? ['wasabi: no'] : [] },
    })
    const cursor = () => store.loadState().cursors['volx:storages']
    await autosync.storageCycle('volx', ['wasabi'])   // the first look only notes where the journal ends
    expect([sent.length, cursor()]).toEqual([0, 'c0'])
    fail = true
    await autosync.storageCycle('volx', ['wasabi'])
    expect(sent[0]).toEqual({ files: ['p/new.exr', 'p/redone.exr'], again: ['p/redone.exr'] })
    expect(cursor()).toBe('c0')
    fail = false; now += autosync.RETRY_MS + 1
    await autosync.storageCycle('volx', ['wasabi'])
    expect([sent.length, cursor()]).toEqual([2, 'c1'])
  })
  it('follows the volume\'s Push ticks', () => {
    syncrules.set('volume9', 'generated', [{ type: 'local' }])
    expect(syncrules.sendsTo('volume9')).toEqual({ local: true, storages: [] })
    syncrules.set('volume9', 'generated', [])
    expect(syncrules.sendsTo('volume9')).toEqual({ local: false, storages: [] })
  })
})
