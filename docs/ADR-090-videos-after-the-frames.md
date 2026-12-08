# ADR-090: Videos after the frames: number-named stereo outputs, side by side, and the colour of a run

**Date:** 2026-12-08

**Status:** Accepted (Lucas, 2026-12-08: "what needs to happen after rendering dpx, is we need to render videos too"; side by side "Both", as a setting; "step 2 that's where we need the color override behavior - default to use graph"; "if the graph doesn't have a color setting, highlight it"; "make sure it's clear what defaults are"). Built, not released.

**Extends:** ADR-048 (rendered sequences), ADR-050 (Generate Outputs, colour), ADR-089 (output adapters)

## Context

The v030 graphs write only `<shot>/LEFT` and `<shot>/RIGHT` DPX, named by number (`135308.dpx`).
No graph makes a video. Generate Outputs skipped every shot ("no new finished DPX or PNG
sequences"), and nothing in the app joined two eyes.

## Decision

1. **Number-named frames in an eye folder are sequences** called `<shot>_LEFT` and `<shot>_RIGHT`.
   Which folder is which eye comes from the output adapters (ADR-089).
2. **Side by side** is made when both eyes are complete with the same range. Setting `render.sbs`:
   `off` (default since later on 2026-12-08, see below), `both`, `review`, `full`.
   - `review`: `<shot>_SBS`, 3840 wide, H.264, plays in the app.
   - `full`: `<shot>_SBS_full`, both eyes at their own width, in the configured codecs.
3. **Videos are never made in the graph.** They are made after the workflows, on the pod, from the
   finished frames. The frames are only read.
4. **Colour, in order:** a colour chosen for the shot in Import Rounds; one chosen for the whole run;
   what the graph states (the OCIO writer's record); the Default Configuration's colour. The default in
   the window is **Use Graph**.
5. **Import Rounds, step 2** has Colour, Side By Side and Video Format for the run, each with help
   text that names the default, and a colour per shot. Shots whose graphs state no colour are marked
   **No Colour In Graph** and can be set one by one or all together. (Volume rounds only: that is
   where the graphs are read.)
6. **The Outputs window** shows the side-by-side review copy in its Side By Side slot.
7. The same choices are on `import_round` / `import_rounds` for MCP clients
   (`sbs`, `colour_in`, `colour_ins`, `codecs`).

## Consequences and limits

- **The v030 DPX headers say logarithmic** and the graphs state no colour, so they are converted from
  the configured P3-D65 gamma 2.6 (Lucas's choice). Binc's own side-by-side node converts nothing.
  Compare one shot before relying on the look.
- The configured format is ProRes 422 HQ only: eye videos do not play in the app unless H.264 is
  chosen. The side-by-side review copy always does.
- Full-width ProRes is large. An estimate, not measured, for all 4,672 v030 frames: tens of GB.
- Side by side needs the eye-folder layout; frames named `<clip>_L.<n>.dpx` get eye videos only.
- Not yet run against real frames on a pod. Finished shots need *Generate For What Is There* or a
  manual generate, on a running pod.
- A Tunnel-preset run does not treat side by side specially.

## Amendment, 2026-12-08: side by side is off unless chosen

Lucas: "yes default to off". The setting and the per-run choice stay; a run makes side-by-side videos only when one of them says so. Why: with Generate Outputs ticked the encode runs on the GPU pod while it bills, and deliverables are to be a separate step (ADR-093).
