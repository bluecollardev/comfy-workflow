import { beforeEach, describe, expect, it, vi } from 'vitest'

// ADR-076: custom node packs from the volume. The volume is faked in memory: a map of key -> text.
const vol = vi.hoisted(() => ({ files: {} as Record<string, string>, fail: '' as '' | 'read' | 'write' | 'list', writes: 0 }))
vi.mock('../src/podpull.js', () => ({
  readVolumeText: async (_id: string, key: string) => { if (vol.fail === 'read') throw new Error('S3 read failed'); if (!(key in vol.files)) throw new Error('NoSuchKey'); return vol.files[key] },
  writeVolumeText: async (_id: string, key: string, text: string) => { if (vol.fail === 'write') throw new Error('S3 write failed'); vol.writes++; if (vol.fail !== 'readback') vol.files[key] = text; return true },
  volumeHasFiles: async (_id: string, prefix: string) => { if (vol.fail === 'list') throw new Error('S3 list failed'); return Object.keys(vol.files).some((k) => k.startsWith(prefix.replace(/\/?$/, '/'))) },
}))
import * as nodes from '../src/nodespaths.js'
import * as mounts from '../src/mounts.js'
import * as pods from '../src/pods.js'

beforeEach(() => { vol.files = {}; vol.fail = ''; vol.writes = 0 })

describe('custom nodes from the volume (ADR-076)', () => {
  it('adds nothing until the volume has files in custom_nodes/', async () => {
    const r = await nodes.prepare('vol1')
    expect(r.args).toBe(''); expect(r.note).toMatch(/empty/); expect(vol.writes).toBe(0)
    expect((await nodes.prepare(undefined)).args).toBe('')
  })

  it('writes the yaml when it is missing, reads it back, and only then gives the argument', async () => {
    vol.files['custom_nodes/ComfyUI-Foo/__init__.py'] = 'x'
    const r = await nodes.prepare('vol1')
    expect(r.args).toBe(nodes.ARG); expect(vol.files[nodes.YAML_KEY]).toBe(nodes.YAML); expect(vol.writes).toBe(1)
  })

  it('is repeatable: a second run finds the yaml and writes nothing; a changed yaml is put back', async () => {
    vol.files['custom_nodes/ComfyUI-Foo/__init__.py'] = 'x'
    await nodes.prepare('vol1'); await nodes.prepare('vol1'); await nodes.prepare('vol1')
    expect(vol.writes).toBe(1)
    vol.files[nodes.YAML_KEY] = 'something edited by hand'
    expect((await nodes.prepare('vol1')).args).toBe(nodes.ARG); expect(vol.files[nodes.YAML_KEY]).toBe(nodes.YAML); expect(vol.writes).toBe(2)
  })

  it('gives no argument, and never throws, when the yaml cannot be confirmed', async () => {
    vol.files['custom_nodes/ComfyUI-Foo/__init__.py'] = 'x'
    vol.fail = 'write'; expect((await nodes.prepare('vol1')).args).toBe('')
    vol.fail = 'list'; expect((await nodes.prepare('vol1')).args).toBe('')
    vol.fail = ''; vol.files = { 'custom_nodes/ComfyUI-Foo/__init__.py': 'x' }
    const bad = { ...vol }; void bad
    // written but not readable back: the argument stays off
    vol.fail = 'readback' as never
    expect((await nodes.prepare('vol1')).args).toBe('')
  })

  it('appends the argument to COMFY_ARGS once, keeping the memory flags', () => {
    const cfg = { ...mounts.defaults(), image: mounts.DEFAULT_IMAGE_REF, network_volume_id: 'vol1', data_center_id: 'EU-RO-1', dry_run: false, apply_by_default: true }
    const a = pods.plan({ name: 'p', gpu: 'rtx4090' } as never, cfg, {}, nodes.ARG).input as { env?: Record<string, string> }
    expect(a.env?.COMFY_ARGS).toBe(`${mounts.DEFAULT_COMFY_ARGS} ${nodes.ARG}`)
    const b = pods.plan({ name: 'p', gpu: 'rtx4090' } as never, cfg, {}, '').input as { env?: Record<string, string> }
    expect(b.env?.COMFY_ARGS).toBe(mounts.DEFAULT_COMFY_ARGS)
  })

  it('has a built-in Custom Nodes row in the folders list, at the pod path', () => {
    const row = mounts.folderRows(mounts.defaults()).find((r) => r.key === 'custom-nodes')
    expect(row).toMatchObject({ custom: true, local: '', container: '/workspace/custom_nodes' })
    const set = { ...mounts.defaults(), custom: [{ name: 'custom-nodes', local: '/Users/x/nodes', container: '', link: '', mode: 'rw' }] }
    expect(mounts.folderRows(set).filter((r) => r.key === 'custom-nodes')).toHaveLength(1)
  })
})
