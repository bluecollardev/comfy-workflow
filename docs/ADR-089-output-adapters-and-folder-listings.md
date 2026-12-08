# ADR-089: Output adapters, a fixed adapter type, and folders listed with their subfolders

**Date:** 2026-12-08

**Status:** Accepted (Lucas, 2026-12-08: "we need to see all outputs for the selected folder and subfolders WHEN NOT in All Outputs mode"; "I should see in Adapters"; "adapter type cannot be changed after created"; chose "Third type: Output")

**Extends:** ADR-008 (adapters), ADR-009 (the Studio), ADR-045 (output sources), ADR-082 (This Round)

## Context

The round `nf-v030-production_20261207` writes to `output/nf-v030-production/<shot>/{LEFT,RIGHT}/`.
This Round looked for a folder named exactly like the round and showed 0 files. Opening a top
folder listed one level only ("No files in this folder"). Adapters described how rounds are
imported, nothing said where a round writes.

## Decision

1. **A third adapter type, `output`**, beside `shot-pack` and `round`. It has
   `outputs(graphs, ctx)`: given `[{path, shot, text}]` it answers folders relative to
   `comfy-shared/output/`. Same fence as `describe`: no folder, no network, no writes.
2. **Built in, as a preset: `stereo-eye-outputs`** (Lucas: "this belongs in adapters and bake it in as
   a preset"). It reads the writer paths from the graphs, and its `parts` table says which folder
   under a shot is which eye (`LEFT`, `RIGHT`, `L`, `R`, `SBS`, `proxy`). The Outputs window takes
   the tables from the output adapters, yours first. A frame name with no eye in it takes the eye of
   its folder, so `<shot>/RIGHT/135308.dpx` is the Right Eye.
3. **This Round** keeps its rule (a folder named after the round) and, when there is none, reads up
   to three of the round's graphs from the volume, asks the output adapter, and starts there if the
   folder exists.
4. **The type is chosen when an adapter is created** (New Adapter asks first) and **cannot be
   changed**: saving another type over an adapter, built-in overrides included, is refused. The
   Studio and the adapter lists show the type. Import pickers leave output adapters out.
   *Write an adapter with Claude* from Import Shot Pack stays a shot pack.
5. **A picked folder is listed with everything under it**, top folders included, up to 25,000 files
   (said when cut). Only the root stays one level: below it is All Outputs.

## Consequences

- A large folder takes longer to open (nf-v030-production, 16,000 files: about a minute from this Mac; the window waits up to 4 minutes).
- This Round uses `stereo-eye-outputs`; choosing another output adapter per round is not built.
- A graph that writes by a relative prefix (SaveImage) names no folder.

## Amendments (2026-12-08, later)

- Outside All Outputs the window says **Listing output for the selected folder…** while it loads.
- A listing may take about a minute for a large round, so the window now waits up to 4 minutes.
- Generations reading number-named frames, left out above at first, is built: ADR-090.
