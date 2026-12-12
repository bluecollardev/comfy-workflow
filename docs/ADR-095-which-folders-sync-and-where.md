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

*Items 12, 13, 15 and 16 below are amended by the 2026-12-13 amendment (two sources, the plates in the folder structure, no Mapped Folders Too); read them with it.*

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

## Amendment 2026-12-13: two plates sources, the plates in the folder structure go with the sync

Lucas, after the 2026-12-12 amendment: "THE ONE mapped plates folder we have is for shared plates", "external plates and per round / shot plates should be
separate items", "if plates are in our folder structure when we sync, we sync them", "we don't need Mapped Folders Too; the Folders list determines what". It
replaces items 12 (one resolver), 13 (the exclusion as a gate), 15 and 16 of the amendment above. The pod side is unchanged and not flat: plates are
`/workspace/plates/<project>/<round>/<shot>/` (CANALV2-VOLUME-CONTRACT section 1, ADR-101 amendment 2026-12-13).

17. **Two sources, never one hiding the other** (`mounts.platesSources`, replacing `platesFolder`): the **custom Plates folder** (Default Configuration > Folders;
    plates on another drive or folder; its tree goes to `/workspace/plates`; unchanged: tick Plates in the Sync window, which is the yes, or `plates: true` plus
    `approved_by` for MCP and CLI) and **`plates` inside the mapped ComfyUI-Shared** (`<ComfyUI-Shared>/plates`; its tree goes to `/workspace/plates` too). The plates
    row of `folderRows` is the custom folder alone (`local` empty when unmapped, however ComfyUI-Shared is mapped; `local_from` is `mapped` or empty). A third place,
    the `plates` folders in rounds and shots, is read from the disk (`platestree.inRounds`, item 18). If the Plates folder is mapped to `<ComfyUI-Shared>/plates` itself
    it is one folder and one source. `PLATES_ROOT` for a runtime on this PC is still one folder (a runtime has one plates mount): the custom one, else `<ComfyUI-Shared>/plates`
    once it is there. A required Plates folder is not missing while ComfyUI-Shared is mapped.
18. **Plates inside the structure go to the same place on the pod by their own path.** A `plates` folder in a round or a shot below `<ComfyUI-Shared>/workflows` maps to
    `/workspace/plates/<its parent's path below workflows/>/`:
    `workflows/<project>/<round>/plates` -> `/workspace/plates/<project>/<round>/`, `workflows/<project>/<round>/<shot>/plates` -> `/workspace/plates/<project>/<round>/<shot>/`.
    Because the pod path is the folder's own path, the project, round and shot keys are the ones the graphs and the outputs use (an older round that sits flat,
    `workflows/<round>/<shot>/plates`, goes to `/workspace/plates/<round>/<shot>/`). One step each, key `comfy-shared/plates/<that path>`; `<ComfyUI-Shared>/plates` is the step
    `comfy-shared/plates`. The ComfyUI-Shared step (and the graphs step) leaves all of them out of its own copy (`/plates/`, `/workflows/<round>/<shot>/plates/`, anchored; a
    sub-stream takes the anchored patterns below its folder, `syncrun.streamExcludes`), so nothing lands under `comfy-shared/`. **Both ways:** a pull of `plates` brings
    `/workspace/plates/` into the custom folder (else `<ComfyUI-Shared>/plates`) without the parts that have a plates folder of their own here, and each of those parts into its
    folder; a pull never makes a plates folder inside a round or a shot.
19. **They ride with the sync; the yes is the click or the name.** The v1.11.22 exclusion (`/plates/` leaving the plates behind unless ticked, with a yes) is replaced:
    the plates inside ComfyUI-Shared are steps of the ComfyUI-Shared sync, no Plates tick needed. The Sync window sends `plates_inside_yes` (its Start is Lucas's own
    click; it is never a yes to a removal, which stays `approved_by`); MCP and CLI callers give `approved_by`, and without it the plates inside ComfyUI-Shared are left
    out of that push with a warning (`skip comfy-shared/plates: ...`). A copy before a run, or one with folders of its own, has no yes and leaves them out as before. A push whose
    `only` names folders without `comfy-shared` carries none of them; `only: ['comfy-shared/plates']` carries only them. A files-list (`paths`) sync and Auto Sync's
    file watcher never name a file in a round's or a shot's plates folder (`platestree.INSIDE`; `validatePaths` refuses it). The shared plates and the rounds' plates have one
    switch, `sync_folders['comfy-shared/plates']`, on until turned off. The contract's "a sync never carries it" is gone.
20. **Auto Sync pushes the mapped folders by the Local PC card's switches and nothing else.** The `folders` flag ("Mapped Folders Too") is removed from the settings, the gates,
    `autosync.set` and `setVolume` and the docs; an old stored `folders` (or the 1.9.0 `plates`) key is read and ignored (no migration: every stored setting had it on). One answer
    for the card, Sync and Auto Sync (`mounts.folderSwitch`): the folder's own `sync_folders` entry, else the project and ComfyUI-Shared on, the Plates folder and custom folders
    off. **How the inconsistency ended up:** the card showed the Plates switch off (`DEFAULT_ON` was the project and ComfyUI-Shared), Sync needed the tick, but Auto Sync's `mappedFolders`
    treated a folder with no entry as on (`!== false`) and the flag defaulted on, so a mapped Plates folder (and a mapped custom folder) was watched and pushed while the card said off.
    Now a folder is pushed exactly when the card shows its switch on. Auto Sync does not move the plates inside ComfyUI-Shared (its plates folder, a round's or a shot's):
    it carries only the mapped folders, and ComfyUI-Shared by its own watchers (input, models, workflows) by file path.
21. **The Local PC card** lists, in this order: Project, **Plates** (the custom folder: always listed, its path or "Not mapped: set it in Default Configuration > Folders", "client material:
    ticking Plates in the Sync window is the yes", switch `sync_folders.plates`, off until turned on), **ComfyUI-Shared** with its six entries, the sixth being the **plates inside it**
    (own path `<ComfyUI-Shared>/plates`, "not there yet" when missing, "plus N in rounds and shots", switch `sync_folders['comfy-shared/plates']`), then the custom folders. The payload
    carries `plates_in_shared` ({ path, exists, in_rounds }); the MCP `get_configuration` shows it too.

**Assumptions** (not spelled out; changeable): (a) plates in rounds and shots are looked for below `<ComfyUI-Shared>/workflows` only, at one to three folders down
(`<round>`, `<project>/<round>` or `<round>/<shot>`, `<project>/<round>/<shot>`), not in `input/` or `output/`; (b) one switch covers `<ComfyUI-Shared>/plates` and the
rounds' plates, as the Local PC card has two plates items; (c) the plates inside ComfyUI-Shared default to on for Sync, off for Auto Sync (it never moves them); (d) a pull
puts the pod's `/workspace/plates` into one home, the custom folder when mapped, else `<ComfyUI-Shared>/plates`; (e) Auto Sync's folder push now needs a switch for custom folders
as well (a mapped custom folder, such as Custom Nodes, was pushed before with no entry); (f) a "Copy From a Source" (`sourcesync`) still lands plates in one folder, the custom one else
`<ComfyUI-Shared>/plates`, not in rounds.

## Unchanged

Plates and anything leaving this PC keep their named yes. Nothing is deleted or overwritten by a
sync. Model weights are never downloaded. Paths into `projects/desktop/` are never a pull
destination.

## Assumption

"Default paths" means both columns, this PC and the pod.
