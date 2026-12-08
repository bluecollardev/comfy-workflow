# Decisions, 2026-12-08

## Decided by the owner

| Decision | Where | State |
|---|---|---|
| Release v1.11.9 | CHANGELOG | Released |
| Depth in "ViT packets" (the client's suggestion) is good to have | NEXT-STEPS | Not scheduled; meaning not confirmed with the client |
| Clear the working passes after a successful shot, as its own patch | this page | Not started |
| Be able to block off any MCP tool from Connect > MCP | ADR-096 | Being built |
| Change default paths; folder overrides on new pod and Import Rounds; choose which folders sync; sync before new jobs | ADR-095 | Being built |
| Build these with two subagents, tested thoroughly | | Running |
| A separate store for models that cannot be deleted in the UI, keeping them off the main volume | ADR-097 | Requirement only; the design is open |
| Test the models store and a generation on a real pod | ISSUES-2026-12-08 | Waiting: RunPod refuses our requests |

## Proposed by Claude, not yet confirmed

- Clearing the working passes is off by default until the client agrees to the deletion; `depth`, the
  report, frames and weights are never removed.
- Import Rounds gets four steps, with "Folders And Sync" third. Being built this way.
- Models in a separate Wasabi bucket, fetched with signed links, so no keys reach a pod.

## Open

1. (Settled: a separate Wasabi bucket, set up; ADR-097.)
2. (Settled, see below.)
3. Release order: the cache clearing alone first, or together with ADR-095 and 096.
4. Turn Auto Sync back on (it is paused on our Mac).
5. The reports and availability files stay staged and uncommitted while the repository is public.

## Settled later

- Test pod and key: asked about the risk of the account-wide S3 key on a pod, the owner answered
  "i don't care". Taken as a yes for the test as described: the one existing key, one temporary test pod,
  sent over SSH and not saved there, read only from the models volume, with a 50 GB test volume.
  It is not a decision to keep keys on working pods. Waiting for RunPod to accept requests.
- Models store: a separate bucket, set up (ADR-097). The 50 GB RunPod test volume is therefore not
  needed unless a speed comparison is wanted, and the test needs no S3 key on the pod.
- Later still, replacing the bucket choice above: models go on a RunPod volume in the same datacenter
  as the pods (ADR-097). Open: its size.
- Models volume size: "whatever our current requirement is plus 250GB". Current model files are about
  400 GB, so **650 GB** in EU-RO-1, about USD 45.50 a month. To be created when RunPod accepts requests.
