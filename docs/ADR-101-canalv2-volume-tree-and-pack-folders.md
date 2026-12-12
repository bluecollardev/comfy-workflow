# ADR-101: The CANALV2 volume tree, the pack lifecycle folders and the v050a round

Status: decided 2026-12-12 in chat; adapters built and tested, not released. Bryn has staged a round and a pack release on the volume (below). The contract
is [CANALV2-VOLUME-CONTRACT.md](./CANALV2-VOLUME-CONTRACT.md).

## Asked

Lucas, 2026-12-12: "make binc and my system work", then a structure "more project based", then "finalize contract" and "make sure adapters work with this".
Bryn Cadman, same day: "I'll use canalv2 as the project folder under /workspace/comfy-shared/ and follow this layout for new staging". On the pack folders
(Lucas: "can you clarify these"): they have a `_` "so they are a staging area when you need to fix a node but need to upload it with the same name"; the
pack's node files live in its root ("the comfy nodes do"). Lucas on output: "outputs per round with same feel".

## Decision

- **One tree, project first.** Under `/workspace/comfy-shared/`: `workflows/canalv2/<round>/<shot>/`, `input/canalv2/`, `output/canalv2/<round>/<shot>/`,
  `node-packs/canalv2/<pack>/`, and `models/<comfy folder>/` with no project folder, plus `.journal/`, `temp/` and `output_scripts/` as runtime. Graphs may
  reference any relative path below `input/canalv2/` and `output/canalv2/`; the app carries those paths and rewrites nothing inside a graph.
- **Output mirrors workflows, round for round:** `output/canalv2/<round>/<shot>/` has the same round name and shot folders as
  `workflows/canalv2/<round>/<shot>/`. The app's output lookup follows the round name for that reason.
- **A pack is one folder with its node files at the root, and its lifecycle folders inside it:** `node-packs/canalv2/<pack>/_incoming/` (a fixed copy or a
  release waiting to go live), `_library/` (older versions of this pack) and `_superseded-<date>/` (what a fix replaced, parked, never deleted). They are for
  a node-level revision under the same name. Nothing in them is loaded: the loader links `<pack>/` once and does not look inside it.
- **v051 is migrated, not edited:** the hash-verified v051 stays; the revised GUI/API pairs go in a new round with their inputs, outputs and caches rebound to
  the new layout (the Carter graph read `input/canalv2-production/...` and wrote `output/canal-dec11-nonnf-v051/...`; moving its JSON alone would have left
  those bindings). Bryn rebinds and checks that the GUI and API forms resolve the same paths. The chat called the round v051a.
- **Existing content stays where it is** (Binc's rule: nothing overwritten, moved, renamed or deleted): about 80 flat rounds, about 50 older pod and QC rounds
  under `workflows/canalv2/<round>/nf-NN/`, `input/canalv2-production/`, and the 47 old packs in a scanned folder.

## What Bryn staged (read on the volume, 2026-12-12; no file written by us)

- **`workflows/canalv2/v050a/`**: one round, 79 shots (49 NF, 30 non-NF), each `<shot>__v050a.json` with an `_api.json` twin, no variant, and a
  `round_manifest.json` beside the shot folders. The round is named **v050a**, not v051a; the pack is v051. Bryn reports hash readback passed on all 79 pairs.
- **`node-packs/canalv2/ComfyUI-CanalV2-v051/_incoming/`**: `ComfyUI-CanalV2-v051.zip` (377,818 bytes) and `Pack_manifest.json` (8,807). The pack folder has no
  `__init__.py`, so nothing is loaded; unpacking it is the next step.
- **`input/canalv2/`**: `05_shots` and `contracts`. `output/canalv2/` does not exist yet (no job has run).
- Dispatch is on hold: 110 input paths still need their `COMFY_LINKS` links applied and verified inside a worker.

## Why the Manager's dry plan listed 49 of 79 shots

The released app described `canalv2/v050a` with `nf-rounds-layout`, which lists NF shots only: it printed "not an nf shot (out of scope for this adapter); ignored"
for each of the 30 other folders, and warned that every name is not `nf-NN_graph_<ver>_<tag>.json`. The non-NF graphs are on the volume and were never in
scope for that adapter. `canal-release-rounds-layout` as first written would not have helped: it required `<shot>__<variant>__<round>.json`, and Bryn's names
have no variant.

## What was built (tested, in the working tree, not released)

- **`canal-release-rounds-layout`** reads `<shot>__<variant>__<round>.json` and `<shot>__<round>.json` (when the part after `__` is the round's own name),
  counts every shot, leaves the `_api` twins and `round_manifest.json` out, and leaves the older pod rounds to `nf-rounds-layout`. A test lays a round out
  as v050a is and checks the app picks it and lists all shots; with `nf-rounds-layout` named, it lists the NF shots only, as Bryn saw.
- **`canal-release-rounds`** plans a staged release into `workflows/canalv2/<round>/<shot>/` (NF names kept, NonNF renamed on copy to
  `nonnf-<ver>/<shot>/<shot>__main__nonnf-<ver>`) and the pack's ZIP and `Pack_manifest.json` into `node-packs/canalv2/<pack>/_incoming/`, where `<pack>` is the
  ZIP's name without `.zip` (the folder Bryn used). The ZIP is copied, not unpacked. `<ver>` is `vNNN` or a re-cut `vNNNa` (`__v051a.json` names were refused
  before). The manifest goes with the ZIP only when the release has exactly one.
- **Output lookup for a round under a project folder.** `startPrefix` (outputsources) looked for `output/<top>/<round>/` with the round as the listing names it,
  `canalv2/<round>`, and found nothing; it now takes the first part as the project folder. Plain round names behave as before. Whether the app's fallback
  (reading a round's graphs) already covered this on the real volume was not checked.
- `libs/core/tests/canalvolume.test.ts` lays a fake volume out as above and runs the app's own round listing, round description, output lookup and path checks.
- **The Manager recognises `CanalV2_vNNN[a]_OCIORead` and `_OCIOWrite`** as the OCIO nodes it already handles (`libs/core/src/ocionodes.ts`): chunking in both
  graph formats, the preflight and the colour reader all go through one test. Basis: a v050a API graph read from the volume shows the v051 writer's and reader's
  inputs in the same order as the positions the Manager uses (writer: container 3, auto_range 8, first_frame 9, last_frame 10, start_number 11, source_start 12,
  output_folder 15, filename 16; reader: start_frame 5, end_frame 6). A prefix other than `CanalV2_vNNN` is refused. Nine of the eleven new tests fail when the
  recognition is switched off. Not proven on a worker.
- **Tried and removed:** a loader rule in `round-nodes.sh` skipping `_` folders under a project. It was written for a misreading of the tree (lifecycle folders
  beside the packs); they are inside the pack, where the loader does not look. Checked with the real script in a sandbox: a pack folder holding only `_incoming/`
  is not linked; unpacked, it links once with the three folders inside.
- Core suite and the fast gate pass (see CHANGELOG).

## Amendment 2026-12-12 (night): node packs per round, and plates

Decided (Lucas). It supersedes the pack path in the Decision above (`node-packs/canalv2/<pack>/`).

- **Node packs go per round:** `node-packs/<project>/<round>/<pack>/`, with `_incoming/`, `_library/` and `_superseded-<date>/` inside the pack, as before.
- **Plates follow the same shape:** `/workspace/plates/<project>/<round>/<shot>/` (its own read-only mount, so a sync never carries it): DPX frames, linked, never copied.
- The whole tree, with a filled example for `canalv2/v050a`: `docs/canalv2-expected-tree.json`.
- **Not built:** the pod loader `round-nodes.sh` reads `node-packs/<project>/<pack>/` and does not look in a round folder; the release adapter `canal-release-rounds` plans a pack's ZIP and manifest into `node-packs/canalv2/<pack>/_incoming/`; no link makes the graphs' plate path (`/workspace/comfy-shared/input/canalv2/plates/<shot>`) reach `/workspace/plates/...`. v051 as Bryn staged it, at `node-packs/canalv2/ComfyUI-CanalV2-v051/_incoming/`, is one level above where this puts it.

## Amendment 2026-12-13: plates in the folder structure go with the sync

Decided (Lucas): "if plates are in our folder structure when we sync, we sync them". It supersedes "(its own read-only mount, so a sync never carries it)" in the amendment above and
the contract's "a sync does not carry it". The pod side is unchanged: `/workspace/plates/<project>/<round>/<shot>/`, its own mount, never under `comfy-shared/`.

- **On this PC, a plates folder sits in the tree it belongs to:** `<ComfyUI-Shared>/workflows/<project>/<round>/plates/` is the round's, `<ComfyUI-Shared>/workflows/<project>/<round>/<shot>/plates/` the shot's, and
  `<ComfyUI-Shared>/plates/` is the shared one; the custom Plates folder (Default Configuration > Folders) is a fourth, outside the tree.
- **Mapping:** the pod path is the folder's own path below `workflows/`: `workflows/canalv2/v050a/plates` -> `/workspace/plates/canalv2/v050a/`, `workflows/canalv2/v050a/nf-41/plates` ->
  `/workspace/plates/canalv2/v050a/nf-41/`, `<ComfyUI-Shared>/plates/` -> `/workspace/plates/` (its own tree below it), the custom folder -> `/workspace/plates/` (today's behaviour). So the project, round and shot keys
  are exactly the ones the graphs (`workflows/`) and the outputs (`output/`) use, older flat rounds included (`/workspace/plates/<round>/<shot>/`). **Both ways:** a pull brings each part back into its folder.
  This is the better reading of section 1 the brief asked for: it needs no project or round table, and it cannot disagree with the workflows tree; it keeps the contract's project-first shape for new releases.
- **Built:** `platestree.inRounds` finds the folders; `sync.plan` makes one step each (`comfy-shared/plates/<path>`) and leaves them out of the ComfyUI-Shared and graphs steps; the pull planner reverses it. Tests: `libs/core/tests/platesfolder.test.ts`.
- **Not built (unchanged):** the link from the graphs' plate path (`/workspace/comfy-shared/input/canalv2/plates/<shot>`) to `/workspace/plates/...` on the pod; plates under `input/` are not recognised as rounds' plates; no pod has been asked to read them.

## Tension to settle

A fix uploaded under the **same name** changes the code of a pack that graphs were already cut against. The node-pack shape says a pack's code is never edited once
a graph is cut and a change is a new folder. With the folders inside the pack, the swap is: the fix waits in `<pack>/_incoming/`, the replaced code goes to
`<pack>/_superseded-<date>/`, the fix takes the root. That moves files, which Binc's rules forbid unless Binc says it is the intended path. A new version folder
(`ComfyUI-CanalV2-v051a`) avoids it. Until Binc says, the contract records the folders and nothing automates the swap.

## Not covered

- Unpacking a pack from `_incoming/` into the pack's root, and checking `Pack_manifest.json` against the files: by hand or by Bryn; no adapter does it.
- Whether the round is v050a or v051a (the volume says v050a; the chat said v051a).
- Where releases are staged: `/workspace/canal-release-staging/` is outside the tree, and a sync cannot carry it.
- Bryn's `manager-v051-aliases.patch` was not available and was not used (see the Manager change above). Originals as uploaded, with the source's directory structure mirrored in `_incoming/`, and a mapped (absolute to relative) copy in the normal folders: decided by Lucas, not built beyond the ZIP and manifest.
- A worker has not been asked to list the v051 classes, the 110 input links are unverified, and no proof shot has run (a pod costs money and needs a named yes).
- The running MCP server and the released app still use the old adapters: the 79-shot listing appears only after the next build.

## Amendment 2026-12-13 (late): the loader and the adapter follow the per-round packs

What the 2026-12-12 night amendment listed as "Not built" is built now, after the v051a runs were refused on a pod ("Node 'Read numbered source plates' not found", node #102 = `CanalV2_v051_ReadSequence`): Bryn had staged `node-packs/canalv2/v051a/ComfyUI-CanalV2-v051/` (the pack, unpacked) and the loader never looked in a round folder.

- **`round-nodes.sh`** links `node-packs/<project>/<pack>/` and `node-packs/<project>/<round>/<pack>/` (a pack is a folder with an `__init__.py`). Never linked: a `_` folder (`_incoming`, `_library`, `_superseded-<date>`), a sub-package inside a pack, the round folder itself. A round's pack beats the project's of the same name, and the log says which lost. Tested in `round-nodes.test.sh` on the v051a layout.
- **`canal-release-rounds`** plans a pack's ZIP and `Pack_manifest.json` into `node-packs/<project>/<round>/<pack>/_incoming/`: the release's one NF round, or the `round` option (the pod round, `v051a`, is not the NF graph round's name, so the option matters); with none or several rounds it plans the old place and warns.
- **The loader is in the image**: pods already running keep the old script. A pod that is up can be fixed by running the new script over SSH (it says "restart ComfyUI"); new pods need an image built from this commit.
- Also found the same night: the Local PC row's Explore listed only `output/`; it lists the mapped ComfyUI-Shared now. And a stacked pod card's Outputs opens at the group's folder.

