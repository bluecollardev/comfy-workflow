# CANALV2 volume contract: folders, rounds, inputs and node packs

**Status:** Final (Lucas, 2026-12-12); Binc and Bryn to confirm · **Owner:** Lucas (Blue Collar Dev) · **For:** Binc and Bryn Cadman
**Applies to:** the shared network volume `a3upg9ey48` (EU-RO-1), what is under `/workspace/comfy-shared/`, and the Manager that syncs and runs it.

One rule runs through all of it: **the layout is fixed where the app has to find things, and free where the graph decides.** Graphs may
reference any relative path; the app carries those paths and never rewrites or renames them. What is fixed is only the skeleton below.

## 1. The volume

```
/workspace/
  comfy-shared/                              the only tree the Manager syncs: input, models, node-packs, output, workflows
    workflows/canalv2/<round>/<shot>/        GUI graph, API twin, manifests, shot subfolders
    input/canalv2/                           project media and contracts; free-form below here
    output/canalv2/<round>/<shot>/           take, eye, cache and review folders as needed
    node-packs/canalv2/<round>/<pack>/       a pack: its node files at the root (__init__.py ...), and its lifecycle folders:
      _incoming/                               a fixed copy or a release waiting to go live (ZIP, Pack_manifest.json)
      _library/                                older versions of this pack, kept
      _superseded-<date>/                      what a fix replaced on that date; parked, never deleted
    models/<comfy folder>/                   shared weights by type: vae/, unet/, loras/ ...
    .journal/  temp/  output_scripts/        runtime
  plates/canalv2/<round>/<shot>/    the plates the graphs read: DPX, linked (its own mount, outside comfy-shared). A sync of the Manager carries them from the folder structure
                                    on the PC (workflows/canalv2/<round>/plates, workflows/canalv2/<round>/<shot>/plates, ComfyUI-Shared/plates) to here, never under comfy-shared/
                                    (ADR-101 amendment 2026-12-13)
```

`canalv2` is the project folder (`<project>`) under `workflows/`, `input/`, `output/`, `node-packs/` and `plates/`. Workflows, output, node packs and plates all go project, then round: `<project>/<round>/...`. `models/` has no project folder.
The same tree as data, with a filled example: `docs/canalv2-expected-tree.json`.

**Existing content stays where it is** (Binc's rule, section 7): about 80 older rounds sit flat in
`workflows/<round>/<shot>/`, about 50 older pod and QC rounds sit in `workflows/canalv2/<round>/nf-NN/...`, and inputs sit in
`input/canalv2-production/` and other folders. The Manager reads all of those layouts. The project-first layout is for new releases.

The worker (verified against our container entrypoint, 2026-12-12): ComfyUI at `/opt/ComfyUI`; `user/default/workflows` is a link to
`comfy-shared/workflows`; `--input-directory` is `comfy-shared/input`; `--output-directory` is `comfy-shared/output`;
`extra_model_paths.yaml` is at `/opt/comfy-app/`. Nothing in ComfyUI itself is changed.

## 2. Fixed and free

| Fixed (the app must find it) | Free (the graph decides) |
|---|---|
| The five synced folders and their names | Everything inside a shot folder (`references/`, `problem-originals/`, `split_*` ...) |
| Graphs in `workflows/<project>/<round>/<shot>/` | Any relative path a graph reads or writes |
| The round name is the folder name and the file suffix | Folder names under `input/<project>/` and `output/<project>/<round>/<shot>/` |
| A GUI graph always has its `_api.json` twin | |
| Packs at `node-packs/<project>/<round>/<pack>/`, `__init__.py` directly inside | |
| Inside a pack folder, a name that starts with `_` is a lifecycle folder (`_incoming`, `_library`, `_superseded-<date>`) | |

## 3. Rounds and graphs

```
workflows/canalv2/<round>/<shot>/<shot>__<variant>__<round>.json          GUI graph
workflows/canalv2/<round>/<shot>/<shot>__<variant>__<round>_api.json      API twin
workflows/canalv2/<round>/<shot>/<shot>__<variant>__<round>-inputs-manifest.json   optional
```

- `<shot>` is the shot folder name (`nf-42`, `archival-071`, `carter-reframe`). `<variant>` is `main` unless the round has variants.
- v051 NF rounds already follow this (`nf-dec11-correction-27-v051/nf-42/nf-42__main__nf-dec11-correction-27-v051.json`).
- **NonNF graphs** are staged as `NonNF/<shot>/<shot>__v051.json` (no variant, no round). They land as
  `workflows/canalv2/nonnf-v051/<shot>/<shot>__main__nonnf-v051.json`, **renamed on copy** by the `canal-release-rounds` adapter
  (decided, Lucas, 2026-12-12). The staged files are not touched; the copy has the same bytes under the new name.
- **As staged on the volume (Bryn, 2026-12-12): `workflows/canalv2/v050a/`**, one round for the NF and the non-NF shots (79 shots, 49 NF and 30
  non-NF), each graph named `<shot>__<round>.json` with a `<shot>__<round>_api.json` twin and **no variant** (`carter-reframe__v050a.json`).
  `canal-release-rounds-layout` reads both forms, `<shot>__<variant>__<round>.json` and `<shot>__<round>.json` when the part after `__` is the
  round's own name, and counts every shot. Before this, the released app described the round with `nf-rounds-layout`, which lists the NF shots only
  and ignored the 30 others: that is the 49 of 79 in Bryn's dry import plan.
- A locked shot (`cgi-042`) is copied for reference and never edited or run. The record of what is locked is the BH console and Binc's
  tracker, not this document.

## 4. Inputs and outputs

Inputs and outputs are not part of a pack or of a round's graphs. A graph reads from `input/` and writes to `output/`, by relative path.
**Output mirrors workflows, round for round:** the same project folder, the same round name, the same shot folders. The graphs of
`workflows/canalv2/<round>/<shot>/` write to `output/canalv2/<round>/<shot>/`, and what is below the shot (LEFT, RIGHT, depth_cache, qc ...) is free.
The app finds a round's outputs at `output/canalv2/<round>/<shot>/`, whether the round is named `<round>` or `canalv2/<round>` (fixed 2026-12-12, tested).

Rules for a path the Manager carries (checked against the real code, 2026-12-12):

- Relative only. Not accepted: `..`, a leading `/`, a drive letter, a backslash, an empty segment, a trailing `/`, control characters.
- Any depth, spaces and capitals are accepted. Use **one spelling of case**: S3 keys are case-sensitive, a Mac is not (`Case.json` and
  `case.json` become one file there).
- Use **precomposed (NFC) Unicode** names: the app does not normalise, so `café` typed two ways is two files on the volume.
- The sync drops `.DS_Store`, `._*`, `.git`, `__pycache__`, `*.pyc`, `logs/` and `.venv/`. `__MACOSX` is not on that list: do not zip with it.
- Inside a graph a relative value is left exactly as authored. Only another machine's **absolute model path** is rewritten
  (`/Volumes/.../models/vae/x.safetensors` becomes `/workspace/comfy-shared/models/vae/x.safetensors`). Other absolute paths
  (`/Volumes/...`, `D:\...`, `/Users/...`) are not touched and will not exist on a pod: use relative paths or `/workspace/...`.
- Sync only adds. It never passes `--delete`, and the `keep` mode never overwrites a file that is already there.

## 5. Node packs

A node pack is a folder that ComfyUI loads from `custom_nodes` because its `__init__.py` registers node classes. The pod links a pack
from the volume into `custom_nodes` before ComfyUI starts (`round-nodes.sh`, ADR-040).

```
node-packs/canalv2/<round>/<pack>/
  __init__.py          required, directly in the pack folder
  requirements.txt     required
  pyproject.toml       required by our pack shape: [project], and [tool.packs] requires / supersedes
  <modules>.py, subpackages with their own __init__.py
  README.md, LICENSE   optional
                       no weights, ever
```

- **The folder name carries the version** (`ComfyUI-CanalV2-v051`) and **the classes carry it too** (`CanalV2_v051_OCIOWrite`). Two versions
  can sit side by side and never clash; the graph chooses by class name.
- **A release is a new folder.** A pack's code is not edited once a graph was cut against it.
- **Agreed 2026-12-12: packs sit per round, `node-packs/<project>/<round>/<pack>/`. Not built:** the pod loader (`round-nodes.sh`) and the release adapter still use `<project>/<pack>/` and have to change.
- **Today the loader links every folder at `<project>/<pack>/` that has an `__init__.py`**, at every start, and installs its requirements.
  Anything else in `node-packs/` is ignored. Tested in a sandbox with the real script: a pack unzipped one level too high
  (`node-packs/<pack>/`) or with no wrapper folder links its `nf/` subpackage instead of the pack; a `.zip` is never read; a stray
  `__MACOSX/` is harmless.
- **A pack is one folder, `node-packs/canalv2/<round>/<pack>/`, with its node files at the root** (Bryn: "the comfy nodes do" live in the root). Inside
  it, three lifecycle folders (decided, Lucas and Bryn, 2026-12-12) hold what is not live. The `_` is the signal; they are for **a node-level
  revision, when a node has to be fixed and uploaded under the same name**:
  - `_incoming/`: the fixed copy, or a release, waiting to go live (the ZIP, `Pack_manifest.json`, notes). The `canal-release-rounds`
    adapter plans a release's ZIP and manifest into `node-packs/canalv2/<pack>/_incoming/` (`<pack>` is the ZIP's name without `.zip`). A ZIP is
    copied, never unpacked.
  - `_library/`: older versions of this pack, kept.
  - `_superseded-<date>/`: what a fix replaced on that date. Parked, never deleted (section 7).
  Tested in a sandbox with the real loader script (2026-12-12): a pack folder that holds only `_incoming/`, as Bryn staged v051, is not linked;
  unpacked into its root with `_incoming/`, `_library/v050/` and `_superseded-20261211/old/` inside, it links as one pack, and nothing inside the
  lifecycle folders is linked on its own. Not tested on a worker. The lifecycle folders ride inside the linked pack, so a ZIP in `_incoming/` is
  on the pod's disk, unused.
- **Originals are kept as uploaded** (Lucas, 2026-12-12; all uploaded packs are portable): what arrives is kept as the original in `_incoming/`, with the source's
  directory structure mirrored, and where a path is mapped from absolute to relative, the mapped files go in the normal folders. Today the release adapter
  copies the ZIP and the manifest into `_incoming/` (the ZIP holds the structure); an unpacked pack folder is not planned yet, and nothing writes a mapped copy.
- **What stays as it is.** The 47 old packs already on the volume sit in a scanned folder and all link at every start. Nothing is moved (section 7).
  `ACTIVE.json` (a list of packs to link) is not part of this contract.
- **v051** (`ComfyUI-CanalV2-v051`): one pack, two subpackages (`nf/` 27 files and 34 classes, `nonnf/` 17 files and 14 classes), 46 files,
  no weights. Against our pack shape it lacks `pyproject.toml`. On the volume (read 2026-12-12) `node-packs/canalv2/ComfyUI-CanalV2-v051/` holds only `_incoming/` with the ZIP (377,818 bytes) and `Pack_manifest.json` (8,807 bytes), staged by Bryn at 00:51 that day; the pack is not unpacked, so it is not loaded.

## 6. Placing a release (v051 as the example)

| Step | Who | State |
|---|---|---|
| Stage the release folder: `workflows/<round>/<shot>/...`, `NonNF/<shot>/...`, the ZIP, `Pack_manifest.json`, `Manager/` | Bryn | Done: 167 files (79 graph pairs), checked against the directory tree 2026-12-11 |
| Plan the graph copies with `canal-release-rounds` | Manager | Built and tested. On the 167-file tree: 158 graph copies (44 + 54 + 60), 2 pack release files into `_incoming/v051/`, 7 files left as release records, no warnings |
| Put the graphs at `workflows/canalv2/<round>/<shot>/` | Bryn, 2026-12-12: round `v050a`, 79 pairs, hash readback passed (her message). Not through the adapter | Done |
| The pack's ZIP and manifest at `node-packs/canalv2/ComfyUI-CanalV2-v051/_incoming/` | Bryn | Done (seen on the volume 2026-12-12) |
| Unpack the pack into `node-packs/canalv2/v050a/ComfyUI-CanalV2-v051/` (per round), with `__init__.py` directly in it | Bryn, or Lucas | Not done |
| Check the worker lists `CanalV2_v051_OCIOWrite` and its schema in `/object_info`, and validate the staged API graphs against it | Manager, on a pod | Not done; costs a pod. Bryn's static audit (79 of 79 pass) is not a substitute |
| One proof shot at proxy, never a locked shot | Lucas | Not done |

The Manager recognises the v051 class names (built 2026-12-12, in 1.11.19): `CanalV2_vNNN[a]_OCIORead` and `CanalV2_vNNN[a]_OCIOWrite` count as `OCIORead` and
`OCIOWrite` wherever the Manager looks for them by type: chunking a frame range (both graph formats), the preflight, and the colour a graph states. Read from a
v050a API graph on the volume: the v051 writer's inputs are `profile, input_colorspace, output_colorspace, container, still_format, video_codec, bit_depth,
compression, auto_range, first_frame, last_frame, start_number, source_start, raw_data, colorspace_in_name, output_folder, filename, ...` and the reader's are
`source, frame_mode, input_colorspace, output_colorspace, raw_data, start_frame, end_frame, ...`: the same order as the positions the Manager uses, so nothing
else changes. Any other prefix is not accepted. Bryn's `manager-v051-aliases.patch` was not available here and was not used; it is not proven on a worker.

## 7. Binc's rules, which hold for everything on this volume

- Nothing is overwritten, moved, renamed or deleted. A release is added, never replaced; a retired pack is parked, not removed.
- Locked or client-approved shots are never edited or run by us.
- Spend needs a named yes and stays inside the USD 100 cap; so does anything that leaves the machine (agent permissions). Placing files on this
  volume is done on Lucas's go, as section 6 says.
- Model weights are never deleted.

## 8. What is decided, built and open

**Decided (Lucas and Bryn, 2026-12-12):** the tree in section 1, with `canalv2` as the project folder; the lifecycle folders `_incoming`, `_library` and
`_superseded-<date>` **inside each pack folder**; output mirroring workflows round for round; NonNF graphs renamed on copy when `canal-release-rounds`
plans a release.
**On the volume (Bryn, 2026-12-12):** round `canalv2/v050a` (79 GUI/API pairs, hash readback passed, NF and non-NF together, `<shot>__v050a.json`); the
v051 pack's ZIP and manifest in `node-packs/canalv2/ComfyUI-CanalV2-v051/_incoming/`; project media under `input/canalv2/` (`05_shots`, `contracts`).
Dispatch is on hold: 110 input paths still need their `COMFY_LINKS` links applied and verified inside a worker. No job was queued and no pod launched.
**Built, tested, not released** (in the working tree):
- `canal-release-rounds`: plans a staged release into `workflows/canalv2/<round>/<shot>/` and the ZIP and manifest into `node-packs/canalv2/<pack>/_incoming/`.
- `canal-release-rounds-layout`: lists a placed round in Run Workflows (root `canalv2`), reads `<shot>__<variant>__<round>.json` and `<shot>__<round>.json`,
  counts NF and non-NF shots, and leaves the older pod rounds to `nf-rounds-layout`.
- The output lookup for a round under a project folder (`output/canalv2/<round>/<shot>/`).
- The Manager recognises `CanalV2_vNNN[a]_OCIORead` and `_OCIOWrite` (section 6): `libs/core/src/ocionodes.ts`, tests in `ocionodes.test.ts`.
- `libs/core/tests/canalvolume.test.ts` runs the adapters, the round listing and the output lookup on a fake volume laid out as in section 1, with a
  round shaped like v050a.
**Open:** a same-name node fix (section 9, question 5); unpacking a pack from its `_incoming/`; checking `Pack_manifest.json` against the files; where
releases are staged (`/workspace/canal-release-staging/` is outside the tree and a sync cannot carry it).
**Unverified:** that a worker discovers `CanalV2_v051_OCIOWrite` (Bryn says the same); how the v051 readers and writers resolve a relative
path (the pack's code has not been read here); the cause of the v033 writer error.

## 9. Questions for Bryn

1. The manifest lists 80 graph pairs (49 NF, 30 NonNF, 1 `Locked_Reference`) and 79 are staged. Is the `Locked_Reference` pair meant to be staged?
2. Which folder do the v051 graphs' `config_path` and plate paths point at: `input/canalv2-production/contracts/` or `/workspace/canalv2/contracts`?
3. Can the pack get a `pyproject.toml` with a `[tool.packs]` table, as the pack shape in `shared/nodes/shapes/node-pack.json` asks?
4. What is `workflows/diag_v013`? It is on the volume but not in your 2026-12-11 tree.
5. A node fix uploaded under the same name changes the code that graphs already cut against it. The pack shape says a pack's code is never edited once a
   graph was cut and a change is a new folder. When a fix keeps its name, the fixed copy waits in `<pack>/_incoming/`, the code it replaces goes to
   `<pack>/_superseded-<date>/`, and the fix takes the root. Does that count as a move under Binc's rules? Or should a fix be a new version folder
   (`...-v051a`), with the three folders only for what is waiting?
6. The round on the volume is `v050a`, and the chat agreed `v051a` (the pack is v051). Which name is meant?

## 10. How this was checked (2026-12-11 and 2026-12-12)

The directory tree export of 2026-12-11 21:47 (Bangkok), live read-only listings of the volume, the container entrypoint and Dockerfile, the real
`round-nodes.sh` run in a sandbox, the Manager's own path functions run on constructed inputs, and the adapters run on a name-only copy of the
staged tree. On 2026-12-12 also: the app's own round listing, round description and output lookup, run against a fake volume laid out as in
section 1 (`libs/core/tests/canalvolume.test.ts`), and the loader against a pack with `_incoming`, `_library` and `_superseded-<date>` inside its own folder.
On 2026-12-12 the volume was read (read-only listings and the MCP's round description) to see what Bryn staged. No file on the volume was written, moved or deleted.
