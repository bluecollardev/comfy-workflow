# ADR-087: GPUs per pod, and what a run that runs out of memory does

**Date:** 2026-12-07
**Status:** Accepted; built (`libs/core/src/queue.ts`, `ImportRoundModal.vue`, `QueueModal.vue`). Not yet run on a pod.
**Related:** ADR-038 (the queue), ADR-056 (RAM comes with the GPU count; one ComfyUI per GPU).

## Context

Lucas: "not only choose how many pods in import rounds, but also enable multiple gpus eg 4x if render fails". The queue already stepped 1x, 2x, 4x after an out-of-memory failure on some cards, with no way to see or change it, and priced a multi-GPU pod as one GPU.

## Decision

1. **Import Round(s)** has *GPUs Per Pod* (1x, 2x, 4x), a per-shot override, and *If A Run Runs Out Of Memory*: **Step Up Automatically** (default, up to 4x), **Go Straight To The Maximum**, or **Stop And Ask Me**. It shows the GPUs and dollars an hour as asked and if every pod stepped up, and warns past the account's GPU limit.
2. **With that choice stated**, a step is more GPUs of the same card, for any known card, and stops at the maximum: no change of card by surprise. A caller that states nothing (older imports, MCP without `on_oom`) keeps the ADR-056 ladder.
3. **Only memory failures** are retried by themselves.
4. **Queue:** a failed, held, interrupted or cancelled run has *Retry With 2x / 4x GPUs*, which says the price an hour first, and warns when memory was not the reason. A waiting multi-GPU run has *Use Nx Instead*. The pod it failed on is stopped if the queue started it and nothing else runs there; never deleted.
5. **A pod's price is the card's times its GPUs**, in the estimate, the spend and the cost cap (this was counted as one GPU before). A step past the cap is held.
6. A run asking several GPUs never takes a pool pod with fewer.
7. MCP: `import_round(s)` / `plan_round_import` take `gpu_count`, `gpu_counts`, `on_oom`, `max_gpus`; `queue_task` has `gpu_options` and `gpus`.

## A volume that does not take writes (added 2026-12-07)

`nf-v030` runs failed with EXR "Failed to write pixel data" and DPX "Could not read header" (0-byte files). These are named as a storage failure, not memory (`failures.STORAGE_FAILURE`), and after two of them an import's waiting runs are held: no more pods are started until someone looks.

## Not done

- A retry runs each unfinished graph from its first frame: windows already written are not reused.
- Slack job messages do not name the GPU count.
- The estimate does not credit extra GPUs with shortening a run (not measured).

## Amendment, 2026-12-07 (v1.11.7)

- A GPU change on a run that has no pod keeps the whole card list, in order. Only a run that already ran on a card is narrowed to that card.
- A run with chosen cards first takes an idle **running** pod named for its round, with one of those cards and enough GPUs; stopped pods and other rounds' pods are not taken.
- When every card of a list answers "none free", runs of that round asking the same list and count wait for 45 s without asking again.
- Use 1x For All Waiting changes every waiting multi-GPU run except those moved up after running out of memory.

