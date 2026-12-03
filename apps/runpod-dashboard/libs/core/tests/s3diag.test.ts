import { beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as history from '../src/history.js'
import * as mounts from '../src/mounts.js'
import * as s3diag from '../src/s3diag.js'
import * as syncrun from '../src/syncrun.js'
import { fakeTree, scratch } from './helpers.js'

// ADR-073 (Open): a failed upload on another machine (SignatureDoesNotMatch on CreateMultipartUpload) must leave enough in the History to be diagnosed without being there.
const FAIL = 'upload failed: ./plates/for_3D_conversion/001/Input/A 0001.dpx to s3://a3upg9ey48/plates/for_3D_conversion/001/Input/A 0001.dpx An error occurred (SignatureDoesNotMatch) when calling the CreateMultipartUpload operation: The request signature we calculated does not match the signature you provided.'

describe('reading an aws failure', () => {
  it('takes the error code, the operation, the file and the key out of the line', () => {
    expect(s3diag.parseAwsFailure(FAIL)).toMatchObject({ code: 'SignatureDoesNotMatch', operation: 'CreateMultipartUpload', from: './plates/for_3D_conversion/001/Input/A 0001.dpx', key: 'plates/for_3D_conversion/001/Input/A 0001.dpx' })
    expect(s3diag.SIGNATURE_RE.test(FAIL)).toBe(true); expect(s3diag.SIGNATURE_RE.test('upload: a to s3://v/a')).toBe(false)
  })
  it('names the AWS variables and proxies that are set, never their values', () => {
    const e = s3diag.envReport({ AWS_PROFILE: 'panama', AWS_SESSION_TOKEN: 'SECRET-TOKEN', AWS_ACCESS_KEY_ID: 'SECRET-ID', HTTPS_PROXY: 'http://proxy', PATH: '/bin' })
    expect(e).toMatchObject({ names: ['AWS_ACCESS_KEY_ID', 'AWS_PROFILE', 'AWS_SESSION_TOKEN'], profile: true, session_token: true, other: ['HTTPS_PROXY'] })
    expect(JSON.stringify(e)).not.toMatch(/SECRET|panama|proxy\b.*http/)
  })
  it('says how a key is spelled', () => {
    expect(s3diag.keyReport('plates/a_0001.dpx')).toBe('17 bytes, plain'); expect(s3diag.keyReport('a b+c(1)é.dpx')).toMatch(/has space \+ \( \) non-ASCII|has .*non-ASCII/)
  })
  it('writes the diagnostics block with no secret in it, and flags a clock that is far off', async () => {
    const lines = await s3diag.describeFailure(FAIL, { env: { AWS_SESSION_TOKEN: 'SECRET-TOKEN', AWS_PROFILE: 'x' }, endpoint: 'https://s3api-eu-ro-1.runpod.io/', region: 'EU-RO-1', volume: 'a3upg9ey48' }, { version: async () => 'aws-cli/2.1.0 Python/3.9', skew: async () => 900 })
    const text = lines.join('\n')
    expect(text).toContain('SignatureDoesNotMatch on CreateMultipartUpload'); expect(text).toContain('aws-cli/2.1.0'); expect(text).toContain('a PROFILE is set'); expect(text).toContain('a SESSION TOKEN is set'); expect(text).toContain('TOO FAR'); expect(text).toContain('has space')
    expect(text).not.toContain('SECRET-TOKEN')
  })
})

describe('a refused upload in a sync run', () => {
  let dir: string
  const pod = { id: 'p1', name: 'p', networkVolumeId: 'vol1', runtime: { uptimeInSeconds: 100, ports: [{ ip: '5.6.7.8', isIpPublic: true, privatePort: 22, publicPort: 10022, type: 'tcp' }] } }
  const client = { apiKey: 'test', fetchFn: (async (url: string) => (String(url).includes('graphql') ? { ok: true, status: 200, json: async () => ({ data: { pod } }) } : { ok: true, status: 200, json: async () => ({ id: 'vol1', name: 'v', size: 1000, dataCenterId: 'EU-RO-1' }) })) as unknown as typeof fetch }
  beforeEach(() => {
    dir = scratch(); const shared = join(dir, 'shared')
    for (const [k, f] of [['HISTORY_FILE', 'h.jsonl'], ['POD_CONFIGS_FILE', 'pc.json'], ['POD_NAMES_FILE', 'pn.json'], ['IDLE_FILE', 'i.json'], ['POD_ROUNDS_FILE', 'pr.json'], ['REPOSITORIES_FILE', 'repos.json'], ['SYNC_RUNS_FILE', 'runs.json']]) process.env[k] = join(dir, f)
    process.env.SYNC_LOGS_DIR = join(dir, 'logs')
    mkdirSync(join(shared, 'workflows'), { recursive: true }); writeFileSync(join(shared, 'workflows', 'g.json'), '{}')
    const cfg = mounts.defaults(); cfg.folders.project = fakeTree(dir); cfg.folders['comfy-shared'] = shared; cfg.network_volume_id = 'vol1'; mounts.save(cfg)
  })
  it('puts what was refused, by error and operation, and the file, into the run\'s History entry', async () => {
    const exec: syncrun.Exec = async (cmd, onLine) => {
      if (cmd[0] === 'ssh') { onLine('Filesystem 1024-blocks Used Available Capacity Mounted on'); onLine('/dev/x 1000000000 1 900000000 1% /workspace'); return 0 }
      if (cmd.includes('-n')) { onLine('Number of files transferred: 1'); onLine('Total transferred file size: 100 B'); return 0 }
      onLine(FAIL); onLine(FAIL.replace('A 0001', 'A 0002')); return 1
    }
    const ev: syncrun.SyncEvent[] = []
    await syncrun.run({ pod_id: 'p1', direction: 'push', only: ['comfy-shared'] }, (e) => ev.push(e), new AbortController().signal, client, exec).catch(() => {})
    const entry = history.list({ kind: 'job' }).find((e) => e.kind === 'job' && e.job === 'sync')
    expect(entry).toMatchObject({ state: 'failed' })
    const detail = (entry as { detail?: string }).detail ?? ''
    expect(detail).toContain('S3: 2 transfer(s) refused (2 x SignatureDoesNotMatch on CreateMultipartUpload)')
    expect(detail).toContain('plates/for_3D_conversion/001/Input/A 0001.dpx')
  })
})
