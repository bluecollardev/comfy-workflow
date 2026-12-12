# ADR-074: Mapped folders ride with Auto Sync Push (plates, project, custom)

Status: accepted (Lucas, 2026-12-03: "plates should sync too"). Amends ADR-007 (plates "up once, with a named yes") and ADR-046 (plates never part of Auto sync).

## Context
Auto Sync Push watched only the mapped ComfyUI-Shared folders (`input`, `workflows`; `models` never). The mapped plates folder was excluded on purpose: plates are the client's read-only material, and ADR-007 had them go up once, by hand. In practice that left the plates missing from the volume until someone ran a manual Sync, and an agent reporting "Auto Sync Push is on" could not get them there.

## Decision
- A per-pod and per-volume Auto sync setting **`folders`** (default **on**; it replaced the `plates` flag of 1.9.0, whose stored value is read as `folders`), next to `pull` and `push`. It only means something while **Push** is on.
- While Push and Plates are on and the plates folder is mapped, a watcher on each mapped folder other than ComfyUI-Shared (plates, the project tree, custom folders; ComfyUI-Shared has its own `paths` watcher) re-arms a quiet timer for each change (OS litter, git and caches ignored). **60 s** after the last change (`PLATES_QUIET_MS`: DPX sequences are written over minutes) one **folder push** of those folders runs: `only: [their keys], plates: true (when plates is among them), existing: 'size', trigger: 'auto-sync:plates'`.
- **Catch-up:** when the watcher starts (Push or Plates switched on, an app start, a pod or volume that becomes active) one push is armed at once, so plates that were already missing are sent without any file changing. It sends only what the volume lacks, so with nothing missing it is a listing and no upload.
- That run is the existing sync, so it keeps ADR-007's rules: **additive, never deleting**; what the volume already has at the same size is skipped, so a change re-sends only what is missing. It works over the S3 transport (no pod).
- The named yes is the one Auto sync was switched on with (`approved_by`); the push carries it, so the plates rule in `syncrun.planFor` ("Plates leaving this PC need a named yes") still holds. Turning Plates off, Push off, pausing Auto sync, or unmapping the folder stops it.
- It is a folder push, not a `paths` push: the `paths` machinery stays ComfyUI-Shared only. The project tree is still never part of Auto sync.

## Consequences
- The first quiet minute after Push is switched on and the plates folder changes, a large initial upload can start. It is one transfer at a time per pod (the controller's busy rule), shown in the Sync runs list as `auto-sync:plates`.
- A push that finds the controller busy retries after the next change, not on a timer.
- Turn it off with the **Mapped Folders Too** switch that appears under Push in a volume's Sync rules and in This PC's rows (on by default; saved with the same approver's name), or `plates: false` in the settings API (`autosync.set(pod, { plates: false })`). The Sync window's manual plates push is unchanged.
- Binc's governance still says uploads of their material need a named yes; Lucas owns this tool and gave it. Tell Binc before relying on it for CANALV2 plates.

## Amendment (Lucas, 2026-12-03: "we need autosync of any mapped folders")
The first cut carried the plates folder only. It now carries every mapped folder but ComfyUI-Shared: plates, the project tree and custom folders (a custom folder is pushed when named in `only`; before, the plan skipped them). **Risk, said plainly:** the project tree can be very large (the CANALV2 mirror is terabytes) and the catch-up sends all it lacks; a push over S3 has no free-space check. Turn Mapped Folders Too off, or map only what should go up.

## Amendment (Lucas, 2026-12-13: "we don't need Mapped Folders Too; the Folders list determines what")
The **`folders` flag is gone** (its text above is history): not in the settings (`Settings.folders`), not in the gates (`pushFolders`, the folder watchers), not in `autosync.set` and `setVolume`, not in the MCP `auto_sync`
tool or the CLI, and not on the screens. An old stored `folders` (or the 1.9.0 `plates`) key is read and ignored; there is no migration, every stored setting had it on. What the folder watchers carry while Push is on is
exactly the Local PC card's switches (`sync_folders`, answered by `mounts.folderSwitch`): the project on by default; the Plates folder and custom folders (Custom Nodes included) only once their switch is on, as Sync already
needed. Why it was inconsistent: the card showed the Plates switch off, Sync wanted the tick, but this feature treated a folder with no entry as on and the flag defaulted on, so a mapped Plates folder was pushed
while the card said off. The plates inside ComfyUI-Shared (its plates folder, a round's and a shot's) are not folder watchers' business: Auto Sync never moves them (ADR-095 amendment 2026-12-13).

