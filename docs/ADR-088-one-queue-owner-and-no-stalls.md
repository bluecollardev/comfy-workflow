# ADR-088: One owner for the queue, and no single run can stall it

**Date:** 2026-12-08
**Status:** Accepted; built (`libs/core/src/queueowner.ts`, `queue.ts`, `emptyfiles.ts`). Tested without pods; not yet run on a pod or released.
**Related:** ADR-038 (the queue), ADR-050 (jobs seen across processes), ADR-084 (the account's GPU limit).

## Context

The app window and the MCP server an agent starts are separate processes over one `queue.json`. Each kept its own copy, wrote the whole of it back, marked the other's running tasks `interrupted`, and could run its own scheduler: cancels were undone and pods started after a cancel. Separately, finished pods sat idle while runs waited, two pods had one name, and a full volume left empty files behind.

## Decision

1. **One process owns the queue.** `queue.json.owner` names it (pid, kind, heartbeat), taken atomically. Only the owner schedules and writes; writes go to a temporary file and are renamed.
2. **Other processes read the file** as it is and **send their actions** (import, cancel, retry, GPUs, purge, limits) to the owner as request files in `queue.json.requests/`, which the owner answers within a few hundred milliseconds. Not picked up: the caller is told nothing was changed.
3. **`running` becomes `interrupted` only when the owner is gone** (its process is dead, or silent for six hours).
4. **The app window is preferred.** When a background process owns the queue and has nothing running, it hands it to the window. While it has runs of its own it keeps it, and the window's actions go to it.
5. **A task's error stays on that task.** Each task is checked on its own; an error is written on it and every other task goes on. A running task that cannot be checked for 30 minutes is failed. A rate limit is not counted.
6. **A run held back by the import's pod limit says so** and drops its old "next try" time.
7. **Pod names are unique:** one more than the highest `queue-<round>-N` among the volume's pods and the queue's tasks.
8. **Empty output files** (what a full volume leaves) can be listed and removed: *Find Empty Files* on a run the volume failed, or `volume_empty_files`. Only under `comfy-shared/output/`, only files still empty, one exact key each, after a yes, never a locked shot.

## Consequences

- Every process on a machine must run this version: an older MCP server ignores the owner file and can still overwrite. After updating, restart agent sessions.
- A queue action from an agent now depends on the owner answering. A hung owner gives a plain refusal after two minutes, not a silent second copy.
- Ownership is per machine. Two computers with their own queue files still know nothing of each other's pods.
- A call that never returns inside a scheduler pass would still hold the pass. Not seen, not guarded.

## Verified

Core tests `queue-owner.test.ts` (ownership, requests, takeover, a throwing task, the pod limit, names, and **two real processes** sharing one file), `emptyfiles.test.ts`, and the browser test `empty-files.spec.js`. Not verified: any of it against RunPod, or in the packaged app.

## Amendment 2026-12-13: an owner that stopped beating

A live pid with a heartbeat under 6 hours old was always an owner. Brynley's window waited on "pid 604, last sign of life 17046 s ago" (4.7 hours: a hung window, or the number reused after a restart) for every action, and each ended in "did not answer: nothing was changed", Purge Failed included. Now:

- An owner with no heartbeat for 20 minutes (just over `TAKEN_MS`, the longest a request may take) is **watched** for 15 s by the process that finds it. A sleeping computer wakes with its owner beating again, so a heartbeat that changes in that time keeps its owner; one that stays the same loses the queue.
- A follower's request that finds the owner gone before it was picked up (`OwnerGone`) is carried out by that process itself, after it takes the queue, instead of failing with "Try again".
- Tests: `queue-owner.test.ts`, "an owner that stopped beating", including a real running process (no stubbed pid check) and the exact 17,046 s case.
- Not covered: a wedged owner that still beats (its event loop is alive but a call never returns). Its requests wait out the pick-up time and say so.

