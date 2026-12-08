# Decisions, 2026-12-08

## Decided by the owner

| Decision | Where | State |
|---|---|---|
| Release v1.11.9 | CHANGELOG | Released |
| Depth in "ViT packets" (the client's suggestion) is good to have | NEXT-STEPS | Not scheduled; meaning not confirmed with the client |
| Clear the working passes after a successful shot, as its own patch | ADR-098 (next patch) | Built, off by default |
| Be able to block off any MCP tool from Connect > MCP | ADR-096 | Built |
| Change default paths; folder overrides on new pod and Import Rounds; choose which folders sync; sync before new jobs; an optional Output Folder on this PC | ADR-095 | Built |
| A separate store for models that cannot be deleted in the UI, keeping them off the main volume | ADR-097 | Volume created; the app does not use it yet |
| Test the models store and a generation on a real pod | ISSUES-2026-12-08 | Not run: RunPod's pod queries are refused until its daily allowance resets |

## Open

1. Whether the client agrees to the working passes being deleted, before the switch is turned on for their shots.
2. Turn Auto Sync back on (it is paused on our Mac).
3. The reports and availability files stay uncommitted while the repository is public.

## Models store

- A RunPod network volume in the pods' datacenter (EU-RO-1), 650 GB (the current model files, about
  400 GB, plus 250 GB), about USD 45.50 a month. Created 2026-12-09, empty.
- A pod test of it may use the existing S3 key on one temporary test pod, sent over SSH, not saved there,
  reading only from the models volume. That is not a decision to keep keys on working pods.
