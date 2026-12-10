#!/usr/bin/env bash
# Test of round-nodes.sh against a scratch tree: no ComfyUI, no network, pip replaced by a recorder.   Run: bash round-nodes.test.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; t="$(mktemp -d)"; trap 'rm -rf "$t"' EXIT
mkdir -p "$t/rounds/r1/s1/nodes/fal-1" "$t/rounds/r1/s2/nodes/fal-1" "$t/rounds/r1/s2/nodes/new-pack" "$t/rounds/r2/s3/nodes/other" "$t/custom/ComfyUI-fal-API/nodes"
for d in "$t/rounds/r1/s1/nodes/fal-1" "$t/rounds/r1/s2/nodes/fal-1" "$t/custom/ComfyUI-fal-API"; do echo "print(1)" > "$d/__init__.py"; echo "KEY" > "$d/config.ini"; done   # same bytes (the key file does not count)
echo "print(2)" > "$t/rounds/r1/s2/nodes/new-pack/__init__.py"; echo "numpy" > "$t/rounds/r1/s2/nodes/new-pack/requirements.txt"; echo "opencv-python>=4" >> "$t/rounds/r1/s2/nodes/new-pack/requirements.txt"
echo "print(3)" > "$t/rounds/r2/s3/nodes/other/__init__.py"
mkdir -p "$t/custom/other"; echo "print(99)" > "$t/custom/other/__init__.py"   # a different pack that has the same name
printf '#!/usr/bin/env bash\ncat "$2" >> "%s/pip.log"\n' "$t" > "$t/pip.sh"; chmod +x "$t/pip.sh"   # pip stand-in: records the requirements file it is given (-r FILE)
mkdir -p "$t/packs/proj/vol-pack" "$t/packs/proj/not-a-pack"; echo "print(7)" > "$t/packs/proj/vol-pack/__init__.py"; echo "x" > "$t/packs/proj/not-a-pack/readme.txt"   # a pack placed on the volume, and a folder that is not one
h="$t/rounds/r2/s4/nodes"; mkdir -p "$h/half-pack" "$h/ok-pack" "$h/no-init"   # packs that cannot import, one that can, one with no __init__.py
printf 'from .audio_only import x\n' > "$h/half-pack/__init__.py"; printf 'from .nodes_registry import y\nx = 1\n' > "$h/half-pack/audio_only.py"   # as LTXVideo: nodes_registry.py is not in the copy
printf 'from .a import x\ntry:\n    from .optional import y\nexcept ImportError:\n    y = None\n' > "$h/ok-pack/__init__.py"; echo "x = 1" > "$h/ok-pack/a.py"   # a missing import under try is optional
echo "notes" > "$h/no-init/readme.txt"
out="$(NODE_PACKS_ROOT="$t/packs" ROUND_NODES_ROOT="$t/rounds" CUSTOM_NODES="$t/custom" PIP="$t/pip.sh" bash "$here/round-nodes.sh" 2>&1)"; echo "$out"
fail() { echo "FAIL: $1"; exit 1; }
echo "$out" | grep -q "half-pack: NOT linked, audio_only.py imports .nodes_registry, which the copy does not have" || fail "an incomplete pack says why it is not linked"
[ ! -e "$t/custom/half-pack" ] || fail "a pack whose relative import is missing is not linked"
echo "$out" | grep -q "no-init: NOT linked, it has no __init__.py" || fail "a round pack with no __init__.py says why it is not linked"
[ ! -e "$t/custom/no-init" ] || fail "a round pack with no __init__.py is not linked"
[ -L "$t/custom/ok-pack" ] || fail "a pack whose only missing import is under try is linked"
echo "$out" | grep -q "fal-1: same as ComfyUI-fal-API (the image), skipped" || fail "the pack already in the image is skipped"
[ -L "$t/custom/new-pack" ] || fail "a new pack is linked"
ls "$t/custom" | grep -q '^other-' || fail "a name clash gets a hash suffix"
[ -L "$t/custom/vol-pack" ] || fail "a pack placed under node-packs/<project>/ is linked"
[ ! -e "$t/custom/not-a-pack" ] || fail "a folder without __init__.py is not linked"
[ "$(ls "$t/custom" | wc -l | tr -d ' ')" = 6 ] || fail "only the new ones were linked (image fal, other, new-pack, other-<hash>, vol-pack, ok-pack)"
grep -q "opencv-python-headless" "$t/pip.log" || fail "opencv-python becomes headless in the requirements"
echo "$out" | grep -q "restart it if it is already running" || fail "says to restart"
out2="$(NODE_PACKS_ROOT="$t/packs" ROUND_NODES_ROOT="$t/rounds" CUSTOM_NODES="$t/custom" PIP=true bash "$here/round-nodes.sh" 2>&1)"
echo "$out2" | grep -q "nothing new to link" || fail "a second run links nothing"
NODE_PACKS_ROOT="$t/none" ROUND_NODES_ROOT="$t/none" CUSTOM_NODES="$t/custom" bash "$here/round-nodes.sh" | grep -q "nothing to do" || fail "no rounds is fine"
echo "round-nodes: all checks passed"
