# Issues, 7 December 2026: queue, v030 outputs, depth cache

Sources: a bug report from the Claude Code session on Binc's Mac (pasted by Lucas),
checked against this repo's code where marked. Times are Bangkok unless marked UTC.
**Status (8 December, 01:15):** fixes built and tested on this Mac, **not released**; see "How each was fixed" at the end and `ADR-088`.

## 1. Two processes run the same queue (critical, confirmed in code)

The app window and the MCP server Claude Code starts are separate processes. Both use
`~/.config/runpod-pod-manager/queue.json` through `libs/core/src/queue.ts`:

- `state()` reads the file once per process and keeps that copy.
- `save()` writes the whole copy back: no reload, no merge, no lock. Last writer wins.
- The first read in any process marks every `running` task `interrupted`, including tasks
  the other process is running right now.
- `importRound`, `retryTask` and `retryWithGpus` call `start()`, so an MCP call such as a
  retry starts a **second scheduler** in the MCP process. Two schedulers can each create pods
  for the same work.

Reported effects on Binc's Mac: `cancel_import` returned "49 cancelled" and was then
overwritten; a pod (`rtoq9zbtxgi5kk`, 2x A100) started after the cancel; `import_round` was
refused three times as "already being imported"; task states flipped back to `waiting`;
a live run (nf-94) was marked `interrupted`.

Seen from this Mac at 23:3x: two running pods, $9.56/h.

**Until it is fixed:** on a machine where the app is open, do not run queue actions through
Claude Code (import, cancel, retry). Quit that Claude Code session (its MCP server, and so
its scheduler, stops with it), then cancel or retry in the app window. Check the pod list
afterwards.

## 2. Two pods with the same name (confirmed)

Both running pods are called `queue-nf-v030-production_20261207-2`. The queue numbers a new
pod as "tasks of this import that have a pod, plus one", so the number repeats after a retry
clears a task's pod, and across two schedulers. Anything that tells pods apart by name
(History, logs, stacks) is then ambiguous.

## 3. Nine 0-byte frames (cause: full volume)

nf-42, 44, 45, 48, 52, 56, 71, 84, 89, written 13:51 to 14:05 UTC (20:51 to 21:05).

The report calls the cause unknown because the volume showed 1,611 of 2,500 GB. That reading
was taken **after** the cleanup. At about 21:10 the volume held 2,493.7 of 2,500 GB; 756.9 GB
was deleted from about 21:26 to 21:50. The failures fall in the full period.

State (from the report): 8 empty files deleted; nf-45
`LEFT/.chunk_135551_135640/135562.dpx` was left in place. Frames cut short but not empty
have not been looked for.

## 4. The depth cache cannot recover from a failed build (confirmed in our copy of the node)

`ComfyUI-BincDepthCache-v003/nodes.py` (`shared/nodes/portable`):

- a cache folder that is not empty stops the run (`cache folder is not empty`), even when it
  holds only empty subfolders; a partial cache is `incomplete; not overwritten`;
- frames are listed by name, so a 0-byte file counts as present;
- an existing file is never overwritten.

So deleting the empty files is not enough: nf-42, 48, 52, 56, 84 and 89 are reported to fail
again on re-run (nf-48 is partial: 417 raw, 223 depth; the others hold empty folders).

## 5. Other reports, not yet checked

| Report | Note |
|---|---|
| `p15qh0gxkwd0bn` (2x RTX PRO 6000) restarted twice, GPUs at 0%, nf-94 rendered nothing | cause unknown; its log was not read here |
| stevens-river (canalv2-v020) retried onto an nf-v030 pod | a run with no chosen card may take any idle pod on the volume, by design; may also be issue 1 |
| nf-94 cancelled, pod not deleted | by design the queue leaves pods running; the report says idle stop is 30 minutes, but these pods read `idle_stop_minutes: 0` from this Mac |
| creature-266 out of memory on 1x and 2x RTX PRO 6000 | now waiting for 4x |

## Proposed fixes

| # | Fix | Where | Size | Needs |
|---|---|---|---|---|
| A | **One queue owner.** A lock file with process id and heartbeat; only the owner schedules and writes. The app window takes ownership. Other processes read the file fresh and send actions (import, cancel, retry) to the owner, which applies them and replies. `running` becomes `interrupted` only when the old owner is dead. Writes go to a temporary file and are renamed. | core `queue.ts`, MCP | about half a day, with two-process tests | Lucas |
| B | **Unique pod names**: next number from the highest existing `queue-<round>-N` pod and task. | core `queue.ts` | small | Lucas |
| C | **After a storage write failure, list the shot's 0-byte files** in the failure and in History, and offer to delete them (asked first). | core, app | small to medium | Lucas |
| D | **Depth cache v004** (a new pack, v003 untouched): empty or unreadable frames count as missing; a partial cache with the same settings is completed; empty folders pass. Graphs have to point at v004. | node pack | medium | Binc's yes: Binc's node and graphs |
| E | **Unblock today's re-runs** without a node change: remove the `depth_cache` folders of nf-42, 48, 52, 56, 84, 89 (or point the graphs at a new cache folder). | volume | minutes | a yes from Lucas or Binc; removes partial cache work |
| F | **Idle stop on queue pods**: confirm what is configured on the machine running the queue, and turn it on if it is off. | app settings | minutes | Lucas |

Order: A and B first (they cost money and lose actions), then E to get the shots rendering,
then C and D.

## 6. Idle pods while runs waited (added 8 December)

At 00:58 five `nf-v030` pods had finished their shots (00:35 to 00:49) and had nothing queued,
while runs on Binc's screen still read "next try 00:20 / 00:21" at 00:55. RunPod was also
limiting requests from 00:42. **The cause on Binc's Mac is not proven:** its `queue.json` and
`history.jsonl` have not been read. Two flaws found in the code could produce it, and both are fixed:

- one error while checking any running task ended the whole scheduler pass, so every task after it
  was skipped, every time;
- a run waiting on the import's pod limit kept its old "next try" time, which reads as a frozen queue.

**Correction:** the earlier statement that idle stop was off on those pods is not supported. The
idle watch is recorded on the machine that created the pod, so the `idle_stop_minutes: 0` read
from this Mac says nothing about Binc's. The default is 30 minutes, and the pods had been idle
10 to 25 minutes when they were stopped by hand.

## How each was fixed

| # | Issue | Fix | Verified by | State |
|---|---|---|---|---|
| A | Two processes, one queue | One owner; others send actions to it; atomic writes; `interrupted` only when the owner is gone (ADR-088) | unit tests and two real processes sharing one queue file | built, **not released** |
| B | Duplicate pod names | Next number after the highest in use | unit tests | built, not released |
| 6 | One bad run stalls the queue; stale "next try" | Each task checked on its own; failed after 30 minutes of errors; the pod limit is stated | unit tests | built, not released; **not confirmed as the cause on Binc's Mac** |
| C | 0-byte files after a full volume | *Find Empty Files* button and `volume_empty_files`; removes only on a yes | unit and browser tests, no real volume | built, not released |
| D | Depth cache cannot recover | `ComfyUI-BincDepthCache-v004` (v003 untouched): finishes a same-settings cache, remakes empty frames, writes by rename | 12 node tests with a fake depth model; **not run with the real model or plates** | written; **not installed, needs Binc's yes** |
| E | Six shots blocked today | Removed the `depth_cache` folders of nf-42, 48, 52, 56, 84, 89 | listed after: nothing left | **done** |
| F | Idle stop on queue pods | No code change: the app already runs the idle watch | not checked on Binc's Mac | **open: check Default Configuration there** |
| - | Five idle pods billing | Logs saved, then stopped (not deleted) | stop confirmed by RunPod | done 8 December |

**E in detail:** nf-48 held a partial cache (1,474 `.exr` files, 41.7 GB, 223 of 417 depth frames, no
report); the other five held only empty folders. No weights were among the files. The removed keys
are in `~/.config/runpod-pod-manager/deleted-depth-caches-2026-12-08.tsv`.

**A cache that v003 leaves unfinished** records no settings, so v004 also refuses it: use a new folder
or remove it. v004's resume applies to builds it started itself.

**Pod logs:** `~/.config/runpod-pod-manager/pod-logs/2026-12-08/`, listed in `POD-LOGS-2026-12-07.md`.

**Still to do:** release; update the app on Binc's Mac **and restart its Claude Code session** (an older
MCP server ignores the owner); read Binc's `queue.json` and `history.jsonl`; the unchecked reports in 5.

## 7. Re-runs refused because frames already exist (new, 8 December 01:23, open)

nf-44 (01:14) and nf-66 (01:21) failed in `BincWritePlateDPXChunk`: "frames exist ... never
overwrite", on frames an earlier run had written. The node asks for a new output folder (a new run
version). This is Binc's rule, not a fault in the queue: nothing here overwrites or removes those
frames. **Needs Binc:** a new run version for each shot being re-run. Not fixed.
