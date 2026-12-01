# Handing the local pod to Binc

The message to send, and what to do before sending it. Details: [`README.md`](README.md), "A local copy of the pod".

## Before sending

1. The scripts are merged into `develop` and pushed (the default branch, so a plain clone has them).
2. Binc can read `comfy-workflow`, `comfy-node-packs` and the `comfy-app` package on `ghcr.io` (package access is set separately).
3. A RunPod S3 key made for Binc, sent privately and never written here.

## The short way

`./local-pod.sh` walks through the steps below, asking as it goes, so the message can be:

```text
Hi Binc, to run a local copy of our RunPod pod:
  git clone git@github.com:bluecollardev/comfy-workflow.git
  cd comfy-workflow/apps/comfy-app
  ./local-pod.sh
Have a GitHub token with read:packages ready, and the storage keys I'll send
separately. We haven't run this on a Linux GPU box yet, so send me any errors.
```

## The message

```text
Hi Binc, here's how to run a local copy of our RunPod pod.

You need: Linux with an NVIDIA card, Docker, the NVIDIA Container Toolkit,
git and rclone. Disk: tens of GB for the image, plus about 400 GB if you
want all the models.

1. Get the code
   git clone git@github.com:bluecollardev/comfy-workflow.git
   cd comfy-workflow/apps/comfy-app

2. Log in to the image registry (use a GitHub token with read:packages
   as the password)
   docker login ghcr.io -u YOUR_GITHUB_USERNAME

3. Set the storage keys (I'll send them separately)
   export RUNPOD_S3_ACCESS_KEY=...
   export RUNPOD_S3_SECRET_KEY=...

4. Copy the files from the volume (preview first)
   ./pull-volume.sh graphs rounds input --dry-run
   ./pull-volume.sh graphs rounds input
   ./pull-volume.sh models        # about 400 GB, safe to stop and rerun

5. Start it
   ./run-docker.sh
   Then open http://127.0.0.1:8188. Ctrl+C stops it.

If your project tree and plates are on your machine, start it like this
(the project tree is writable, the plates are read-only):
   PROJECT_ROOT=/path/to/CANALV2 PLATES_ROOT=/path/to/plates ./run-docker.sh

Heads up: we haven't run this on a Linux GPU box yet, so send me any
errors. Full notes are in apps/comfy-app/README.md.
```

Remove the "haven't run this on a Linux GPU box" line once someone has.
