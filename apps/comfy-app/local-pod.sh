#!/usr/bin/env bash
# The local copy of the pod, step by step: checks this machine, logs in to the image registry, copies the volume's files
# and starts ComfyUI. It asks before every step that downloads or changes anything. It only calls pull-volume.sh and
# run-docker.sh; rerun it any time. Storage keys are asked for when needed, used for this run only and never saved.
#
#   ./local-pod.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SNAP="$HERE/pod.env"
SAVED="$HERE/local-pod.paths"   # the folders chosen last time (this machine only, ignored by git; no keys)
saved() { sed -n "s/^$1=//p" "$SAVED" 2>/dev/null | head -n 1 || true; }
# the host path the pod's graphs name for a mount (COMFY_LINKS in pod.env), when this machine has it
usual() { local d; d="$(sed -n 's/^ENV COMFY_LINKS=//p' "$SNAP" | tr ';' '\n' | sed -n "s|=$1\$||p" | head -n 1)"; [ -n "$d" ] && [ -d "$d" ] && printf '%s' "$d" || true; }

say() { printf '\n== %s\n' "$1"; }
ask() { local a; read -r -p "$1 " a || { echo >&2; echo "no input: stopping" >&2; exit 1; }; printf '%s' "$a"; }
yes_no() { local d="$2" a; a="$(ask "$1 [$([ "$d" = y ] && echo Y/n || echo y/N)]")" || exit 1; a="${a:-$d}"; case "$a" in y|Y|yes|Yes) return 0 ;; *) return 1 ;; esac; }
path_of() { local p; p="$(ask "$1")" || exit 1; p="${p/#\~/$HOME}"; printf '%s' "${p:-$2}"; }

[ -f "$SNAP" ] || { echo "no $SNAP: ask the repo owner to run ./start.sh pod-snapshot" >&2; exit 1; }
IMAGE="$(sed -n 's/^IMAGE=//p' "$SNAP")"

say "1/4 This machine"
command -v docker >/dev/null || { echo "Docker is not installed: install it, then run this again" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "Docker is not running (or needs sudo for your user): fix that, then run this again" >&2; exit 1; }
echo "Docker: ok"
command -v nvidia-smi >/dev/null && echo "NVIDIA GPU: found" || echo "NVIDIA GPU: none. ComfyUI will start on the CPU, which cannot render."
command -v rclone >/dev/null && echo "rclone: ok" || echo "rclone: missing (needed to copy files: sudo apt install rclone, or brew install rclone)"

say "2/4 The pod's image"
if docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "already here"
elif docker manifest inspect "$IMAGE" >/dev/null 2>&1; then
  echo "you can read it; it is downloaded when ComfyUI starts"
else
  echo "cannot read $IMAGE: log in to ghcr.io with a GitHub token that has read:packages"
  if yes_no "Log in now?" y; then
    user="$(ask "GitHub username:")"
    docker login ghcr.io -u "$user"   # docker asks for the token itself
    docker manifest inspect "$IMAGE" >/dev/null 2>&1 || { echo "still cannot read the image: ask for access to the comfy-app package" >&2; exit 1; }
    echo "ok"
  else
    exit 1
  fi
fi

say "3/4 Files from the volume"
def="${COMFY_SHARED:-$(saved COMFY_SHARED)}"; def="${def:-$(usual /workspace/comfy-shared)}"; def="${def:-$HOME/ComfyUI-Shared}"
SHARED="$(path_of "Folder for ComfyUI-Shared [$def]:" "$def")"
export COMFY_SHARED="$SHARED"
if command -v rclone >/dev/null && yes_no "Copy files from the volume now?" y; then
  parts=()
  yes_no "  graphs (the workflows)?" y && parts+=(graphs)
  yes_no "  rounds (shot packs and their nodes)?" y && parts+=(rounds)
  yes_no "  input files?" y && parts+=(input)
  size="$(sed -n 's/^# [0-9]* files, \(.*\)$/\1/p' "$HERE/models-volume.tsv" 2>/dev/null | head -n 1)"
  yes_no "  models (${size:-hundreds of GB})?" n && parts+=(models)
  if [ ${#parts[@]} -gt 0 ]; then
    while [ -z "${RUNPOD_S3_ACCESS_KEY:-}" ]; do RUNPOD_S3_ACCESS_KEY="$(ask "RunPod S3 access key:")" || exit 1; done
    while [ -z "${RUNPOD_S3_SECRET_KEY:-}" ]; do
      read -r -s -p "RunPod S3 secret key (not shown): " RUNPOD_S3_SECRET_KEY || { echo; echo "no input: stopping" >&2; exit 1; }; echo
    done
    export RUNPOD_S3_ACCESS_KEY RUNPOD_S3_SECRET_KEY
    if yes_no "Preview what would be copied first?" y; then "$HERE/pull-volume.sh" "${parts[@]}" --dry-run || echo "the preview failed (see above)"; fi
    if yes_no "Copy ${parts[*]} into $SHARED?" y; then
      "$HERE/pull-volume.sh" "${parts[@]}" || echo "the copy did not finish: run this again, it carries on"
    fi
  fi
else
  echo "skipped"
fi

say "4/4 Start"
# Found for you: last time's answer, else the folder the pod's graphs name. Enter keeps it; "none" mounts nothing.
project="${PROJECT_ROOT:-$(saved PROJECT_ROOT)}"; project="${project:-$(usual /workspace/project)}"
plates="${PLATES_ROOT:-$(saved PLATES_ROOT)}"; plates="${plates:-$(usual /workspace/plates)}"
project="$(path_of "Project tree (CANALV2), writable by graphs [${project:-none}]:" "$project")"
plates="$(path_of "Plates, read-only [${plates:-none}]:" "$plates")"
[ "$project" != none ] || project=""
[ "$plates" != none ] || plates=""
for d in "$project" "$plates"; do [ -z "$d" ] || [ -d "$d" ] || { echo "no such folder: $d" >&2; exit 1; }; done
export PROJECT_ROOT="$project" PLATES_ROOT="$plates"
printf 'COMFY_SHARED=%s\nPROJECT_ROOT=%s\nPLATES_ROOT=%s\n' "$SHARED" "${project:-none}" "${plates:-none}" > "$SAVED"
if yes_no "Start ComfyUI now? (Ctrl+C stops it)" y; then
  unset RUNPOD_S3_ACCESS_KEY RUNPOD_S3_SECRET_KEY   # the server does not need them
  exec "$HERE/run-docker.sh"
fi
echo "to start it later: $HERE/run-docker.sh (it remembers these folders)"
