# ADR-080: Sync from this PC to a storage, S3 uploads that work, and a total for a push over S3

**Date:** 2026-12-05
**Status:** Accepted; built: `libs/core/src/sync.ts` (`storageProcessEnv`, `awsConfigFile`, `s3Requests`, `VolumeRef.endpoint/prefix`), `libs/core/src/syncrun.ts` (`storage:<id>`, `s3Count`), `libs/core/src/localcount.ts`, the Sync window (`SyncRoute.vue`, `SyncModal.vue`), the Local PC row's Sync button (`VolumesModal.vue`), Default Configuration `s3_single_part`. Tests: `libs/core/tests/localcount.test.ts`, `libs/core/tests/sync.test.ts`, `e2e/sync-targets.spec.js`. Not tried against a real Wasabi bucket or a real slow link.
**Related:** ADR-007 (the S3 transport), ADR-046 (Auto Sync), ADR-063 (storage adapters), ADR-067 (From and To in the Sync window), ADR-072 (This PC as a destination).

## Context

Four things came out of one session (v1.9.15 to v1.9.17):

1. A push over RunPod's S3 from Binc's Mac failed on every file over 8 MiB with `SignatureDoesNotMatch` on `CreateMultipartUpload`; small files went up. His CLI was `aws-cli/2.40.3`. Clock, key spelling and the environment were ruled out by the diagnostics of ADR-073 (open item).
2. The Syncs list read "1880 of 0 files", 0%, for the whole run: a push over S3 was never counted (`aws s3 cp --recursive` has no cheap count), so the run had no total.
3. In the Sync window, From "Local PC and this volume over S3 (no pod)" listed the storages and the volume as "Not built yet". Nothing on the Local PC row of Network Volumes could start a sync.
4. "Only one file at a time": the Queue shows one "Files in flight" row because `aws` reports finished files and a total, not what is in flight. The CLI does 10 requests at once by default.

## Decision

1. **Checksums only when required.** Every `aws` call the app makes sets `AWS_REQUEST_CHECKSUM_CALCULATION` and `AWS_RESPONSE_CHECKSUM_VALIDATION` to `when_required`. AWS CLI 2.23+ adds a checksum to uploads by default and RunPod's S3 API answers SignatureDoesNotMatch to it on multipart. This is the likely cause, inferred from the log; it is not confirmed on a real volume.
2. **A fallback switch.** Default Configuration, "Upload each file in one request (S3)" (`s3_single_part`, default off). It points `AWS_CONFIG_FILE` at a private file with `multipart_threshold = 5GB`, so no file uses multipart; a file over 5 GB then cannot be uploaded this way.
3. **Requests in flight.** The same config file sets `max_concurrent_requests` to twice "Parallel uploads" (default 8, so 16), never under the CLI's 10, at most 64. The uplink is the limit; this only stops the CLI being the limit.
4. **A total for a push over S3.** `localcount.ts` walks the folder on this PC (symbolic links skipped, as the push skips them) and leaves out what the command's own `--exclude` globs leave out, so the run starts with a real count and bytes, and the percent moves. `countFor` (the confirmation) uses the same.
5. **A storage is a sync target.** `storage:<id>` is a `pod_id` like `volume:<id>`: the Default Configuration's mapped folders pushed from this PC straight to Wasabi or your own storage with `aws s3 cp --recursive`, using the storage's own keys (never RunPod's) and its directory under its bucket; no pod. Push only: a pull, a files list and a removal are refused. It is the same plan, count, exclude, progress, log, cancel and Queue row as every other sync, and the MCP `sync` tool takes it as `pod_id`.
6. **The window.** From This PC, the To list offers the volume (the route's own push, with its Push and Pull) and each storage, one at a time: ticking a storage unticks the volume and turns Pull off. The Local PC row of Network Volumes has a Sync button that opens this window for the default volume, else the first.

## Not built

- **Several pods for Auto Sync.** A pod cannot read this PC's disk, so for Local PC to volume or storage the Mac's uplink is the limit whatever runs. Pods help a copy between two clouds (volume to Wasabi): the "Run On" pod of ADR-066/067 already does one; spreading one copy across several pods is open.
- **Pausing and resuming a push** and **Auto Sync to a storage** (the storage target is a person's Sync).

## Consequences

- A Mac with a newer AWS CLI no longer needs a downgrade for S3 uploads (to be confirmed).
- The first listing of a very large local tree costs a walk (a minute on an external disk); the run says Listing meanwhile, as it does over SSH.
- The Wasabi target is untried against a real bucket; a failure shows in the run's log like any other.

## Amendment 2026-12-12: the window is two dropdowns

Items 3 and 6 describe the Sync window before [ADR-067's amendment of this date](./ADR-067-sync-source-and-targets.md). Now From and To are two dropdowns of places by name with a Swap between them; Local PC to a storage is the pair From Local PC, To the storage (still `pod_id: 'storage:<id>'`, over S3, push only, no pod), and the Push and Pull switch is gone: the direction comes from the pair. The core is unchanged.
