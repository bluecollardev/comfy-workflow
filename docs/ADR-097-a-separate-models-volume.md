# ADR-097: A separate volume for models

Status: proposed, waiting for the owner's choice. Date: 2026-12-08.

## Asked

A separate RunPod network volume, only for models, that cannot be deleted in the UI.

## What exists

The **Shared** volume (`set_shared_volume`, the button in Volumes): marked Shared, the target of model
downloads, and its deletion is refused while it is marked. No volume is marked on our Mac today.
The mark is ours only: RunPod's own console can still delete the volume.

## The constraint

A pod mounts **one** network volume, in its own datacenter (ADR-042). A pod working on the production
volume therefore cannot read models that sit only on another volume. The separate volume can be the
protected **master**, with models copied onto each working volume (Clone and the volume sync already
copy between volumes; it costs the storage twice and a pod's time).

## The goal

Owner, same day: this keeps things off the main volume. So models must not be copied onto it.

## Options

1. **Models volume, fetched to the pod's own disk (recommended, not yet proven):** mark the models
   volume Shared; a pod mounts the working volume and, at start, reads the models it needs from the
   models volume over RunPod's S3 API onto its container disk. Nothing lands on the working volume.
   Costs: start time for every new pod, a bigger container disk, both volumes in a datacenter with the
   S3 API. Transfer speed has to be measured before building.
2. **Protected master, copied to working volumes:** simple, but the models take space on the working
   volume again, so it does not meet the goal.
3. **Mark only:** one volume for work and models, protected from deletion. Does not meet the goal.

Whichever is chosen: refuse Erase and file deletion on the models volume too, and do not let an MCP
call clear its mark.

Creating a volume spends money each month and waits for a yes with a size and a datacenter.
