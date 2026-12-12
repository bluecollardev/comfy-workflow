import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as localoutputs from '../src/localoutputs.js'
import * as mounts from '../src/mounts.js'
import { scratch } from './helpers.js'

// The Local PC row's Explore lists the folder mapped as ComfyUI-Shared in Default Configuration, not only its output/ folder
// (Lucas, 2026-12-13: "it's supposed to read the folder we picked / set in config"). The Outputs window keeps its output-only view.
let shared: string
beforeEach(() => {
  const dir = scratch(); shared = join(dir, 'comfy-shared')
  for (const d of ['input/canalv2', 'models', 'node-packs/canalv2/v051a/ComfyUI-CanalV2-v051/nf', 'output/canalv2', 'workflows/canalv2/v051a/archival-071', '.previews']) mkdirSync(join(shared, d), { recursive: true })
  writeFileSync(join(shared, 'node-packs/canalv2/v051a/ComfyUI-CanalV2-v051/__init__.py'), 'x')
  writeFileSync(join(shared, 'workflows/canalv2/v051a/archival-071/archival-071__main__v051a.json'), '{}')
  const cfg = mounts.defaults(); cfg.dry_run = false; cfg.folders['comfy-shared'] = shared; mounts.save(cfg)
})
afterEach(() => { mounts.save(mounts.defaults()) })

describe('browsing the mapped ComfyUI-Shared folder', () => {
  it('lists the folder that was set, not only output/', async () => {
    const top = await localoutputs.browse('', false, 'shared')
    expect(top.folders).toEqual(['input', 'models', 'node-packs', 'output', 'workflows'])   // the app's own .previews stays out
    const packs = await localoutputs.browse('node-packs/canalv2/v051a/ComfyUI-CanalV2-v051/', false, 'shared')
    expect(packs.folders).toEqual(['nf'])
    expect(packs.files.map((f) => f.name)).toEqual(['__init__.py'])
    const graphs = await localoutputs.browse('workflows/canalv2/v051a/archival-071', false, 'shared')
    expect(graphs.files.map((f) => f.name)).toEqual(['archival-071__main__v051a.json'])
  })
  it('the Outputs window still sees only the output folder', async () => {
    const out = await localoutputs.browse('')
    expect(out.folders).toEqual(['canalv2'])   // output/'s own content, not the shared root
  })
  it('refuses a path that leaves the folder, and a link out of it', async () => {
    await expect(localoutputs.browse('../', false, 'shared')).rejects.toThrow(/Not a folder/)
    symlinkSync(mkdtempSync(join(tmpdir(), 'elsewhere-')), join(shared, 'escape'))
    await expect(localoutputs.browse('escape/', false, 'shared')).rejects.toThrow(/outside/)
  })
  it('says so when ComfyUI-Shared is not mapped', async () => {
    const cfg = mounts.defaults(); cfg.dry_run = false; mounts.save(cfg)
    await expect(localoutputs.browse('', false, 'shared')).rejects.toThrow(/not mapped/)
  })
})
