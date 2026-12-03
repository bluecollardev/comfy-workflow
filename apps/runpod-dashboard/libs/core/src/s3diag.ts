/**
 * What to write down when RunPod's S3 API answers SignatureDoesNotMatch (ADR-073, Open): the same error came from a run on another
 * machine and could not be reproduced here, so the log of that run must say enough to tell the causes apart: which `aws` signed it,
 * which credentials it could have picked up (variable NAMES only, never a value), the endpoint and region, the operation that failed
 * and for what key and size, and whether this machine's clock agrees with the endpoint's. Pure helpers plus two cached probes;
 * nothing here is sent anywhere, and no key, secret, token or signature is read into a message.
 */
import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import os from 'node:os'

export const SIGNATURE_RE = /SignatureDoesNotMatch/i
const PART_BYTES = 8 * 1024 * 1024   // the AWS CLI's default multipart chunk size

export interface AwsFailure { code?: string; operation?: string; from?: string; to?: string; key?: string }
/** The parts of an `aws s3` failure line: `upload failed: <file> to s3://<volume>/<key> An error occurred (<Code>) when calling the <Operation> operation: ...`. */
export function parseAwsFailure(line: string): AwsFailure {
  const out: AwsFailure = {}
  out.code = /An error occurred \((\w+)\)/.exec(line)?.[1]
  out.operation = /when calling the (\w+) operation/.exec(line)?.[1]
  const m = /^(?:upload|download|copy) failed: (.+?) to (s3:\/\/.+?)\s+An error occurred/.exec(line) ?? /^(?:upload|download|copy) failed: (.+?) to (\S+)/.exec(line)   // a key may hold spaces
  if (m) { out.from = m[1]; out.to = m[2]; const k = /^s3:\/\/[^/]+\/(.+)$/.exec(m[2]); if (k) out.key = k[1] }
  return out
}

/** The AWS-related environment an `aws` call would see, as names and yes/no: a profile or session token left in the shell is the first suspect. */
export function envReport(env: NodeJS.ProcessEnv): { names: string[]; profile: boolean; session_token: boolean; other: string[] } {
  const names = Object.keys(env).filter((k) => /^AWS_/.test(k)).sort()
  const other = Object.keys(env).filter((k) => /^(HTTPS?_PROXY|NO_PROXY|ALL_PROXY|CURL_CA_BUNDLE|REQUESTS_CA_BUNDLE|SSL_CERT_FILE)$/i.test(k)).sort()
  return { names, profile: !!(env.AWS_PROFILE || env.AWS_DEFAULT_PROFILE), session_token: !!env.AWS_SESSION_TOKEN, other }
}

/** How the key is spelled, since a signature covers it byte for byte: length, non-ASCII, and the characters that are encoded in a request. */
export function keyReport(key: string | undefined): string {
  if (!key) return 'unknown'
  const bytes = Buffer.byteLength(key)
  const odd = [...new Set(key.match(/[^A-Za-z0-9._\-/]/g) ?? [])].map((c) => (c === ' ' ? 'space' : c.charCodeAt(0) > 127 ? 'non-ASCII' : c))
  return `${bytes} bytes${odd.length ? `, has ${[...new Set(odd)].join(' ')}` : ', plain'}`
}

let awsVersionCache: Promise<string> | undefined
/** `aws --version`, once. */
export const awsVersion = (): Promise<string> => (awsVersionCache ??= new Promise((res) => execFile('aws', ['--version'], { timeout: 10_000 }, (e, out, err) => res(e ? `cannot run aws: ${e.message}` : String(out || err || '').trim()))))

/** This clock minus the endpoint's, in seconds (an unauthenticated request; its Date header). A skew over a few minutes signs every request wrong. null when it could not be read. */
export async function clockSkewSeconds(endpoint: string, fetcher: typeof fetch = fetch): Promise<number | null> {
  try {
    const r = await fetcher(endpoint, { method: 'HEAD', signal: AbortSignal.timeout(8000) })
    const d = r.headers.get('date'); if (!d) return null
    return Math.round((Date.now() - new Date(d).getTime()) / 1000)
  } catch { return null }
}

const fileSize = (p: string | undefined): number | null => { try { return p ? statSync(p).size : null } catch { return null } }

/** The lines for one failure, ready for the run's log and the app log. */
export async function describeFailure(line: string, ctx: { env: NodeJS.ProcessEnv; endpoint: string; region: string; volume: string }, deps: { version?: () => Promise<string>; skew?: (endpoint: string) => Promise<number | null> } = {}): Promise<string[]> {
  const f = parseAwsFailure(line), e = envReport(ctx.env)
  const size = fileSize(f.from)
  const skew = await (deps.skew ?? clockSkewSeconds)(ctx.endpoint)
  return [
    `S3 signature diagnostics (${f.code ?? 'SignatureDoesNotMatch'}${f.operation ? ` on ${f.operation}` : ''}):`,
    `  aws: ${await (deps.version ?? awsVersion)()}; ${os.platform()} ${os.arch()}, node ${process.versions.node}`,
    `  endpoint ${ctx.endpoint}, region ${ctx.region}, volume ${ctx.volume}`,
    `  key: ${keyReport(f.key)}${f.key ? ` (${f.key.length > 120 ? f.key.slice(0, 117) + '...' : f.key})` : ''}`,
    `  file: ${size == null ? 'not read here' : `${size} bytes, ${Math.max(1, Math.ceil(size / PART_BYTES))} part(s) of 8 MiB`}`,
    `  environment: ${e.names.length ? e.names.join(', ') : 'no AWS_* variables'}${e.profile ? '; a PROFILE is set' : ''}${e.session_token ? '; a SESSION TOKEN is set' : ''}${e.other.length ? `; also ${e.other.join(', ')}` : ''}`,
    `  clock: ${skew == null ? 'could not compare with the endpoint' : `${skew >= 0 ? '+' : ''}${skew} s against the endpoint${Math.abs(skew) > 300 ? ' (TOO FAR: requests are signed with the wrong time)' : ''}`}`,
    `  first line: ${line.length > 300 ? line.slice(0, 297) + '...' : line}`,
  ]
}
