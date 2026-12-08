# ADR-093: Deliverables are not runs; where videos are encoded

Status: **Proposed** (2026-12-08), except point 4, which is decided. Nothing in this record is built beyond what ADR-090 already does.

## Context

Binc's message, relayed on 2026-12-08: videos are deliverables, to be kept out of the graph and out of the run. The wanted deliverable is 4K per eye MV-HEVC Apple Spatial, made with Binc's own fast, lossless script (an ffmpeg 7.1 encode), "free on the wasabi with a CPU".

The question asked the same day: should renders happen on the GPU pod that processes the DPX frames, or can a longer job on a cheaper pod handle it?

## What is true today

- Generate Outputs (off by default, ticked per import) encodes on the pod that ran the workflows, so the GPU pod bills while ffmpeg works. A local render with this machine's ffmpeg also exists.
- Side By Side is a per-run choice and a setting (ADR-090). It defaults to Off; Both makes a 3840 review copy and a full-width file.
- The app can sync to a Wasabi storage. It has no way to rent a CPU-only pod, and no job that encodes from Wasabi.
- The app does not make MV-HEVC. The node pack's spatial encode node uses Apple's `spatial` tool, which runs only on macOS. Binc's script has not been seen here, so whether it needs that tool is unknown.

## Proposed decision

1. **Deliverables are a separate step after the frames**, never a graph node and never part of the GPU run.
2. **Encode on CPU, not on the DPX GPU pod.** A longer job on a cheaper machine is acceptable; encoding is not what the GPU is rented for.
3. **Use Binc's script as it is.** No encode settings are invented here.
4. **Generating and publishing videos stays in the app, and is optional** (decided by Lucas, 2026-12-08: "i still want the ability to generate and publish videos so don't change that, it just needs to be optional"). Generate Outputs and publishing are off unless ticked; Side By Side is off unless chosen ("yes default to off").

## Where the CPU job could run

| Where | Cost | What it needs |
|---|---|---|
| The CPU machine Binc means | Free, as described | Knowing which machine, and how it reads the frames |
| A Mac | Free | Pulling the DPX first; the only choice if the script needs Apple's `spatial` |
| A RunPod CPU pod on the same volume | Billed, below a GPU pod | New app support; not possible if the script needs macOS |

No encode time or price has been measured, so none is quoted.

## Open questions

1. The script itself: where it is, and what tools and which machine it needs.
2. Which CPU machine "on the wasabi" is, and whether frames are copied to Wasabi first.
3. Does the deliverable start by itself when a shot's frames are complete, or on a button?
