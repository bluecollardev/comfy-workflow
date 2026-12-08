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

## Which folders, and where ([ADR-095](ADR-095-which-folders-sync-and-where.md))

- **The list:** Default Configuration, Folders: the path on this PC, the path on the pod and a Sync tick (`sync_folders`) per folder; ComfyUI-Shared also by
  subfolder (`sync_shared` up, `pull_shared` down). A folder with no tick saved: project and ComfyUI-Shared on, the others off.
- **Pod paths:** project, plates and your own folders can be moved under the mount path (`containers`). `PROJECT_ROOT`, `PLATES_ROOT`, `COMFY_LINKS`,
  the sync and Download To This PC follow. ComfyUI-Shared and custom_nodes are fixed: the pod image and the app's reading of the volume expect them there.
- **For one pod or one import:** the new-pod form and Import Rounds (step Folders And Sync) show the same list. Changes are never written to the Default
  Configuration. A pod made with changes keeps them as its own configuration.

| Copy | When | What it does |
|---|---|---|
| Sync Before The Run (Import Rounds) | Before the first run of the import | This PC to the volume over S3. Sends only names that are not there; overwrites and deletes nothing. The runs wait. If it fails they are held; Retry the copy |
| Sync Before The Run (new-pod form) | Before the pod is created | The same copy, with Cancel Copy. No pod is made unless it finishes. Needs a network volume with RunPod's S3 API |
| Generated after a workflow run | When a run finishes (queued or started by hand) | The files the finished graphs wrote go where the Generated rules say. A storage Push To Storage already took is skipped. Sync To This PC off: no copy here |

Plates go only when ticked and with a named yes. A ticked folder that is mapped but missing on this PC fails a Sync Before The Run. If the volume cannot be
listed, that copy sends nothing. Nothing is ever pulled into `projects/desktop/`, also not through a link that leads there. Generated is not raised for a
cancelled run or a dry run. A changed pod path takes letters, numbers and `. _ - + @ ,` (no spaces). A Sync Before The Run, or a sync with its own `folders`,
is refused when the plates folder and a folder it would copy are inside one another and plates have no yes.

## Where outputs land on this PC

`ComfyUI-Shared/output`, unless an **Output Folder** is set (`output_folder`; Default Configuration, Folders, or for one pod or import). Sub-folders are
kept: `comfy-shared/output/a/b` on the volume lands in `<Output Folder>/a/b`.

| Route to this PC | Which Output Folder |
|---|---|
| Sync of `output`, window or MCP `sync` | the run's `folders.output`, else the pod's, else the saved one |
| CLI `pull` | the saved one |
| Auto sync | the pod's, else the saved one |
| Generated rules after a run, from the volume or back from a storage | the run's, else the pod's, else the saved one |
| Render pulls | the job's, else the pod's, else the saved one |
| Approved and Published events, Download To This PC | the saved one (a destination typed by hand wins) |
| Save in the Outputs window | the pod's, else the saved one |
| Save in Explore and in a volume's files | the saved one |

A set folder that is not there (drive unplugged) gets nothing, is not made again and is not replaced by the default. Changing the setting moves nothing;
the app keeps reading the folders used before. A push still reads `ComfyUI-Shared/output`. Pods write where they always did.

Detail: [ADR-046](ADR-046-auto-sync-and-the-volume-change-feed.md), [ADR-067](ADR-067-sync-source-and-targets.md),
[ADR-069](ADR-069-sync-rules-per-event-destinations.md),
[ADR-072](ADR-072-this-pc-as-an-event-destination.md).
