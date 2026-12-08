# ADR-098: Clearing a depth cache's working passes after a run

Status: accepted (Lucas, 2026-12-09: "it keeps our volume size down")

## Context

The depth cache node (`ComfyUI-BincDepthCache`, v003 and v004) writes four passes into its cache folder: `raw/`, `med/`, `fwd/` and `depth/`, then `DEPTH_CACHE_REPORT.json`. The first three are working files between the node's own steps. They stay on the network volume.

Read from the node's code: a later run reuses a finished cache from the report (same settings) and the frames in `depth/` only. It never opens `raw/`, `med/` or `fwd/` of a finished cache. The Load node reads `depth/`.

## Decision

A switch in Default Configuration, **Clear Depth Working Passes After a Run**, off by default. When on, a shot run that succeeded (a queue task, or a run started by hand in which every graph finished) is followed by removing the working passes of the caches its graphs build. It runs in the background and never fails or holds a run.

Only listed keys of the form `<cache>/(raw|med|fwd)/<number>.exr` are removed, one by one. Never a recursive delete. `depth/`, the report and every other file stay.

Nothing is removed unless all of these hold; otherwise the History says why:

- the switch is on, and the app is not in no-spend mode;
- the run succeeded, and ran whole graphs (not a frame range);
- every graph of the run can be read, and each cache folder is written in it as a `depth_cache*` folder under `/workspace/comfy-shared/output` (not wired in from another node, not under `models` or `tensors`);
- no graph of the run reads or writes `raw`, `med` or `fwd` itself;
- not a locked shot (the locked list, `04_GRAPH`, the project tracker);
- the folder holds no model weight file;
- the report is there and clear, matches the graph's frame range, and `depth/` holds exactly its frames, none empty and nothing else;
- no other queue task that is waiting, running, held or interrupted is of the same shot or uses the folder (a waiting, running or held task whose graphs are not known yet counts as using it);
- no other run under way uses it: runs of this app, split and chunked jobs, and the chunked run records of every process on this PC;
- the list of files to remove could be written to `deleted-depth-caches-<day>.tsv` first.

The other runs are looked for again just before the first removal.

The switch is kept in its own file, `depth-cleanup.json` in the config folder, as the MCP blocks are (ADR-096): no configuration save, import, undo or reset touches it, and no MCP tool reads or sets it. A file that is missing or unreadable means off. It is not carried by a configuration export.

## Consequences

- Removed files cannot be brought back. Rebuilding them means building the cache again in a new folder.
- A v004 cache whose `depth/` is later damaged is finished again by running the depth model for every frame, because the kept `raw/` frames are gone.
- Another computer's queue and runs are not seen, even on the same volume; nor is a run started in ComfyUI's own page, or a whole-graph (chunking off) run of another process. Such a run does not need the removed files if it reuses the finished cache.
- Runs split across pods (`run_split`), frame-range runs and `run_shot_chunked` clear nothing.
- A copy of the working passes already on this PC stays there, and a later push of `output` would put them back.
- The emptied `raw/`, `med/`, `fwd/` folders stay.
