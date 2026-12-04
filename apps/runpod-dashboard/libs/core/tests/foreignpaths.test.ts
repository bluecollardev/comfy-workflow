import { describe, expect, it } from 'vitest'
import * as fp from '../src/foreignpaths.js'

describe('foreignpaths: a model path saved on another machine becomes the pod\'s own', () => {
  const MAC = '/Volumes/M2Hub/canalv3/ComfyUI-Installs/CanalV2_mac/ComfyUI/models/depth_anything/Depth-Anything-V2-Large-hf'
  it('maps macOS, Linux home and Windows model paths onto /workspace/comfy-shared/models', () => {
    expect(fp.podPathOf(MAC)).toBe('/workspace/comfy-shared/models/depth_anything/Depth-Anything-V2-Large-hf')
    expect(fp.podPathOf('/Users/binc/ComfyUI/models/checkpoints/sub/x.safetensors')).toBe('/workspace/comfy-shared/models/checkpoints/sub/x.safetensors')
    expect(fp.podPathOf('/home/binc/ComfyUI_2/models/vae/ae.safetensors')).toBe('/workspace/comfy-shared/models/vae/ae.safetensors')
    expect(fp.podPathOf('C:\\ComfyUI\\models\\loras\\a\\b.safetensors')).toBe('/workspace/comfy-shared/models/loras/a/b.safetensors')
    expect(fp.podPathOf(`${MAC}/`)).toBe('/workspace/comfy-shared/models/depth_anything/Depth-Anything-V2-Large-hf')   // a trailing slash goes
  })
  it('leaves everything else alone: pod paths, bare names, HF ids, paths without a models folder, plain text', () => {
    for (const v of ['/workspace/comfy-shared/models/vae/ae.safetensors', '/opt/ComfyUI/models/vae/x', 'depth-anything/Depth-Anything-V2-Large-hf', 'Depth-Anything-V2-Large-hf', '/Volumes/M2Hub/plates/for_3D/007', '/Volumes/M/models/onlyfolder', 'models/vae/x', 'a photo of models', '']) expect(fp.podPathOf(v)).toBeNull()
  })
  it('rewrites the API graph in place, string inputs only, and says what it did', () => {
    const api: Record<string, unknown> = {
      '31': { class_type: 'BincDepthAnythingV2', inputs: { model: 'x', hf_repo_id: MAC, max_side: 1024, image: ['5', 0] } },
      '7': { class_type: 'LoadImage', inputs: { image: '/Volumes/M2Hub/plates/a.png' } },
    }
    const r = fp.rewriteForeignModelPaths(api)
    expect(r).toHaveLength(1)
    expect((api['31'] as { inputs: Record<string, unknown> }).inputs).toMatchObject({ hf_repo_id: '/workspace/comfy-shared/models/depth_anything/Depth-Anything-V2-Large-hf', model: 'x', max_side: 1024, image: ['5', 0] })
    expect((api['7'] as { inputs: Record<string, unknown> }).inputs.image).toBe('/Volumes/M2Hub/plates/a.png')   // not a model: untouched
    expect(fp.describe(r[0])).toMatch(/BincDepthAnythingV2 #31 hf_repo_id: \/Volumes.* -> \/workspace\/comfy-shared\/models\/depth_anything\/Depth-Anything-V2-Large-hf .*models\/depth_anything\//)
    expect(fp.rewriteForeignModelPaths(api)).toEqual([])   // a second pass finds nothing
    expect(fp.rewriteForeignModelPaths({} as Record<string, unknown>)).toEqual([])
  })
})

describe('missingOnVolume', () => {
  const rw = { node: '31', class_type: 'BincDepthAnythingV2', input: 'model', from: '/Volumes/M2Hub/x/ComfyUI/models/depth_anything/Depth-Anything-V2-Large-hf', to: '/workspace/comfy-shared/models/depth_anything/Depth-Anything-V2-Large-hf' }
  const lv = (folders: string[], files: string[] = [], truncated = false) => async () => ({ folders: folders.map((name) => ({ name })), files: files.map((name) => ({ name })), truncated })
  it('reports a model that is definitely absent, not one present, not one it cannot tell', async () => {
    const m = await import('../src/foreignpaths.js')
    expect((await m.missingOnVolume('vol1', [rw], lv(['Other']))).length).toBe(1)
    expect((await m.missingOnVolume('vol1', [rw], lv(['Depth-Anything-V2-Large-hf']))).length).toBe(0)
    expect((await m.missingOnVolume('vol1', [rw], lv([], [], true))).length).toBe(0)   // too big to list: no claim
    expect((await m.missingOnVolume('vol1', [rw], async () => { throw new Error('no S3') })).length).toBe(0)   // cannot read: no claim
    expect((await m.missingOnVolume('', [rw], lv([]))).length).toBe(0)   // volume unknown
    expect(m.missingText([rw])).toMatch(/is not on the pod's volume: depth_anything\/Depth-Anything-V2-Large-hf/)
  })
})
