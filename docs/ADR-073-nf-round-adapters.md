# ADR-073: adapters for the nf and canal rounds, and how the app picks one

**Date:** 2026-12-03
**Status:** Accepted (Lucas, 2026-12-03: "make the adapters, and like the other adapters maybe prebake them in"; "make sure that is adr'd")
**Owner:** Lucas (Blue Collar Dev)
**Extends:** ADR-043 (which adapter for which source), ADR-044 (rounds from a volume), ADR-008 (adapters). Spec: `docs/IMPORT-ADAPTERS.md`.

## Context

The stereo-conversion (nf) shots arrive as a round staged by another agent on Binc's side, not in Brynley's naming. A round
(`nf-4k-v18_pod_2026-12-03_v001`) is 72 shot folders and 144 graph files, already uploaded through the manager to the shared
volume `brynley-rounds-eu-ro-1` (`a3upg9ey48`, EU-RO-1):

```
workflows/canalv2/<round>/nf-NN/<run folder>/nf-NN_graph_v013_pod.json
                                           /nf-NN_graph_v013_pod_api.json
```

Checked 2026-12-03 over the S3 API (no pod): 72 shots, 144 files, 3.9 MB, every graph with `extra.slug`. None of the built-in
adapters recognises this layout (`brynley-rounds` expects `<shot>/<shot>__<variant>__<round>.json`; detect scored 0), and the
volume source cannot list it (it lists `workflows/<round>/` one level and rejects a round name with a `/`).

## Decision

1. **Two built-in round adapters, the same pair as for Brynley's rounds** (ADR-043 rule 6: every adapter we build is baked in, under `libs/core/runtime/adapters/`, overridable from `~/.config/runpod-pod-manager/adapters/`):

   | Adapter | Does | Detect |
   |---|---|---|
   | `nf-rounds` | plans copying a **staged round folder** onto the volume's `workflows/`: path from the `workflows/` folder on kept as it is, names and bytes unchanged (no file is opened, so `extra.slug` and model paths cannot change) | `nf-NN` shot folders under a `workflows/` folder holding `nf-NN_graph_<ver>_<tag>[_api].json`; scores about 1 on the round, 0 on Brynley's |
   | `nf-rounds-layout` | **describes** a round already on a volume from a listing (`describe`, ADR-044): shots, graphs (`_api` twins left out), variants (`<ver>_<tag>`), graph paths as the Workflows panel names them (`canalv2/<round>/nf-NN/<run>/<file>`, project from `options.parent`, default `canalv2`) | never matches a folder |

2. **Scope is strictly nf.** Shot folders that are not `nf-NN` are noted and skipped (another agent owns non-nf). `MANIFEST.md` and `.diff` at the round's root stay on the staging machine; plates, models, node packs and runners are never copied. A shot with a graph and no `_api` twin (or the reverse) is a warning.
3. **The upload is the manager's sync, not the adapter's.** Adapters plan and describe; they write nothing. No pod is started and nothing is published.
4. **How the app picks an adapter** (unchanged, written down here): `detect()` asks every adapter, best score first, and `plan` uses the best if it scores at least 0.5, else it stops ("no adapter recognises"). `--adapter <id>` (CLI), `adapter` (MCP `import_plan`) or the picker names one and skips detection. A user file with a built-in's id replaces it; a broken adapter is listed with its error and skipped. Describing a volume round (`describeRound`) does not detect: it uses `brynley-rounds-layout` unless the caller passes an adapter.
5. **Out of the box, nothing to set** (Lucas, 2026-12-03: "bake in the adapters and paths by default ... so binc can use out of box"). A round adapter may carry its own `root`, a folder under `workflows/` it owns (`nf-rounds-layout` owns `canalv2`; editable in the Adapter Studio like the rest of its code). The volume source lists `workflows/` and every owned folder: a round in an owned folder gets the id `<folder>/<round>` (`canalv2/nf-4k-v18_pod_2026-12-03_v001`), the owned folder itself is not listed as a round, and the round is described by the adapter that owns its folder (else `brynley-rounds-layout`). Graph paths come back as the Workflows panel names them, starting with the folder. Overrides, strongest first: the call's `root` and `adapter`; the settings `rounds_root` / `rounds_adapter` (`ROUNDS_ROOT`, `ROUNDS_ADAPTER`; also `set_settings`), where a root forces every round to be read from that one folder; then the defaults above. The folder is validated (plain names, never `..`; an id has at most three parts). All of it is read-only. **The picker:** Import Round, Volume source, has a Rounds Folder box (empty = the default) and a Round Adapter dropdown; Apply saves the two settings and lists again. Tests: `e2e/rounds-root.spec.js`, `tests/volumeround.test.ts`.
5b. **The canal rounds (everything that is not nf)** get the same pair: `canal-rounds` (a staged folder) and `canal-rounds-layout` (already on a volume). Layout, from Binc's agent's description of `canal-non-nf-pod_2026-12-03_v001` (31 shots, 93 files; not yet on the volume as of 2026-12-03): `workflows/canalv2/<round>/<shot>/<run>/<shot>_pod.json`, `<shot>_pod_api.json` and `handoff.json`. `canal-rounds` copies those three files per shot with path, names and bytes unchanged (a graph's embedded paths, `extra.slug` and the checksums `handoff.json` carries stay as staged), skips nf shots, and leaves `MANIFEST.md`, `plates/` and `contracts/` out with a finding: plates and the OCIO config land outside ComfyUI-Shared (`/workspace/canalv2/plates`, `/workspace/canalv2/contracts`), which an adapter may not write to, so they go up through the plates sync with a named yes. Both adapters own `canalv2`; when several adapters own a folder and none is named, the volume source has each describe the round and keeps the one that finds the most graphs, so an nf round and a canal round in the same folder each get their own adapter.
6. **Binc's rules hold** (ADR-043 rule 4): nothing overwritten, moved or deleted; no lock list is kept in these adapters (the tracker's locked column is not on the volume), and the core applies its own.

## Consequences

- `import_detect` on a staged nf round puts `nf-rounds` first; a dry run of the 144 files from the volume plans 144 copies, hierarchy and names unchanged. Tests: `libs/core/tests/nfrounds.test.ts`, and the built-in lists in `imports.test.ts`.
- The built-ins are now six: `brynley-rounds-layout`, `brynley-rounds`, `comfy-shared`, `nf-rounds-layout`, `nf-rounds`, `panama-imax-redux`.

6b. **A refused S3 upload is written down where Lucas can see it** (Lucas, 2026-12-03: "more logging around signaturedoesnotmatch", "this aws logging has to be in our history"). When RunPod's S3 API answers `SignatureDoesNotMatch` the run logs a diagnostics block once (`libs/core/src/s3diag.ts`): the `aws` version, platform, endpoint, region and volume, the key (bytes, spaces and non-ASCII) and the file's size and part count, the names of the AWS variables a profile or session token could come from (never a value), proxies, and this machine's clock against the endpoint's. Every refused transfer is counted by error and operation, and the run's History entry (`sync`, `detail`) carries `S3: N transfer(s) refused (N x SignatureDoesNotMatch on CreateMultipartUpload)`, the first files, and the block. The app log has it too (`[s3]` lines). Tested: `tests/s3diag.test.ts`. Checked 2026-12-03 against the real volume: names with spaces, `+`, parentheses, brackets, `#`, `=`, `&`, `:`, `@`, `,`, `~` and non-ASCII all uploaded as multipart (12 MB), so the file name is not the cause.

## Open

- **The graphs expect `/workspace/canalv2/plates` and `/workspace/canalv2/out`**, which do not exist on the volume (the manager's mounts are `/workspace/plates` and `/workspace/project`), and the plates they read are not on the volume yet (the failed upload). Needs the `COMFY_LINKS` entries for those two paths and a successful plate upload; Binc to confirm where `out` should land.

- The 2026-12-03 upload by the other agent first tried RunPod's S3 API and failed with `SignatureDoesNotMatch` on `CreateMultipartUpload`; fixed in 1.8.1 (the push no longer inherits `AWS_PROFILE` or a session token). The cause was not reproduced; this is recorded so the next failure is read against it.
