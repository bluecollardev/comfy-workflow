import { describe, expect, it } from 'vitest'
import { shareOut } from '../src/podlogs.js'

describe('the merged log of several pods', () => {
  it('keeps lines of every pod, the older ones too, and the order', () => {
    const e = (pod_id: string, n: number) => ({ pod_id, n })
    const all = [...Array.from({ length: 50 }, (_, i) => e('old', i)), ...Array.from({ length: 500 }, (_, i) => e('new', i))]
    const out = shareOut(all, 100)
    expect(out).toHaveLength(100)
    expect(out.filter((x) => x.pod_id === 'old').map((x) => x.n)).toEqual(Array.from({ length: 50 }, (_, i) => i))
    expect(out.filter((x) => x.pod_id === 'new').map((x) => x.n)).toEqual(Array.from({ length: 50 }, (_, i) => 450 + i))
  })
})
