# ADR-076: Custom node packs load from the volume (a Custom Nodes folder)

**Date:** 2026-12-04
**Status:** Accepted; built: `libs/core/src/nodespaths.ts`, `podpull.writeVolumeText` / `volumeHasFiles`, the built-in **Custom Nodes** row of the folders list (`mounts.NODES_FOLDER`), `pods.create`. Tests: `libs/core/tests/nodespaths.test.ts`. **No image change**: it works with the image that exists (`nf-v019` or older).
**Related:** ADR-040 (packs a round ships with its shots), ADR-025 (the fal pack is baked into the image), ADR-074 (every mapped folder rides with Auto Sync Push), `docs/NODE-PACKS.md`.

## Context

Node packs reached a pod two ways: baked into the image (a rebuild for every change) or shipped inside a round (`<round>/<shot>/nodes/<pack>`, ADR-040), which the NF adapter does not copy. Lucas (2026-12-03/04): "can we have a folder mapping for custom nodes? ... why can't we do this at runtime ... bake everything into the app", and the entry belongs "in the UI under the Folders tab of Default Configuration".

ComfyUI reads `folder_paths.get_folder_paths("custom_nodes")`, a list, and an `extra_model_paths` yaml may add a folder to it with a `custom_nodes:` key; `--extra-model-paths-config` may be given more than once, and the image's entrypoint passes `${COMFY_ARGS}` to `main.py`. Two traps found in ComfyUI's code: a **missing yaml file** stops ComfyUI at start, and a **missing custom_nodes folder** is listed without a guard (`os.listdir`) and also stops it.

## Decision

1. **A built-in row, Custom Nodes, in the folders list** (key `custom-nodes`, pod path `/workspace/custom_nodes`). It is a custom folder the app always shows (stored in `custom` once a path is set), so everything a mapped folder has already works: Browse, the Folders tab, the sync, and Auto Sync Push through **Mapped Folders Too** (ADR-074). Packs are Python code from this PC that run on the pod: setting the path is the opt-in.
2. **One yaml, the app's own, on the volume**, at `.runpod-manager/extra_model_paths.nodes.yaml` (outside every mapped folder, so it never syncs down to this PC): `custom-nodes: { base_path: /workspace, custom_nodes: custom_nodes }`. A constant in `nodespaths.ts`.
3. **The argument is added only after both are confirmed.** At every pod create where the Custom Nodes folder is mapped, the app (a) lists `custom_nodes/` on the volume over S3 (at least one file), (b) reads the yaml, writes it when it is missing or different, and reads it back. Only then `--extra-model-paths-config /workspace/.runpod-manager/extra_model_paths.nodes.yaml` is appended to the pod's `COMFY_ARGS` (once; the memory flags stay). Any failure (no S3 access, empty folder, a write that does not read back, 15 s passed) gives **no argument**, the pod starts as before, and nothing throws.
4. **Repeatable.** The yaml is rewritten only when the volume's copy differs, so a create, a recreate and a hand edit all end in the same state. Nothing is deleted. A pod without the Custom Nodes folder mapped costs no S3 call.

## How to use it

1. Default Configuration, Folders tab, **Custom Nodes**: Browse to the folder of packs on this PC (each pack a folder with `__init__.py`).
2. Switch Custom Nodes on in the Local PC card's Folders list (Mapped Folders Too is gone, ADR-074 amendment 2026-12-13: an Auto Sync Push carries a custom folder only once its switch is on) and Auto Sync Push on, or run Sync for that folder, so the packs reach `/workspace/custom_nodes` on the volume.
3. Create or resume a pod. ComfyUI loads the packs at start. A pod that is already running needs a restart (ComfyUI reads `custom_nodes` only at start).

## Consequences

- Packs change without an image rebuild. A pack's own Python dependencies are **not** installed by this: one the image lacks fails to load. Install it on the pod (`pip install`, lost on a restart) or add it to the image's `requirements-packs.txt`.
- A pack with the same node names as one in the image loads beside it; ComfyUI keeps one (the `supersedes` rule in `docs/NODE-PACKS.md` still applies).
- Not done: a check at the import plan of the graphs' node types against the packs on the volume and in the image.
- If the yaml cannot be confirmed the packs silently do not load: the pod's ComfyUI log (`Adding extra search path custom_nodes ...`) shows whether they did.
