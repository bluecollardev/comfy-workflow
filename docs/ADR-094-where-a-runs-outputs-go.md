# ADR-094: Where a run's outputs go

Status: accepted. Date: 2026-12-08.

## Context

Import Rounds had no per-run say about where outputs end up. The saved settings
decided: a configuration's Auto sync (applied to every pod it creates), a
volume's Auto sync, the sync rules (This PC from the volume, This PC pulling from
a storage), and the render's default pull. A run could fill this PC's disk or
fail copying to it. The owner asked for: an override of every "to this PC"
setting for the run, off by default, and a push to a storage by default (Wasabi).

## Decision

Two choices per import, on step 3, stored on the import record (`sync_to_pc`,
`push_to`), shown in the Queue, and taken by `plan_round_import`, `import_round`
and `import_rounds`. They exist only when the import runs workflows.

### Sync To This PC (default: off)

Off: the app copies nothing of this run's outputs to this PC by itself, whatever
is saved. No saved setting is changed. On: the saved behaviour, and Auto sync for
the new pods can be switched on as before. A caller that asks for `auto_sync`
pull and says nothing about `sync_to_pc` gets on; asking for both off and a pull
is refused.

It is a switch inside the existing paths, not a second sync:

| Path | What off does |
|---|---|
| Configuration `auto_sync` at pod creation (`pods.create`) | pull is not turned on (`local_sync: false`); a configured push stays |
| Auto sync pull, any pod or volume setting, including the run's fast path | files of the run are left out |
| Sync rules, This PC from the volume (`localcopy.onEvent`) | the run's folders are skipped, with a History line |
| Sync rules, This PC pulling from a storage (`localcopy.fromStorage`) | the same |
| A render pulling because `render.pull` is saved on | the same |

The run's outputs are recorded in Auto sync's state file (`kept_off`): the
volume, the shot, when the run started and ended, the folders its graphs name,
and the folders of its videos and pushed files. A file is held when it was
written while the run was going and lies in one of those folders or under a path
segment named after the shot. Events that name only a folder (Approved,
Published) stay held for the run's own shot folders and videos.

What is not blocked: anything a person asks for (Sync Now, a download, a render
with Sync ticked), and logs, reports and previews, which are not outputs. A later
import of the same shot with Sync To This PC on releases the shot. Entries are
dropped after 30 days.

### Push To Storage (default: the default storage, else Wasabi, when ready)

One of the enabled, complete storage adapters, or None. The MCP argument also
takes a list. The client's BH bucket is never a destination: `publish-s3` and
`panama-s3` are refused, and so is a storage of your own that names the Panama
bucket or the saved publishing bucket.

When: after a run ends successfully, and after its videos when Generate Outputs
is on (failed videos do not hold back the frames). The push does not hold the
task, the pod or the import: the pod's idle stop works as before. It uses Auto
sync's uploader (`sendToStorages`): a running pod on the volume sends its own
files; otherwise, and for files over the single-upload limit, they are read from
the volume through a temporary file on this PC, which is removed. So no pod is
kept or rented for an upload. Each batch is an ordinary storage upload job
(Activity, progress, Cancel, History).

What: files under the folders the run's graphs name (and the shot's folder),
written since the run started, plus the videos generated for it. No model
weights, no depth cache, nothing outside `comfy-shared/output`. Keys are the
path below `output/`, as the sync rules lay them out. Same-size files already on
the storage are written again, because a re-rendered DPX has the same size.

Failure: the task stays done, says what did not arrive, and offers Retry Push
(`queue_task` `retry_push`). The app first tries once more by itself. An app that
stops mid-upload shows the push as failed when it starts again.

None: the import pushes nothing itself. Saved sync rules still send what they
send; this choice does not switch them off.

## Consequences

- With a storage rule for the same volume as well, the same files can be sent
  twice.
- "Written since the run started" uses the volume's listing times, with two
  minutes of slack. Another job writing the same shot's folders during the run is
  counted as this run's.
- A graph writing straight into `output/` is matched only by file names that
  carry the shot's name.
- The choices are carried out by the process that owns the queue (ADR-088). An
  app or MCP server older than this ignores them until restarted.
- Storage adapters, their keys and the sync rules are per machine: another
  machine needs its own.

## Open points

- A storage volume as a destination (another RunPod network volume) is not built:
  sync rules refuse a volume as a destination, and nothing copies volume to volume
  per file. Volume Clone copies whole volumes and is not a fit.
