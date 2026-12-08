# ADR-082: The Outputs window is scoped to the pod's round (and shot)

**Date:** 2026-12-05
**Status:** Accepted; build starts with this ADR. Code: `libs/core/src/outputsources.ts` (`startPrefix`), `src/components/PodOutputsModal.vue` (scope buttons, `scope`), `src/utils/outputs.js` (`runsForRound`). Tests: `libs/core/tests/outputsources*.test.ts`, `e2e/outputs-*.spec.js`.
**Related:** ADR-045 (output sources), ADR-051 (the Generate scope alert, All Outputs), ADR-058 (eye roles), ADR-038 (queue pods belong to an import's round).

## Context

Opening Outputs on a queue pod such as `queue-canalv2-non-nf-qc72-v001-4` showed everything: the scope started at **All Outputs**, the folder list at the volume root, and the only narrower choice was **Just in the Folder I Pick**, a button that names no folder until one is picked. The pod knows its round (`canalv2-non-nf-qc72-v001`) and, for a queue pod, no single shot (`All Shots`), so the window had nothing to narrow by.

Two reasons, both in the code:

1. The volume listing picks a start folder only for a pod with a specific shot, and looks for `output/<top>/<shot>/`. Rounds on the volume are laid out `output/<top>/<round>/<shot>/` (for example `canalv2-production/canalv2-non-nf-qc72-v002/archival-102/`), one level deeper, so even a shot-specific pod was not found. The round only ordered the top folders.
2. The scope has two values, `all` and `folder`. A pod's round has no place in it, and the "Only shot X" box is hidden for `All Shots`.

The pod's runs carry the round too: a run's workflow path is `<round>/<shot>/<shot>__qc72.json` and its output subfolder is `…/<round>/<shot>`.

## Decision

1. **A third scope, "This Round".** Shown only when the pod has a round. It is a button of the scope group, to the **left** of All Outputs (Lucas, 2026-12-05); All Outputs moves to its right and "Just in the Folder I Pick" stays last. Label: `This Round: <round>`; its title says what it keeps.
2. **It is the default** when the pod has a round and no folder was opened from elsewhere. A pod without a round starts as before (All Outputs, or the opened folder).
3. **What it keeps.** The volume side starts inside the round's folder (`<top>/<round>`, or `<top>/<round>/<shot>` when the pod has a shot). The pod's own history and the saved runs are kept when their workflow path or their files' subfolder contains the round as a whole path segment (`…v001` never matches `…v0010`), and, when the pod has a shot, the shot too. Files are narrowed to the round folder the way the folder scope does it (`narrowToFolder`).
4. **Core: the start folder finds the round.** `startPrefix` looks for `output/<top>/<round>/` in every top folder (the pod's round's top folder first, at most 12), then `<round>/<shot>/` when there is a shot, then the old `<top>/<shot>/`. It returns the prefix and a note (`Started in <top>/<round>, the pod's round.`). This also fixes `list_outputs` over MCP for these pods (it takes `round` already).
5. **A round with no folder yet** shows an empty state ("No outputs for this round yet"), not the whole volume.
6. **Leaving the round.** Going up past the round folder in the breadcrumb switches to **Just in the Folder I Pick**; All Outputs lists everything as before. The choice is not remembered between openings: the window opens on This Round again.
7. **Generate and Publish follow the scope.** The Generate scope alert (ADR-051) treats This Round as the folder scope with the round folder as its path, so a preview or render job started here touches only the round's files.

## Consequences

- A queue pod's Outputs opens on its own round's shots (for `…qc72-v001`: the four shots there), not on 1,419 files of other rounds.
- One extra listing level per top folder when a round is looked up (at most 12), the same cost as the shot lookup today.
- Pods whose round name is not a folder name on the volume (a pod renamed, a round imported under another folder) fall to the empty state; All Outputs is one click away.
- Not changed: the folder browser itself, the eye grouping (DPX only, ADR-058), what the pod's history keeps.

## Not done

- A "failed / empty file" badge for 0-byte outputs (a failed encode leaves an empty mp4): worth it, separate.
- Remembering the last scope per pod.

## Amendment 2026-12-05 (as built)

- The "Just in the Folder I Pick" button was removed: opening a folder by breadcrumb or click is the folder scope. The buttons are **This Round** (only when the pod has a round) then **All Outputs**.
- This Round starts in `<top>/<round>/` (and `<round>/<shot>/` when the pod has a shot). If the volume has no such folder, the window falls back to All Outputs on its own, unless the person already chose a scope.
- Saved runs match by pod id or volume id, so a round split over several pods shows the sibling pods' saved runs too; live ComfyUI history stays per pod.

## Amendment (2026-12-08)

A round with no folder named after it is now found through an output adapter, which reads where the round's graphs write (ADR-089).
