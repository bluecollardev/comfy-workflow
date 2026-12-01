#!/usr/bin/env node
// What a pod is, written down so a machine can reproduce it (apps/comfy-app/run-docker.sh):
//   apps/comfy-app/pod.env            the image, the volume and the environment a new pod gets from the Default Configuration (no keys)
//   apps/comfy-app/models-volume.tsv  every model file on the volume (size and path under models/), for check-models.sh
// Read-only: the saved configuration and one listing over the RunPod S3 API; no pod, no cost.
//   npm run pod:snapshot [-- <volume id>]     (or ./start.sh pod-snapshot); default: the Shared volume, else the default one
import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = resolve(HERE, '../../comfy-app/models-volume.tsv')
const ENV_OUT = resolve(HERE, '../../comfy-app/pod.env')
const SECRET = /KEY|SECRET|TOKEN|PASSWORD|AWS_|S3_PULL/i
const WEIGHT = /\.(safetensors|sft|gguf|ckpt|pth|pt|bin|onnx)$/i

const core = await import('../libs/core/dist/index.js')
const cfg = core.mounts.load(), volume = process.argv[2] || cfg.shared_volume_id || cfg.network_volume_id
if (!volume) { console.error('No volume: pass a volume id, or set a Shared or default volume in the app'); process.exit(1) }
// Only the settings that shape the runtime; anything that could be a credential is left out and named.
const env = core.mounts.podOverrides(cfg).env, left = Object.keys(env).filter((k) => SECRET.test(k))
const dc = cfg.data_center_id
writeFileSync(ENV_OUT, [
  '# What a pod gets (Default Configuration). Generated: do not edit, run `./start.sh pod-snapshot`. No keys.',
  `IMAGE=${cfg.image}`, `VOLUME_ID=${volume}`, `DATACENTER=${dc}`,
  ...Object.entries(env).filter(([k]) => !SECRET.test(k)).map(([k, v]) => `ENV ${k}=${v}`), '',
].join('\n'))
console.log(`${ENV_OUT}: ${cfg.image.split('@')[0]}${left.length ? `; left out: ${left.join(', ')}` : ''}`)

const models = await core.podpull.modelsOnVolume(volume)
if (!models?.length) { console.error('Nothing listed (are the RunPod S3 keys set?): the file is left as it is'); process.exit(1) }

const rows = models.filter((m) => !m.folder.startsWith('_'))   // _canalv2_pull holds pull scripts, not models
  .map((m) => ({ path: `${m.folder}/${m.name}`, bytes: m.bytes })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
const stub = (r) => WEIGHT.test(r.path) && r.bytes < 1024   // a pointer or a failed download, not weights
const good = rows.filter((r) => !stub(r)), bad = rows.filter(stub)
const gb = (n) => (n / 1e9).toFixed(1)
writeFileSync(OUT, [
  '# Model files on the volume: bytes<TAB>path under models/. Generated: do not edit, run `./start.sh pod-snapshot`.',
  `# ${good.length} files, ${gb(good.reduce((n, r) => n + r.bytes, 0))} GB`,
  ...good.map((r) => `${r.bytes}\t${r.path}`),
  ...(bad.length ? ['# Not real weights on the volume (under 1 KB), so not checked:', ...bad.map((r) => `#   ${r.path}`)] : []),
  '',
].join('\n'))
console.log(`${OUT}: ${good.length} files, ${gb(good.reduce((n, r) => n + r.bytes, 0))} GB; ${bad.length} placeholder(s) noted`)
process.exit(0)
