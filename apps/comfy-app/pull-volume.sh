#!/usr/bin/env bash
# Copy what the pods run, from the RunPod volume to this machine, into the folders ./run-docker.sh mounts. It only copies
# down: nothing on the volume is written or removed, nothing here is deleted, and a file already here is never overwritten.
#
#   ./pull-volume.sh graphs rounds input          # parts to copy; add --dry-run to see what would be copied
#   ./pull-volume.sh models                       # the models: hundreds of GB (models-volume.tsv has the total)
#
#   graphs  comfy-shared/workflows     rounds  comfy-shared/temp/rounds (shot packs and their node packs)
#   input   comfy-shared/input         models  comfy-shared/models          output  comfy-shared/output (very large)
#
# Needs: rclone, and RunPod S3 keys in RUNPOD_S3_ACCESS_KEY and RUNPOD_S3_SECRET_KEY (RunPod console > Settings > S3 API Keys).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SNAP="$HERE/pod.env"
SHARED="${COMFY_SHARED:-$HOME/ComfyUI-Shared}"
DRY=""; PARTS=()
for a in "$@"; do
  case "$a" in
    --dry-run) DRY="--dry-run" ;;
    graphs|rounds|input|models|output) PARTS+=("$a") ;;
    *) echo "unknown: $a (parts: graphs rounds input models output; --dry-run)" >&2; exit 2 ;;
  esac
done
[ ${#PARTS[@]} -gt 0 ] || { sed -n '2,11p' "$0" >&2; exit 2; }
case "$SHARED/" in */projects/desktop/*) echo "refused: nothing is written under projects/desktop/" >&2; exit 1 ;; esac
[ -f "$SNAP" ] || { echo "no $SNAP: generate it with ./start.sh pod-snapshot" >&2; exit 1; }
command -v rclone >/dev/null || { echo "rclone is needed: sudo apt install rclone (Mac: brew install rclone)" >&2; exit 1; }
: "${RUNPOD_S3_ACCESS_KEY:?set RUNPOD_S3_ACCESS_KEY}" "${RUNPOD_S3_SECRET_KEY:?set RUNPOD_S3_SECRET_KEY}"

VOLUME="$(sed -n 's/^VOLUME_ID=//p' "$SNAP")"
DC="$(sed -n 's/^DATACENTER=//p' "$SNAP")"
# the keys reach rclone through its environment, never its arguments
export RCLONE_CONFIG_VOL_TYPE=s3 RCLONE_CONFIG_VOL_PROVIDER=Other \
  RCLONE_CONFIG_VOL_ACCESS_KEY_ID="$RUNPOD_S3_ACCESS_KEY" RCLONE_CONFIG_VOL_SECRET_ACCESS_KEY="$RUNPOD_S3_SECRET_KEY" \
  RCLONE_CONFIG_VOL_REGION="$(printf %s "$DC" | tr '[:upper:]' '[:lower:]')" \
  RCLONE_CONFIG_VOL_ENDPOINT="https://s3api-$(printf %s "$DC" | tr '[:upper:]' '[:lower:]').runpod.io/"

for part in "${PARTS[@]}"; do
  case "$part" in graphs) sub=workflows ;; rounds) sub=temp/rounds ;; *) sub="$part" ;; esac
  echo "== $part: comfy-shared/$sub -> $SHARED/$sub"
  rclone copy "VOL:$VOLUME/comfy-shared/$sub" "$SHARED/$sub" --ignore-existing --transfers 4 --stats 30s --stats-one-line -v $DRY
done
[ -n "$DRY" ] || COMFY_SHARED="$SHARED" "$HERE/check-models.sh" | tail -n 1 || true
