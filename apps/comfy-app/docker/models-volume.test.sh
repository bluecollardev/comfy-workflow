#!/usr/bin/env bash
# Test of models-volume.sh against a scratch tree: no ComfyUI, no volume.   Run: bash models-volume.test.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; t="$(mktemp -d)"; trap 'rm -rf "$t"' EXIT
fail() { echo "FAIL: $1"; exit 1; }
run() { MODELS_PATHS_YAML="$here/extra_model_paths.yaml" MODELS_YAML_OUT="$t/out.yaml" bash "$here/models-volume.sh" "$@"; }

# 1. no mount configured: nothing printed, nothing written
out="$(MODELS_VOLUME_PATH= run 2>/dev/null)"; [ -z "$out" ] || fail "no MODELS_VOLUME_PATH prints nothing"; [ ! -e "$t/out.yaml" ] || fail "no MODELS_VOLUME_PATH writes nothing"
out="$(env -u MODELS_VOLUME_PATH MODELS_PATHS_YAML="$here/extra_model_paths.yaml" MODELS_YAML_OUT="$t/out.yaml" bash "$here/models-volume.sh" 2>/dev/null)"; [ -z "$out" ] || fail "unset MODELS_VOLUME_PATH prints nothing"

# 2. mounted but no comfy-shared/models: the pod starts on the working volume alone, and says why
mkdir -p "$t/mv-empty"
out="$(MODELS_VOLUME_PATH="$t/mv-empty" run 2>"$t/err")"; [ -z "$out" ] || fail "a mount without comfy-shared/models prints nothing"
grep -q "is not there" "$t/err" || fail "says the models folder is not there"; [ ! -e "$t/out.yaml" ] || fail "nothing written for an empty mount"

# 3. mounted with models: a yaml whose base_path is the volume's models, same folder names, never the default
mkdir -p "$t/mv/comfy-shared/models/checkpoints"; touch "$t/mv/comfy-shared/models/checkpoints/big.safetensors"
before="$(find "$t/mv" | sort | md5sum 2>/dev/null || find "$t/mv" | sort | md5)"
out="$(MODELS_VOLUME_PATH="$t/mv/" run 2>/dev/null)"
[ "$out" = "$t/out.yaml" ] || fail "prints the path of the copy (got: $out)"
grep -q "^models_volume:" "$out" || fail "the section is named models_volume"
grep -q "base_path: $t/mv/comfy-shared/models$" "$out" || fail "base_path is the models volume's comfy-shared/models (a trailing slash on the mount is fine)"
[ "$(grep -c "base_path" "$out")" = 1 ] || fail "one base_path"
! grep -q "is_default" "$out" || fail "never is_default: ComfyUI must not save models onto this volume"
diff <(grep -v "base_path\|^shared:\|^models_volume:" "$out") <(grep -v "base_path\|^shared:" "$here/extra_model_paths.yaml") >/dev/null || fail "the folder names are the working volume's file's"
after="$(find "$t/mv" | sort | md5sum 2>/dev/null || find "$t/mv" | sort | md5)"
[ "$before" = "$after" ] || fail "nothing is created or changed under the models volume"
# 4. the entrypoint lists the models volume's file BEFORE the working volume's (the first one listed wins), and only the working one when there is none
emp() { MODELS_YAML="$1"; eval "$(grep '^EMP=' "$here/entrypoint.sh")"; echo "$EMP"; }
[ "$(emp /tmp/m.yaml)" = "/tmp/m.yaml /opt/comfy-app/extra_model_paths.yaml" ] || fail "the models volume's yaml comes first"
[ "$(emp '')" = "/opt/comfy-app/extra_model_paths.yaml" ] || fail "without a models volume only the working volume's yaml"
[ "$(grep -c 'extra-model-paths-config \$EMP' "$here/entrypoint.sh")" = 2 ] || fail "both the extra instances and the main one use the list"
echo "models-volume: all checks passed"
