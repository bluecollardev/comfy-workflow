# 4K per eye MV-HEVC Apple Spatial: what is needed

For Binc, 2026-12-08. From reading public sources and source code. **Nothing was encoded or tested**, and your script has not been seen.

## What was asked

4K per eye MV-HEVC Apple Spatial video, made with your fast, lossless script (an ffmpeg 7.1 encode), run on a CPU.

## Short answer

- RunPod Manager makes MOV and MP4 renders today. It does **not** make MV-HEVC.
- ffmpeg 7.1 **cannot encode MV-HEVC by itself**. It added MV-HEVC decoding only. So the script either uses another tool for that step, uses a patched ffmpeg, or its output is not MV-HEVC.
- A Linux CPU can encode MV-HEVC with `x265`, but **only in 8-bit**.

## What the app makes today

- H.264 MP4 and ProRes 422 HQ MOV.
- Side by side from the left and right frames. The review size is 3840 wide in total (about 1920 per eye), which is **not** 4K per eye. The full size keeps each eye's own width, but it is still side by side, not MV-HEVC.
- It renders on the GPU pod or on Lucas's Mac.

## Ways to make the spatial file

| Route | Needs | Limit |
|---|---|---|
| Apple silicon Mac (macOS 14 or later) with the `spatial` command-line tool | `spatial` installed, the DPX frames copied to the Mac | no rented GPU; judged the simplest route |
| Linux CPU | `x265` 4.0 or later built with `-DENABLE_MULTIVIEW=ON`, a separate muxing step, Apple's spatial metadata written afterwards | 8-bit only; not shown to play as spatial on an Apple device |
| CPU-only RunPod pod, or a job reading from Wasabi | the Linux route, plus app support that does not exist yet | same limits |

`spatial` is a third-party tool (by Mike Swanson), not Apple's. The format does not require it.

The node pack's spatial encode node already uses `spatial`: it writes a ProRes 422 HQ file per eye, then runs `spatial make`. It runs on macOS only.

### The Linux route, step by step

1. ffmpeg turns each eye's DPX into 8-bit 4:2:0. The colour matrix and range must be stated, not guessed.
2. `x265 --multiview-config` writes the two views into one raw HEVC stream.
3. A muxer puts it in MOV or MP4. A third-party write-up uses MP4Box.
4. The spatial metadata is added. Without it, Apple devices do not treat the file as spatial.

## Metadata Apple expects

From Apple Movie Profiles (version 0.9 beta, June 2025):

- Required: `vexu` with `eyes`, `stri` (both views present), `cams/blin` (camera baseline, above zero) and `cmfy/dadj` (disparity adjustment, -1 to 1).
- Should be present: `hfov` (horizontal field of view).
- Optional: `hero`, `proj` (missing means rectilinear).
- No resolution or bitrate limit is set by the profile.

ffmpeg 7.1's MOV muxer can write these boxes when the stream already carries the information. No ffmpeg 7.1 command-line option to set the baseline or field of view was found (inferred, not exhaustively checked). Whether MP4Box writes `vexu` is not confirmed.

## "Lossless"

- `x265 --lossless` is lossless only against the frames x265 receives.
- Against DPX of more than 8 bits, the Linux route is not lossless: the frames are reduced to 8-bit, and the RGB to YUV and 4:2:0 steps also lose data.
- The existing spatial node is not lossless either: ProRes 422 HQ, then `spatial` at quality 0.75 by default.
- Whether Apple devices play lossless HEVC is **unknown**: no source was found either way. It needs a test on the device.

## What is needed from you

1. The script, or its exact commands, and the output of `ffmpeg -version`.
2. Which tool writes the MV-HEVC (`x265`, `spatial`, a patched ffmpeg, other), and on which machine and OS it has run.
3. Is the output true two-view MV-HEVC, or side-by-side HEVC?
4. Is 8-bit acceptable, or must it be 10-bit?
5. What "lossless" means here: mathematically (against what), visually, or no scaling.
6. The exact size of "4K" per eye.
7. Camera baseline, field of view, disparity adjustment and hero eye. The node's 65 mm, 90 degrees and 0 are only its defaults.
8. The source colour encoding, and the target matrix, range and tags. Is there audio?
9. Which device and player must play it, and has an output of your script played as spatial there?
10. Which CPU machine "on the wasabi" is, and whether frames are copied to Wasabi first.

## Then, on our side

- Add an optional "Spatial (MV-HEVC)" render for a left and right pair, off by default, outside the graph and the GPU run, with a frame count check, a record file and publishing. This is an estimate of scope, not a design.
- Make one short clip and check it as spatial on your device before any full shot.

## Sources

- ffmpeg 7.1 x265 wrapper (no MV-HEVC encoding; none in its VideoToolbox encoder either): https://github.com/FFmpeg/FFmpeg/blob/n7.1/libavcodec/libx265.c
- ffmpeg changelog (7.1: MV-HEVC decoding): https://github.com/FFmpeg/FFmpeg/blob/master/Changelog
- ffmpeg 7.1 MOV muxer: https://github.com/FFmpeg/FFmpeg/blob/n7.1/libavformat/movenc.c
- x265 options (multiview build flag, lossless): https://x265.readthedocs.io/en/master/cli.html
- x265 4.2 source (two views must be 8-bit): https://bitbucket.org/multicoreware/x265_git/src/4.2/source/common/param.cpp
- `spatial` tool: https://blog.mikeswanson.com/spatial
- Linux-style encode and mux write-up: https://blog.mikeswanson.com/mv-hevc-with-x265-and-nvidia/
- Apple Movie Profiles: https://developer.apple.com/av-foundation/Apple-Movie-Profiles.pdf
