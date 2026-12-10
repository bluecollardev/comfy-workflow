#!/usr/bin/env bash
# round-nodes.sh: make the custom node packs a delivery round ships with its shots loadable by ComfyUI (ADR-040).
#
# A shot pack can carry `<round>/<shot>/nodes/<pack>/`. The image has its own packs baked in at build time (/opt/ComfyUI/custom_nodes), and
# ComfyUI loads only that folder, so a bundled pack on the volume does nothing by itself. This links each one in, BEFORE ComfyUI starts
# (the entrypoint runs it first), so a pod that starts after the pull needs no restart.
#
#   ROUND_NODES_ROOT   where the rounds are        (default /workspace/comfy-shared/temp/rounds)
#   NODE_PACKS_ROOT    packs placed on the volume   (default /workspace/comfy-shared/node-packs, as <project>/<pack>/; ADR-040 amendment)
#   CUSTOM_NODES       ComfyUI's custom_nodes      (default /opt/ComfyUI/custom_nodes)
#   PIP                the pip command             (default "pip install -q")
#
# For each pack: the same bytes as one already in the image (or already linked from another shot) is skipped; a new one is linked in under its
# own name (with a short hash when that name is taken) and its requirements.txt is installed. Nothing is written into the round, a failed
# install is a warning (the pack then fails to load, as before), and the script never stops the pod's start. Run it again over SSH on a pod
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
for d in "$DEST"/*/; do [ -d "$d" ] && known[$(hash_of "$d")]="$(basename "$d") (the image)"; done
linked=0
# Why a pack cannot import, said in words; nothing when it can. A round can ship an incomplete copy (the ComfyUI-LTXVideo one had no
# nodes_registry.py, the fal one no __init__.py): linked, it only fails when ComfyUI starts ("IMPORT FAILED") and adds nothing, since the
# image already runs that pack. Two checks: an __init__.py, and every module-level relative import (`from .x import y`, followed from
# __init__.py through the pack's own files) names a file or folder the copy has. An import inside try/if/def is optional and not judged.
# Needs python; without it the pack is linked as before.
pack_problem() {   # $1 = the pack's folder
  [ -f "$1/__init__.py" ] || { echo "it has no __init__.py"; return 0; }
  local py; py="$(command -v python3 || command -v python)" || return 0
  "$py" - "$1" <<'PY' 2>/dev/null
import ast, os, sys
root = sys.argv[1]
seen, todo = set(), ['__init__']
while todo:
    mod = todo.pop()
    if mod in seen: continue
    seen.add(mod)
    try: tree = ast.parse(open(os.path.join(root, mod + '.py'), encoding='utf-8', errors='replace').read())
    except Exception: continue
    for n in tree.body:
        if isinstance(n, ast.ImportFrom) and n.level == 1 and n.module:
            top = n.module.split('.')[0]
            if os.path.isfile(os.path.join(root, top + '.py')): todo.append(top)
            elif not os.path.isdir(os.path.join(root, top)):
                print("%s.py imports .%s, which the copy does not have" % (mod, top)); sys.exit(0)
PY
  return 0
}
# One pack: skip it when the image (or an earlier link) has the same bytes or it cannot import, else link it under its own name and install its requirements.
link_pack() {   # $1 = the pack's folder, $2 = where it came from, for the log
  local pack="$1" from="$2" h name req tmp why
  h="$(hash_of "$pack")"; name="$(basename "$pack")"
  if [ -n "${known[$h]:-}" ]; then echo "round-nodes: $from $name: same as ${known[$h]}, skipped"; return; fi
  why="$(pack_problem "$pack")"
  if [ -n "$why" ]; then echo "round-nodes: $from $name: NOT linked, $why (an incomplete copy would only fail at ComfyUI's start; the image's own pack, if it has one, is used)"; return; fi
  [ -e "$DEST/$name" ] && name="$name-$h"
  ln -sfn "$pack" "$DEST/$name" && known[$h]="$name (from $from)" && linked=$((linked + 1)) && echo "round-nodes: $from: linked $name"
  req="$pack/requirements.txt"
  if [ -f "$req" ]; then   # plain opencv-python becomes the headless build the image has, as in the Dockerfile
    tmp="$(mktemp)"; sed -E 's/^opencv-python([<>=!~].*)?$/opencv-python-headless\1/' "$req" > "$tmp"
    $PIP -r "$tmp" || echo "round-nodes: WARNING: installing the requirements of $name failed; the pack may not load" >&2
    rm -f "$tmp"
  fi
}
for pack in "$ROOT"/*/*/nodes/*/; do
  [ -d "$pack" ] || continue
  pack="${pack%/}"; shot="$(basename "$(dirname "$(dirname "$pack")")")"; round="$(basename "$(dirname "$(dirname "$(dirname "$pack")")")")"
  link_pack "$pack" "$round/$shot"
done
# Packs placed on the volume by an import or a sync: <project>/<pack>/ under node-packs. Only a folder that is a pack (an __init__.py) is linked.
for pack in "$PACKS"/*/*/; do
  [ -f "${pack}__init__.py" ] || continue
  pack="${pack%/}"; link_pack "$pack" "node-packs/$(basename "$(dirname "$pack")")"
done
[ "$linked" -eq 0 ] && echo "round-nodes: nothing new to link" || echo "round-nodes: $linked pack(s) linked; ComfyUI reads them at start (restart it if it is already running)"
exit 0
