#!/usr/bin/env bash
# round-nodes.sh: make the custom node packs a delivery round ships with its shots loadable by ComfyUI (ADR-040).
#
# A shot pack can carry `<round>/<shot>/nodes/<pack>/`. The image has its own packs baked in at build time (/opt/ComfyUI/custom_nodes), and
# ComfyUI loads only that folder, so a bundled pack on the volume does nothing by itself. This links each one in, BEFORE ComfyUI starts
# (the entrypoint runs it first), so a pod that starts after the pull needs no restart.
#
#   ROUND_NODES_ROOT   where the rounds are        (default /workspace/comfy-shared/temp/rounds)
#   NODE_PACKS_ROOT    packs placed on the volume   (default /workspace/comfy-shared/node-packs, as <project>/<pack>/ or <project>/<round>/<pack>/; ADR-040 amendment, ADR-101)
#   CUSTOM_NODES       ComfyUI's custom_nodes      (default /opt/ComfyUI/custom_nodes)
#   PIP                the pip command             (default "pip install -q")
#
# For each pack: the same bytes as one already loaded (the image's, or linked from another shot) is skipped; a new one is linked in under its
# own name and its requirements.txt is installed. WHAT COMES WITH A ROUND OR AN IMPORT WINS (Lucas, 2026-12-11): a pack whose folder name is
# already taken, by the image or by a pack linked earlier, REPLACES it (the image's folder is set aside as <name>.disabled, which ComfyUI skips;
# an earlier link is dropped), so the graphs run on the files the round shipped and every sibling that looks a pack up by folder name
# (StereoFill finds ComfyUI-BincStereo that way) finds the shipped one. Order, lowest to highest: the image, <round>/<shot>/nodes/<pack>,
# node-packs/<project>/<pack>, node-packs/<project>/<round>/<pack> (what an import or a sync places); between equals the later one in sorted order wins, and the log says so.
# Nothing on the volume is touched (the replaced copy is in the container), a failed install is a warning (the pack then fails to load, as
# before), and the script never stops the pod's start. Run it again over SSH on a pod
# that is already up: it says "restart ComfyUI" when it linked something, since ComfyUI reads custom_nodes only at start.
set -uo pipefail
ROOT="${ROUND_NODES_ROOT:-/workspace/comfy-shared/temp/rounds}"
DEST="${CUSTOM_NODES:-/opt/ComfyUI/custom_nodes}"
PACKS="${NODE_PACKS_ROOT:-/workspace/comfy-shared/node-packs}"
PIP="${PIP:-pip install -q}"
[ -d "$ROOT" ] || [ -d "$PACKS" ] || { echo "round-nodes: no rounds at $ROOT and no packs at $PACKS, nothing to do"; exit 0; }
mkdir -p "$DEST"
if command -v sha256sum >/dev/null; then SHA=(sha256sum); else SHA=(shasum -a 256); fi
# The same pack is the same bytes: hash the files by relative path, leaving out caches and a key file.
hash_of() { ( cd "$1" && find . -type f ! -path '*/__pycache__/*' ! -name '*.pyc' ! -name config.ini ! -name .DS_Store -print0 | sort -z | xargs -0 -r "${SHA[@]}" | "${SHA[@]}" | cut -c1-16 ); }
declare -A known=()   # hash -> where it is
declare -A hash_of_name=()   # folder name in custom_nodes -> hash of what is there
for d in "$DEST"/*/; do
  [ -d "$d" ] || continue
  case "$d" in *.disabled/) continue ;; esac
  h="$(hash_of "$d")"; known[$h]="$(basename "$d") (the image)"; hash_of_name[$(basename "$d")]="$h"
done
linked=0
# One pack: skip it when something loaded has the same bytes, else link it under its own name (replacing what holds that name) and install its requirements.
link_pack() {   # $1 = the pack's folder, $2 = where it came from, for the log
  local pack="$1" from="$2" h name req tmp old
  h="$(hash_of "$pack")"; name="$(basename "$pack")"
  if [ -n "${known[$h]:-}" ]; then echo "round-nodes: $from $name: same as ${known[$h]}, skipped"; return; fi
  if [ -e "$DEST/$name" ] || [ -L "$DEST/$name" ]; then
    old="${known[${hash_of_name[$name]:-none}]:-$name}"
    if [ -L "$DEST/$name" ]; then rm -f "$DEST/$name"; else rm -rf "$DEST/$name.disabled"; mv "$DEST/$name" "$DEST/$name.disabled"; fi
    unset "known[${hash_of_name[$name]:-none}]"
    echo "round-nodes: $from: $name replaces $old (different bytes; what a round or an import ships wins)"
  fi
  ln -sfn "$pack" "$DEST/$name" && known[$h]="$name (from $from)" && hash_of_name[$name]="$h" && linked=$((linked + 1)) && echo "round-nodes: $from: linked $name"
  req="$pack/requirements.txt"
  if [ -f "$req" ]; then   # plain opencv-python becomes the headless build the image has, as in the Dockerfile
    tmp="$(mktemp)"; sed -E 's/^opencv-python([<>=!~].*)?$/opencv-python-headless\1/' "$req" > "$tmp"
    $PIP -r "$tmp" || echo "round-nodes: WARNING: installing the requirements of $name failed; the pack may not load" >&2
    rm -f "$tmp"
  fi
}
# Collect every candidate in precedence order (lowest first), then link only the LAST one of each folder name: a rerun then changes nothing.
c_path=(); c_from=()
for pack in "$ROOT"/*/*/nodes/*/; do
  [ -d "$pack" ] || continue
  pack="${pack%/}"; shot="$(basename "$(dirname "$(dirname "$pack")")")"; round="$(basename "$(dirname "$(dirname "$(dirname "$pack")")")")"
  c_path+=("$pack"); c_from+=("$round/$shot")
done
# Packs placed on the volume by an import or a sync: <project>/<pack>/ under node-packs, and (ADR-101, decided 2026-12-12) <project>/<round>/<pack>/.
# Only a folder that is a pack (an __init__.py) is linked. A folder two levels down that is not a pack is a round folder: the packs inside it are
# linked, but never what lies inside a pack (a sub-package is not a pack), and never a `_` folder (_incoming, _library, _superseded-<date>: a pack's
# lifecycle folders hold zips and old copies). The round folders come after the project's own packs, so a round's pack beats the project's of the same name.
for pack in "$PACKS"/*/*/; do
  [ -f "${pack}__init__.py" ] || continue
  pack="${pack%/}"; c_path+=("$pack"); c_from+=("node-packs/$(basename "$(dirname "$pack")")")
done
for round in "$PACKS"/*/*/; do
  [ -f "${round}__init__.py" ] && continue
  case "$(basename "$round")" in _*) continue ;; esac
  for pack in "$round"*/; do
    [ -f "${pack}__init__.py" ] || continue
    case "$(basename "$pack")" in _*) continue ;; esac
    pack="${pack%/}"; round_dir="${pack%/*}"; c_path+=("$pack"); c_from+=("node-packs/$(basename "$(dirname "$round_dir")")/$(basename "$round_dir")")
  done
done
declare -A last=()
for i in "${!c_path[@]}"; do last[$(basename "${c_path[$i]}")]="$i"; done
for i in "${!c_path[@]}"; do
  n="$(basename "${c_path[$i]}")"
  if [ "${last[$n]}" != "$i" ]; then echo "round-nodes: ${c_from[$i]} $n: overridden by ${c_from[${last[$n]}]}"; continue; fi
  link_pack "${c_path[$i]}" "${c_from[$i]}"
done
[ "$linked" -eq 0 ] && echo "round-nodes: nothing new to link" || echo "round-nodes: $linked pack(s) linked; ComfyUI reads them at start (restart it if it is already running)"
exit 0
