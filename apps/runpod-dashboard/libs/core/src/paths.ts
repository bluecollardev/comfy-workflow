import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Where the core's files live: config under ~/.config/runpod-pod-manager, the shape and the governance
 *  copy in the repo checkout or beside the packaged app. Every path can be overridden by env for tests. */
const HERE = dirname(fileURLToPath(import.meta.url))          // libs/core/src or libs/core/dist
export const PACKAGE_DIR = resolve(HERE, '..')                  // apps/runpod-dashboard/libs/core
export const APP_DIR = resolve(PACKAGE_DIR, '..', '..')          // apps/runpod-dashboard
export const REPO_ROOT = resolve(APP_DIR, '..', '..')

export const configDir = () => process.env.POD_MANAGER_CONFIG_DIR || join(homedir(), '.config', 'runpod-pod-manager')
export const mountsFile = () => process.env.MOUNTS_FILE || join(configDir(), 'mounts.json')
export const runWatchFile = () => process.env.RUN_WATCH_FILE || join(configDir(), 'run-watch.json')
export const podWatchesFile = () => process.env.POD_WATCHES_FILE || join(configDir(), 'pod-watches.json')
export const idleFile = () => process.env.IDLE_FILE || join(configDir(), 'idle.json')
export const podConfigsFile = () => process.env.POD_CONFIGS_FILE || join(configDir(), 'pod-configs.json')
export const queueFile = () => process.env.QUEUE_FILE || join(configDir(), 'queue.json')
export const mcpBlocksFile = () => join(configDir(), 'mcp-blocks.json')   // the MCP tools a person blocked (docs/ADR-096): only the window writes it
export const depthCleanupFile = () => join(configDir(), 'depth-cleanup.json')   // remove a finished depth cache's working passes after a run (docs/ADR-098): only the window writes it
export const modelsOnlyFile = () => join(configDir(), 'models-only.json')   // the volumes a person marked Models Only (docs/ADR-097): only the window writes it
export const historyFile = () => process.env.HISTORY_FILE || join(configDir(), 'history.jsonl')
export const podNamesFile = () => process.env.POD_NAMES_FILE || join(configDir(), 'pod-names.json')
export const podRoundsFile = () => process.env.POD_ROUNDS_FILE || join(configDir(), 'pod-rounds.json')
export const podModelsFile = () => process.env.POD_MODELS_FILE || join(configDir(), 'pod-models.json')
export const podShotsFile = () => process.env.POD_SHOTS_FILE || join(configDir(), 'pod-shots.json')
export const roundNamesFile = () => process.env.ROUND_NAMES_FILE || join(configDir(), 'round-names.json')
export const gitAccountsFile = () => process.env.GIT_ACCOUNTS_FILE || join(configDir(), 'git_accounts.json')
export const repositoriesFile = () => process.env.REPOSITORIES_FILE || join(configDir(), 'repositories.json')
export const backupsDir = () => process.env.POD_MANAGER_BACKUPS_DIR || join(configDir(), 'backups')   // the configuration as it was before each import (docs/ADR-023)
export const adaptersDir = () => process.env.POD_MANAGER_ADAPTERS_DIR || join(configDir(), 'adapters')      // yours: *.mjs, hot-loaded (docs/ADR-008)
export const importsDir = () => process.env.POD_MANAGER_IMPORTS_DIR || join(configDir(), 'imports')         // one record per applied import
export const dockerfilePath = () => process.env.DOCKERFILE_PATH || join(REPO_ROOT, 'apps', 'comfy-app', 'Dockerfile')
/** Scratch space inside ComfyUI-Shared (`temp/`); downloaded delivery rounds are staged in `temp/rounds/<round>` (docs/ADR-016). Never pushed to a pod: a round is 9 to 39 GB. */
export const SHARED_TEMP = 'temp'
export const STAGED_ROUNDS = 'temp/rounds'
export const mirrorDir = () => resolve(REPO_ROOT, 'projects', 'desktop')   // Binc's mirror, read-only by rule

export function shapeFile(): string | null {
  const candidates = [
    process.env.MOUNT_POINTS_FILE,
    join(REPO_ROOT, 'shared', 'shapes', 'mount-points.json'),   // repo checkout
    join(PACKAGE_DIR, 'mount-points.json'),
    join(PACKAGE_DIR, 'backend', 'mount-points.json'),          // packaged app: resources/backend, found from resources/core
  ].filter(Boolean) as string[]
  return candidates.find((p) => existsSync(p)) || null
}

export function governanceDir(): string | null {
  const candidates = [
    process.env.GOVERNANCE_DIR,
    join(REPO_ROOT, 'shared', 'governance'),
    join(PACKAGE_DIR, 'governance'),
    join(PACKAGE_DIR, 'backend', 'governance'),                 // packaged app
  ].filter(Boolean) as string[]
  return candidates.find((p) => existsSync(p)) || null
}

export const readJson = <T = unknown>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T
export const outputRunsFile = () => process.env.OUTPUT_RUNS_FILE || join(configDir(), 'output-runs.json')   // the runs' output files, kept past a pod stop (docs/ADR-037, 2026-11-17)

// Auto sync (docs/ADR-046): the per-pod settings, the controller's cursors and last-synced manifests, and the reconciler's snapshots of the volume.
export const autosyncFile = () => process.env.AUTOSYNC_FILE || join(configDir(), 'autosync.json')
export const autosyncStateFile = () => process.env.AUTOSYNC_STATE_FILE || join(configDir(), 'autosync-state.json')
export const volumeSnapshotsFile = () => process.env.VOLUME_SNAPSHOTS_FILE || join(configDir(), 'volume-snapshots.json')
export const syncLogsDir = () => process.env.SYNC_LOGS_DIR || join(configDir(), 'sync-logs')
export const syncRunsFile = () => process.env.SYNC_RUNS_FILE || join(configDir(), 'sync-runs.json')
export const autosyncManifestFile = () => process.env.AUTOSYNC_MANIFEST_FILE || join(configDir(), 'autosync-manifest.json')
export const rendersFile = () => process.env.RENDERS_FILE || join(configDir(), 'renders.json')   // the newest finished render jobs (docs/ADR-048)
