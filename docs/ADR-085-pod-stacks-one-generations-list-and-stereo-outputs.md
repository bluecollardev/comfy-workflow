# ADR-085: Pod runs stack, the Queue has one Generations list, stereo outputs have fixed slots

**Date:** 2026-12-07
**Status:** Accepted; built, released in v1.11.0 to v1.11.2.
**Related:** ADR-048 (rendered sequences), ADR-080 (Activity), ADR-082 (outputs of a pod's round).

## Context

A queue makes many numbered pods (`<name>-1` ... `<name>-23`) that filled the dashboard. The Queue showed graph runs as a table and other jobs as cards, each with its own paging. A stereo shot's outputs showed blank video tiles beside frames that existed.

## Decision

1. **Stacks.** Pods whose names differ only by a trailing `-N` are one card (View Options, *Stack Pod Runs*, on by default; off while selecting). The card looks and behaves like a pod card: GPU, status and rate, round, uptime, volume, ComfyUI, RunPod's message; *Outputs*, *Logs*, *Delete* (stopped pods, asked first). Its icon drags every pod in it to another round. A click lists the pods.
2. **A stack's Logs** lists only its pods, each with its id and line count (names repeat). It reads without the Activity window being open. The newest 1,000 lines are shared out so no pod is left out. A stopped pod that still returns its container's last lines has its saved logs (the newest five) read too.
3. **Image pull lines roll up** on screen: one row per pod ("Docker image: N of M layers complete"), opened with a click. Saved logs and exports keep every line; a search or level filter shows them all.
4. **One Generations list** for graph runs, proxy and review renders and preview jobs: a line each (status, type, element, pod, progress, updated), the full card behind an arrow, type and status chips, pod, element and sort filters, one pager.
5. **Stereo outputs** have four slots: Overall, Side By Side, Left Eye, Right Eye. An eye plays its newest review video from `output/deliver/<shot>/v###/`; without one it shows its first frame; an empty MP4 says so. Videos play from the volume or pod first, this PC's copy only without that.
6. **A rendering pod is not idle**, also when another process (the MCP server) runs the render; the Queue shows that job's kind, pod and sequences.
7. **Generate Outputs finds new frames**: the volume search is no longer capped at the first 25,000 files, the S3 listing's time is read as local time, and a skipped or failed step shows with its reason.

## Consequences

- A stack hides the individual pod cards; their windows open from the stack.
- A side-by-side proxy that was written empty stays empty until its shot runs again.

## Not done

- A render made by an older MCP server process does not get items 6 or the job details until that process restarts.

## Amendment (2026-12-08)

- DPX Frame Outputs opens on **Both** every time; the one-eye choice is no longer remembered.
- Frames whose names carry no eye take it from their folder, so `<shot>/RIGHT` is the Right Eye (ADR-089).
- The Side By Side slot plays the side-by-side review copy made from the two eyes (ADR-090).
