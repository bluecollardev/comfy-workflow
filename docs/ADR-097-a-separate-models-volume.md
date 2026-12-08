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

## Options

1. **Protected master (recommended):** create a models volume, mark it Shared, copy to working volumes
   as needed. To build: refuse Erase and file deletion on it too, say "Models" in the UI, and do not
   let an MCP call clear the mark.
2. **Mark only:** keep one volume for work and models and protect that one from deletion.

Creating a volume spends money each month and waits for a yes with a size and a datacenter.
