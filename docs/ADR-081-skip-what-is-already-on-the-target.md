# ADR-081: A push over S3 skips what is already on the target

**Date:** 2026-12-05
**Status:** Accepted; built: `libs/core/src/s3skip.ts`, `libs/core/src/localcount.ts` (`listLocal`), `libs/core/src/syncrun.ts` (`s3Plan`, the per-file branch), `sync.s3LsCmd`. Tests: `libs/core/tests/localcount.test.ts`, `libs/core/tests/syncstorage.test.ts`. Not tried against a real volume or storage.
**Related:** ADR-007 (the S3 transport), ADR-080 (a storage as a target, totals over S3).

## Context

A push over S3 is `aws s3 cp --recursive`, which has no skip: every push sends every file again. Brynley's push of the project and plates (about 18 GB, 11,640 files) stopped part way; the next push started from the first file. `aws s3 sync` skips, but ADR-007 chose `cp` because `sync` struggles past 10,000 files (RunPod's own listing is slow). The SSH transport already skips (`rsync`, the `existing` choice); the S3 one never did.

## Decision

1. **List once, compare, send the difference.** Before a folder is sent, the target below the folder is listed once with sizes (`aws s3 ls --recursive`, three minutes at most) and set against the local walk that already counts the push (ADR-080), with the same excludes. A file that is there with the same size is not sent. A file there at another size is sent again. The size is the whole test: `update`, `size` and `checksum` all mean "same size" over S3 (S3 has no cheap content hash, and an upload's time is never the file's own); `replace` sends everything and lists nothing.
2. **The count is what is left.** The run's totals and the confirmation's count are the files and bytes still to send, so "1285 of 11640 files" starts at what is really going. A line in the log says how many files were left out.
3. **File by file only when it pays.** The files to send go as one `aws s3 cp` each, in a pool (at least 12 at a time): a process per file is slow for a first push of thousands of small files. So it is done only when the files already there are at least a tenth of the bytes and at most 20,000 files are left; else the folder goes whole, as before, and the log says the few files there were not worth it.
4. **A failed listing sends everything**, with a warning in the run (never an error: the push is what the person asked for). An empty target (`aws s3 ls` answers 1 with no output) is a normal first push.
5. It applies to a volume over S3 (`volume:<id>`, a stopped pod) and to a storage target (`storage:<id>`).

6. **Progressive, in parallel.** Every folder of the push is read on this PC and listed on the target at once (three at a time), not one after the other, and a folder's copy starts the moment its own plan is ready: the first folder does not wait for the biggest. While they are read the Sync window shows a line per folder that keeps updating (`Reading comfy-shared on this PC: 12,000 file(s), 41 GB so far`, `Listing what plates already has on the target: 8,000 file(s) so far`), then the folder's result (`plates: 3,100 file(s) to send, 18 GB, 8,500 already on the target`), which goes when its copy begins. The run's total grows as each plan arrives and ends as the sum. The running counts are for the window; the log keeps the results.

## Consequences

- A push that was interrupted carries on where the target has it, whatever order `aws` uploaded in.
- The first look at a very large target costs a listing (RunPod's is slow past 10,000 files; the run says Listing meanwhile). A listing that times out sends everything.
- A file changed locally to the same size is not sent (changed by the amendment below for small files). `replace` (Sync window) sends everything.
- Not skipped: files that changed on the target to a different size are overwritten by the local one, as before.

## Amendment 2026-12-13: a small file edited to the same size

Lucas: "for graphs, the main risk is the same-size edit when no pod is running". A graph with one digit changed has the same size, so it was "already there" and never reached the volume.

- `aws s3 ls` also prints when each file was last written (in this PC's local time, to the second). `s3skip.parseLs` now returns it beside the size, and the local walk (`listLocal`) carries each file's modification time.
- A file of **at most 1 MiB** with the same size on the target is still **sent again when it was written here after the target's copy** (plus 2 s of slack for the clocks and the rounding). The run says how many: "N file(s) have the same size as on the target but were written here after it, so they are sent again".
- Bigger files (frames, videos) stay size-only: they are never edited in place, and a frame that merely looks newer (a copy made today) must not send gigabytes again.
- `keep` (never overwrite) is unchanged: nothing there is replaced, whatever its time. `replace` still sends everything. When either time is not known, nothing changes.
- A file sent again gets the upload time, so the next push skips it: it goes once per edit.
- Auto sync (ADR-046), the pull side: a file the volume reports as written since the last sync, at the **same size**, is pulled when this PC's copy is as last synced (size and time as the manifest has them). A copy that changed here as well is left alone, never overwritten; a copy that differs in size is decided by the conflict rule as before.
- Not changed: a pull of a whole folder over S3 (`aws s3 cp --recursive`) has no skip at all and copies everything again.
