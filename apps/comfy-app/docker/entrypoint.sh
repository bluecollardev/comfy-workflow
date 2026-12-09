#!/usr/bin/env bash
# Start ComfyUI inside the container. Mirrors ../launch.sh for the Mac.
#
#   COMFY_SHARED  root of the shared input/output/models/workflows tree (default /workspace/comfy-shared)
#   COMFY_PORT    default 8188
#   COMFY_INSTANCES  how many ComfyUI instances to run, one per GPU on ports COMFY_PORT, +1, ... (default: the number of GPUs, at most 4; 1 = the old single instance).
#                 The first is the main one and takes this script's arguments; the others run on GPU 1, 2, ... with their own temp and user folders. The app runs windows on them at the same time.
#   COMFY_ARGS    arguments for main.py; default "--cache-lru 1 --disable-smart-memory" (frees node outputs and models, so RAM
#                 does not grow until the container is OOM-killed). Set it to replace them, e.g. "--lowvram", or "" for none.
#   COMFY_LINKS   "path=target;..." symlinks to make binc-PC paths resolve on the volume (see below)
#   MODELS_VOLUME_PATH  where the pod manager mounted the models volume, the pod's second network volume (docs/ADR-097; empty = none). ComfyUI then reads models from
#                 $MODELS_VOLUME_PATH/comfy-shared/models first and from the working volume's comfy-shared/models second (docker/models-volume.sh). Read only.
#   S3_PULL       "bucket/prefix=/local/dir;..." pulled from S3 at start, in the background (see below)
#   AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_REGION, S3_ENDPOINT   credentials for S3_PULL (endpoint only for non-AWS)
# Anything passed to the container after the image name is appended too.
set -euo pipefail
SHARED="${COMFY_SHARED:-/workspace/comfy-shared}"
PORT="${COMFY_PORT:-8188}"
mkdir -p "$SHARED/input" "$SHARED/output" "$SHARED/models"
# ComfyUI-Shared/models mirrors the Mac layout; make sure the folders exist so
# extra_model_paths.yaml points at something.
for d in checkpoints clip clip_vision controlnet diffusion_models embeddings loras upscale_models vae text_encoders vae_approx latent_upscale_models model_patches unet depthanything sam2 SEEDVR2 frame_interpolation; do
  mkdir -p "$SHARED/models/$d"
done
# Workflows live on the mount, so they change without a rebuild and survive the pod. ComfyUI's Workflows panel reads the mount through the link.
# The image no longer seeds it with the repo's stereo test graphs (Lucas, 2026-11-15: not needed to run a round): a new volume starts with the
# graphs a pull places under workflows/rounds/<round>/, and whatever a sync puts there.
mkdir -p "$SHARED/workflows" /opt/ComfyUI/user/default
rm -rf /opt/ComfyUI/user/default/workflows
ln -sfn "$SHARED/workflows" /opt/ComfyUI/user/default/workflows
echo "workflows $SHARED/workflows ($(find "$SHARED/workflows" -name '*.json' | wc -l | tr -d ' ') graphs)"
# COMFY_LINKS: "path=target;path=target". The graphs, scripts and older packs name binc-PC's
# paths; the data sits on the volume. Each pair becomes a symlink so those paths resolve
# (docs/MOUNT-POINTS.md; the pod manager builds the list from its mount configuration).
if [ -n "${COMFY_LINKS:-}" ]; then
  IFS=';' read -ra PAIRS <<< "$COMFY_LINKS"
  for pair in "${PAIRS[@]}"; do
    [ -n "$pair" ] || continue
    from="${pair%%=*}"; to="${pair#*=}"
    if [ ! -e "$to" ]; then echo "COMFY_LINKS: target missing, not linked: $from -> $to" >&2; continue; fi
    if [ -e "$from" ] && [ ! -L "$from" ]; then echo "COMFY_LINKS: $from exists and is not a link, left alone" >&2; continue; fi
    mkdir -p "$(dirname "$from")" && ln -sfn "$to" "$from" && echo "linked $from -> $to"
  done
fi
# SSH for the sync (and a shell): RunPod passes the account's key as PUBLIC_KEY and maps 22/tcp.
if [ -n "${PUBLIC_KEY:-}" ] && command -v sshd >/dev/null; then
  mkdir -p /root/.ssh /run/sshd && chmod 700 /root/.ssh
  printf '%s\n' "$PUBLIC_KEY" > /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys
  ssh-keygen -A >/dev/null 2>&1 || true
  /usr/sbin/sshd -o PermitRootLogin=yes -o PasswordAuthentication=no && echo "sshd on 22 (for ./start.sh sync)"
fi
# S3_PULL: pull bucket prefixes onto the volume at start, in the background so ComfyUI is up while the bytes arrive. The work is docker/s3pull.sh
# (/opt/comfy-app/s3pull.sh): what the variables are, the markers it leaves, and that it is also run over SSH on a pod that is already up (ADR-022).
if [ -n "${S3_PULL:-}" ]; then
  /opt/comfy-app/s3pull.sh &
fi
# Node packs a round ships with its shots (<round>/<shot>/nodes/<pack>): linked into custom_nodes BEFORE ComfyUI starts, so a pod that starts after the
# pull needs no restart. One the image already has, byte for byte, is skipped. Never stops the start (docker/round-nodes.sh, ADR-040).
[ -x /opt/comfy-app/round-nodes.sh ] && /opt/comfy-app/round-nodes.sh || true
# The models volume (ADR-097): a second extra-model-paths file, listed BEFORE the working volume's so its models win. Empty when there is no such mount.
MODELS_YAML=""
[ -x /opt/comfy-app/models-volume.sh ] && MODELS_YAML="$(/opt/comfy-app/models-volume.sh || true)"
EMP="${MODELS_YAML:+$MODELS_YAML }/opt/comfy-app/extra_model_paths.yaml"
TREE="${PROJECT_ROOT:-/workspace/project}"
[ -e "$TREE" ] || echo "note: $TREE is not present; corrosion graphs will not find the project tree" >&2
cd /opt/ComfyUI
# One ComfyUI per GPU: the app chunks a graph into fixed windows and runs several at once, one per instance, when the container's RAM allows it (autochunk.lanesFor).
# The extra instances share the output and model folders (files are named by absolute frame number, so they never collide) and keep their own temp and user state.
GPUS="$(nvidia-smi -L 2>/dev/null | grep -c '^GPU' || true)"
INSTANCES="${COMFY_INSTANCES:-${GPUS:-1}}"
case "$INSTANCES" in ''|*[!0-9]*) INSTANCES=1 ;; esac
[ "$INSTANCES" -gt 4 ] && INSTANCES=4
[ "$INSTANCES" -lt 1 ] && INSTANCES=1
EXTRA=${COMFY_ARGS-"--cache-lru 1 --disable-smart-memory"}
for ((k = 1; k < INSTANCES; k++)); do
  # shellcheck disable=SC2086
  CUDA_VISIBLE_DEVICES="$k" python main.py --listen 0.0.0.0 --port "$((PORT + k))" \
    --input-directory "$SHARED/input" --output-directory "$SHARED/output" \
    --temp-directory "/tmp/comfy-$k" --user-directory "/opt/ComfyUI/user-$k" \
    --extra-model-paths-config $EMP $EXTRA > "/var/log/comfy-$k.log" 2>&1 &
  echo "ComfyUI instance $((k + 1)) of $INSTANCES on GPU $k, port $((PORT + k))"
done
[ "$INSTANCES" -gt 1 ] && export CUDA_VISIBLE_DEVICES=0
# shellcheck disable=SC2086
exec python main.py --listen 0.0.0.0 --port "$PORT" \
  --input-directory "$SHARED/input" \
  --output-directory "$SHARED/output" \
  --extra-model-paths-config $EMP \
  ${COMFY_ARGS-"--cache-lru 1 --disable-smart-memory"} "$@"
