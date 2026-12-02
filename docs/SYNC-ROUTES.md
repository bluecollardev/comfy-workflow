# Sync routes: what copies where, and when

After 1.8.0 (not released). A route is either **on change** (Auto Sync) or **on an event** (Generated, Approved, Published, seen by the app itself).
The app must be running for any of this.

A volume row has one **Auto Sync (On Change)** switch at the top of each column, and it follows what is ticked in that column. Push on: new and changed
files go to every destination ticked under Push (This PC, storages). Pull on: This PC's changes come up.

| From | To | Trigger |
|---|---|---|
| This PC | Volume | On change (volume's Pull switch) |
| Volume | This PC | On change (volume's Push switch, This PC ticked), or an event |
| Volume or pod | Storage | On change (volume's Push switch, storage ticked), or an event |
| Storage | This PC | After the app has put files in that storage (This PC row ticks) |
| Storage | Volume | **not built** |
| Volume | Volume | **not built** |

The row's sync button is green when Auto Sync moves files for it, yellow when it syncs on events only.

## What each route carries

- **On change, This PC to volume:** the folders in `sync_shared` (default `input`, `models`, `workflows`), except `models`, which is never pushed. `output` is not in
  the default, so editing a render in ComfyUI-Shared/output sends it nowhere.
- **On change, volume to This PC:** the folders in `pull_shared` (default `output`). A pull over 5 GB waits for approval. A file changed on both sides is
  a conflict and is not overwritten.
- **To a storage on an event:** the event's files. A pod's file over 5 GB is not uploaded. A file already there at the same size is skipped.
- **To a storage on change:** `output` only, and only what changes after the switch is on. Changes are noticed when the volume is checked, about every
  5 minutes for ComfyUI's own outputs. Sent from a running pod; with none, or over 5 GB, through This PC. A rewritten file is sent again.
  There is no size approval step.
- **Storage to This PC:** fires only when the app itself has put an event's files in that storage. For files put there by anything else, use Pull Now.

All of these only add or update files; none deletes. Event copies never carry model weights.

Detail: [ADR-046](ADR-046-auto-sync-and-the-volume-change-feed.md), [ADR-067](ADR-067-sync-source-and-targets.md),
[ADR-069](ADR-069-sync-rules-per-event-destinations.md),
[ADR-072](ADR-072-this-pc-as-an-event-destination.md).
