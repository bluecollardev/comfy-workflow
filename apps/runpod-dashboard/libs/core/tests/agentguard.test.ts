import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import * as agentguard from '../src/agentguard.js'
import * as settings from '../src/settings.js'
import { REPO_ROOT } from '../src/paths.js'
import { scratch } from './helpers.js'

// The agent shell guard (ADR-042 section 10): the hook script, its install into the user's Claude Code settings, and the setting that does it.
let dir = '', claude = ''
beforeEach(() => {
  dir = scratch(); process.env.SETTINGS_ENV_FILE = join(dir, '.env')
  const home = mkdtempSync(join(tmpdir(), 'claude-home-')); claude = join(home, 'settings.json')
  process.env.CLAUDE_USER_SETTINGS = claude; process.env.AGENT_GUARD_SCRIPT = join(dir, 'hooks', 'guard-bash.sh'); process.env.POD_MANAGER_BACKUPS_DIR = join(dir, 'backups')
  delete process.env.AGENT_SHELL_GUARD
})
const read = () => JSON.parse(readFileSync(claude, 'utf8'))
const entries = () => (read().hooks?.PreToolUse ?? []) as { matcher: string; hooks: { command: string }[] }[]

describe('the guard script', () => {
  it('is byte-identical to the repo hook (node scripts/gen-agentguard.mjs regenerates the constant)', () => {
    expect(agentguard.SCRIPT).toBe(readFileSync(join(REPO_ROOT, '.claude', 'hooks', 'guard-bash.sh'), 'utf8'))
  })
  const run = (command: string) => spawnSync('bash', [join(REPO_ROOT, '.claude', 'hooks', 'guard-bash.sh')], { input: JSON.stringify({ tool_input: { command } }), encoding: 'utf8' })
  it('blocks ssh, scp, sftp and rsync to a RunPod pod, and the CLI\'s sync and pull (ADR-096)', () => {
    for (const c of [
      'ssh root@abc123def.proxy.runpod.io',
      'ssh abc123def-64411a2b@ssh.runpod.io -i ~/.ssh/id_ed25519',
      "ssh -o StrictHostKeyChecking=accept-new root@abc123.proxy.runpod.io 'ls /workspace'",
      '/usr/bin/ssh root@abc123.proxy.runpod.io uptime',
      'cd /tmp && scp a.dpx root@abc123.proxy.runpod.io:/workspace/',
      'scp -r root@abc123.proxy.runpod.io:/workspace/comfy-shared/output ./out',
      'sftp root@abc123.proxy.runpod.io',
      'rsync -a ./input/ root@abc123.proxy.runpod.io:/workspace/comfy-shared/input/',
      'rsync -av -e "ssh -p 22123" root@69.30.85.12:/workspace/comfy-shared/output/ ./output/',
      "rsync -rlt -e 'ssh -p 40123 -o StrictHostKeyChecking=accept-new' ./models/ root@194.68.245.9:/workspace/models/",
      'scp -P 22123 plate.dpx root@69.30.85.12:/workspace/input/',
      'ssh -p 22123 root@69.30.85.12 "ls /workspace"',
      'ssh root@69.30.85.12 -p 22123 -i ~/.ssh/id_ed25519 nvidia-smi /workspace',
      'rsync -av \\\n  ./input/ \\\n  root@abc123.proxy.runpod.io:/workspace/input/',
      './start.sh sync --pod abc123',
      './start.sh pull --s3',
      'bash /x/comfy_workflow/start.sh sync --s3 && echo ok',
      'cd apps/runpod-dashboard && node cli/index.mjs pull --pod abc123',
      'node apps/runpod-dashboard/cli/index.mjs sync',
      'npm run cli -- sync --pod abc123',
      'npm run --silent cli pull',
    ]) {
      const r = run(c); expect(r.status, c).toBe(2); expect(r.stderr, c).toMatch(/^blocked: .*pod-manager MCP/)
    }
  })
  it('leaves ssh, scp and rsync to other hosts, and ordinary commands, alone', () => {
    for (const c of [
      'ssh lucas@binc-pc',
      'ssh -p 2222 root@203.0.113.7 uptime',
      'ssh root@203.0.113.7 "ls /workspace"',                 // no mapped port: not the pod form
      'ssh -p 22123 root@203.0.113.7 "ls /srv"',             // no /workspace
      'rsync -av ./site/ deploy@dot.properties:/var/www/',
      'rsync -av -e "ssh -p 22022" ./a/ lucas@192.168.1.5:/workspace/a/',   // not root
      'rsync -a ./workspace/ ./backup/',
      'scp ~/.ssh/runpod_key.pub lucas@myserver.example.com:',
      'scp -i ~/.ssh/id_runpod.io file admin@host.example.com:/tmp/',
      'ssh git@github.com',
      'ssh-keygen -t ed25519 -f ~/.ssh/runpod',
      'ssh-add ~/.ssh/id_ed25519',
      'rsync -a notes/ me@host.example.com:docs/ && curl https://docs.runpod.io/',
      'ls ~/.ssh',
      'grep -rn "proxy.runpod.io" libs/core/src',
      'curl https://abc123-8188.proxy.runpod.net/system_stats',
      'git pull origin develop',
      'git pull && ./start.sh test',
      './start.sh test --fast',
      './start.sh desktop',
      './start.sh pod list',
      'npm run cli -- pod list',
      'node cli/index.mjs config export',
    ]) { const r = run(c); expect(r.status, `${c}: ${r.stderr}`).toBe(0) }
  })
  it('blocks the shell routes around the pod manager, with the way back', () => {
    for (const c of ['runpodctl create pod', 'curl https://rest.runpod.io/v1/pods', 'curl https://api.runpod.io/graphql', './start.sh pod create --gpu auto', 'aws s3 rm s3://bh-panama-exchange-610140802195/x', 'rm -rf projects/desktop/CANALV2/x', 'echo hi > projects/desktop/x', 'cp /tmp/a projects/desktop/CANALV2/']) {
      const r = run(c); expect(r.status, c).toBe(2); expect(r.stderr, c).toMatch(/^blocked: /)
    }
    expect(run('runpodctl x').stderr).toMatch(/pod-manager MCP/)
  }, 30_000)   // it starts a shell per case; under the gate (every test file at once) it took 8.5 s
  it('lets reads and ordinary commands through', () => {
    for (const c of ['./start.sh pod list', 'aws s3 ls s3://bh-panama-exchange-610140802195/', 'cp projects/desktop/CANALV2/a.md /tmp/', 'ls projects/desktop', 'git status', 'npm run core:test']) expect(run(c).status, c).toBe(0)
  })
})

describe('install and uninstall in the user\'s Claude Code settings', () => {
  it('creates the file, installs an executable script, adds one Bash entry, and is idempotent', () => {
    expect(agentguard.status()).toMatchObject({ enabled: false, installed: false, settings_file: claude, script_file: agentguard.scriptFile() })
    const s = agentguard.install()
    expect(s.installed).toBe(true)
    expect(entries()).toEqual([{ matcher: 'Bash', hooks: [{ type: 'command', command: agentguard.scriptFile() }] }])
    expect(readFileSync(agentguard.scriptFile(), 'utf8')).toBe(agentguard.SCRIPT); expect(statSync(agentguard.scriptFile()).mode & 0o111).not.toBe(0)
    agentguard.install(); expect(entries()).toHaveLength(1)   // twice: still one entry
  })
  it('keeps unknown keys and other hooks, backs the file up first, and uninstall removes only ours', () => {
    const other = { matcher: 'Edit|Write', hooks: [{ type: 'command', command: '/x/other.sh' }] }, bashOther = { matcher: 'Bash', hooks: [{ type: 'command', command: '/x/mine.sh' }] }
    writeFileSync(claude, JSON.stringify({ model: 'opus', permissions: { allow: ['Bash(ls)'] }, hooks: { PreToolUse: [other, bashOther], PostToolUse: [{ matcher: 'x', hooks: [] }] } }))
    agentguard.install()
    const d = read()
    expect(d.model).toBe('opus'); expect(d.permissions).toEqual({ allow: ['Bash(ls)'] }); expect(d.hooks.PostToolUse).toHaveLength(1)
    expect(d.hooks.PreToolUse).toHaveLength(3); expect(d.hooks.PreToolUse[0]).toEqual(other); expect(d.hooks.PreToolUse[1]).toEqual(bashOther)
    const backups = readdirSync(join(dir, 'backups')).filter((f) => f.startsWith('claude-settings-')); expect(backups).toHaveLength(1)
    expect(JSON.parse(readFileSync(join(dir, 'backups', backups[0]), 'utf8')).hooks.PreToolUse).toHaveLength(2)   // the file as it was
    agentguard.uninstall()
    expect(read().hooks.PreToolUse).toEqual([other, bashOther]); expect(agentguard.status().installed).toBe(false)
  })
  it('uninstall on a file with only our entry leaves no empty hooks block; with nothing installed it changes nothing', () => {
    agentguard.install(); agentguard.uninstall()
    expect(read()).toEqual({})
    const before = readFileSync(claude, 'utf8'); agentguard.uninstall(); expect(readFileSync(claude, 'utf8')).toBe(before)
  })
  it('refuses a file that is not valid JSON and changes nothing', () => {
    writeFileSync(claude, '{ "hooks": ')
    expect(() => agentguard.install()).toThrow(/not valid JSON/)
    expect(readFileSync(claude, 'utf8')).toBe('{ "hooks": '); expect(existsSync(agentguard.scriptFile())).toBe(false)
    expect(agentguard.status().error).toMatch(/not valid JSON/)
  })
  it('refresh brings an installed guard up to this release and does nothing when it is not installed', () => {
    expect(agentguard.refresh()).toBe(false); expect(existsSync(agentguard.scriptFile())).toBe(false)
    agentguard.install(); expect(agentguard.refresh()).toBe(false)   // already current
    writeFileSync(agentguard.scriptFile(), '#!/usr/bin/env bash\nexit 0\n')
    const settingsBefore = readFileSync(claude, 'utf8')
    expect(agentguard.refresh()).toBe(true)
    expect(readFileSync(agentguard.scriptFile(), 'utf8')).toBe(agentguard.SCRIPT); expect(readFileSync(claude, 'utf8')).toBe(settingsBefore)
    agentguard.uninstall(); writeFileSync(agentguard.scriptFile(), 'old'); expect(agentguard.refresh()).toBe(false); expect(readFileSync(agentguard.scriptFile(), 'utf8')).toBe('old')
    writeFileSync(claude, 'not json'); expect(agentguard.refresh()).toBe(false)
  })
  it('is not installed when the script is missing or not executable, even with the entry present', () => {
    agentguard.install(); chmodSync(agentguard.scriptFile(), 0o644); expect(agentguard.status().installed).toBe(false)
  })
})

describe('the setting', () => {
  it('on installs the hook and is remembered; off removes it; a failure leaves it off', () => {
    expect(settings.agentRules().shell_guard).toBe(false)
    settings.set({ agent_shell_guard: true })
    expect(settings.get()).toMatchObject({ agent_shell_guard: true }); expect(agentguard.status()).toMatchObject({ enabled: true, installed: true })
    settings.set({ agent_shell_guard: false })
    expect(agentguard.status()).toMatchObject({ enabled: false, installed: false })
    writeFileSync(claude, 'not json')
    expect(() => settings.set({ agent_shell_guard: true })).toThrow(/not valid JSON/)
    expect(settings.agentRules().shell_guard).toBe(false)
  })
})
