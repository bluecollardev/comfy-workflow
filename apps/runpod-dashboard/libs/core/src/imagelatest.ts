/**
 * "Latest" for the pod image (ADR-077). The Default Configuration's image may be the word `latest`: at pod creation the app finds the newest
 * build of our image on GitHub's registry and uses that tag. The builds are pushed by Actions (apps/comfy-app/build.sh --remote) under tags such as
 * `nf-v019` and `contract-v27`, each also tagged `<tag>-<short sha>`; a `-cu13` tag is the Blackwell variant, which `gpus.imageFor` picks by card.
 *
 * The list comes from GitHub's packages API with a token that can read packages: GITHUB_TOKEN / GH_TOKEN, else the GitHub CLI's (`gh auth token`),
 * else the GitHub account connected in the app. No token, no network or no such package is a clear error and the pod is not created: a pod never
 * silently gets an older image than the one asked for.
 */
import { execFile } from 'node:child_process'
import { CoreError } from './errors.js'
import * as git from './git.js'
import { DEFAULT_IMAGE_REF } from './mounts.js'

export const LATEST = 'latest'
export interface Candidate { tag: string; digest: string; pushed_at: string }
export interface LatestImage { ref: string; tag: string; digest: string; pushed_at: string; candidates: Candidate[]; checked_at: string }
export type Fetch = typeof fetch

/** `ghcr.io/<owner>/<name>` of our image: the owner and package the default reference names. */
export function packageOf(image = DEFAULT_IMAGE_REF): { host: string; owner: string; name: string } {
  const [host, owner, name] = image.split('@')[0].replace(/:[^/:]+$/, '').split('/')
  return { host, owner, name }
}

/** A build's own tag: not the `<tag>-<short sha>` twin, not the Blackwell `-cu13` variant. */
export const isMainTag = (t: string) => !/-[0-9a-f]{7,}$/.test(t) && !t.endsWith('-cu13')

interface Version { name: string; updated_at: string; metadata?: { container?: { tags?: string[] } } }

/** The newest main-tag builds, newest first, from the packages API's version list. */
export function candidatesOf(versions: Version[]): Candidate[] {
  const out: Candidate[] = []
  for (const v of [...versions].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))) {
    for (const tag of v.metadata?.container?.tags ?? []) if (isMainTag(tag)) out.push({ tag, digest: v.name, pushed_at: v.updated_at })
  }
  return out
}

const run = (cmd: string, args: string[]) => new Promise<string>((resolve) => execFile(cmd, args, { timeout: 10_000 }, (err, stdout) => resolve(err ? '' : stdout.toString().trim())))
export type TokenSource = () => Promise<string>
export const defaultToken: TokenSource = async () => {
  const env = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim()
  if (env) return env
  const gh = await run('gh', ['auth', 'token'])
  if (gh) return gh
  const account = git.accountForHost('github.com')
  return account ? await git.accessToken(account).catch(() => '') : ''
}

let allTags: Set<string> | null = null
let memo: { at: number; value: LatestImage } | null = null
/** What `latest` resolved to the last time (create, or the window's refresh); null before the first. Sync users (the preview) read this. */
export const lastKnown = (): LatestImage | null => memo?.value ?? null
export const forget = () => { memo = null }

export async function latest(o: { fetchFn?: Fetch; token?: TokenSource; now?: () => number; fresh?: boolean; image?: string } = {}): Promise<LatestImage> {
  const now = o.now ?? Date.now
  if (!o.fresh && memo && now() - memo.at < 60_000) return memo.value
  const { host, owner, name } = packageOf(o.image)
  const tok = await (o.token ?? defaultToken)()
  if (!tok) throw new CoreError(401, 'Latest needs a GitHub token that can read packages: run `gh auth login` (scope read:packages), set GITHUB_TOKEN, or connect GitHub in the app. Or type an image reference instead of Latest.')
  const get = (scope: 'orgs' | 'users') => (o.fetchFn ?? fetch)(`https://api.github.com/${scope}/${owner}/packages/container/${name}/versions?per_page=100`, {
    headers: { Authorization: `Bearer ${tok}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, signal: AbortSignal.timeout(20_000),
  }).catch((e: Error) => { throw new CoreError(502, `Latest: GitHub could not be reached (${e.message}).`) })
  // The package belongs to an organization (bluecollardev): GitHub answers /orgs/<owner>/ for it and 404s /users/<owner>/. A personal account is the other way round, so a 404 on /orgs/ tries /users/.
  let r = await get('orgs')
  if (r.status === 404) r = await get('users')
  const settings = `https://github.com/orgs/${owner}/packages/container/${name}/settings`
  if (r.status === 401 || r.status === 403) throw new CoreError(401, `Latest: GitHub refused the token (HTTP ${r.status}). It needs the read:packages scope AND Read access to the package ${owner}/${name}: ask an owner to add your account (or your team) under "Manage access" at ${settings}. Or type an image reference instead of Latest.`)
  if (r.status === 404) throw new CoreError(404, `Latest: GitHub shows no package ${host}/${owner}/${name} to this token (HTTP 404 on both /orgs/ and /users/; GitHub also answers 404 when a private package is not shared with you). Check the name, the token's read:packages scope and your Read access at ${settings}.`)
  if (!r.ok) throw new CoreError(502, `Latest: GitHub answered ${r.status}.`)
  const versions = (await r.json()) as Version[]
  allTags = new Set(versions.flatMap((v) => v.metadata?.container?.tags ?? []))
  const candidates = candidatesOf(versions)
  if (!candidates.length) throw new CoreError(404, `Latest: ${host}/${owner}/${name} has no tagged build.`)
  const top = candidates[0]
  const value: LatestImage = { ref: `${host}/${owner}/${name}:${top.tag}`, ...top, candidates: candidates.slice(0, 12), checked_at: new Date(now()).toISOString() }
  memo = { at: now(), value }
  return value
}

/**
 * Whether a tag of our image is missing from the registry: a message when it is (the pod would exit with "manifest unknown"), null when it is there, is not ours, is a digest or cannot be told
 * (no token, no network: best effort, never blocks a create). Asked again fresh once before saying so, as a build may have been pushed since the list was read.
 * Found when Latest chose `nf-v019` and a Blackwell card asked for `nf-v019-cu13`, which was never built.
 */
export async function missingTag(image: string, o: Parameters<typeof latest>[0] = {}): Promise<string | null> {
  const { host, owner, name } = packageOf()
  const m = /^([^/]+)\/([^/]+)\/([^/:@]+):([^:@/]+)$/.exec(image)
  if (!m || m[1] !== host || m[2] !== owner || m[3] !== name) return null
  try {
    await latest(o)
    if (allTags?.has(m[4])) return null
    await latest({ ...o, fresh: true })
    if (!allTags || allTags.has(m[4])) return null
  } catch { return null }
  const base = m[4].replace(/-cu13$/, '')
  return `The image tag ${image} is not in the registry (RunPod would exit the pod with "manifest unknown").${m[4].endsWith('-cu13') ? ` ${base} has no CUDA 13 build: build and push ${base}-cu13 (build.sh --cuda 13 --remote), or pick a card that runs the CUDA 12.6 image.` : ''}`
}
