# ADR-092: Run reports, the pod run analysis and the batch summary

**Date:** 2026-12-08
**Status:** Accepted; built (`libs/core/src/runanalysis.ts`, `runreports.ts`, `runbatch.ts`). Tested with fakes only: not yet run on a pod, not posted to a real Slack, not released.
**Related:** ADR-038 (the queue), ADR-080 (the Activity window), ADR-086 (Slack job messages), ADR-050 (the Slack webhook), ADR-028 (every window action has a tool), ADR-088 (one queue owner).

## Context

After a run of rounds, finding out what happened meant reading the Queue, the History and the volume, and writing an analysis document by hand. The owner asked for run reports tied to Slack, the Activity window and the History; for that analysis to be made again by itself for each pod run; and for a batch import's pod runs to be rounded up into one summary of the same kind.

## Decision

Three reports, all made from records the app already keeps. No second Slack client, history store or activity list.

| Report | What it covers | Made when | Kept as |
|---|---|---|---|
| **Pod run analysis** | One run of workflows on one pod, from the Queue or from Run Workflows | The run ends: done, failed or cancelled | One file, `<config>/analysis/pod-run-analysis.md`, rewritten each time; the facts on a History entry, so an earlier run is rendered again on request |
| **Run report** | One import (one round) in the Queue | On request; and when the import ends | Built from the Queue; when the import ends, a copy on a History entry, which survives Purge |
| **Batch summary** | The pod runs of one batch, rolled up | Rewritten when a pod run of it ends and when a round of it ends; marked in progress until nothing is left | One file per batch, `<config>/analysis/batch-<id>.md` |

**What a batch is.** One import is a batch. Rounds queued together by one **Import Rounds** action are one batch: from this version they carry the same `batch_id`. Imports queued before this version, and rounds queued one at a time, are each their own batch, because the records cannot tell that they belonged together.

**Contents.**

- Pod run analysis, in the shape of the hand-written analysis: sources; the run (pod, card, round and shot, result, times, estimated cost, who approved); what we got; each graph's outputs and state, with **Not tried** said plainly; findings; suggested next steps; error log; folder structure with counts, frame ranges and sizes.
- Run report: shots done, failed, not started, stopped or running, each failure's reason in plain words; files recorded; the pull; pods used; time; estimated cost and the cap; who approved.
- Batch summary: what was asked; what we got; every shot with its state, pod and pod report; failures grouped by cause; shots never tried; time and cost per round and in all; error log; folder structure.

**Rules for what is written.**

- Only what the records show. Files are not opened and inputs are not checked, and the documents say so. What is not recorded is written as not recorded.
- Costs are estimates (listed price x time), never called the bill.
- 0-byte files and a missing eye are marked only when there were errors.
- Keys, tokens and URLs are stripped, and this PC's home folder is shortened to `~`.
- The one read outside the app's records is a listing, over S3 and read-only, of the output folders the run named. No-spend mode, no S3 keys or a datacenter without S3: the document says the folders were not read.
- Nothing is written into the repository or the volume.

**Slack** goes through the one Incoming Webhook (Connect, Slack).

- By hand: **Send To Slack** shows the destination and the exact text, and sends only on a yes. The send carries a digest of the text shown; if the report changed meanwhile it is refused.
- By itself: off by default. *Connect, Slack, Run Reports*, ticked and saved. An import on its own posts its run report when it ends.
- **For rounds queued together, post** (a choice beside the checkbox, usable when it is ticked): **One Batch Summary** (default: one message when the last round ends), **One Report Per Round** (each round's run report as it ends, no summary), or **Both** (the round reports, then the summary).
- Only the window can change the checkbox and the choice: no MCP tool sets them, and a configuration export does not carry them.
- The message is a compact summary (counts, shots grouped by reason, pods, cost). The pod run analysis is never posted.
- Every send, and every failed send, is a History entry.

This is separate from ADR-086's job messages, which stay as they were.

**Pod card.** The button row is **Config, Reports, Logs**. Details moved to a **+ / -** button in the card header (labelled Show Details / Hide Details).

## Screens and buttons

| Where | Button | What it does | What it shows |
|---|---|---|---|
| Pod card, button row | **Reports** | Opens the pod's reports window | This pod's runs, newest first; "No run is recorded for this pod." when none |
| Pod reports window | run list | Picks a run | That pod run's analysis |
| Pod reports window | **Export** | Saves the analysis shown | That pod run |
| Pod reports window | **View Round Report** / **Back To The Analysis** | Switches between the analysis and the round it belonged to (queue runs only) | That import |
| Pod reports window, round report | **Send To Slack** | Preview, confirm, send | That import |
| Pod card, header | **+ / -** | Shows or hides the card's details | Not a report |
| Activity window, **Run Reports** tab | **Latest Analysis** | Opens the file, with its path on this PC | The pod run that ended last, any pod |
| same | **Batch Summaries** list | Opens a summary | All batches |
| same, a batch summary | **View Analysis** (per shot) / **Hide Pod Report** | Opens that shot's latest pod report below | One pod run |
| same, a batch summary | **Export**, **Send To Slack** | Save; preview, confirm, send | That batch |
| same | **Round Runs** list | Opens a run report | All imports, purged ones included |
| same, a run report | **Send To Slack** | Preview, confirm, send | That import |
| same | **Pod Runs** list, then **Export** | Opens and saves an analysis | All pod runs the History keeps |
| Activity window, **Jobs & Changes** tab (History) | **View Report**, **View Analysis**, **View Summary** | Opens the Run Reports tab on that one | The import, pod run or batch of the row |
| Queue, **Imports** tab | **Batch Summary** | Opens the summary, with the same Export, Send To Slack and View Analysis | The batch that import belongs to |
| Connect, **Slack**, Run Reports | "Post a run report to Slack by itself ..." then Save | Turns automatic posting on or off (off by default) | All later imports |
| same | "For rounds queued together, post": **One Batch Summary** (default), **One Report Per Round**, **Both**; then Save | Chooses what is posted by itself | Rounds queued by one Import Rounds action |

A round report is shown and sent; it has no Export button.

```
Pod run ends ──> pod run analysis ──┐
                                    ├──> batch summary ──> Slack (by hand, or automatic when turned on)
Import ends ───> run report ────────┘         ▲
                      │                       └── Queue, Activity, History
                      └──> Slack (by hand, or automatic when turned on)
Pod card "Reports" ──> that pod's analyses ──> its round's run report
```

### The same from MCP

| In the window | Tool |
|---|---|
| Round Runs, a run report | `run_report` `list`, `get` |
| Send To Slack on a run report | `run_report` `preview`, then `send` |
| Batch Summaries, Batch Summary | `run_report` `batches`, `batch` |
| Send To Slack on a batch summary | `run_report` `batch_preview`, then `batch_send` |
| Latest Analysis | `run_analysis` `current` |
| Pod Runs, a pod's Reports | `run_analysis` `list` (`pod_id`), `get` |
| The automatic-post checkbox and the rounds-queued-together choice | window only |

`send` and `batch_send` need `approved_by` (a person's name), `confirmed: true` and the preview's `digest`.

## Consequences

- A run that never reached a pod run (its task failed first, no card was free, the app quit while it ran) has no pod run analysis. It is in the run report and the batch summary.
- Runs started outside the app (ComfyUI's own page) are not recorded and appear in none of the three.
- The folder listing is taken when the run ends, so files from earlier runs in the same folder are counted too.
- "Files recorded" counts what ComfyUI reported per graph. A graph that failed partway may have written files that are only visible in the folder listing.
- A run report built from the Queue can lose detail after **Dismiss Failed** (those shots come from their History line). A purged import is read from the copy kept when it ended; one that ended before this version has none.
- History lines that carry a report are much larger than the others. The History keeps its line limit, so old reports go when old lines do.
- Retrying a task of a finished import makes it active again, so it ends again: a new History copy, and with automatic posting on, another message.
- With several processes on one machine, the one that owns the queue records the end of an import; all of them must run this version.

## Later (nice to have)

- **A summary across batches** (a day, or a delivery): the same roll-up over several Import actions. Left out because the records do not say which separate actions belong together, and the owner asked for the batch.
- A combined view for manual Run Workflows runs on several pods: they share no identifier, so each has its own analysis.
- Checking inputs against outputs (plate counts against frames written). It needs the input folders listed and matched per adapter.

## Verified

Core tests (`libs/core/tests/runreports.test.ts`), MCP and parity tests, and browser tests (`e2e/run-reports.spec.js`) with a fake queue, fake volume listing and fake webhook. Not verified: a real pod run, a real volume listing, a real Slack post, and the packaged app.
