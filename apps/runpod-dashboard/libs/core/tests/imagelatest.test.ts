import { beforeEach, describe, expect, it } from 'vitest'
import * as imagelatest from '../src/imagelatest.js'
import * as mounts from '../src/mounts.js'
import * as pods from '../src/pods.js'
import { CoreError } from '../src/errors.js'

// ADR-077: the Default Configuration image may be "latest": the newest build of our image on the registry, found when a pod is created.
const VERSIONS = [
  { name: 'sha256:aaa', updated_at: '2026-12-03T15:22:14Z', metadata: { container: { tags: ['nf-v019-03d8e8c', 'nf-v019'] } } },
  { name: 'sha256:bbb', updated_at: '2026-12-03T15:22:13Z', metadata: { container: { tags: [] } } },
  { name: 'sha256:ccc', updated_at: '2026-11-15T16:50:12Z', metadata: { container: { tags: ['contract-v27-cu13-334b45e', 'contract-v27-cu13'] } } },
  { name: 'sha256:ddd', updated_at: '2026-11-15T16:48:18Z', metadata: { container: { tags: ['contract-v27-334b45e', 'contract-v27'] } } },
]
const ok = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch
beforeEach(() => imagelatest.forget())

describe('the tags (ADR-078)', () => {
  it('a channel tag is a main tag; a build tag (dated or the old short sha) and the Blackwell variant are not', () => {
    for (const t of ['nf-v019', 'contract-v27']) expect(imagelatest.isMainTag(t)).toBe(true)
    for (const t of ['nf-v019-20261204-03d8e8c', 'nf-v019-03d8e8c', 'nf-v019-cu13', 'nf-v019-cu13-20261204-03d8e8c']) expect(imagelatest.isMainTag(t)).toBe(false)
  })
})

describe('the newest build of our image (ADR-077)', () => {
  it('picks the newest build by its own tag, never the sha twin or the Blackwell variant', async () => {
    const r = await imagelatest.latest({ fetchFn: ok(VERSIONS), token: async () => 't' })
    expect(r.ref).toBe('ghcr.io/bluecollardev/comfy-app:nf-v019'); expect(r.digest).toBe('sha256:aaa')
    expect(r.candidates.map((c) => c.tag)).toEqual(['nf-v019', 'contract-v27'])
  })
  it('names what is missing: no token, a token without packages, no such package, no tagged build', async () => {
    await expect(imagelatest.latest({ fetchFn: ok([]), token: async () => '' })).rejects.toThrow(/read packages/)
    await expect(imagelatest.latest({ fetchFn: ok({}, 403), token: async () => 't', fresh: true })).rejects.toThrow(/read:packages/)
    await expect(imagelatest.latest({ fetchFn: ok({}, 404), token: async () => 't', fresh: true })).rejects.toThrow(/no package/)
    await expect(imagelatest.latest({ fetchFn: ok({}, 403), token: async () => 't', fresh: true })).rejects.toThrow(/Read access to the package bluecollardev\/comfy-app.*packages\/container\/comfy-app\/settings/)
    await expect(imagelatest.latest({ fetchFn: ok({}, 404), token: async () => 't', fresh: true })).rejects.toThrow(/\/orgs\/ and \/users\/.*not shared with you/)
    await expect(imagelatest.latest({ fetchFn: ok([VERSIONS[1]]), token: async () => 't', fresh: true })).rejects.toThrow(/no tagged build/)
  })
  it('asks /orgs/ first, falls back to /users/ on a 404 (a personal account), and does not fall back on a 403', async () => {
    const urls: string[] = []
    const f = (async (u: string) => { urls.push(u); return u.includes('/orgs/') ? new Response('{}', { status: 404 }) : new Response(JSON.stringify(VERSIONS)) }) as unknown as typeof fetch
    const r = await imagelatest.latest({ fetchFn: f, token: async () => 't', fresh: true })
    expect(urls.map((u) => u.split('/')[3])).toEqual(['orgs', 'users']); expect(r.tag).toBe('nf-v019')
    urls.length = 0
    const g = (async (u: string) => { urls.push(u); return new Response('{}', { status: 403 }) }) as unknown as typeof fetch
    await expect(imagelatest.latest({ fetchFn: g, token: async () => 't', fresh: true })).rejects.toThrow(/refused the token/)
    expect(urls.length).toBe(1)   // a refusal is not retried as another lookup
    urls.length = 0
    const h = (async (u: string) => { urls.push(u); return new Response(JSON.stringify(VERSIONS)) }) as unknown as typeof fetch
    await imagelatest.latest({ fetchFn: h, token: async () => 't', fresh: true }); expect(urls.length).toBe(1)   // the org answer is used when it has the package
  })
  it('remembers for a minute, and fresh asks again', async () => {
    let n = 0; const f = (async () => { n++; return new Response(JSON.stringify(VERSIONS)) }) as unknown as typeof fetch
    let t = 1000; const now = () => t
    await imagelatest.latest({ fetchFn: f, token: async () => 't', now }); await imagelatest.latest({ fetchFn: f, token: async () => 't', now })
    expect(n).toBe(1); t += 61_000
    await imagelatest.latest({ fetchFn: f, token: async () => 't', now }); expect(n).toBe(2)
    await imagelatest.latest({ fetchFn: f, token: async () => 't', now, fresh: true }); expect(n).toBe(3)
  })
  it('is the default image, and resolves to the build it found (a pod never silently gets another)', async () => {
    expect(mounts.defaults().image).toBe('latest')
    const cfg = { ...mounts.defaults(), image: 'latest' }
    expect(() => pods.resolveImage('configured', cfg)).toThrow(/not been looked up/)
    await imagelatest.latest({ fetchFn: ok(VERSIONS), token: async () => 't' })
    expect(pods.resolveImage('configured', cfg)).toBe('ghcr.io/bluecollardev/comfy-app:nf-v019')
    expect(pods.resolveImage('configured', { ...cfg, image: 'ghcr.io/x/y:z' })).toBe('ghcr.io/x/y:z')
    void CoreError
  })
})

describe('a tag that was never pushed', () => {
  const o = { fetchFn: ok(VERSIONS), token: async () => 't' }
  it('says so for the CUDA 13 twin of a build that has none, before a pod is made', async () => {
    const m = await imagelatest.missingTag('ghcr.io/bluecollardev/comfy-app:nf-v019-cu13', o)
    expect(m).toMatch(/not in the registry/); expect(m).toMatch(/nf-v019 has no CUDA 13 build/)
  })
  it('is quiet for a tag that exists, a digest, another image, or when the registry cannot be read', async () => {
    expect(await imagelatest.missingTag('ghcr.io/bluecollardev/comfy-app:contract-v27-cu13', o)).toBeNull()
    expect(await imagelatest.missingTag('ghcr.io/bluecollardev/comfy-app@sha256:abc', o)).toBeNull()
    expect(await imagelatest.missingTag('runpod/pytorch:2.4.0', o)).toBeNull()
    expect(await imagelatest.missingTag('ghcr.io/bluecollardev/comfy-app:nf-v019-cu13', { token: async () => '' })).toBeNull()
  })
})
