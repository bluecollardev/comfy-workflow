#!/usr/bin/env bash
# The models volume as a pod's second network volume (docs/ADR-097, "Pods mount the models volume").
#
# The pod manager mounts the working volume at /workspace and, when its Models Volume setting is on, a second volume at /models-volume (MODELS_VOLUME_PATH),
# both in one datacenter. This script makes ComfyUI read the shared models from the second one FIRST and from the working volume's comfy-shared/models SECOND:
# it writes a copy of extra_model_paths.yaml whose base_path is the models volume's comfy-shared/models, and prints that file's path. The entrypoint passes it
# BEFORE the working volume's file to --extra-model-paths-config; ComfyUI searches a folder's paths in the order they were registered (its own models/ first,
# then each extra path in the order the files are given), so the first file listed wins when the same name is in both places.
#
#   MODELS_VOLUME_PATH   where the second volume is mounted (set by the pod manager: /models-volume); unset or empty = nothing to do
#   MODELS_PATHS_YAML    the working volume's yaml, the template (default /opt/comfy-app/extra_model_paths.yaml); the folder names come from it
#   MODELS_YAML_OUT      where the copy is written (default /tmp/extra_model_paths.models-volume.yaml)
#
# READ ONLY: nothing is created, written or changed under MODELS_VOLUME_PATH (the volume is normally Models Only: this app never writes to it). The only file written
# is the copy in /tmp. No `is_default`, so ComfyUI never chooses this volume as the place to save a model into.
# Prints the path of the copy on success; prints nothing (and says why on stderr) when the mount is missing or has no comfy-shared/models, so the pod still starts on the working volume's models alone.
set -euo pipefail
mv="${MODELS_VOLUME_PATH:-}"
[ -n "$mv" ] || exit 0
tmpl="${MODELS_PATHS_YAML:-/opt/comfy-app/extra_model_paths.yaml}"
out="${MODELS_YAML_OUT:-/tmp/extra_model_paths.models-volume.yaml}"
models="${mv%/}/comfy-shared/models"
if [ ! -d "$models" ]; then
  echo "models volume: $models is not there (is the volume mounted at $mv? does it hold comfy-shared/models?); using the working volume's models only" >&2
  exit 0
fi
if [ ! -r "$tmpl" ]; then echo "models volume: $tmpl is missing; using the working volume's models only" >&2; exit 0; fi
# same folder names as the working volume's file; only the section name and base_path differ
sed -e 's/^shared:/models_volume:/' -e "s#^\([[:space:]]*base_path:\).*#\1 $models#" "$tmpl" > "$out"
echo "models volume: $models is searched first, then the working volume's models" >&2
echo "$out"
