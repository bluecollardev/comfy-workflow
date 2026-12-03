# ADR-073: adapters for the nf rounds, and how the app picks one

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
5. **An adjustable rounds root, per adapter** (Lucas, 2026-12-03: "adjustable root", "maybe editable per adapter"). `comfy-shared/workflows` stays the default. A round adapter may carry its own `root`, a folder under `workflows/` (`nf-rounds-layout` carries `canalv2`), editable in the Adapter Studio like the rest of its code. The volume source (`volumeround.ts`) resolves it in this order: the call's `root`, then the `ROUNDS_ROOT` setting, then the chosen adapter's `root`, then none. The adapter is chosen the same way: the call's `adapter`, then `ROUNDS_ADAPTER`, then `brynley-rounds-layout`. The root is validated (plain folder names, never `..`) and applies to listing the rounds, describing one and browsing its files; graph paths come back as the Workflows panel names them, starting with the root. All of it is read-only. **The picker:** Import Round, with the Volume source chosen, shows a Rounds Folder box and a Round Adapter dropdown (round adapters only; the box's placeholder shows the chosen adapter's own folder). Apply saves them as the settings `rounds_root` / `rounds_adapter` (`ROUNDS_ROOT`, `ROUNDS_ADAPTER` in the settings file; also `set_settings` over MCP), so the listing, Browse Files, the preflight and the queue all read the same choice, then lists the rounds again. Test: `e2e/rounds-root.spec.js`.
6. **Binc's rules hold** (ADR-043 rule 4): nothing overwritten, moved or deleted; no lock list is kept in these adapters (the tracker's locked column is not on the volume), and the core applies its own.

## Consequences

- `import_detect` on a staged nf round puts `nf-rounds` first; a dry run of the 144 files from the volume plans 144 copies, hierarchy and names unchanged. Tests: `libs/core/tests/nfrounds.test.ts`, and the built-in lists in `imports.test.ts`.
- The built-ins are now six: `brynley-rounds-layout`, `brynley-rounds`, `comfy-shared`, `nf-rounds-layout`, `nf-rounds`, `panama-imax-redux`.

## Open

- The 2026-12-03 upload by the other agent first tried RunPod's S3 API and failed with `SignatureDoesNotMatch` on `CreateMultipartUpload`; fixed in 1.8.1 (the push no longer inherits `AWS_PROFILE` or a session token). The cause was not reproduced; this is recorded so the next failure is read against it.
