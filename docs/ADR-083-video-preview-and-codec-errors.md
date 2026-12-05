# ADR-083: Video preview: say why a video does not play, enable HEVC, make an H.264 preview on demand

**Date:** 2026-12-05
**Status:** Accepted; decisions 1 to 3 built 2026-12-05 (`libs/core/src/videopreview.ts`, `OutputViewerModal.vue`, `electron/main.cjs`), decision 4 is a request outside the repo (in the runbook log).
**Related:** ADR-045 (the volume source, `s3file://`), ADR-048 (renders and proxies, `localfile://`), ADR-058 (Outputs eyes).

## Context

In the Outputs window the viewer showed, for `archival-071_MAIN_SBS_proxy_gamma_2_4_encoded_rec_709.mp4` from the `qc72-v001` round, "This codec cannot be played in the app. Download the file and open it in DJV".

What was checked on 2026-12-05:

- The file (2.3 MB, read from the volume) is plain **HEVC Main, `hev1`, yuv420p, 1920x540, 24 fps, 72 frames**, BT.709. Its `moov` index is at the **end** of the file (`ftyp`, `free`, `mdat`, `moov`): the graph's `OCIOWrite` (x265 through ffmpeg) does not write `-movflags +faststart`.
- The app runs **Electron 44 (Chromium 152)**. In a bare Electron 44 on a Mac, that same file plays from disk, and so do test files tagged `hev1` and `hvc1` and a 10-bit Main10 one, with or without the `PlatformHEVCDecoderSupport` feature. So HEVC itself is not the blocker on this Mac.
- Through a stand-in for the `s3file://` handler (it copies only `content-type`, `content-range` and `accept-ranges`, and drops `content-length`), the file plays with and without Range support, with `moov` first or last. So the handler's header shape is not the blocker either.
- The viewer says "codec" for every media error with code 3 (decode) or 4 (source not supported). Code 4 also covers a source the page could not fetch or a wrong type, so the sentence can be wrong and hides the real cause.

So the cause is **not yet known**; what is known is that the message cannot tell us. ProRes (and some HEVC `.mov`) do not play in Chromium at all, which is the case the message was written for.

## Decision

1. **Say what failed.** When a video fails, the viewer keeps its sentence only for what is known (ProRes and other codecs Chromium does not ship) and otherwise shows the browser's own error: the code's name (`MEDIA_ERR_SRC_NOT_SUPPORTED`, `MEDIA_ERR_DECODE`, ...), its message, the file's name and extension and where it was served from (volume, pod, this PC). The same line goes to the app log, so a failure on another machine (Brynley's) can be read back (the same rule as "need to see Binc's logs").
2. **HEVC decoding on, explicitly.** The main process turns on `PlatformHEVCDecoderSupport` before the app is ready, so HEVC plays through the OS decoder (VideoToolbox on a Mac, Media Foundation on Windows) on builds and platforms where it is not on by default. It does nothing for ProRes.
3. **Make Preview.** A video the player rejects offers **Make Preview**: ffmpeg on this PC reads the file (the signed volume address, the pod's file, or the local path) and writes an H.264 `+faststart` mp4 of the same frames into the preview cache (`<config>/video-previews/<hash>.mp4`, keyed by the source key, size and time); the viewer then plays that copy and marks it "Preview copy (H.264)". The original is never touched, never uploaded, and Download still gets the original. Without ffmpeg on the PC the button says so and how to install it. Covers ProRes and any HEVC the OS cannot decode. A cached preview is used at once the next time.
4. **Request, not code: the graphs.** The `qc72` graphs' video write should add `-movflags +faststart` (the index first, so a file starts playing before it is fully read) and `-tag:v hvc1` (the tag QuickTime, Safari and Chromium on macOS expect). The graphs live on the volume and belong to the graph owners; the request is written into the runbook log. The render settings' "H.264 too" (ADR-048) already gives a playable file for the app's own renders.

## Consequences

- A failing video now states its real error, and that error is in the app log.
- A video that no player can open still has one click to a playable copy, at the cost of an ffmpeg run (seconds for a proxy, longer for a large ProRes) and a cached file on this PC; the cache is cleared with the other previews.
- Decision 2 may be redundant on Electron 44 and a Mac (shown above); it is kept so the behaviour does not depend on Chromium's default.
- If the real cause of the 2026-12-05 failure is neither HEVC nor the handler, decision 1 will show it in the first run after this change; the ADR is amended then.

## Not done

- Playing ProRes in the page (no decoder is shipped), a built-in player of our own, ffmpeg bundled with the app.
- Transcoding on a pod (the poster jobs do that for first frames; a preview of a long file there is a separate step).
