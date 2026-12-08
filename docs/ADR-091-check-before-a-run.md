# ADR-091: Check the volume before a run; writing over files needs a yes

Status: Accepted (2026-12-08). Not yet released, and not yet seen on a real pod.

## Context

A run failed with "cache folder is not empty" only after a pod had been rented: an earlier run had stopped part way and left its depth cache behind. Lucas then asked: "if a pod run is going to wipe out an existing dpx set or other set of outputs, also detect this - test well. notify the user and make them approve the run first."

## What the writers do (read from their code)

| Writer | Existing files |
|---|---|
| OCIO Write | **Replaces them without asking** (its prompt exists only on the canvas) |
| The plate DPX writers and 16-bit saver of the node packs | Refuse; the run stops |
| Core savers, video combine | Number their files; nothing is replaced |
| Any other node with an output folder or file input, or named as writing (write, save, export, encode, render, carry, review, stick, dump) | Unknown to the app |
| Depth cache build | Refuses a folder that is not a finished cache of the same settings |

## Decision

1. The app reads the exact graphs a run will send, finds the folders they write to, and lists those folders on the volume.
2. Outcomes:

| Found | What happens |
|---|---|
| Files OCIO Write would replace (matched by its file names) | The run **waits for a yes** |
| Files in the folder of an unknown writer | The run waits for a yes |
| Frames in a never-overwrite writer's folder | The run waits for a yes; it is likely to stop with "frames exist" |
| The check cannot be made (listing fails, graph unreadable, destination wired from another node) | The run waits for a yes |
| An unfinished depth cache | The run fails before a pod is rented. It cannot be approved, only cleared |

3. A failed listing is never read as an empty folder. Only `aws s3 ls` exiting 1 with no message means "nothing there".
4. **Where the yes is given:** a tick on the last step of Import Rounds (the ticked folders go with the import); "Approve Overwrite And Run" on a held task in the Queue; a confirm on a manual run and on a failed graph's retry; `overwrite_ok` or `approve_overwrite` for the MCP tools, only after asking the person. A person's retry (Retry, or a retry with more GPUs) is not a yes: the run is checked again and no earlier approval covers it.
5. A run already under way is not asked again when the app continues it by itself (automatic retry, reattach, the ranges of a split run): those files are its own. The queue still rents no pod for a continuation that an unfinished cache would stop.
6. **Clearing a depth cache** removes only the files of an unfinished one, on two presses, after looking again; never frames, a finished cache, a locked shot, a folder holding model weights, or the cache of a shot the queue is running. Every removed key is written to a file in the app's config folder.

## Limits

- A manual run on a pod with no known network volume is not checked, nor is anything in dry run.
- Raw prompt submissions (the `submit_job` tool, the ComfyUI bridge's `queue_prompt`) are not checked.
- A split run checks the first pod's volume only.
- A manual yes covers what the check finds when the run is sent; the Queue records the import's approver.
- Clearing does not see a run started by hand outside the queue.
- A node that writes with no output input and none of those names is not detected.
- The check says what is there when it looks; files written between the check and the run are not seen.
- S3 does not reliably show empty folders, so an unfinished cache made only of empty folders is not detected.
- For a finished cache, only the report and the presence of depth frames are checked, not whether its settings match.
- Which nodes write, and how, is decided in `libs/core/src/preflight.ts`.

## Open

The client project's rule is that nothing on the volume is overwritten. This record lets a person approve an overwrite, as Lucas asked, including on those rounds. Refusing them outright is not built.
