#!/usr/bin/env bash
# Test of round-nodes.sh against a scratch tree: no ComfyUI, no network, pip replaced by a recorder.   Run: bash round-nodes.test.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; t="$(mktemp -d)"; trap 'rm -rf "$t"' EXIT
mkdir -p "$t/rounds/r1/s1/nodes/fal-1" "$t/rounds/r1/s2/nodes/fal-1" "$t/rounds/r1/s2/nodes/new-pack" "$t/rounds/r2/s3/nodes/other" "$t/custom/ComfyUI-fal-API/nodes"
for d in "$t/rounds/r1/s1/nodes/fal-1" "$t/rounds/r1/s2/nodes/fal-1" "$t/custom/ComfyUI-fal-API"; do echo "print(1)" > "$d/__init__.py"; echo "KEY" > "$d/config.ini"; done   # same bytes (the key file does not count)
echo "print(2)" > "$t/rounds/r1/s2/nodes/new-pack/__init__.py"; echo "numpy" > "$t/rounds/r1/s2/nodes/new-pack/requirements.txt"; echo "opencv-python>=4" >> "$t/rounds/r1/s2/nodes/new-pack/requirements.txt"
echo "print(3)" > "$t/rounds/r2/s3/nodes/other/__init__.py"
mkdir -p "$t/rounds/r2/s3/nodes/dup" "$t/packs/proj/dup"; echo "print(5)" > "$t/rounds/r2/s3/nodes/dup/__init__.py"; echo "print(6)" > "$t/packs/proj/dup/__init__.py"   # a round's pack and an imported pack with one name
mkdir -p "$t/custom/other"; echo "print(99)" > "$t/custom/other/__init__.py"   # a different pack that has the same name
printf '#!/usr/bin/env bash\ncat "$2" >> "%s/pip.log"\n' "$t" > "$t/pip.sh"; chmod +x "$t/pip.sh"   # pip stand-in: records the requirements file it is given (-r FILE)
mkdir -p "$t/packs/proj/vol-pack" "$t/packs/proj/not-a-pack"; echo "print(7)" > "$t/packs/proj/vol-pack/__init__.py"; echo "x" > "$t/packs/proj/not-a-pack/readme.txt"   # a pack placed on the volume, and a folder that is not one
# ADR-101: a pack under a round folder (node-packs/<project>/<round>/<pack>), the layout Bryn staged canalv2/v051a in. Not a pack: a pack folder with only _incoming/, a sub-package inside a pack, a _ folder in a round.
mkdir -p "$t/packs/canal/v051a/Round-Pack/sub" "$t/packs/canal/v051a/_superseded-1212/Old" "$t/packs/canal/Staged-Only/_incoming" "$t/packs/canal/v051a/Dup-Pack" "$t/packs/canal/Dup-Pack"
echo "print(11)" > "$t/packs/canal/v051a/Round-Pack/__init__.py"; echo "print(12)" > "$t/packs/canal/v051a/Round-Pack/sub/__init__.py"   # sub/ is a sub-package: never linked on its own
echo "print(13)" > "$t/packs/canal/v051a/_superseded-1212/Old/__init__.py"; echo "zip" > "$t/packs/canal/Staged-Only/_incoming/Staged-Only.zip"
echo "print(14)" > "$t/packs/canal/v051a/Dup-Pack/__init__.py"; echo "print(15)" > "$t/packs/canal/Dup-Pack/__init__.py"   # the round's copy beats the project's of the same name
out="$(NODE_PACKS_ROOT="$t/packs" ROUND_NODES_ROOT="$t/rounds" CUSTOM_NODES="$t/custom" PIP="$t/pip.sh" bash "$here/round-nodes.sh" 2>&1)"; echo "$out"
fail() { echo "FAIL: $1"; exit 1; }
echo "$out" | grep -q "fal-1: same as ComfyUI-fal-API (the image), skipped" || fail "the pack already in the image is skipped"
[ -L "$t/custom/new-pack" ] || fail "a new pack is linked"
[ -L "$t/custom/other" ] && [ "$(cat "$t/custom/other/__init__.py")" = "print(3)" ] || fail "a shipped pack replaces the image's pack of the same name"
[ -d "$t/custom/other.disabled" ] && [ "$(cat "$t/custom/other.disabled/__init__.py")" = "print(99)" ] || fail "the replaced pack is set aside as <name>.disabled, not deleted"
echo "$out" | grep -q "other replaces other (the image)" || fail "the log says what was replaced"
! ls "$t/custom" | grep -q '^other-' || fail "no hash-suffixed second copy"
[ "$(cat "$t/custom/dup/__init__.py")" = "print(6)" ] || fail "an imported pack (node-packs) beats a round's pack of the same name"
echo "$out" | grep -q "dup: overridden by node-packs/proj" || fail "the log says which pack lost"
[ -L "$t/custom/vol-pack" ] || fail "a pack placed under node-packs/<project>/ is linked"
[ ! -e "$t/custom/not-a-pack" ] || fail "a folder without __init__.py is not linked"
[ -L "$t/custom/Round-Pack" ] || fail "a pack under node-packs/<project>/<round>/ is linked (ADR-101)"
[ ! -e "$t/custom/sub" ] || fail "a sub-package inside a pack is not linked as a pack"
[ ! -e "$t/custom/Old" ] && [ ! -e "$t/custom/Staged-Only" ] && [ ! -e "$t/custom/v051a" ] || fail "a _ folder, a pack holding only _incoming/ and a round folder itself are not linked"
[ "$(cat "$t/custom/Dup-Pack/__init__.py")" = "print(14)" ] || fail "a round's pack beats the project's pack of the same name"
echo "$out" | grep -q "Dup-Pack: overridden by node-packs/canal/v051a" || fail "the log says which pack lost"
[ "$(ls "$t/custom" | wc -l | tr -d ' ')" = 8 ] || fail "only the new ones were linked (image fal, other, other.disabled, new-pack, dup, vol-pack, Round-Pack, Dup-Pack)"
grep -q "opencv-python-headless" "$t/pip.log" || fail "opencv-python becomes headless in the requirements"
echo "$out" | grep -q "restart it if it is already running" || fail "says to restart"
out2="$(NODE_PACKS_ROOT="$t/packs" ROUND_NODES_ROOT="$t/rounds" CUSTOM_NODES="$t/custom" PIP=true bash "$here/round-nodes.sh" 2>&1)"
echo "$out2" | grep -q "nothing new to link" || fail "a second run links nothing"
NODE_PACKS_ROOT="$t/none" ROUND_NODES_ROOT="$t/none" CUSTOM_NODES="$t/custom" bash "$here/round-nodes.sh" | grep -q "nothing to do" || fail "no rounds is fine"
echo "round-nodes: all checks passed"
