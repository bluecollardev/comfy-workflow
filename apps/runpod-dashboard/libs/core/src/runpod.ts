/**
 * RunPod's GraphQL API, the six calls the Python SDK wrapped, with the same mutations and the
 * same fields. One function per call, a fetch injected for tests, the API key from the
 * environment or the caller. Errors carry RunPod's own message.
 */
import { CoreError } from './errors.js'
import * as rl from './ratelimit.js'

/** `cache`: share and keep read answers (ADR-042 section 18). On by default; off when a test injects its own fetch, unless it sets this. */
export interface RunPodClient { apiKey?: string; fetchFn?: typeof fetch; baseUrl?: string; cache?: boolean }
const useCache = (c?: RunPodClient) => c?.cache ?? !c?.fetchFn
const ckey = (c: RunPodClient | undefined, k: string) => `${(c?.apiKey || process.env.RUNPOD_API_KEY || '').slice(-6)}|${c?.baseUrl || ''}|${k}`
const retryAfter = (res: Response) => { const v = Number(res.headers?.get?.('retry-after')); return Number.isFinite(v) && v > 0 ? v : null }
/** A 429 (or a GraphQL error saying so): remember it core-wide and throw it. */
async function limited(res: Response | null, text: string, api: rl.Api = 'graphql'): Promise<never> { throw rl.noteLimited(text, res ? retryAfter(res) : null, api) }
const isWrite = (init?: RequestInit) => !!init?.method && init.method !== 'GET'

/** A dropped connection is not an answer: the first request that fails with a network error is tried again (a read twice more, after 0.4 s and 1.2 s), because on a flaky link one
 *  blip would otherwise surface as `TypeError: fetch failed` (seen on Binc's PC, 2026-11-19, while a sync plan asked RunPod for a pod's SSH address). A WRITE is never repeated
 *  unless the request provably never left (DNS or refused: `hostUnreachable`), so a create can not run twice. After the last try the error says what happened in words. */
const TRANSIENT = new Set(['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'])
export function isTransientNetwork(e: unknown): boolean {
  if (e instanceof CoreError || !e) return false
  const err = e as { name?: string; message?: string; cause?: { code?: string } }
  return (err.name === 'TypeError' && /fetch failed/i.test(err.message || '')) || err.name === 'TimeoutError' || (!!err.cause?.code && TRANSIENT.has(err.cause.code))
}
const RETRY_WAITS_MS = [400, 1200]
let retrySleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
/** Test hook: replace the wait between tries (the core tests make it instant). */
export const setRetrySleep = (f: (ms: number) => Promise<void>) => { retrySleep = f }
const reachMessage = (e: unknown) => { const c = (e as { cause?: { code?: string } })?.cause?.code; return `Could not reach RunPod's API: the network dropped the request${c ? ` (${c})` : ''}. Tried 3 times. Check this PC's connection and try again.` }
export async function fetchRetrying(doFetch: () => Promise<Response>, write: boolean, skipUnreached = false): Promise<Response> {
  for (let i = 0; ; i++) {
    try {
      const res = await doFetch()
      if (!write && (res.status === 502 || res.status === 503 || res.status === 504) && i < RETRY_WAITS_MS.length) { await retrySleep(RETRY_WAITS_MS[i]); continue }
      return res
    } catch (e) {
      const retry = write ? hostUnreachable(e) : isTransientNetwork(e) && !(skipUnreached && hostUnreachable(e))
      if (!retry) throw e
      if (i >= RETRY_WAITS_MS.length) { if (hostUnreachable(e)) throw e; throw new CoreError(503, reachMessage(e)) }   // an unreached host keeps its raw error: the volume API falls back to v2 on it
      await retrySleep(RETRY_WAITS_MS[i])
    }
  }
}

const str = (v: string) => JSON.stringify(v)   // a GraphQL string literal, quotes and backslashes escaped

export async function graphql<T = unknown>(query: string, client: RunPodClient = {}): Promise<T> {
  const apiKey = client.apiKey || process.env.RUNPOD_API_KEY
  if (!apiKey) throw new CoreError(401, 'RUNPOD_API_KEY not set')
  const base = client.baseUrl || process.env.RUNPOD_API_BASE_URL || 'https://api.runpod.io'
  if (!/^\s*mutation\b/.test(query)) rl.guard()   // a read waits while RunPod limits; a write still tries
  const res = await fetchRetrying(() => (client.fetchFn || fetch)(`${base}/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`, 'User-Agent': 'comfy-workflow pod manager' },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(30_000),
  }), /^\s*mutation\b/.test(query))
  if (res.status === 401) throw new CoreError(401, 'Unauthorized request, please check your API key.')
  if (res.status === 429) { let t = ''; try { t = await res.text() } catch { /* no body */ } return limited(res, t || 'RunPod answered 429') }
  const body = (await res.json()) as { data?: T; errors?: { message: string }[] }
  if (body.errors?.length) { if (/rate.?limit|too many requests/i.test(body.errors[0].message)) return limited(res, body.errors[0].message); throw new CoreError(502, body.errors[0].message) }
  rl.noteOk()
  return body.data as T
}

export interface CreatePodInput {
  name: string; imageName: string; gpuTypeId: string; cloudType?: 'ALL' | 'SECURE' | 'COMMUNITY'
  gpuCount?: number; volumeInGb?: number; containerDiskInGb?: number; ports?: string; volumeMountPath?: string
  env?: Record<string, string>; networkVolumeId?: string; dataCenterId?: string; startSsh?: boolean; supportPublicIp?: boolean
  containerRegistryAuthId?: string
  /** A second network volume, mounted at `path` besides the working one (docs/ADR-097, "Pods mount the models volume"): in the SAME datacenter. GraphQL's podFindAndDeployOnDemand takes ONE networkVolumeId, so a pod with this is created over REST v2 (`createPodV2`); without it nothing changes. */
  modelsVolume?: { id: string; path: string }
  /** Hosts whose CUDA version is one of these (RunPod's allowedCudaVersions): a CUDA 13 image needs a host driver that offers it (docs/ADR-030). */
  allowedCudaVersions?: string[]
}

/** The podFindAndDeployOnDemand mutation, field for field as the Python SDK builds it. */
export function deployMutation(i: CreatePodInput): string {
  const f = [`name: ${str(i.name)}`, `imageName: ${str(i.imageName)}`, `cloudType: ${i.cloudType || 'ALL'}`]
  if (i.startSsh !== false) f.push('startSsh: true')
  f.push(`gpuTypeId: ${str(i.gpuTypeId)}`, `supportPublicIp: ${i.supportPublicIp !== false}`)
  if (i.gpuCount != null) f.push(`gpuCount: ${i.gpuCount}`)
  if (i.volumeInGb != null) f.push(`volumeInGb: ${i.volumeInGb}`)
  f.push(i.dataCenterId ? `dataCenterId: ${str(i.dataCenterId)}` : 'dataCenterId: null')
  if (i.containerDiskInGb != null) f.push(`containerDiskInGb: ${i.containerDiskInGb}`)
  if (i.ports) f.push(`ports: ${str(i.ports.replace(/ /g, ''))}`)
  if (i.volumeMountPath) f.push(`volumeMountPath: ${str(i.volumeMountPath)}`)
  if (i.env) f.push(`env: [${Object.entries(i.env).map(([k, v]) => `{ key: ${str(k)}, value: ${str(String(v))} }`).join(', ')}]`)
  if (i.networkVolumeId) f.push(`networkVolumeId: ${str(i.networkVolumeId)}`)
  if (i.containerRegistryAuthId) f.push(`containerRegistryAuthId: ${str(i.containerRegistryAuthId)}`)
  if (i.allowedCudaVersions?.length) f.push(`allowedCudaVersions: [${i.allowedCudaVersions.map(str).join(', ')}]`)
  return `mutation { podFindAndDeployOnDemand(input: { ${f.join(', ')} }) { id imageName env machineId machine { podHostId } } }`
}

/** The body of REST v2's POST /v2/pods (docs.runpod.io/api-reference-v2/pods/create-a-pod) for a pod with TWO network volumes: `mounts.network` is a list of up to 4 { volumeId, path }, every volume in the pod's datacenter, paths that do not overlap.
 *  Pure, so a test can assert the exact request. Volumes are secure-cloud only, so `cloud` is SECURE; v2 has no `ALL`. The working volume is listed first. */
export function createBodyV2(i: CreatePodInput): Record<string, unknown> {
  if (!i.networkVolumeId || !i.modelsVolume) throw new CoreError(400, 'A two-volume pod needs a working volume and a models volume')
  const ports = (i.ports || '').replace(/ /g, '').split(',').filter(Boolean)
  const env = i.env && Object.keys(i.env).length ? Object.fromEntries(Object.entries(i.env).map(([k, v]) => [k, String(v)])) : undefined
  return {
    name: i.name, image: i.imageName, cloud: 'SECURE',
    gpu: { id: i.gpuTypeId, count: i.gpuCount ?? 1, ...(i.allowedCudaVersions?.length ? { allowedCudaVersions: i.allowedCudaVersions } : {}) },
    ...(i.dataCenterId ? { dataCenterIds: [i.dataCenterId] } : {}),
    ...(i.containerDiskInGb != null ? { disk: i.containerDiskInGb } : {}),
    ...(ports.length ? { ports } : {}),
    ...(env ? { env } : {}),
    startSsh: i.startSsh !== false,
    ...(i.containerRegistryAuthId ? { registry: i.containerRegistryAuthId } : {}),
    mounts: { network: [{ volumeId: i.networkVolumeId, path: i.volumeMountPath || '/workspace' }, { volumeId: i.modelsVolume.id, path: i.modelsVolume.path }] },
  }
}

/** RFC 9457 problem answer of REST v2: the detail and the list of violations, in one sentence. */
async function problemText(res: Response): Promise<string> {
  try { const b = await res.json() as { detail?: string; title?: string; errors?: string[]; message?: string }; return [b.detail || b.message || b.title || '', ...(Array.isArray(b.errors) ? b.errors : [])].filter(Boolean).join('; ') } catch { return '' }
}
/** Create a pod over REST v2 (POST /v2/pods), the one way this app mounts two network volumes. 201 = created. v2 answers 400 both for a broken rule and for "no capacity" (docs: no machine-readable code), so a 400 carries the code `v2_400` and the caller may try the next card; 422 (the body does not match the contract) and anything else is a real error. Never repeated after a lost answer: a create must not run twice. */
export async function createPodV2(input: CreatePodInput, client: RunPodClient = {}): Promise<{ id: string }> {
  const apiKey = client.apiKey || process.env.RUNPOD_API_KEY
  if (!apiKey) throw new CoreError(401, 'RUNPOD_API_KEY not set')
  const base = client.baseUrl || process.env.RUNPOD_API_BASE_URL || 'https://api.runpod.io'
  const body = createBodyV2(input)
  const res = await fetchRetrying(() => (client.fetchFn || fetch)(`${base}/v2/pods`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${apiKey}`, 'User-Agent': 'comfy-workflow pod manager' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) }), true)
  if (res.status === 429) { let t = ''; try { t = await res.text() } catch { /* no body */ } return limited(res, t || 'RunPod answered 429', 'rest') }
  if (res.status === 401 || res.status === 403) throw new CoreError(res.status, res.status === 401 ? 'Unauthorized request, please check your API key.' : `RunPod refused this request: ${await problemText(res) || 'no access to this pool'}`)
  if (res.status === 402) throw new CoreError(402, `RunPod: ${await problemText(res) || 'insufficient balance'}`)
  if (res.status === 400) throw new CoreError(502, `RunPod could not place the pod with both volumes (a broken rule or no capacity on that card): ${await problemText(res) || 'no detail'}`, 'v2_400')
  if (res.status === 422) throw new CoreError(400, `RunPod rejected the two-volume create request: ${await problemText(res) || 'the body does not match its contract'}`)
  if (res.status !== 201 && res.status !== 200) throw new CoreError(502, `RunPod answered ${res.status} creating the pod${await problemText(res).then((t) => (t ? `: ${t}` : ''))}`)
  rl.noteOk('rest'); rl.invalidate('|pod'); rl.invalidate('|volumes')
  const pod = await res.json() as { id?: string }
  if (!pod?.id) throw new CoreError(500, 'Failed to create pod')
  return { id: pod.id }
}

/** The network volumes mounted on a pod, from REST v2's pod record (`mounts.network`): [] when RunPod lists none, null when the record has no mounts block at all (cannot tell). */
export async function podNetworkMounts(id: string, client?: RunPodClient): Promise<{ volumeId: string; path: string }[] | null> {
  const r = await rest<{ mounts?: { network?: { volumeId: string; path: string }[] } }>(`/pods/${encodeURIComponent(id)}`, client)
  if (!r?.mounts) return null
  return Array.isArray(r.mounts.network) ? r.mounts.network.map((m) => ({ volumeId: m.volumeId, path: m.path })) : []
}
/** Mount one more network volume on an existing pod (PATCH /v2/pods/{id} with `mounts.network`, docs: "Update a Pod"): the other mounts are left as they are. */
export async function mountNetworkVolume(id: string, volumeId: string, path: string, client?: RunPodClient): Promise<void> {
  await rest(`/pods/${encodeURIComponent(id)}`, client, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mounts: { network: [{ volumeId, path }] } }) })
  rl.invalidate('|pod')
}

export interface RawPod {
  id: string; name: string; desiredStatus?: string; lastStatusChange?: string; imageName?: string; gpuCount?: number; costPerHr?: number
  uptimeSeconds?: number; volumeInGb?: number; volumeMountPath?: string; networkVolumeId?: string | null; ports?: string | null; machine?: { gpuDisplayName?: string; dataCenterId?: string } | null
  runtime?: { ports?: { ip: string; isIpPublic: boolean; privatePort: number; publicPort: number; type: string }[]; uptimeInSeconds?: number } | null
}

const POD_FIELDS = 'id name desiredStatus lastStatusChange imageName gpuCount costPerHr uptimeSeconds volumeInGb volumeMountPath networkVolumeId ports machine { gpuDisplayName dataCenterId } runtime { uptimeInSeconds ports { ip isIpPublic privatePort publicPort type } }'

export async function createPod(input: CreatePodInput, client?: RunPodClient): Promise<{ id: string }> {
  const d = await graphql<{ podFindAndDeployOnDemand: { id: string } | null }>(deployMutation(input), client)
  rl.invalidate('|pod'); rl.invalidate('|volumes')
  if (!d?.podFindAndDeployOnDemand?.id) throw new CoreError(500, 'Failed to create pod')
  return d.podFindAndDeployOnDemand
}

async function listPodsRaw(client?: RunPodClient): Promise<RawPod[]> {
  const d = await graphql<{ myself: { pods: RawPod[] } }>(`query myPods { myself { pods { ${POD_FIELDS} } } }`, client)
  return d?.myself?.pods || []
}

async function getPodRaw(podId: string, client?: RunPodClient): Promise<RawPod | null> {
  const d = await graphql<{ pod: RawPod | null }>(`query pod { pod(input: { podId: ${str(podId)} }) { ${POD_FIELDS} } }`, client)
  return d?.pod || null
}

export const stopPod = (podId: string, client?: RunPodClient) =>
  graphql(`mutation { podStop(input: { podId: ${str(podId)} }) { id desiredStatus } }`, client).then((r) => { rl.invalidate('|pod'); return r })

export const resumePod = (podId: string, gpuCount = 1, client?: RunPodClient) =>
  graphql(`mutation { podResume(input: { podId: ${str(podId)}, gpuCount: ${gpuCount} }) { id desiredStatus imageName env machineId machine { podHostId } } }`, client).then((r) => { rl.invalidate('|pod'); return r })

export const terminatePod = (podId: string, client?: RunPodClient) =>
  graphql(`mutation { podTerminate(input: { podId: ${str(podId)} }) }`, client).then((r) => { rl.invalidate('|pod'); rl.invalidate('|volumes'); return r })

export interface GpuStock { id: string; price: number | null; stock: string | null; secure: boolean; community: boolean }

/** What RunPod has in stock for a set of gpu ids, with the on-demand price. */
async function gpuStockRaw(ids: string[], client?: RunPodClient): Promise<GpuStock[]> {
  const d = await graphql<{ gpuTypes: { id: string; secureCloud: boolean; communityCloud: boolean; lowestPrice: { uninterruptablePrice: number | null; stockStatus: string | null } | null }[] }>(
    'query { gpuTypes { id secureCloud communityCloud lowestPrice(input:{gpuCount:1}) { uninterruptablePrice stockStatus } } }', client)
  const want = new Set(ids)
  return (d?.gpuTypes || []).filter((g) => want.has(g.id)).map((g) => ({ id: g.id, price: g.lowestPrice?.uninterruptablePrice ?? null, stock: g.lowestPrice?.stockStatus ?? null, secure: g.secureCloud, community: g.communityCloud }))
}

/** The cards one datacenter has available right now (a network volume pins pods to its datacenter). */
async function datacenterStockRaw(dataCenterId: string, client?: RunPodClient): Promise<string[]> {
  const d = await graphql<{ dataCenters: { id: string; gpuAvailability: { available: boolean; gpuTypeId: string }[] | null }[] }>(
    'query { dataCenters { id gpuAvailability { available gpuTypeId } } }', client)
  const dc = (d?.dataCenters || []).find((x) => x.id === dataCenterId)
  return (dc?.gpuAvailability || []).filter((g) => g.available).map((g) => g.gpuTypeId)
}

/** Every GPU type RunPod operates in each listed datacenter, free or not (`available`), NVIDIA and AMD alike. One query, so a datacenter never goes missing because a chunk of a bigger query failed.
 *  This is what the datacenter picker lists: nothing is hidden because it is busy or outside our table (ADR-026). */
export interface DcAvailability { id: string; cards: { id: string; name: string; available: boolean; stock: string | null }[] }
async function datacenterAvailabilityRaw(client?: RunPodClient): Promise<DcAvailability[]> {
  const d = await graphql<{ dataCenters: { id: string; listed: boolean; gpuAvailability: { gpuTypeId: string; gpuTypeDisplayName: string | null; available: boolean; stockStatus: string | null }[] | null }[] }>(
    'query { dataCenters { id listed gpuAvailability { gpuTypeId gpuTypeDisplayName available stockStatus } } }', client)
  return (d?.dataCenters || []).filter((x) => x.listed).map((x) => ({ id: x.id, cards: (x.gpuAvailability || []).map((g) => ({ id: g.gpuTypeId, name: g.gpuTypeDisplayName || g.gpuTypeId, available: !!g.available, stock: g.stockStatus })) }))
}

/** Every NVIDIA GPU type RunPod has free in ONE datacenter on the secure cloud, cheapest first: not only our table's ten cards. A pull, a hash or a delete never touches the GPU
 *  (ADR-022), so a pull pod may take whatever is free. */
export interface FreeCard { id: string; name: string; vram: number | null; price: number; stock: string }
async function freeCardsInRaw(dataCenterId: string, client?: RunPodClient): Promise<FreeCard[]> {
  const d = await graphql<{ gpuTypes: { id: string; displayName: string | null; memoryInGb: number | null; lowestPrice: { uninterruptablePrice: number | null; stockStatus: string | null } | null }[] }>(
    `query { gpuTypes { id displayName memoryInGb lowestPrice(input:{gpuCount:1, dataCenterId:${str(dataCenterId)}, secureCloud:true}) { uninterruptablePrice stockStatus } } }`, client)
  return (d?.gpuTypes || [])
    .filter((g) => /^NVIDIA /.test(g.id) && g.lowestPrice?.uninterruptablePrice != null && !!g.lowestPrice.stockStatus && g.lowestPrice.stockStatus !== 'None')
    .map((g) => ({ id: g.id, name: g.displayName || g.id, vram: g.memoryInGb ?? null, price: g.lowestPrice!.uninterruptablePrice as number, stock: g.lowestPrice!.stockStatus as string }))
    .sort((a, b) => a.price - b.price)
}

/** Every listed datacenter with, for the given cards, the secure-cloud price and stock there. One request:
 *  the lowestPrice query takes a dataCenterId, aliased once per datacenter. Secure cloud, because a network
 *  volume pins its pods there and that is the price they pay. */
export interface DatacenterPrices { id: string; cards: { id: string; price: number | null; stock: string | null; name?: string; vram?: number | null }[] }
/** `want`: the card ids to keep, or null for every NVIDIA card RunPod has there (the datacenter menu shows the cards our table leaves out too). */
async function datacenterPricesRaw(want: string[] | null, client?: RunPodClient, only?: string[]): Promise<DatacenterPrices[]> {
  const dcs = await graphql<{ dataCenters: { id: string; listed: boolean }[] }>('query { dataCenters { id listed } }', client)
  const ids = (dcs?.dataCenters || []).filter((d) => d.listed && (!only || only.includes(d.id))).map((d) => d.id)
  if (!ids.length) return []
  const alias = (id: string) => 'dc_' + id.replace(/[^A-Za-z0-9]/g, '_')
  // RunPod answers 500 now and then to one query over all 34 datacenters: eight per request, a failed chunk is skipped.
  type Priced = { id: string; displayName?: string | null; memoryInGb?: number | null; lowestPrice: { uninterruptablePrice: number | null; stockStatus: string | null } | null }[]
  const d: Record<string, Priced> = {}
  const chunks: string[][] = []
  for (let n = 0; n < ids.length; n += 8) chunks.push(ids.slice(n, n + 8))
  await Promise.all(chunks.map(async (chunk) => {
    const q = `query { ${chunk.map((id) => `${alias(id)}: gpuTypes { id displayName memoryInGb lowestPrice(input:{gpuCount:1, dataCenterId:${str(id)}, secureCloud:true}) { uninterruptablePrice stockStatus } }`).join(' ')} }`
    try { Object.assign(d, await graphql<Record<string, Priced>>(q, client)) } catch { /* that chunk's datacenters show no cards */ }
  }))
  const w = want && new Set(want)
  return ids.map((id) => ({
    id,
    cards: (d?.[alias(id)] || []).filter((g) => (w ? w.has(g.id) : /^NVIDIA /.test(g.id)) && g.lowestPrice?.uninterruptablePrice != null && g.lowestPrice?.stockStatus)
      .map((g) => ({ id: g.id, price: g.lowestPrice!.uninterruptablePrice, stock: g.lowestPrice!.stockStatus, name: g.displayName || undefined, vram: g.memoryInGb ?? null })),
  }))
}

/** RunPod's REST API for network volumes: v1 (rest.runpod.io/v1) first; when that host cannot be reached (DNS, refused
 *  connection) the same call goes to v2 (api.runpod.io/v2/network-volumes), and v1 is not tried again for a few minutes. */
export interface NetworkVolume { id: string; name: string; size: number; dataCenterId: string }
type RestVersion = 'v1' | 'v2'
async function restVol(version: RestVersion, path: string, client: RunPodClient = {}, init: RequestInit = {}): Promise<Response> {
  const apiKey = client.apiKey || process.env.RUNPOD_API_KEY
  if (!apiKey) throw new CoreError(401, 'RUNPOD_API_KEY not set')
  const base = version === 'v1' ? (client.baseUrl || process.env.RUNPOD_REST_BASE_URL || 'https://rest.runpod.io') : (client.baseUrl || process.env.RUNPOD_API_BASE_URL || 'https://api.runpod.io')
  if (!isWrite(init)) rl.guard('rest')
  const res = await fetchRetrying(() => (client.fetchFn || fetch)(`${base}/${version}${path}`, { ...init, headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) }, signal: init.signal ?? AbortSignal.timeout(30_000) }), isWrite(init), true)   // skipUnreached: v1 unreachable falls back to v2 at once, no waiting
  if (res.status === 429) { let t = ''; try { const b = await res.clone().json() as { error?: string; message?: string; detail?: string }; t = b.error || b.message || b.detail || '' } catch { /* no body */ } return limited(res, t || 'RunPod answered 429', 'rest') }
  if (res.ok) rl.noteOk('rest')
  return res
}
async function restError(res: Response, what: string): Promise<CoreError> {
  let detail = ''
  try { const b = await res.json() as { error?: string; message?: string; detail?: string }; detail = b.error || b.message || b.detail || '' } catch { /* no body */ }
  return new CoreError(502, `RunPod answered ${res.status} ${what}${detail ? `: ${detail}` : ''}`)
}

/** The request never reached RunPod: the name does not resolve or the connection was refused. Safe to repeat on v2, even a write. */
const UNREACHED = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH'])
export function hostUnreachable(e: unknown): boolean {
  if (e instanceof CoreError) return false
  const c = (e as { cause?: { code?: string } } | null)?.cause?.code
  return !!c && UNREACHED.has(c)
}
const V1_RETRY_MS = 5 * 60_000
let v1DownSince = 0
/** Test hook: forget that v1 was unreachable. */
export const resetVolumeApi = () => { v1DownSince = 0 }
async function volumeApi<T>(client: RunPodClient, call: (v: RestVersion) => Promise<T>): Promise<T> {
  if (v1DownSince && Date.now() - v1DownSince < V1_RETRY_MS) return call('v2')
  try {
    const out = await call('v1')
    v1DownSince = 0
    return out
  } catch (e) {
    if (!hostUnreachable(e)) throw e
    v1DownSince = Date.now()
    return call('v2')
  }
}
interface V2Volume { id: string; name: string; size: number; dataCenter: string }
const fromV2 = (v: V2Volume): NetworkVolume => ({ id: v.id, name: v.name, size: v.size, dataCenterId: v.dataCenter })

async function networkVolumeRaw(id: string, client: RunPodClient = {}): Promise<NetworkVolume | null> {
  return volumeApi(client, async (v) => {
    const res = await restVol(v, v === 'v1' ? `/networkvolumes/${encodeURIComponent(id)}` : `/network-volumes/${encodeURIComponent(id)}`, client)
    if (res.status === 404) return null
    if (!res.ok) throw await restError(res, `for volume ${id}`)
    const body = await res.json()
    return v === 'v1' ? body as NetworkVolume : fromV2(body as V2Volume)
  })
}
async function listNetworkVolumesRaw(client: RunPodClient = {}): Promise<NetworkVolume[]> {
  const all = await volumeApi(client, async (v) => {
    if (v === 'v1') {
      const res = await restVol('v1', '/networkvolumes', client)
      if (!res.ok) throw await restError(res, 'listing network volumes')
      return (await res.json()) as NetworkVolume[]
    }
    const out: NetworkVolume[] = []
    let cursor: string | null = null
    do {
      const res = await restVol('v2', `/network-volumes${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, client)
      if (!res.ok) throw await restError(res, 'listing network volumes')
      const page = await res.json() as { networkVolumes?: V2Volume[]; pagination?: { nextCursor?: string | null; hasNextPage?: boolean } }
      out.push(...(page.networkVolumes || []).map(fromV2))
      cursor = page.pagination?.hasNextPage ? page.pagination.nextCursor ?? null : null
    } while (cursor)
    return out
  })
  if (useCache(client)) rl.rememberVolumes(all.map((v) => ({ id: v.id, name: v.name, size: v.size, dataCenterId: v.dataCenterId })))
  return all
}
export async function createNetworkVolume(input: { name: string; size: number; dataCenterId: string }, client: RunPodClient = {}): Promise<NetworkVolume> {
  const out = await volumeApi(client, async (v) => {
    const res = v === 'v1'
      ? await restVol('v1', '/networkvolumes', client, { method: 'POST', body: JSON.stringify(input) })
      : await restVol('v2', '/network-volumes', client, { method: 'POST', body: JSON.stringify({ name: input.name, size: input.size, dataCenter: input.dataCenterId }) })
    if (!res.ok) throw await restError(res, 'creating the network volume')
    const body = await res.json()
    return v === 'v1' ? body as NetworkVolume : fromV2(body as V2Volume)
  })
  rl.invalidate('|volume')
  return out
}
export async function updateNetworkVolume(id: string, input: { name?: string; size?: number }, client: RunPodClient = {}): Promise<NetworkVolume> {
  const out = await volumeApi(client, async (v) => {
    const res = await restVol(v, v === 'v1' ? `/networkvolumes/${encodeURIComponent(id)}` : `/network-volumes/${encodeURIComponent(id)}`, client, { method: 'PATCH', body: JSON.stringify(input) })
    if (!res.ok) throw await restError(res, `updating volume ${id}`)
    const body = await res.json()
    return v === 'v1' ? body as NetworkVolume : fromV2(body as V2Volume)
  })
  rl.invalidate('|volume')
  return out
}
export async function deleteNetworkVolume(id: string, client: RunPodClient = {}): Promise<void> {
  await volumeApi(client, async (v) => {
    const res = await restVol(v, v === 'v1' ? `/networkvolumes/${encodeURIComponent(id)}` : `/network-volumes/${encodeURIComponent(id)}`, client, { method: 'DELETE' })
    if (!res.ok && res.status !== 404) throw await restError(res, `deleting volume ${id}`)
  })
  rl.invalidate('|volume')
}

/** RunPod's v2 REST API (api.runpod.io/v2): the pod record with its status text, and the log stream. */
export async function rest<T = unknown>(path: string, client: RunPodClient = {}, init: RequestInit = {}): Promise<T> {
  const apiKey = client.apiKey || process.env.RUNPOD_API_KEY
  if (!apiKey) throw new CoreError(401, 'RUNPOD_API_KEY not set')
  const base = client.baseUrl || process.env.RUNPOD_API_BASE_URL || 'https://api.runpod.io'
  if (!isWrite(init)) rl.guard('rest')
  const res = await fetchRetrying(() => (client.fetchFn || fetch)(`${base}/v2${path}`, { ...init, headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json', ...(init.headers || {}) }, signal: init.signal ?? AbortSignal.timeout(30_000) }), isWrite(init))
  if (res.status === 429) { let t = ''; try { t = await res.text() } catch { /* no body */ } return limited(res, t || 'RunPod answered 429', 'rest') }
  if (res.status === 401 || res.status === 403) throw new CoreError(res.status, 'RunPod refused the API key for this request')
  if (res.status === 404) throw new CoreError(404, `RunPod has no such pod (${path})`)
  if (!res.ok) throw new CoreError(502, `RunPod answered ${res.status} for ${path}`)
  return (await res.json()) as T
}

export interface PodRecord {
  id: string; name?: string; desiredStatus?: string; lastStatusChange?: string; image?: string; imageName?: string
  cost?: number; costPerHr?: number; cloud?: string; dataCenterId?: string; createdAt?: string; actions?: string[]
  gpu?: { id?: string; count?: number; memory?: number } | null; disk?: number; volume?: number; uptimeSeconds?: number
  ports?: unknown; publicIp?: string; portMappings?: Record<string, number>; env?: Record<string, string>
}
export const podDetails = (id: string, client?: RunPodClient) => rest<PodRecord>(`/pods/${encodeURIComponent(id)}`, client)

export interface LogEvent { source: 'container' | 'system' | string; line: string; ts: string }

/** Stream a pod's logs (Server-Sent Events): `tail` lines of backfill, then live, until the signal aborts. */
export async function streamLogs(id: string, opts: { tail?: number; since?: string; source?: string } = {}, onEvent: (e: LogEvent) => void, signal?: AbortSignal, client: RunPodClient = {}): Promise<void> {
  const apiKey = client.apiKey || process.env.RUNPOD_API_KEY
  if (!apiKey) throw new CoreError(401, 'RUNPOD_API_KEY not set')
  const base = client.baseUrl || process.env.RUNPOD_API_BASE_URL || 'https://api.runpod.io'
  const q = new URLSearchParams()
  if (opts.tail != null) q.set('tail', String(opts.tail))
  if (opts.since) q.set('since', opts.since)
  if (opts.source) q.set('source', opts.source)
  const res = await (client.fetchFn || fetch)(`${base}/v2/pods/${encodeURIComponent(id)}/logs?${q}`, { headers: { Authorization: `Bearer ${apiKey}`, Accept: 'text/event-stream' }, signal })
  if (res.status === 429) return limited(res, 'RunPod answered 429 for the log stream', 'rest')
  if (!res.ok || !res.body) throw new CoreError(res.status === 404 ? 404 : 502, `RunPod answered ${res.status} for the log stream`)
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let i
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2)
        const data = chunk.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n')
        if (!data) continue
        try { onEvent(JSON.parse(data) as LogEvent) } catch { onEvent({ source: 'system', line: data, ts: '' }) }
      }
    }
  } catch (e) {
    if (!(signal?.aborted)) throw e
  }
}

/** The account's money as RunPod reports it: the credit balance, what the running pods spend per hour right now, and the account's spend limit. */
export interface Account { balance: number; spend_per_hr: number; spend_limit: number | null }
async function accountRaw(client?: RunPodClient): Promise<Account> {
  const d = await graphql<{ myself: { clientBalance: number | null; currentSpendPerHr: number | null; spendLimit: number | null } | null }>('query { myself { clientBalance currentSpendPerHr spendLimit } }', client)
  const m = d?.myself
  if (!m || typeof m.clientBalance !== 'number') throw new Error('RunPod did not report the account balance')
  return { balance: m.clientBalance, spend_per_hr: m.currentSpendPerHr ?? 0, spend_limit: m.spendLimit ?? null }
}

export const listPods = (client?: RunPodClient) => (useCache(client) ? rl.cached(ckey(client, 'pods'), 8000, () => listPodsRaw(client)) : listPodsRaw(client))

export const getPod = (podId: string, client?: RunPodClient) => (useCache(client) ? rl.cached(ckey(client, 'pod:' + podId), 3000, () => getPodRaw(podId, client)) : getPodRaw(podId, client))

export const gpuStock = (ids: string[], client?: RunPodClient) => (useCache(client) ? rl.cached(ckey(client, 'stock:' + ids.join(',')), 60000, () => gpuStockRaw(ids, client)) : gpuStockRaw(ids, client))

export const datacenterStock = (dataCenterId: string, client?: RunPodClient) => (useCache(client) ? rl.cached(ckey(client, 'dcstock:' + dataCenterId), 60000, () => datacenterStockRaw(dataCenterId, client)) : datacenterStockRaw(dataCenterId, client))

export const datacenterAvailability = (client?: RunPodClient) => (useCache(client) ? rl.cached(ckey(client, 'avail'), 120000, () => datacenterAvailabilityRaw(client)) : datacenterAvailabilityRaw(client))

export const freeCardsIn = (dataCenterId: string, client?: RunPodClient) => (useCache(client) ? rl.cached(ckey(client, 'free:' + dataCenterId), 60000, () => freeCardsInRaw(dataCenterId, client)) : freeCardsInRaw(dataCenterId, client))

export const datacenterPrices = (want: string[] | null, client?: RunPodClient, only?: string[]) => (useCache(client) ? rl.cached(ckey(client, 'prices:' + (want ? want.join(',') : '*') + ':' + (only ? only.join(',') : '*')), 120000, () => datacenterPricesRaw(want, client, only)) : datacenterPricesRaw(want, client, only))

export const listNetworkVolumes = (client: RunPodClient = {}) => (useCache(client) ? rl.cached(ckey(client, 'volumes'), 15000, () => listNetworkVolumesRaw(client)) : listNetworkVolumesRaw(client))

export const networkVolume = (id: string, client: RunPodClient = {}) => (useCache(client) ? rl.cached(ckey(client, 'volume:' + id), 15000, () => networkVolumeRaw(id, client)) : networkVolumeRaw(id, client))

export const account = (client?: RunPodClient) => (useCache(client) ? rl.cached(ckey(client, 'account'), 30000, () => accountRaw(client)) : accountRaw(client))
