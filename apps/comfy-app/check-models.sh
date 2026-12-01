#!/usr/bin/env bash
# Which of the volume's models (models-volume.tsv) this machine has. Reads only: nothing is downloaded, changed or removed.
#   ./check-models.sh            looks in $COMFY_SHARED/models (default ~/ComfyUI-Shared/models); exit 1 when any is missing or differs
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIST="$HERE/models-volume.tsv"
DIR="${COMFY_SHARED:-$HOME/ComfyUI-Shared}/models"
[ -f "$LIST" ] || { echo "no $LIST" >&2; exit 2; }

total=0; missing=0; differs=0; need=0
while IFS=$'\t' read -r bytes path; do
  case "$bytes" in ''|'#'*) continue ;; esac
  total=$((total + 1))
  if [ ! -f "$DIR/$path" ]; then
    echo "missing  $path"; missing=$((missing + 1)); need=$((need + bytes))
  else
    have=$(($(wc -c < "$DIR/$path")))
    [ "$have" -eq "$bytes" ] || { echo "differs  $path ($have bytes, the volume has $bytes)"; differs=$((differs + 1)); }
  fi
done < "$LIST"
echo "models in $DIR: $((total - missing - differs)) of $total match; $missing missing ($((need / 1000000000)) GB), $differs differ"
[ $((missing + differs)) -eq 0 ]
