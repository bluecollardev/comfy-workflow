# ADR-095: Which folders sync, where they are, and syncing before a job

Status: accepted, being built. Date: 2026-12-08. Findings: [ISSUES-2026-12-08](ISSUES-2026-12-08-sync-and-mcp.md).

## Context

The owner asked: to change the default paths; to have every folder path of Default Configuration on
the new-pod form and in Import Rounds, with overrides; to choose which folders sync in the Folders
section and in Import Rounds; and to sync them before new jobs. Outputs of queued workflow runs also
never came to this PC.

## Decision

1. **Default paths are editable.** In Default Configuration > Folders every folder row (built-in and
   custom) has an editable path on this PC and path on the pod. The links and the pod environment
   (`PROJECT_ROOT`, `PLATES_ROOT`, `COMFY_SHARED`, `COMFY_LINKS`) follow the pod path. A saved
   configuration without the new values behaves as before.
2. **Each folder row has a Sync tick**, using the existing `sync_folders`; ComfyUI-Shared also shows
   its subfolders (`sync_shared` up, `pull_shared` down).
3. **The new-pod form and Import Rounds show the same folder list**, pre-filled from Default
   Configuration, with per-pod or per-run overrides of paths and ticks. An override never changes the
   saved default.
4. **Import Rounds gets a fourth step, "Folders And Sync"**, between Choose Shots and Configure
   Deployment. Sync To This PC and Push To Storage (ADR-094) move there. Its choice **Sync Before The
   Run** copies the ticked folders up and the run's tasks wait for it; a failed copy holds the run and
   says why. The new-pod form offers the same sync before the pod takes work.
5. **A finished workflow run raises Generated** for the folders it wrote, so the sync rules apply to it
   as they do to render jobs. A run with Sync To This PC off stays held (ADR-094).
6. A plan for an empty folder says it is empty.

## Output Folder on this PC

Added 2026-12-09 on the owner's request: "an optional output folder (default comfy shared) that we can
set things to".

7. **An optional Output Folder**, `output_folder` in the configuration: Default Configuration >
   Folders, with its own value on the new-pod form, in Folders And Sync and in a pod's own
   configuration. Empty or absent means `ComfyUI-Shared/output`, as before. The screens show the folder
   in use and the free space of its drive.
8. **Every route that brings outputs down writes there**, keeping the sub-folders: Sync of `output`
   (window, MCP, CLI), Auto sync, the sync rules from a volume or a storage, render pulls, Download To
   This PC, and Save in the Outputs, Explore and volume file windows. A destination typed by hand wins.
9. **A set folder that is not there is never made again and never replaced by the default.** Nothing is
   copied and the reason is shown, so an unplugged drive does not fill the system disk.
10. **Readers look in every output folder**: the one in use, the saved one, `ComfyUI-Shared/output` and
    every Output Folder used before (listed in `output-folders.json` beside `mounts.json`). This covers
    the Outputs window's Local source and playback, Publish, auto-publish reviews, auto-generate, local
    renders and their proxies. With the same name in two folders the one in use wins.
11. **Refused as an Output Folder:** a relative path, `/`, the home folder, a file, anything holding or
    inside `projects/desktop/` or plates, the project folder or a folder holding it, ComfyUI-Shared or a
    folder holding it, and ComfyUI-Shared's `input`, `models`, `node-packs`, `custom_nodes`,
    `workflows` and `temp`.

Changing the setting moves and removes nothing. Where pods write on the volume does not change.

Not covered:

- A push of `output` (and Auto sync's push) still reads `ComfyUI-Shared/output`, and a ComfyUI running
  on this PC still writes there.
- A per-run Output Folder on a pod that already exists does not move that pod's Auto sync, which
  follows the pod's own configuration. Approved and Published events and Download To This PC have no run
  and use the saved folder.
- A "copy what is already there" pull after a change downloads again into the new folder.
- The Storage window's This PC entry still shows ComfyUI-Shared, and auto-publish names only the folder
  in use in what it says it watches.

## Amendment 2026-12-12: the plates are in ComfyUI-Shared unless a Plates folder says otherwise

Lucas, on the Local PC card: "should have plates too"; then "this is plates from another custom drive
or folder if necessary"; then "but we need plates from our comfy ui shared too".

12. **One place decides where the plates are on this PC** (`mounts.platesFolder`): the Plates folder
    mapped in Default Configuration > Folders when one is set, else `plates` inside the mapped
    ComfyUI-Shared (`<ComfyUI-Shared>/plates`), else nowhere ("Not mapped"). The mapped Plates folder is
    now only the override, for plates that live on another drive or folder; with none set, Up and Down
    work from the default with no extra mapping. Every reader uses it: the folder rows the screens read
    (`local` is the folder in use, `mapped` what was set, `local_from` is `mapped` or `comfy-shared`),
    push and pull planning, the Up and Down lists, Download To This PC, the Output Folder checks (it
    cannot be inside the plates folder), and `PLATES_ROOT` for a runtime on this PC (the core's `localEnv`
    and `apps/comfy-app/mounts-env.sh`: the default folder only once it is there). A required Plates folder is not missing while ComfyUI-Shared is mapped.
13. **The pod does not change.** The volume's plates stay at `/workspace/plates` (volume root `plates/`,
    movable with the pod path), never under `comfy-shared/`. So the ComfyUI-Shared copy leaves the plates
    folder out (`/plates/`, on that step) whenever the plates folder is inside it, by default or mapped
    there: it would otherwise land in `comfy-shared/plates/` and go without the yes. The Sync window's list
    of folders to leave out does not offer it under ComfyUI-Shared.
14. **Missing folders.** A pull of plates into `<ComfyUI-Shared>/plates` makes the folder when it is not
    there, but never ComfyUI-Shared itself (an unplugged drive gets a warning, as with the Output Folder,
    item 9). A push with that folder missing skips plates with a plain warning, in a copy before a run
    too; a Plates folder that was mapped and is missing still fails a strict run. With neither mapped
    the Up and Down lists say so and plan nothing for plates.
15. **The named yes is unchanged.** In the app's Sync window ticking Plates is the yes; MCP and CLI
    callers still give a named `approved_by`. Auto sync's ComfyUI-Shared watchers and pulls never carry
    plates. The folder watchers of "Mapped Folders Too" (ADR-074) push a mapped Plates folder as before
    and push `<ComfyUI-Shared>/plates` only when its switch on the Local PC card is turned on: a folder
    nobody chose is not sent by itself. Binc's mirror is never written (a ComfyUI-Shared inside it
    gets no plates pull).
16. **The Local PC card** lists the plates as the sixth entry of the ComfyUI-Shared group, with the folder
    in use ("custom folder" when it is the mapped one) and the old "Not mapped" text when neither exists;
    there is no separate Plates row. Its switch is still the plates folder's own Sync switch
    (`sync_folders.plates`), not a ComfyUI-Shared list. Default Configuration > Folders says the Plates
    field is only needed for another drive or folder, and its empty field names the default path.

## Unchanged

Plates and anything leaving this PC keep their named yes. Nothing is deleted or overwritten by a
sync. Model weights are never downloaded. Paths into `projects/desktop/` are never a pull
destination.

## Assumption

"Default paths" means both columns, this PC and the pod.
