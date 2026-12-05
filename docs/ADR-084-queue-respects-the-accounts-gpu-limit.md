# ADR-084: The queue respects the account's GPU limit

**Date:** 2026-12-05
**Status:** Accepted; built the same day (`libs/core/src/queue.ts`).
**Related:** ADR-038 (the round-import queue), ADR-056 (GPU count and RAM).

## Context

On Brynley's PC a `qc72-v002` import (pods at once: 6) failed task after task with "This account's plan allows 16 concurrent GPUs across Pods and Serverless; 16 are in use", and one with "RunPod is limiting requests" (HTTP 429). The import's own limit (`max_pods`) counts only its own runs, and counts a pod as one even when it has two GPUs. Other running pods (a 4090 and an A100 left idle, a 2-GPU pod) used the rest of the 16. A failed task is a task nobody reruns until they look.

## Decision

1. **Count GPUs account-wide before starting a pod.** Before a run creates or resumes a pod, the queue reads every running or starting pod on the account (`gpuCount` each, whoever started it) and the plan's limit (16 by default). If the run's GPUs do not fit, the run **waits**: state `waiting`, the stage says "waiting for GPU capacity: 16 of 16 GPUs in use on the account", and it asks again every minute, up to the same 12 hours as a card that is not free. The import is never stopped or failed for the limit.
2. **Pods just created count at once.** RunPod's list can lag, so a pod this process started less than 90 seconds ago counts until the list shows it; six runs in one tick do not all pass the check together.
3. **RunPod's own refusal is a wait, not a failure.** "plan allows N concurrent GPUs" and "limiting requests / Too Many Requests" put the run back to `waiting` with a retry time. N is learned from the message, so a plan with another limit is followed after the first refusal.
4. **API-format twins are not graphs.** `archival-083/api.json` was queued as a UI graph and failed "is not a UI graph". `api.json` (and `x_api.json`, `x-api.json`) are skipped when a round's graphs are listed.

5. **`handoff.json` is a manifest, not a graph** (it names the shot's UI graph and its `api.json` with checksums): it is left out of a round's graphs. **A graph the pod cannot convert falls back to its API twin:** when the pod's page returns no API graph for `<shot>__qc72.json`, the `api.json` beside it is queued as it is (it is already what ComfyUI queues); with no twin the failure stands. The twin is never queued as a graph of its own, so a shot does not run twice. (`qc72-v002`: 071, 077, 083, 084 failed on `handoff.json`, 093 on the conversion.)

6. **A file that is not a graph does not fail a task.** The older version queued `handoff.json` and `api.json` beside the real graph: the graph ran (Generations: done) while the task counted the extra files as failed (Imports: failed). Failures that say "is not a (UI) graph" are now left out of the failed count, so such a task is done, with the note in its events.

## Not done

- A setting for the limit (it is learned from RunPod's message, 16 until then).
- Counting serverless GPUs (the account API does not list them here).
- Stopping idle pods to make room: the person decides that.
