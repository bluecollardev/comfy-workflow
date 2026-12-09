/**
 * Pods as the dashboard sees them: create with the mount configuration applied, list, stop,
 * resume, delete. The same request shape and the same rules as the Python API: the image must
 * be pullable, the GPU comes from the small-card table, the per-pod volume is 0 beside the
 * network volume, required folders must be mapped, a pod with an idle stop is registered.
 */
import { CoreError, bad } from './errors.js'
import * as gpus from './gpus.js'
import * as idle from './idle.js'
import * as outputruns from './outputruns.js'
import * as autosyncstore from './autosyncstore.js'
import * as modelsonly from './modelsonly.js'
import * as mounts from './mounts.js'
import * as podconfigs from './podconfigs.js'
import * as podvolume from './podvolume.js'
import * as modelsmount from './modelsmount.js'
import * as podmodels from './podmodels.js'
import * as podnames from './podnames.js'
import * as podwatch from './podwatch.js'
import * as podrounds from './podrounds.js'
import * as history from './history.js'
import * as rp from './runpod.js'
import * as rl from './ratelimit.js'
import * as podram from './podram.js'
import * as dry from './dry.js'

export const PREBUILT_IMAGE = 'ashleykza/comfyui:latest'   // the stock image: no packs, ignores COMFY_LINKS

/** The ports a pod exposes and which one is ComfyUI's web UI. Our image serves ComfyUI on 8188; the stock
 *  image puts it behind nginx on 3001 (and Jupyter on 8888). The web port is read back from the pod's own
 *  port list, so the link is right whatever the image. */
export const OUR_PORTS = '8188/http,22/tcp'
export const PREBUILT_PORTS = '3001/http,8888/http,22/tcp'
/** One ComfyUI per GPU on our image (docker/entrypoint.sh): 8188, 8189, ... so a pod with several GPUs runs several windows at once (autochunk.lanesFor). One GPU: the list is what it always was. */
export const MAX_INSTANCES = 4
export const portsFor = (imageName: string, gpuCount = 1) => {
  if (imageName === PREBUILT_IMAGE) return PREBUILT_PORTS
  const n = Math.max(1, Math.min(MAX_INSTANCES, Math.floor(gpuCount) || 1))
  return n === 1 ? OUR_PORTS : `${Array.from({ length: n }, (_, k) => `${8188 + k}/http`).join(',')},22/tcp`
}
export const webPortOf = (ports: string | null | undefined, fallback = 8188): number => {
  const m = /(\d+)\/http/.exec(ports || '')
  return m ? Number(m[1]) : fallback
}

export interface CreatePodRequest {
  /** The round to put the new pod in (ADR-039); none = no round. A map on our side. */
  round?: string
  /** false (docs/ADR-094): the configuration's Auto sync does not pull this pod's volume to this PC; its Push stays as configured */
  local_sync?: boolean
  /** A full RunPod GPU type id (`NVIDIA ...`) outside the app's table, used by pull pods when none of the table's cards is free (ADR-022). */
  gpu_type_id?: string
  /** false: do not adapt the image and host to the card's CUDA (ADR-030). A pull pod never touches the GPU, so it boots the normal image wherever it lands. */
  cuda_match?: boolean
  name: string; gpu?: string; gpu_count?: number; instance_type?: 'on-demand' | 'spot'; volume_gb?: number; disk_gb?: number
  image?: string; env_vars?: Record<string, string>; build_args?: Record<string, string>; pip_requirements?: string
  custom_nodes?: { name: string; url: string; branch: string; path: string }[]; start_ssh?: boolean; start_jupyter?: boolean
  apply_mounts?: boolean | null; idle_stop_minutes?: number | null
  data_center_id?: string | null   // where to create the pod when no network volume pins it; the volume's datacenter wins otherwise
  config?: Partial<mounts.MountsConfig> | null   // this pod's own configuration (the Default Configuration's shape); null = the default
  folders?: mounts.FolderOverride | null   // docs/ADR-095: other folder paths and sync ticks for this pod, over `config` or the default; the Default Configuration is not changed
}
export interface PodStatus {
  id: string; name: string; status: 'running' | 'stopped' | 'starting'; gpu: string; vram: number   // vram: per card
  gpu_count?: number        // RunPod's own count for the pod (gpuCount)
  vram_total?: number       // vram x gpu_count
  ram_gb?: number; ram_used_gb?: number; ram_pct?: number   // the container's memory limit and use; present only when known (podram.ts)
  ram_source?: 'cgroup'     // where ram_gb comes from: the container's cgroup over SSH
  uptime_seconds: number | null; web_ui_url: string | null; ssh_command: string; idle_stop_minutes: number
  console_url?: string; status_text?: string; comfy_ready?: boolean | null   // null = not probed
  custom_config?: boolean   // created with its own configuration, kept for Recreate
  image?: string            // the image the pod boots (the card's Dockerfile link)
  round_label?: string      // the name this app shows for that round (a round is renamable), else the round itself
  round?: string            // the delivery round this pod is in (podrounds, ADR-039); none = unassigned
  shot?: string             // the shot it works on within the round: free text or one of the round's shots
  runpod_name?: string      // RunPod's own name, when we show a different one of ours (podnames)
  volume_id?: string        // the network volume it mounts: its outputs live there, so every pod on the volume lists the same saved runs (outputruns)
  datacenter?: string       // where it runs (the machine's datacenter); the pod list groups by it
  models_volume_id?: string // docs/ADR-097: the second network volume this pod was made with (the models volume, mounted at models_volume_path); written down at creation
  models_volume_path?: string
  simulated_request?: Record<string, unknown>   // no-spend mode only: the REST v2 body a real two-volume create would have sent
  port_mismatch?: boolean   // the pod does not expose the port its image serves ComfyUI on; only Recreate fixes it
}

/** The image a pod boots. `configured` is ours from the mount configuration; it must be a reference a pod can
 *  pull, i.e. carry a registry or namespace: a bare local name means it has not been pushed yet. */
import * as imagelatest from './imagelatest.js'
export function resolveImage(choice: string | undefined, cfg: mounts.MountsConfig): string {
  const image = ({ configured: cfg.image, prebuilt: PREBUILT_IMAGE } as Record<string, string>)[choice || 'configured'] ?? (choice || '')
  let ref = image.trim()
  if (ref === 'latest') {   // ADR-077: the newest build of our image; create() resolved it just before (the preview reads what it resolved last)
    const known = imagelatest.lastKnown()
    if (!known) throw bad('Image "Latest" has not been looked up yet: open Default Configuration and press Refresh, or create the pod again.')
    ref = known.ref
  }
  if (!ref) throw bad('No image: set one in Configuration or pick one in the form')
  if (!ref.includes('/')) throw bad(`${ref} is a local image name; a pod cannot pull it. Push it to the registry Binc names (apps/comfy-app/build.sh, then docker push) and set that reference in Configuration.`)
  return ref
}

/** What the API sends RunPod for a request, with the mount configuration applied. Pure, so it is testable. */
export function plan(req: CreatePodRequest, cfg: mounts.MountsConfig, credentialsEnv: Record<string, string> = {}, extraComfyArgs = '', opts: { service?: boolean } = {}): { input: rp.CreatePodInput; idleMinutes: number; ranked: string[] } {
  const env: Record<string, string> = { ...(req.env_vars || {}) }
  for (const [k, v] of Object.entries(req.build_args || {})) if (!(k in env)) env[k] = v   // ARG overrides reach the pod as env; explicit env wins
  if (req.pip_requirements) env.CUSTOM_PIP_REQUIREMENTS = req.pip_requirements
  if (req.custom_nodes?.length) env.CUSTOM_NODES = JSON.stringify(req.custom_nodes)
  for (const [k, v] of Object.entries(credentialsEnv)) env[k] = v
  if (req.start_jupyter) env.START_JUPYTER = '1'

  const apply = req.apply_mounts == null ? cfg.apply_by_default : req.apply_mounts
  let volumeGb = req.volume_gb ?? 0
  const volume: Partial<rp.CreatePodInput> = {}
  if (apply) {
    const missing = mounts.missingRequired(cfg)
    if (missing.length) throw bad(`Not mapped on this PC: ${missing.join(', ')}. Map them in Configuration (gear icon); in dev mode (COMFY_MODE=dev) plates are optional.`)
    const ov = mounts.podOverrides(cfg)
    for (const [k, v] of Object.entries(ov.env)) if (!(k in env)) env[k] = v
    // ADR-076: the argument that loads custom_nodes/ from the volume, added once and only when nodespaths confirmed the yaml and the folder there
    if (extraComfyArgs && !(env.COMFY_ARGS ?? '').includes(extraComfyArgs)) env.COMFY_ARGS = `${env.COMFY_ARGS ?? ''} ${extraComfyArgs}`.trim()
    if (ov.network_volume_id) {
      volume.networkVolumeId = ov.network_volume_id; volume.volumeMountPath = ov.volume_mount_path
      if (ov.data_center_id) volume.dataCenterId = ov.data_center_id
      volume.cloudType = 'SECURE'   // network volumes live in the secure cloud only
      volumeGb = 0   // the network volume carries the data; a per-pod volume beside it is billed for nothing
      // docs/ADR-097: the models volume is the pod's SECOND network volume. Not for the app's own short-lived service pods (fetch, browse, clone source): they work on one volume.
      if (ov.models_volume_id && !opts.service) volume.modelsVolume = { id: ov.models_volume_id, path: ov.models_volume_path || mounts.MODELS_VOLUME_PATH }
      else if (opts.service && env.MODELS_VOLUME_PATH === mounts.MODELS_VOLUME_PATH) delete env.MODELS_VOLUME_PATH
    }
  }
  // The image's credential is the image's, not the mounts': a pod made without the mount configuration (another region, no volume) still pulls a private image (ADR-026: it did not, and RunPod exited it with "unauthorized").
  if (cfg.registry_auth_id) volume.containerRegistryAuthId = cfg.registry_auth_id
  if (!volume.networkVolumeId && req.data_center_id) volume.dataCenterId = req.data_center_id
  // The default card: with none named and a ranked list of two or more (default_cards) the pod tries those cards in that order; otherwise default_gpu (an explicit card always wins)
  const rankedKeys = !req.gpu && req.gpu_type_id === undefined && (cfg.default_cards?.length ?? 0) > 1 ? cfg.default_cards : []
  const gpuKey = rankedKeys.length ? gpus.AUTO : (req.gpu || cfg.default_gpu || gpus.DEFAULT_GPU)
  let gpuTypeId: string
  if (req.gpu_type_id !== undefined) {
    if (!/^NVIDIA [A-Za-z0-9 ._()-]{2,80}$/.test(req.gpu_type_id)) throw bad(`Not a RunPod GPU type id: ${req.gpu_type_id}`)
    gpuTypeId = req.gpu_type_id
  } else if (gpuKey === gpus.AUTO) gpuTypeId = gpus.AUTO   // resolved against stock at creation
  else { try { gpuTypeId = gpus.runpodId(gpuKey) } catch (e) { throw bad((e as Error).message) } }
  // Our image on the CUDA the card needs (ADR-030): a Blackwell card boots the `-cu13` tag, on a host whose driver offers CUDA 13.
  const imageName = req.cuda_match === false ? resolveImage(req.image, cfg) : gpus.imageFor(resolveImage(req.image, cfg), gpuTypeId === gpus.AUTO ? (rankedKeys[0] || gpuKey) : gpuTypeId)
  const idleMinutes = req.idle_stop_minutes == null ? cfg.idle_stop_minutes : req.idle_stop_minutes
  return {
    input: {
      name: req.name, imageName, gpuTypeId,
      cloudType: ({ 'on-demand': 'SECURE', spot: 'COMMUNITY' } as const)[req.instance_type || 'spot'] || 'ALL',
      gpuCount: req.gpu_count ?? 1, volumeInGb: volumeGb, containerDiskInGb: req.disk_gb ?? 20,
      startSsh: req.start_ssh !== false, ports: portsFor(imageName, req.gpu_count ?? 1), env, ...volume,
      ...(imageName.endsWith('-cu13') ? { allowedCudaVersions: gpus.CUDA13_HOSTS } : {}),
    },
    idleMinutes,
    ranked: rankedKeys.map((k) => gpus.runpodId(k)),
  }
}

/** Create a pod from the dashboard's request. */
/** The configuration a request runs under: its own, validated, or the Default Configuration. No-spend mode is
 *  app-wide, so it always comes from the default. */
export function effectiveConfig(req: CreatePodRequest): { cfg: mounts.MountsConfig; own: boolean } {
  const base = mounts.load()
  const folders = mounts.normalizeFolderOverride(req.folders)
  const cfg = req.config ? mounts.validate(mounts.normalize({ ...req.config, dry_run: base.dry_run })) : base
  // a pod with folders of its own keeps them as its own configuration, so its env, links and syncs go on following them
  return { cfg: folders ? mounts.withFolders(cfg, folders) : cfg, own: !!req.config || !!folders }
}

/** One pod event into the history, with the pod's card, datacenter and hourly price as RunPod reports them now (best effort, never throws, never waited on by the caller). */
async function recordPod(action: history.PodAction, podId: string, client?: rp.RunPodClient, known: { name?: string; gpu?: string; detail?: string } = {}): Promise<void> {
  try {
    let name = known.name, gpu = known.gpu, datacenter: string | undefined, cost: number | null = null
    if (!isDry()) { const raw = await rp.getPod(podId, client); if (raw) { name = name || raw.name; gpu = gpu || raw.machine?.gpuDisplayName; datacenter = raw.machine?.dataCenterId; cost = raw.costPerHr ?? null } }
    history.record({ kind: 'pod', action, pod_id: podId, name: podnames.get(podId) || name || podId, gpu, datacenter, cost_per_hr: cost, ...(known.detail ? { detail: known.detail } : {}) })
  } catch { /* never in the way */ }
}

const ROUND_BAD = 'A round name is at most 120 characters; a round on a volume may sit in up to two folders (folder/round), with no backslash, empty part or ..'
/** The one rule for a round name: a folder under rounds/, or `<folder>/<round>` for a volume round an adapter holds in a folder (ADR-073, volumeround.roundId). The pod forms, a pod's round and the import plan all use it. */
export function roundNameProblem(r: unknown): string | null {
  const v = String(r ?? '').trim()
  if (!v) return null
  const parts = v.split('/')
  return v.length > 120 || v.includes('\\') || parts.length > 3 || parts.some((x) => !x || x === '.' || x === '..') ? ROUND_BAD : null
}

/** `internal.service` is for the app's own short-lived service pods (podpull: browse, fetch, clone source), which attach a volume to read or fetch onto it and write no outputs: the only way a pod may name a Models Only volume (docs/ADR-097). No request field can set it; the window, MCP and HTTP callers never pass it. */
export async function create(req: CreatePodRequest, client?: rp.RunPodClient, credentialsEnv: Record<string, string> = {}, note?: string, internal: { service?: boolean } = {}): Promise<PodStatus> {
  if (!req.name?.trim()) throw bad('A pod needs a name')
  { const bad1 = roundNameProblem(req.round); if (bad1) throw bad(bad1) }   // before anything is spent
  const { cfg, own } = effectiveConfig(req)
  if (!internal.service && (req.apply_mounts == null ? cfg.apply_by_default : req.apply_mounts)) modelsonly.assertNotTarget(cfg.network_volume_id, 'creating a pod on it (its outputs would be written there)')   // docs/ADR-097: before anything is spent
  // ADR-076: on only when the Custom Nodes folder is mapped on this PC (the user's opt-in); a pod without it costs no S3 call. Bounded: a slow volume never holds a create.
  const nodesOn = (req.apply_mounts == null ? cfg.apply_by_default : req.apply_mounts) && !!cfg.network_volume_id && mounts.folderRows(cfg).some((r) => r.key === mounts.NODES_FOLDER.name && r.custom && !!r.local)
  const nodes = nodesOn ? await Promise.race([(await import('./nodespaths.js')).prepare(cfg.network_volume_id), new Promise<{ args: string; note: string }>((r) => setTimeout(() => r({ args: '', note: 'timed out' }), 15_000).unref())]) : { args: '', note: '' }
  if (((req.image === undefined || req.image === 'configured') ? cfg.image : req.image) === 'latest') await imagelatest.latest()   // ADR-077: a clear error, and no pod, when it cannot be found
  const { input, idleMinutes, ranked } = plan(req, cfg, credentialsEnv, nodes.args, internal)
  // docs/ADR-097: a pod with a models volume mounts two network volumes, both in one datacenter. Checked before anything is spent (a simulated pod is checked the same way).
  const two = input.modelsVolume ? await modelsmount.check(cfg, volumeLookup(client)) : null
  if (two) { if (two.datacenter) input.dataCenterId = two.datacenter }
  const twoNote = two ? [note, `models volume ${two.models.id} mounted at ${two.path}`, ...two.warnings].filter(Boolean).join('; ') : note
  if (!mounts.dryRun(cfg)) { const gone = await imagelatest.missingTag(input.imageName); if (gone) throw bad(gone) }   // before anything is spent: a tag that was never pushed (a -cu13 twin) exits the pod at once
  const autoSync = req.local_sync === false ? (cfg.auto_sync?.push ? { ...cfg.auto_sync, pull: false } : undefined) : cfg.auto_sync
  if (mounts.dryRun(cfg)) {
    const p = dry.create({ name: req.name, gpu: req.gpu, gpu_count: input.gpuCount, image: input.imageName, idle_stop_minutes: idleMinutes > 0 ? idleMinutes : 0, ...(two ? { volumes: { working: two.working.id, models: two.models.id, request: rp.createBodyV2({ ...input, gpuTypeId: input.gpuTypeId === gpus.AUTO ? gpus.runpodId(gpus.DEFAULT_GPU) : input.gpuTypeId }) } } : {}) })
    if (own) podconfigs.set(p.id, cfg, internal)
    autosyncstore.applyFromConfig(p.id, autoSync)   // Auto sync from the configuration (ADR-046), best effort
    const rd = putInRound(p.id, req.round)
    history.record({ kind: 'pod', action: 'created', pod_id: p.id, name: req.name, gpu: p.gpu, cost_per_hr: 0, ...(rd || twoNote ? { detail: [twoNote, rd ? `in round ${rd}` : ''].filter(Boolean).join('; ') } : {}) })
    return { ...p, custom_config: own, ...roundOf(p.id) }
  }
  const { pod, gpuId } = await deployWithFallback(input, client, ranked)
  if (idleMinutes > 0) idle.register(pod.id, idleMinutes)
  if (own) podconfigs.set(pod.id, cfg, internal)
  autosyncstore.applyFromConfig(pod.id, autoSync)   // Auto sync from the configuration (ADR-046), best effort
  putInRound(pod.id, req.round)
  const key = gpuKey(gpuId)
  if (two) podvolume.rememberPair(pod.id, two.working.id, two.models.id)
  void recordPod('created', pod.id, client, { name: req.name, gpu: `${key} x${input.gpuCount}`, ...(twoNote ? { detail: twoNote } : {}) })
  return {
    id: pod.id, name: req.name, status: 'starting', gpu: `${key} x${input.gpuCount}`,
    vram: gpus.vram(key) * (input.gpuCount || 1), uptime_seconds: 0,
    web_ui_url: idle.proxyUrl(pod.id, webPortOf(input.ports)), ssh_command: `ssh root@${pod.id}.proxy.runpod.io`, idle_stop_minutes: idleMinutes > 0 ? idleMinutes : 0, comfy_ready: false, ...roundOf(pod.id),
    ...(two ? { models_volume_id: two.models.id, models_volume_path: two.path, volume_id: two.working.id } : {}),
  }
}
/** A new pod goes into the round it was asked for (ADR-039); returns the round, or '' for none. */
function putInRound(id: string, round?: string): string {
  const r = String(round ?? '').trim()
  { const bad1 = roundNameProblem(r); if (bad1) throw bad(bad1) }
  if (r) podrounds.set(id, r)
  return r
}

const gpuKey = (id: string) => Object.entries(gpus.GPUS).find(([, g]) => g.id === id)?.[0] || id
/** RunPod's words for "no card on that host / in that cloud": a create moves to the next card, a resume needs recreate. */
export const NO_STOCK = /no longer any instances available|not enough|no instances/i

/** The cards to try, cheapest in stock first, for `auto`; the one asked for otherwise. With a datacenter
 *  (a network volume pins the pod there) only the cards that datacenter has right now count as in stock. */
export async function candidates(gpuTypeId: string, client?: rp.RunPodClient, dataCenterId?: string): Promise<string[]> {
  if (gpuTypeId !== gpus.AUTO) return [gpuTypeId]
  const ids = mounts.autoCards().map((g) => g.id)   // the Default Configuration's list, else not the explicit-only big cards
  let stock: rp.GpuStock[] = []
  try { stock = await rp.gpuStock(ids, client) } catch { /* no stock answer: try them all in table order */ }
  let here: Set<string> | null = null
  if (dataCenterId) { try { here = new Set(await rp.datacenterStock(dataCenterId, client)) } catch { /* no answer: fall back to global stock */ } }
  const inStock = stock.filter((g) => g.stock && g.price != null && (!here || here.has(g.id))).sort((a, b) => (a.price as number) - (b.price as number)).map((g) => g.id)
  return [...inStock, ...ids.filter((id) => !inStock.includes(id))]
}

/** Deploy on the first card RunPod will give; a "no instances" answer moves to the next card, then to the other cloud. */
async function deployWithFallback(input: rp.CreatePodInput, client?: rp.RunPodClient, ranked: string[] = []): Promise<{ pod: { id: string }; gpuId: string }> {
  const cards = ranked.length ? ranked : await candidates(input.gpuTypeId, client, input.dataCenterId)   // a ranked default list is tried in the person's order (a no-stock answer moves to the next card)
  const clouds: rp.CreatePodInput['cloudType'][] = input.gpuTypeId === gpus.AUTO && !input.networkVolumeId ? [input.cloudType, input.cloudType === 'SECURE' ? 'COMMUNITY' : 'SECURE'] : [input.cloudType]
  let last: Error | null = null
  for (const cloudType of clouds) {
    for (const gpuTypeId of cards) {
      try {
        const pod = input.modelsVolume ? await rp.createPodV2({ ...input, gpuTypeId, cloudType }, client) : await rp.createPod({ ...input, gpuTypeId, cloudType }, client)   // two volumes: REST v2 (GraphQL takes one)
        return { pod, gpuId: gpuTypeId }
      } catch (e) {
        last = e as Error
        if (!NO_STOCK.test(last.message) && (last as CoreError).code !== 'v2_400') throw last   // anything but stock is a real error (v2 answers 400 for "no capacity" as for a broken rule: the next card is tried, and the last answer is shown if none places)
      }
    }
  }
  throw new CoreError(502, `No card available right now: tried ${cards.map(gpuKey).join(', ')} on ${clouds.join(' and ')}. RunPod: ${last?.message}`, 'no_card')
}

/** A RunPod pod as the dashboard shows it. */
/** The round a pod is in and the name this app shows for it (ADR-039), or nothing for an unassigned pod. */
/** A pod in a round that has no shot of its own works on all of them. */
export const ALL_SHOTS = 'All Shots'
/** A pod the queue made is named `queue-<round>-<n>`. The round map is on the machine that made the pod (RunPod is not told), so a pod that was made on another machine (Binc's) has no entry here: its round is read from its name. Shown only; nothing is written, a round chosen on this machine wins, and a pod taken out of its round here (or whose round was deleted) stays out. */
const queueRoundOf = (name?: string): string => { const m = /^queue-(.+)-\d+$/.exec(String(name ?? '').trim()); return m && !roundNameProblem(m[1]) ? m[1] : '' }
const roundOf = (id: string, name?: string): { round?: string; round_label?: string; shot?: string } => { const r = podrounds.get(id) || (podrounds.isOut(id) ? '' : queueRoundOf(name)); const sh = r ? podrounds.getShot(id) : null; return r ? { round: r, round_label: podrounds.label(r), shot: sh || ALL_SHOTS } : {} }
export function toStatus(p: rp.RawPod): PodStatus {
  const uptime = p.runtime?.uptimeInSeconds ?? p.uptimeSeconds ?? null
  const running = uptime != null && uptime > 0
  const wanted = (p.desiredStatus || '').toUpperCase() === 'RUNNING'
  const perCard = gpus.vram(p.machine?.gpuDisplayName || '') || 24, count = p.gpuCount && p.gpuCount > 0 ? p.gpuCount : 1
  return {
    id: p.id, name: podnames.get(p.id) || p.name || 'Unknown', ...(podnames.get(p.id) && p.name ? { runpod_name: p.name } : {}), status: running ? 'running' : wanted ? 'starting' : 'stopped',
    gpu: p.machine?.gpuDisplayName || String(p.gpuCount ?? '?'), vram: perCard, gpu_count: count, vram_total: perCard * count,
    uptime_seconds: uptime, web_ui_url: running ? idle.proxyUrl(p.id, webPortOf(p.ports)) : null,
    ssh_command: `ssh root@${p.id}.proxy.runpod.io`, idle_stop_minutes: idle.entry(p.id)?.minutes ?? 0, comfy_ready: null,
    custom_config: podconfigs.has(p.id), ...(p.networkVolumeId ? (podvolume.remember(p.id, podvolume.workingOf(p.id, p.networkVolumeId)), {}) : {}), ...roundOf(p.id, p.name), image: p.imageName || undefined, datacenter: p.machine?.dataCenterId || undefined, ...(p.networkVolumeId ? { volume_id: podvolume.workingOf(p.id, p.networkVolumeId) } : {}), ...(podvolume.pairOf(p.id) ? { models_volume_id: podvolume.pairOf(p.id)!.models, models_volume_path: mounts.MODELS_VOLUME_PATH } : {}),
    port_mismatch: (p.imageName || '') === PREBUILT_IMAGE && !/3001\/http/.test(p.ports || ''),
    console_url: consoleUrl(p.id), status_text: p.lastStatusChange || p.desiredStatus || '',
  }
}

const isDry = () => mounts.dryRun(mounts.load())
/** Does ComfyUI answer on the pod's web port yet? RunPod's proxy answers 502 with a waiting page until the service is up. */
export async function comfyReady(url: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const r = await fetchFn(`${url.replace(/\/$/, '')}/system_stats`, { method: 'GET', signal: AbortSignal.timeout(4000) })
    return r.status === 200
  } catch { return false }
}

export const list = async (client?: rp.RunPodClient): Promise<PodStatus[]> => {
  if (isDry()) return dry.list().map((p) => ({ ...p, name: podnames.get(p.id) || p.name, custom_config: podconfigs.has(p.id), ...roundOf(p.id) }))
  const raws = await rp.listPods(client)
  const pods = raws.map(toStatus)
  try { history.observe(raws.map((r, i) => ({ id: r.id, name: pods[i].name, status: pods[i].status, gpu: r.machine?.gpuDisplayName, datacenter: r.machine?.dataCenterId, cost_per_hr: r.costPerHr ?? null }))) } catch { /* the list never waits on the history */ }
  await Promise.all(pods.map(async (p) => { if (p.status === 'running' && p.web_ui_url) p.comfy_ready = await comfyReady(p.web_ui_url, client?.fetchFn || fetch) }))
  for (const p of pods) {   // the container's memory: cached, read in the background, never waited for (podram.ts)
    if (p.status !== 'running') { podram.forget(p.id); continue }
    const r = podram.peek(p.id)
    if (r) Object.assign(p, r)
  }
  return pods
}

export async function get(podId: string, client?: rp.RunPodClient): Promise<PodStatus> {
  if (isDry()) { const p = dry.list().find((x) => x.id === podId); if (!p) throw new CoreError(404, `Pod ${podId} not found`); return { ...p, name: podnames.get(p.id) || p.name, ...roundOf(p.id) } }
  const p = await rp.getPod(podId, client)
  if (!p) throw new CoreError(404, `Pod ${podId} not found`)
  const s = toStatus(p)
  if (s.status === 'running') { const r = podram.peek(s.id); if (r) Object.assign(s, r) } else podram.forget(s.id)
  return s
}

export function stats(pods: PodStatus[]) {
  return {
    total_pods: pods.length, running_pods: pods.filter((p) => p.status === 'running').length,
    stopped_pods: pods.filter((p) => p.status === 'stopped').length, total_vram: pods.reduce((s, p) => s + (p.vram_total ?? p.vram ?? 0), 0),
  }
}

/** RunPod's network volume price: USD 0.07 per GB a month for the first TB, 0.05 beyond (docs.runpod.io/storage/s3-api, 2026-10-21). */
export const volumeCostPerMonth = (sizeGb: number) => Math.round((Math.min(sizeGb, 1000) * 0.07 + Math.max(sizeGb - 1000, 0) * 0.05) * 100) / 100

export interface VolumeInfo { id: string; name: string; size_gb: number; datacenter: string; cost_per_month: number; s3: boolean; /** marked Models Only (docs/ADR-097) */ models_only?: boolean; /** the last record seen while RunPod limits requests */ stale?: true }
/** The configured network volume (or the one asked for) with what it costs a month; null when RunPod has no such volume. */
export async function volumeInfo(id?: string, client?: rp.RunPodClient): Promise<VolumeInfo | null> {
  const v = await volumeInfoOf(id, client)
  return v && modelsonly.is(v.id) ? { ...v, models_only: true } : v
}
async function volumeInfoOf(id?: string, client?: rp.RunPodClient): Promise<VolumeInfo | null> {
  const vid = (id ?? (mounts.load().network_volume_id || '')).trim()
  if (!vid) return null
  if (isDry()) return { id: vid, name: 'simulated', size_gb: 100, datacenter: 'CA-MTL-1', cost_per_month: volumeCostPerMonth(100), s3: false }
  let v: rp.NetworkVolume | null
  try { v = await rp.networkVolume(vid, client) } catch (e) {
    if (!(e instanceof rl.RateLimited)) throw e
    const last = rl.lastVolume(vid)   // RunPod is limiting requests: the last record seen, else only the id
    const cfg = mounts.load()
    return last ? { id: last.id, name: last.name, size_gb: last.size, datacenter: last.dataCenterId, cost_per_month: volumeCostPerMonth(last.size), s3: S3_DATACENTERS.has(last.dataCenterId), stale: true }
      : { id: vid, name: vid, size_gb: 0, datacenter: cfg.data_center_id || '', cost_per_month: 0, s3: S3_DATACENTERS.has(cfg.data_center_id || ''), stale: true }
  }
  return v && { id: v.id, name: v.name, size_gb: v.size, datacenter: v.dataCenterId, cost_per_month: volumeCostPerMonth(v.size), s3: S3_DATACENTERS.has(v.dataCenterId) }
}

/** The volume lookup `modelsmount.check` uses: RunPod's own record, or in no-spend mode the simulated volumes (dry-volumes.json), so a simulated pod is checked against the same rules, datacenter included. */
export const volumeLookup = (client?: rp.RunPodClient): modelsmount.Lookup => async (id) => {
  if (!isDry()) return volumeInfo(id, client)
  const v = (await (await import('./volumes.js')).list(client)).find((x) => x.id === id)
  return v ? { id: v.id, name: v.name, datacenter: v.datacenter, models_only: v.models_only } : null
}

/** The credits left on the account (RunPod's own figure) and how long they last at what the pods spend right now: `hours_left` is null while nothing is spending. Null in no-spend mode (nothing is billed). */
export interface Credits { balance: number; spend_per_hr: number; spend_limit: number | null; hours_left: number | null; level: 'ok' | 'low' | 'critical' }
export async function credits(client?: rp.RunPodClient): Promise<Credits | null> {
  if (isDry()) return null
  const a = await rp.account(client)
  const hoursLeft = a.spend_per_hr > 0 ? Math.round((a.balance / a.spend_per_hr) * 10) / 10 : null
  // critical: under $5 or under 6 hours at the current spend; low: under $15 or under 24 hours.
  const level = a.balance < 5 || (hoursLeft !== null && hoursLeft < 6) ? 'critical' : a.balance < 15 || (hoursLeft !== null && hoursLeft < 24) ? 'low' : 'ok'
  return { balance: Math.round(a.balance * 100) / 100, spend_per_hr: a.spend_per_hr, spend_limit: a.spend_limit, hours_left: hoursLeft, level }
}

export async function dashboard(client?: rp.RunPodClient) {
  const pods = await list(client)
  return { stats: stats(pods), pods, dry_run: isDry() }
}

/** Name a pod on our side only (RunPod is not told). An empty name goes back to RunPod's. */
export async function rename(podId: string, name: string, client?: rp.RunPodClient): Promise<{ pod_id: string; name: string; runpod_name: string | null }> {
  const n = String(name ?? '').trim()
  if (n.length > 80) throw bad('A pod name is at most 80 characters')
  await get(podId, client)   // a clear 404 for a pod that is not there
  podnames.set(podId, n)
  history.record({ kind: 'pod', action: 'renamed', pod_id: podId, name: n || '(RunPod name)', detail: n ? `shown as ${n}` : 'back to RunPod\'s name' })
  const p = await get(podId, client)
  return { pod_id: podId, name: p.name, runpod_name: p.runpod_name ?? null }
}
/** Put a pod in a round (ADR-039), or take it out with an empty round. A map on our side only; the pod is not touched. */
export async function setRound(podId: string, round: string, client?: rp.RunPodClient): Promise<{ pod_id: string; round: string | null }> {
  const r = String(round ?? '').trim()
  { const bad1 = roundNameProblem(r); if (bad1) throw bad(bad1) }
  await get(podId, client)   // a clear 404 for a pod that is not there
  podrounds.set(podId, r)
  history.record({ kind: 'pod', action: 'moved', pod_id: podId, name: podnames.get(podId) || podId, detail: r ? `put in round ${r}` : 'taken out of its round' })
  return { pod_id: podId, round: r || null }
}
/** Say which shot a pod works on: free text, or one of its round's shots. Only for a pod in a round; empty clears it. Our side only, like the round. */
export async function setShot(podId: string, shot: string, client?: rp.RunPodClient): Promise<{ pod_id: string; round: string; shot: string | null }> {
  const s = String(shot ?? '').trim()
  if (s.length > 120 || /[\\/]/.test(s)) throw bad('A shot name is at most 120 characters and has no slash')
  await get(podId, client)
  const round = podrounds.get(podId)
  if (!round) throw bad('Put the pod in a round first: the shot belongs to a round')
  podrounds.setShot(podId, s)
  history.record({ kind: 'pod', action: 'moved', pod_id: podId, name: podnames.get(podId) || podId, detail: s ? `working on shot ${s}` : 'shot cleared' })
  return { pod_id: podId, round, shot: s || ALL_SHOTS }
}
/** Name a round on our side (the delivery round's own name, the key, is kept); an empty name goes back to it. */
export async function renameRound(round: string, name: string): Promise<{ round: string; label: string }> {
  const r = String(round ?? '').trim(); const n = String(name ?? '').trim()
  if (!r) throw bad('Which round?')
  if (n.length > 80) throw bad('A round name is at most 80 characters')
  podrounds.setLabel(r, n)
  history.record({ kind: 'pod', action: 'moved', pod_id: '-', name: r, detail: n ? `round shown as ${n}` : 'round shown by its own name' })
  return { round: r, label: podrounds.label(r) }
}
/** Delete a round on our side: its pods leave it (they keep running, nothing on RunPod is touched) and its name goes back to the key. */
export async function deleteRound(round: string, client?: rp.RunPodClient): Promise<{ round: string; pods_released: number }> {
  const r = String(round ?? '').trim()
  if (!r) throw bad('Which round?')
  // The map holds only pods put in the round here; a queue pod's round can come from its name alone, so the pods RunPod lists are asked too.
  const named = isDry() ? [] : (await rp.listPods(client)).map(toStatus).filter((p) => p.round === r).map((p) => p.id)
  const ids = [...new Set([...(podrounds.byRound().find((x) => x.round === r)?.pod_ids ?? []), ...named])]
  for (const id of ids) podrounds.set(id, '')
  podrounds.setLabel(r, '')
  history.record({ kind: 'pod', action: 'moved', pod_id: '-', name: r, detail: `round deleted; ${ids.length} pod(s) left it` })
  return { round: r, pods_released: ids.length }
}
/** The rounds that have pods: key, shown name and pod ids. */
export const rounds = (): { round: string; label: string; pod_ids: string[] }[] => podrounds.byRound().map((r) => ({ ...r, label: podrounds.label(r.round) }))
export async function stop(podId: string, client?: rp.RunPodClient) { if (isDry()) { const r = dry.stop(podId); void recordPod('stopped', podId); return r } if (process.env.POD_LOGS_OFF !== '1') { try { await Promise.race([import('./podlogs.js').then((m) => m.save(podId, { reason: 'just before the pod was stopped' })), new Promise((r) => setTimeout(r, 45_000))]) } catch { /* kept when they can be read; a pod is never kept running over them */ } } await outputruns.beforeStop(podId, client); await rp.stopPod(podId, client); void recordPod('stopped', podId, client); return { message: `Pod ${podId} stopped`, pod_id: podId } }
/** "The host has no free GPU": RunPod's own words, from a resume. Not a missing pod, a rejected key or the request limit. */
export const isHostFull = (e: unknown): boolean => { const x = e as { message?: string; status?: number }; return ![404, 401, 403, 429].includes(x?.status ?? 0) && (NO_STOCK.test(x?.message || '') || /host|unavailable|resources/i.test(x?.message || '')) }
/** docs/ADR-097: before a stopped pod starts again, mount the models volume on it when its configuration (its own, else the Default's) has one and the pod does not. RunPod keeps a stopped pod's mounts, so a pod made with both volumes needs nothing here; this is for a pod made before the setting. REST v2's "Update a Pod" mounts a volume on an existing pod (docs.runpod.io/api-reference-v2/pods/update-a-pod); it is not verified against a real pod, so it is best effort: a refusal never holds the resume, it is said in the History and in the answer. Returns the sentence, or '' when there was nothing to do. */
export async function ensureModelsVolume(podId: string, client?: rp.RunPodClient): Promise<string> {
  const cfg = podconfigs.get(podId) ?? mounts.load()
  const mid = (cfg.models_volume_id || '').trim(), wid = (cfg.network_volume_id || '').trim()
  if (!mid || !wid) return ''
  try {
    const have = await rp.podNetworkMounts(podId, client)
    if (have === null || !have.some((m) => m.volumeId === wid)) return ''   // no mounts block, or the pod does not use the working volume: not ours to change
    if (have.some((m) => m.volumeId === mid)) return ''
    const two = await modelsmount.check(cfg, volumeLookup(client))
    if (!two) return ''
    await rp.mountNetworkVolume(podId, mid, two.path, client)
    podvolume.rememberPair(podId, wid, mid)
    return `models volume ${mid} mounted at ${two.path} before the start${two.warnings.length ? `; ${two.warnings.join('; ')}` : ''}`
  } catch (e) { return `models volume ${mid} was NOT mounted: ${(e as Error).message}` }
}
export async function resume(podId: string, client?: rp.RunPodClient, note?: string) {
  if (isDry()) { const r = dry.resume(podId); void recordPod('started', podId, undefined, note ? { detail: note } : {}); return r }
  const mountNote = await ensureModelsVolume(podId, client)
  const detail = [note, mountNote].filter(Boolean).join('; ')
  try { await rp.resumePod(podId, 1, client) }
  catch (e) { if (isHostFull(e)) throw new CoreError(409, (e as Error).message, 'host_full'); throw e }
  void recordPod('started', podId, client, detail ? { detail } : {})
  return { message: `Pod ${podId} resumed`, pod_id: podId, ...(mountNote ? { models_volume: mountNote } : {}) }
}
export async function remove(podId: string, client?: rp.RunPodClient) {
  if (!isDry() && process.env.POD_LOGS_OFF !== '1') { try { await Promise.race([import('./podlogs.js').then((m) => m.save(podId, { reason: 'just before the pod was deleted' })), new Promise((r) => setTimeout(r, 45_000))]) } catch { /* the logs are kept when they can be read: a pod is never kept from being deleted over them */ } }
  const nm = podnames.get(podId) || undefined
  // What this app knows about the pod is dropped only once the pod is gone: a delete RunPod refuses leaves its name, round and configuration.
  const forget = () => { podvolume.forgetPair(podId); podconfigs.forget(podId); autosyncstore.forget(podId); podmodels.forget(podId); podnames.forget(podId); podrounds.forget(podId); idle.forget(podId) }
  if (isDry()) { const name = nm || dry.list().find((x) => x.id === podId)?.name || podId; const out = dry.remove(podId); forget(); history.record({ kind: 'pod', action: 'deleted', pod_id: podId, name }); return out }
  const raw = await rp.getPod(podId, client).catch(() => null)
  try { await rp.terminatePod(podId, client) }
  catch (e) { history.record({ kind: 'change', area: 'pod', action: 'delete failed', what: nm || raw?.name || podId, detail: `pod ${podId}: ${(e as Error).message}` }); throw e }
  forget()
  history.record({ kind: 'pod', action: 'deleted', pod_id: podId, name: nm || raw?.name || podId, gpu: raw?.machine?.gpuDisplayName, datacenter: raw?.machine?.dataCenterId })
  return { message: `Pod ${podId} deleted`, pod_id: podId }
}

/** Change a pod's idle stop: registered for the watch (0 = never, dropped from it); a simulated pod's record follows,
 *  so what `get` shows is what was set in no-spend mode too. */
export async function setIdleStop(podId: string, minutes: number, client?: rp.RunPodClient): Promise<{ pod_id: string; idle_stop_minutes: number }> {
  if (!Number.isInteger(minutes) || minutes < 0) throw bad('idle_stop_minutes is 0 (never) or a whole number of minutes')
  await get(podId, client)   // a clear 404 rather than a registry entry for a pod that is not there
  idle.register(podId, minutes)
  if (isDry()) dry.setIdle(podId, minutes)
  return { pod_id: podId, idle_stop_minutes: minutes }
}

/** A pod's own configuration, or null when it uses the Default Configuration. */
export const config = (podId: string) => podconfigs.get(podId)
/** Give a pod its own configuration (applied when it is recreated), or null to put it back on the default. */
export function setConfig(podId: string, cfg: Partial<mounts.MountsConfig> | null) {
  if (!cfg) { podconfigs.forget(podId); return { pod_id: podId, custom_config: false, config: null } }
  const base = mounts.load()
  const full = mounts.validate(mounts.normalize({ ...cfg, dry_run: base.dry_run }))
  podconfigs.set(podId, full)
  return { pod_id: podId, custom_config: true, config: full }
}

/** The two callbacks the idle loop needs, over RunPod. */
/** The pods RunPod wants running, with their uptime (0 while still starting), for the idle watch. */
export const runningIds = (client?: rp.RunPodClient) => async (): Promise<idle.Running> => {
  if (isDry()) return dry.runningIds()
  const out = new Map<string, number | null>()
  for (const p of await rp.listPods(client)) {
    const uptime = p.runtime?.uptimeInSeconds ?? p.uptimeSeconds ?? 0
    if (uptime > 0 || (p.desiredStatus || '').toUpperCase() === 'RUNNING') out.set(p.id, uptime)
  }
  return out
}
export const stopper = (client?: rp.RunPodClient) => async (id: string) => { if (isDry()) { dry.stop(id); return } await outputruns.beforeStop(id, client); await rp.stopPod(id, client) }   // the idle watch's stop: record the pod's outputs first

export interface PodDetails {
  id: string; name: string; status: string; status_text: string; cost_per_hr: number | null; cost_estimated?: boolean; cloud: string; datacenter: string
  gpu: string; gpu_count: number; image: string; disk_gb: number; volume_gb: number; created_at: string; actions: string[]
  console_url: string; web_ui_url: string | null; ssh_command: string
}

/** The pod in RunPod's console: the pods page with the id as a query (Lucas, 2026-10-19). */
export const consoleUrl = (id: string) => `https://console.runpod.io/pods?id=${encodeURIComponent(id)}`

/** The pod as RunPod describes it: the status text people see in the console, the price, the place, the card. */
export async function details(podId: string, client?: rp.RunPodClient): Promise<PodDetails> {
  if (isDry()) {
    const p = dry.list().find((x) => x.id === podId)
    if (!p) throw new CoreError(404, `Pod ${podId} not found`)
    return { id: p.id, name: p.name, status: p.status === 'stopped' ? 'EXITED' : 'RUNNING', status_text: `Simulated (no-spend mode); ${p.status}`, cost_per_hr: 0, cloud: 'NONE', datacenter: 'local', gpu: p.gpu, gpu_count: 1, image: 'simulated', disk_gb: 0, volume_gb: 0, created_at: '', actions: [], console_url: consoleUrl(p.id), web_ui_url: p.web_ui_url, ssh_command: p.ssh_command }
  }
  const r = await rp.podDetails(podId, client)
  const running = (r.desiredStatus || '').toUpperCase() === 'RUNNING'
  // RunPod reports 0 for a stopped pod. The price it will have when it runs is still worth seeing (Lucas, 2026-11-04, ADR-031):
  // the listed price of its card in its datacenter times the count, marked as an estimate. None known: no figure, never $0.
  let cost = r.cost ?? r.costPerHr ?? null, estimated = false
  if (!(cost && cost > 0) && !running && r.gpu?.id && r.dataCenterId) {
    try {
      const dc = (await rp.datacenterPrices([r.gpu.id], client, [r.dataCenterId]))[0]
      const price = dc?.cards.find((c) => c.id === r.gpu!.id)?.price
      if (price != null) { cost = Math.round(price * (r.gpu.count ?? 1) * 100) / 100; estimated = true }
    } catch { /* no estimate: the row stays out */ }
  }
  return {
    id: r.id, name: r.name || '', status: r.desiredStatus || '', status_text: r.lastStatusChange || '', cost_per_hr: cost, cost_estimated: estimated,
    cloud: r.cloud || '', datacenter: r.dataCenterId || '', gpu: r.gpu?.id || '', gpu_count: r.gpu?.count ?? 1, image: r.image || r.imageName || '',
    disk_gb: r.disk ?? 0, volume_gb: r.volume ?? 0, created_at: r.createdAt || '', actions: r.actions || [],
    console_url: consoleUrl(r.id), web_ui_url: running ? idle.proxyUrl(r.id) : null, ssh_command: `ssh root@${r.id}.proxy.runpod.io`,
  }
}

/** The log stream, or a few simulated lines in no-spend mode. */
export async function logs(podId: string, opts: { tail?: number; since?: string; source?: string }, onEvent: (e: rp.LogEvent) => void, signal?: AbortSignal, client?: rp.RunPodClient): Promise<void> {
  if (isDry()) {
    const now = new Date().toISOString()
    for (const line of ['no-spend mode: this pod is simulated', 'create container (simulated)', 'start container: begin (simulated)', 'ComfyUI listening on 0.0.0.0:8188 (simulated)']) onEvent({ source: 'system', line, ts: now })
    return
  }
  return rp.streamLogs(podId, opts, onEvent, signal, client)
}

/** The create request that makes a pod like this one: its name, card choice, count, cloud, image, disk, idle stop and own configuration
 *  (the network volume, its datacenter and the environment come from that configuration). Shared by Recreate and by Retry Later's "another GPU". */
function requestFromPod(podId: string, d: PodDetails): CreatePodRequest {
  const key = gpuKey(d.gpu)
  return {
    name: d.name || 'pod', gpu: key in gpus.GPUS ? key : gpus.AUTO, gpu_count: d.gpu_count || 1,
    instance_type: d.cloud === 'COMMUNITY' ? 'spot' : 'on-demand', image: d.image || 'configured', disk_gb: d.disk_gb || 20,
    idle_stop_minutes: idle.entry(podId)?.minutes ?? null, apply_mounts: null, config: podconfigs.get(podId),
  }
}

/** The request for a NEW pod like this one but on another card, in the same datacenter (Retry Later, ADR-042 section 19). It only builds a request:
 *  nothing here, and nothing the watch does with it, deletes or stops the old pod. The name gets the card appended: the old pod keeps its name, and a
 *  create watch that lost an answer looks a pod up by name, so a shared name would adopt the old pod. */
export async function requestLike(podId: string, gpu: string, client?: rp.RunPodClient, nameSuffix?: string): Promise<CreatePodRequest> {
  if (!(gpu in gpus.GPUS) || gpu === gpus.AUTO) throw bad(`Not a card this app runs: ${gpu}`)
  const d = await details(podId, client)
  const base = requestFromPod(podId, d)
  const card = gpus.GPUS[gpu as keyof typeof gpus.GPUS].name
  return { ...base, name: `${base.name}-${nameSuffix ?? card.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')}`, gpu, data_center_id: d.datacenter && d.datacenter !== 'local' ? d.datacenter : null }
}

/** RunPod pins a stopped pod to its host; when that host has no free GPU, Resume fails. Recreate makes a
 *  fresh pod with the same name, image, card choice, disk and idle stop on whatever host is free, and
 *  terminates the old one. With no per-pod volume nothing is lost; a network volume follows the new pod. */
export async function recreate(podId: string, client?: rp.RunPodClient): Promise<PodStatus> {
  if (isDry()) {
    const old = dry.list().find((x) => x.id === podId)
    if (!old) throw new CoreError(404, `Pod ${podId} not found`)
    const own = podconfigs.get(podId)
    const alias = podnames.get(podId)
    const inRound = podrounds.get(podId), inShot = podrounds.getShot(podId), wasOut = podrounds.isOut(podId)
    dry.remove(podId); podconfigs.forget(podId); podnames.forget(podId); podrounds.forget(podId)
    history.record({ kind: 'pod', action: 'recreated', pod_id: podId, name: alias || old.name, detail: 'replaced' })
    const fresh = dry.create({ name: old.name, gpu: gpuKey(old.gpu.split(' x')[0]) || gpus.DEFAULT_GPU, gpu_count: 1, image: 'simulated', idle_stop_minutes: old.idle_stop_minutes, ...(old.models_volume_id && old.volume_id ? { volumes: { working: old.volume_id, models: old.models_volume_id, request: old.simulated_request ?? {} } } : {}) })
    if (own) podconfigs.set(fresh.id, own)
    autosyncstore.carry(podId, fresh.id); autosyncstore.forget(podId)
    if (alias) podnames.set(fresh.id, alias)
    if (inRound) { podrounds.set(fresh.id, inRound); if (inShot) podrounds.setShot(fresh.id, inShot) }
    else if (wasOut) podrounds.set(fresh.id, '')
    return { ...fresh, name: alias || fresh.name, custom_config: !!own, ...(inRound ? { round: inRound } : {}) }
  }
  const d = await details(podId, client)
  const req = requestFromPod(podId, d)
  const alias = podnames.get(podId)   // our name for the pod goes to the new one
  const inRound = podrounds.get(podId), inShot = podrounds.getShot(podId), wasOut = podrounds.isOut(podId)   // and so does its round and shot
  const fresh = await create(req, client)
  await rp.terminatePod(podId, client)
  history.record({ kind: 'pod', action: 'recreated', pod_id: podId, name: alias || d.name || podId, gpu: d.gpu, datacenter: d.datacenter, detail: `replaced by ${fresh.id}` })
  idle.forget(podId); podvolume.forgetPair(podId); podconfigs.forget(podId); podnames.forget(podId); podrounds.forget(podId)
  autosyncstore.carry(podId, fresh.id); autosyncstore.forget(podId)   // Auto sync follows the pod (docs/ADR-046)
  if (alias) { podnames.set(fresh.id, alias); fresh.name = alias }
  if (inRound) { podrounds.set(fresh.id, inRound); if (inShot) podrounds.setShot(fresh.id, inShot); fresh.round = inRound }
  else if (wasOut) { podrounds.set(fresh.id, ''); delete fresh.round }
  return fresh
}

export interface GpuMenuEntry { value: string; text: string; price: number | null; stock: string | null; in_stock: boolean }

/** The GPU menu with what RunPod has in stock right now and the on-demand price; `auto` first. Without a key or on an error the plain menu. */
/** Datacenters that serve a network volume over RunPod's S3 API (docs.runpod.io/storage/s3-api, 2026-10-21). */
export const S3_DATACENTERS = new Set(['EU-CZ-1', 'EU-RO-1', 'EUR-IS-1', 'EUR-NO-1', 'US-CA-2', 'US-GA-2', 'US-IL-1', 'US-KS-2', 'US-MD-1', 'US-MO-1', 'US-MO-2', 'US-NC-1', 'US-NC-2', 'US-NE-1', 'US-WA-1'])

export interface DatacenterEntry { value: string; text: string; s3: boolean; cards: { key: string; name: string; vram: number; price: number | null; stock: string; available: boolean; runs: boolean; cuda?: 13; why?: 'cuda13' | 'amd' }[] }
/** The datacenter menu (the pod form and the Configuration panel): every listed datacenter, S3 support, and EVERY card in stock there at the secure-cloud
 *  price per hour, ranked by how many cards a datacenter has. `runs` is false for a card outside our table (the Blackwell cards need a CUDA 12.8+ image, ADR-026).
 *  A minute of cache; `fresh` skips it (the form's refresh button). */
let dcCache: { at: number; value: { datacenters: DatacenterEntry[]; live: boolean } } | null = null
export async function datacenters(client?: rp.RunPodClient, fresh = false): Promise<{ datacenters: DatacenterEntry[]; live: boolean }> {
  if (!client && !fresh && dcCache && Date.now() - dcCache.at < 60_000) return dcCache.value
  if (isDry()) return { datacenters: [{ value: 'CA-MTL-1', text: 'CA-MTL-1 · simulated', s3: false, cards: [] }, { value: 'EU-RO-1', text: 'EU-RO-1 · S3 · simulated', s3: true, cards: [] }], live: false }
  // Every card RunPod runs in each datacenter, free or not (one query), with a price where RunPod gave one (the bigger query may fail for some datacenters: then the card is listed without a price).
  let avail: rp.DcAvailability[]
  try { avail = await rp.datacenterAvailability(client) } catch { return { datacenters: [], live: false } }
  let priced: rp.DatacenterPrices[] = []
  try { priced = await rp.datacenterPrices(null, client) } catch { /* cards are listed without prices */ }
  const entries = avail.map((dc) => {
    const price = new Map((priced.find((x) => x.id === dc.id)?.cards || []).map((c) => [c.id, c]))
    const cards = dc.cards.map((c) => {
      const k = gpuKey(c.id), known = k in gpus.GPUS, pr = price.get(c.id), amd = !/^NVIDIA /.test(c.id)
      return { key: k, name: known ? gpus.GPUS[k].name : c.name.replace(/^NVIDIA /, ''), vram: known ? gpus.vram(k) : gpus.vram(c.name) || pr?.vram || 0, price: pr?.price ?? null, stock: c.available ? (c.stock || pr?.stock || 'In stock') : 'Out of stock', available: c.available, runs: known, ...(known && gpus.GPUS[k].cuda ? { cuda: 13 as const } : {}), ...(known ? {} : { why: (amd ? 'amd' : 'cuda13') as 'amd' | 'cuda13' }) }
    }).sort((a, b) => Number(b.available) - Number(a.available) || (a.price ?? 9e9) - (b.price ?? 9e9) || b.vram - a.vram)
    const s3 = S3_DATACENTERS.has(dc.id)
    const free = cards.filter((c) => c.available)
    const show = (c: typeof cards[number]) => `${c.name}${c.vram ? ` ${c.vram} GB` : ''}${c.price != null ? ` $${c.price}/h` : ''} ${c.stock}${c.runs ? (c.cuda ? ' (CUDA 13 image)' : '') : c.why === 'amd' ? ' (AMD, not CUDA)' : ' (not in the table)'}`
    const text = [dc.id, free.length ? `${free.length} card${free.length === 1 ? '' : 's'} in stock: ${free.slice(0, 3).map(show).join(', ')}` : `no cards in stock (${cards.length} offered)`, s3 ? 'S3' : null].filter(Boolean).join(' · ')
    return { value: dc.id, text, s3, cards }
  })
  const freeCount = (d: DatacenterEntry) => d.cards.filter((c) => c.available).length
  const runnable = (d: DatacenterEntry) => d.cards.filter((c) => c.available && c.runs).length
  entries.sort((a, b) => freeCount(b) - freeCount(a) || runnable(b) - runnable(a) || b.cards.length - a.cards.length || (a.cards.find((c) => c.available)?.price ?? 9e9) - (b.cards.find((c) => c.available)?.price ?? 9e9) || a.value.localeCompare(b.value))
  const value = { datacenters: entries, live: true }
  if (!client) dcCache = { at: Date.now(), value }
  return value
}

/** With a network volume configured the prices are the secure-cloud prices in its datacenter, what such a pod pays;
 *  else RunPod's lowest price anywhere. `dataCenterId` overrides the configured one. */
export async function gpuMenu(client?: rp.RunPodClient, dataCenterId?: string): Promise<{ default: string; gpus: GpuMenuEntry[]; live: boolean; datacenter: string | null }> {
  const plain = gpus.menu().map((m) => ({ ...m, price: null, stock: null, in_stock: m.value === gpus.AUTO }))
  if (isDry()) return { default: mounts.load().default_gpu || gpus.DEFAULT_GPU, gpus: plain.map((m) => ({ ...m, in_stock: true, stock: 'simulated' })), live: false, datacenter: null }
  const cfg = mounts.load()
  const dc = dataCenterId ?? (cfg.network_volume_id ? cfg.data_center_id : '')
  let stock: rp.GpuStock[]
  try {
    if (dc) {
      const [here] = await rp.datacenterPrices(Object.values(gpus.GPUS).map((g) => g.id), client, [dc])
      stock = (here?.cards || []).map((c) => ({ id: c.id, price: c.price, stock: c.stock, secure: true, community: false }))
    } else stock = await rp.gpuStock(Object.values(gpus.GPUS).map((g) => g.id), client)
  } catch { return { default: mounts.load().default_gpu || gpus.DEFAULT_GPU, gpus: plain, live: false, datacenter: dc || null } }
  const byId = new Map(stock.map((s) => [s.id, s]))
  return {
    default: cfg.default_gpu || gpus.DEFAULT_GPU, live: true, datacenter: dc || null,
    gpus: plain.map((m) => {
      if (m.value === gpus.AUTO) return m
      const s = byId.get(gpus.GPUS[m.value].id)
      const inStock = !!(s?.stock && s.price != null)
      return { ...m, price: s?.price ?? null, stock: s?.stock ?? null, in_stock: inStock, text: inStock ? `${m.text} · $${s!.price}/h · ${s!.stock} stock` : `${m.text} · none in stock` }
    }),
  }
}

// ----- retry later (podwatch.ts, ADR-042 section 19) -----

podwatch.setDeps({
  resume: (id, note) => resume(id, undefined, note),
  create: async (req, note) => {
    const r = req as unknown as CreatePodRequest
    const creds = r.custom_nodes?.length ? await (await import('./git.js')).credentialsEnv(r.custom_nodes.map((n) => n.url || '')) : {}
    return create(r, undefined, creds, note)
  },
  findByName: async (name) => (await list()).find((p) => p.name === name)?.id ?? null,
})

/** "A100 SXM in EU-RO-1": the card and the place a create is waiting for, from its request and the Default Configuration. */
function wantLabel(req: CreatePodRequest): string {
  const cfg = mounts.load()
  const key = req.gpu && req.gpu !== gpus.AUTO ? req.gpu : req.gpu === gpus.AUTO ? '' : cfg.default_gpu || gpus.DEFAULT_GPU
  const card = key ? (gpus.GPUS[key as keyof typeof gpus.GPUS]?.name ?? key) : 'card (cheapest in stock)'
  const where = cfg.network_volume_id && req.apply_mounts !== false ? cfg.data_center_id : req.data_center_id
  return `Waiting for a free ${card}${where ? ` in ${where}` : ''}`
}

/** Keep trying to RESUME a stopped pod whose host has no free GPU, every `every_s` (default 120, at least 60) for up to `give_up_h` hours (default 12). Resuming costs what Resume costs. */
export async function resumeWhenFree(podId: string, opts: podwatch.WatchOpts = {}, client?: rp.RunPodClient): Promise<podwatch.Watch> {
  let name = podId, card = 'GPU', where = ''
  try { const d = await details(podId, client); name = d.name || podId; card = d.gpu || card; where = d.datacenter || '' } catch { /* the label is only words */ }
  return podwatch.watchResume(podId, name, `Waiting for a free ${card}${where ? ` in ${where}` : ''}: ${name} is pinned to its host`, opts)
}
/** Keep trying to CREATE a pod when no card is in stock: the same request again, every `every_s`, until one is made (once: never a second pod), up to `give_up_h` hours. */
export function createWhenFree(req: CreatePodRequest, opts: podwatch.WatchOpts = {}): podwatch.Watch {
  if (!req.name?.trim()) throw bad('A pod needs a name')
  return podwatch.watchCreate({ ...req } as unknown as Record<string, unknown>, wantLabel(req), opts)
}
/** Keep trying to CREATE a new pod like this one on `gpu` (a card key from the app's table) in the same datacenter, with the same volume, image and configuration, until a card is free.
 *  The old pod is not touched: no delete, no stop, here or in the watch (it only ever calls create). */
export async function createLikeWhenFree(podId: string, gpu: string | string[], opts: podwatch.WatchOpts = {}, client?: rp.RunPodClient): Promise<podwatch.Watch> {
  const cards = [...new Set((Array.isArray(gpu) ? gpu : [gpu]).map((g) => String(g).trim()).filter(Boolean))]
  if (!cards.length) throw bad('Choose at least one card')
  // One card: as before (the pod is named for it). Several: one shared name (`<old name>-alt`), because every try is for the same single pod, and the first card in the
  // person's order that has one free is used; each card is checked now, so a card this app cannot run is refused before anything waits.
  const many = cards.length > 1
  const reqs = await Promise.all(cards.map((c) => requestLike(podId, c, client, many ? 'alt' : undefined)))
  const req = reqs[0]
  const names = cards.map((c) => gpus.GPUS[c as keyof typeof gpus.GPUS].name)
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names[0]
  const label = `Waiting for a free ${list}${req.data_center_id ? ` in ${req.data_center_id}` : ''}`
  return podwatch.watchCreate({ ...req } as unknown as Record<string, unknown>, label, { ...opts, from_pod_id: podId, ...(many ? { gpus: cards } : {}) })
}
export const watches = (): podwatch.Watch[] => podwatch.list()
export const watchesFor = (podId: string, podName = ''): podwatch.Watch[] => podwatch.watchesFor(podId, podName)
export const cancelWatch = (id: string): podwatch.Watch => podwatch.cancel(id)
export const startWatches = (): void => podwatch.start()
