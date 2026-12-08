/**
 * Every Output Folder this PC has used (docs/ADR-095), kept beside mounts.json: files stay where they were brought down, so after the setting changes
 * the readers still look there. Only a list of paths: nothing in those folders is moved or removed.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { mountsFile } from './paths.js'

const KEEP = 50
const file = () => join(dirname(mountsFile()), 'output-folders.json')

export function list(): string[] {
  try { const j = JSON.parse(readFileSync(file(), 'utf8')) as { folders?: unknown }; return Array.isArray(j.folders) ? j.folders.filter((x): x is string => typeof x === 'string' && isAbsolute(x)) : [] } catch { return [] }
}
export function remember(folder: string | null | undefined): void {
  const f = (folder ?? '').trim()
  if (!f || !isAbsolute(f)) return
  const at = resolve(f), have = list()
  if (have.includes(at)) return
  try { mkdirSync(dirname(file()), { recursive: true }); writeFileSync(file(), `${JSON.stringify({ folders: [...have, at].slice(-KEEP) }, null, 2)}\n`) } catch { /* a courtesy: the saved setting itself is still read */ }
}
