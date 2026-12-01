# Handing the local pod to Binc

The message to send, and what to do before sending it. Details: [`README.md`](README.md), "A local copy of the pod".

## Before sending

1. The scripts are merged into `develop` and pushed (the default branch, so a plain clone has them).
2. Binc can read `comfy-workflow`, `comfy-node-packs` and the `comfy-app` package on `ghcr.io` (package access is set separately).
3. A RunPod S3 key made for Binc, sent privately and never written here.

## The message

`./local-pod.sh` walks through every step, finds the project and plates folders itself when they are in their usual places, and asks before it copies anything.

```text
Hi Binc, to run a local copy of our RunPod pod:
  git clone git@github.com:bluecollardev/comfy-workflow.git
  cd comfy-workflow/apps/comfy-app
  ./local-pod.sh
Or in VS Code: open the comfy-workflow folder, then Terminal > Run Task >
"local pod: guided setup and start".
Have a GitHub token with read:packages ready, and the storage keys I'll send
separately. We haven't run this on a Linux GPU box yet, so send me any errors.

Use the container only (local-pod.sh): it's the same image, settings and folder
layout as RunPod, on Linux with an NVIDIA card. You don't need the native
install (./start.sh comfy, set up for the Mac and not a copy of the pod) or the
RunPod Manager desktop app (./start.sh desktop, which manages pods and doesn't
run ComfyUI).
```

Remove the "haven't run this on a Linux GPU box" line once someone has.
