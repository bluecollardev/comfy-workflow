# ADR-099: Every item in the Queue can be cancelled

Status: built in v1.11.17. Date: 2026-12-10.

## Asked

Lucas, 2026-12-10, watching Binc's PC push folders it should not: "i can't cancel a sync via ui", then "make sure anything in queue is cancellable".

## What was wrong

- **Auto sync's own runs had no Cancel anywhere.** The Sync window's runs are stopped by `core:sync:cancel`, which only reaches the main process's own job
  manager. Auto sync starts its runs inside the core with its own `AbortController` (`rt.abort` in `autosync.ts`), which nothing outside could reach, and
  `pause()` documents "a running one finishes". The Queue's Overview listed them (every run is in the sync run registry) with no button.
- Three more Overview rows had no Cancel although their tab did: a volume job, a publish's per-shot children, and the sync rows.

## Decision

- **The sync run registry owns the stop.** `Handle.onCancel(fn)` lets a run say how it is stopped; `Registry.cancel(run_id)` calls it and logs "Cancel requested".
  `syncrun.run` registers `() => ac.abort()`, the same stop the Sync window uses, so it works for a person's run and for Auto sync's alike. Nothing already sent is
  removed (pushes are additive, ADR-007).
- **Surfaces:** core `syncs.cancel(run_id)` (IPC), MCP `sync_runs` action `cancel` (ADR-028 parity), the Queue Overview's sync rows, the Sync explorer's cards, and a
  Cancel button on Auto sync's banner row while it syncs (the banner knows the pod, not the run, so `syncs.cancelPod` asks for the pod's auto-sync runs fresh).
- **Overview rows:** volume jobs (asks first, like the Imports tab: a running download stops and its pod is deleted) and a publish's children now carry Cancel.
- **A cancelled auto run is not "done" and is not retried by itself.** The push paths ended "done" on a cancelled result; they now stop as an error-style item
  ("The push was cancelled.", Retry, Dismiss) with `retryAt` held, so the next tick does not start it again. A cancelled pull is held the same way. Retry (`syncNow`) clears the hold.

## Not covered

- Auto-generate's two Overview rows (renders being made, renders settling) have no cancel of their own: the renders in flight are separate Overview rows with Cancel, and
  Off cancels the rest.
- **Cancel does not mark anything Models Only.** The Models Only mark is read when a push *starts* (`syncrun.resolved`); marking a volume does not stop a run in flight. Cancel it.
- A cancelled run's files that were already sent stay on the volume.
