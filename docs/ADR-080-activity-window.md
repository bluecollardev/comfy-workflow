# ADR-080: The History window is one Activity view of pods, runs, logs and spend

**Date:** 2026-12-04
**Status:** Accepted; built (`libs/core/src/runwatch.ts`, `podlogs.merged`, `ActivityPanel.vue`).
**Related:** ADR-079 (placeholder pod cards), the History store (`libs/core/src/history.ts`), saved pod logs (`podlogs.ts`).

## Context

Lucas, watching Binc's NF run: "i want a way to view this in the app", "i don't like the current data spread over 4 tabs", "i want an integrated view of pods / runs", "a live tail + historical logging view with search filter", "replace history with this new view", "show the spend and pricing", "make sure it has ComfyUI logs", "jobs and changes can still be its own tab, because that's the queue history". The History window had four tabs (Pods, Spend, Jobs & Changes, Runs); a stopped pod's ComfyUI history is gone, so who ran what, and why it failed, was lost.

## Decision

1. **The History window has three tabs.** *Pods and Logs* (live) and *History* (saved logs and events, with Since), the same pod sidebar and filters in each, and *Jobs & Changes* (unchanged: the queue's history, filters and paging). The Pods, Spend and Runs tabs are gone; their content is in the first tab.
2. **Pods and Logs** = a spend strip (total, today, running now, by day), a pod picker (checkboxes, status, card, the pod's cost, its run counts), and one stream of the picked pods: RunPod container log, ComfyUI log, and the History's own lines for those pods (pod created/started/stopped with the price listed, runs that succeeded or failed with the reason, pulls, syncs). Running pods are picked on first open. *Live* tails every 4 s (the next read is asked after the last ended); *History* reads saved logs and History lines with a Since filter. Level filter, search with the match marked, a grouped Summary of warnings and errors (one row per message, numbers ignored, a click searches it), Export, a spinner while it reads.
3. **`podlogs.merged`** (IPC, MCP `pod_logs merged`) builds that stream in the core; a stopped pod shows its newest saved log with a note.
4. **The run watch** (`runwatch.ts`, MCP `run_watch`) reads every running pod's ComfyUI history each 60 s (any pod on the account, whoever started it) and records each finished run once into the History (job `run`, done or failed, error with node and message). Switch: *Watch Runs* in the window; **on by default** (a first run has no setting file), remembered across restarts. It is read-only.

## Consequences

- One place to follow a run across pods, and to see afterwards what failed.
- Run outcomes exist only while the watch was on when the pod was running.
- `scripts/run-watch.mjs` still carries its own copy of the report logic; it should call `core.runwatch`.

## Amendment 2026-12-07

A stopped pod that still returns some container lines has its newest five saved logs read as well, and the newest N lines are shared between the pods so none is left out. Image pull layer lines roll up on screen (display only). The same view is a stack's *Logs* (ADR-085).
