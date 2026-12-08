# ADR-095: Which folders sync, where they are, and syncing before a job

Status: accepted, being built. Date: 2026-12-08. Findings: [ISSUES-2026-12-08](ISSUES-2026-12-08-sync-and-mcp.md).

## Context

The owner asked: to change the default paths; to have every folder path of Default Configuration on
the new-pod form and in Import Rounds, with overrides; to choose which folders sync in the Folders
section and in Import Rounds; and to sync them before new jobs. Outputs of queued workflow runs also
never came to this PC.

## Decision

1. **Default paths are editable.** In Default Configuration > Folders every folder row (built-in and
   custom) has an editable path on this PC and path on the pod. The links and the pod environment
   (`PROJECT_ROOT`, `PLATES_ROOT`, `COMFY_SHARED`, `COMFY_LINKS`) follow the pod path. A saved
   configuration without the new values behaves as before.
2. **Each folder row has a Sync tick**, using the existing `sync_folders`; ComfyUI-Shared also shows
   its subfolders (`sync_shared` up, `pull_shared` down).
3. **The new-pod form and Import Rounds show the same folder list**, pre-filled from Default
   Configuration, with per-pod or per-run overrides of paths and ticks. An override never changes the
   saved default.
4. **Import Rounds gets a fourth step, "Folders And Sync"**, between Choose Shots and Configure
   Deployment. Sync To This PC and Push To Storage (ADR-094) move there. Its choice **Sync Before The
   Run** copies the ticked folders up and the run's tasks wait for it; a failed copy holds the run and
   says why. The new-pod form offers the same sync before the pod takes work.
5. **A finished workflow run raises Generated** for the folders it wrote, so the sync rules apply to it
   as they do to render jobs. A run with Sync To This PC off stays held (ADR-094).
6. A plan for an empty folder says it is empty.

## Unchanged

Plates and anything leaving this PC keep their named yes. Nothing is deleted or overwritten by a
sync. Model weights are never downloaded. Paths into `projects/desktop/` are never a pull
destination.

## Assumption

"Default paths" means both columns, this PC and the pod.
