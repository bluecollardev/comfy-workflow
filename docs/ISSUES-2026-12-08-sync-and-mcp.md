# 2026-12-08: outputs not arriving on this PC, and agents going around the MCP

Reported: the client's agents sync by themselves instead of through our MCP, and assets are not
arriving on the client operator's PC. Tested on our Mac only. **The operator's PC has not been
examined**: its version, settings and logs are unknown, so nothing below is proven for it.

## Found on our Mac (v1.11.9)

| # | Finding | Evidence |
|---|---|---|
| 1 | Auto Sync is paused for everything | `auto_sync status` answers `paused: true` |
| 2 | The volume's own Auto Sync is off; the only pod entry that is on belongs to a deleted pod | `autosync.json`; History "is not in RunPod any more: auto sync skipped" |
| 3 | A queued **workflow** run raises no Generated event, so the rule "Generated to This PC" never fires for it | only `renders.ts` calls `localcopy.onEvent('generated', ...)`: render jobs |
| 4 | Whole output folders on the volume are missing under ComfyUI-Shared/output | volume listing against the local folder (the two production folders) |
| 5 | Since v1.11.9, Import Rounds starts with Sync To This PC off, over every saved setting | ADR-094 |
| 6 | A plan for an empty folder fails with "aws exited 1" instead of saying it is empty | `source_sync plan` |
| 7 | RunPod answered 429 (rate limited) during the test; the cause is not known | `rate_limited` on every MCP answer |
| 8 | The agent shell guard is off here, and its patterns do not catch `rsync`, `scp` or `ssh` to a pod | `agent_guard_status`; `.claude/hooks/guard-bash.sh` |

A pull asked for by hand (`source_sync`, volume to this PC) of 11 DPX files, 498 MB, was started to
test the transport itself; the result is in the log below.

## What follows

- [ADR-095](ADR-095-which-folders-sync-and-where.md): choose and change folders, sync before a job, and raise Generated for workflow runs.
- [ADR-096](ADR-096-blocking-mcp-tools.md): block MCP tools.
- Ask for from the operator's PC: app version, Connect > MCP, Auto Sync state, History and app logs.

## Log

- 2026-12-08, hand pull of `output/chunk_proof/hadal_p10`, volume to this PC, no pod: **worked**.
  11 of 11 files, 497,682,470 bytes, about 20 seconds, none failed. So the transport and the
  ComfyUI-Shared mapping work on our Mac; what is missing is the trigger (findings 1 to 3).
  Not tested: Auto Sync itself (left paused), a Generated event from a real run, and the operator's PC.
- 2026-12-08 22:59 +07, real pod test asked for: **not run**. RunPod's API refuses us (429,
  `retryAfter` 29179 s counted from 22:53 +07, so about 07:00 on 12-09). No pod or volume was made.
  The app caps that wait at one hour (`ratelimit.ts`), so it shows 23:53 and will ask again early.
  The volume's S3 API still answers.
- Same time, model listing: several `.safetensors` / `.gguf` files on the working volume are only
  110 to 124 bytes (under `clip_vision`, `controlnet`, `diffusion_models`, `vae`), so they are not
  real weights. Nothing was changed or deleted.

## Real pod test, to run when RunPod allows

1. A small test models volume in EU-RO-1 (50 GB, about USD 3.50 a month), marked Shared.
2. One small set of weights on it; measure a pod's transfer from it to its container disk (ADR-097 option 1).
3. One short generation on a pod of the working volume, with the ADR-095 build: Generated fires and
   the output arrives on this PC.
4. Save the pod's log, then delete the pod. The volume is removed only on a named yes.
