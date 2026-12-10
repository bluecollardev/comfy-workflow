#!/usr/bin/env bash
# wasabi-bridge: look at and copy between TWO Wasabi accounts by hand.
#   lucas = Lucas's account (bucket bincvfx, the one RunPod Manager uses)
#   binc  = Binc's account  (bucket runpod-output)
# RunPod Manager is not touched: it stays on Lucas's account. Different accounts cannot copy
# server-side, so each file is streamed through this machine (nothing is stored on disk).
# It NEVER deletes anything, on either side.
#
#   wasabi-bridge.sh check                              can each account log in and list its bucket?
#   wasabi-bridge.sh ls   <lucas|binc> [prefix]         list one level under a prefix
#   wasabi-bridge.sh copy <from> <prefix> <to> [dest-prefix] [--go]
#                                                       copy everything under <prefix>; a DRY RUN
#                                                       (list only) unless --go is given. Files
#                                                       already there with the same size are skipped.
#
# Keys live in ~/.wasabi-bridge.env (chmod 600, outside the repo), never in this file:
#   LUCAS_KEY= LUCAS_SECRET= LUCAS_BUCKET=bincvfx     LUCAS_ENDPOINT=https://s3.ap-southeast-1.wasabisys.com LUCAS_REGION=ap-southeast-1
#   BINC_KEY=  BINC_SECRET=  BINC_BUCKET=runpod-output BINC_ENDPOINT=https://s3.<region>.wasabisys.com        BINC_REGION=<region>
# (the endpoint and region must be the ones the bucket lives in; ask Binc, or see the bucket list in his console)

set -u
ENV_FILE="${WASABI_BRIDGE_ENV:-$HOME/.wasabi-bridge.env}"
[ -r "$ENV_FILE" ] || { echo "No $ENV_FILE (see the top of this script for what goes in it)."; exit 1; }
# shellcheck disable=SC1090
. "$ENV_FILE"
command -v aws >/dev/null || { echo "The aws command-line tool is needed (brew install awscli)."; exit 1; }

who() { case "$1" in lucas|LUCAS) echo LUCAS ;; binc|BINC) echo BINC ;; *) echo "Account must be lucas or binc, not '$1'." >&2; exit 2 ;; esac; }
get() { local v="$1_$2"; printf '%s' "${!v:-}"; }

# aws_as <lucas|binc> <aws args...>: runs aws with that account's keys, bucket endpoint and region
aws_as() {
  local w; w="$(who "$1")"; shift
  AWS_ACCESS_KEY_ID="$(get "$w" KEY)" AWS_SECRET_ACCESS_KEY="$(get "$w" SECRET)" \
  AWS_DEFAULT_REGION="$(get "$w" REGION)" AWS_EC2_METADATA_DISABLED=true AWS_PAGER="" \
    aws "$@" --endpoint-url "$(get "$w" ENDPOINT)"
}

cmd_check() {
  local a rc=0
  for a in lucas binc; do
    local w b; w="$(who "$a")"; b="$(get "$w" BUCKET)"
    printf '%-6s bucket %-14s ' "$a" "$b"
    if out="$(aws_as "$a" s3api list-objects-v2 --bucket "$b" --max-items 1 --query 'length(Contents || `[]`)' --output text 2>&1)"; then
      echo "OK (can list)"
    else
      echo "FAILED: $(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | head -1 | cut -c1-220)"; rc=1
    fi
  done
  return $rc
}

cmd_ls() {
  local a="$1" pfx="${2:-}" w b; w="$(who "$a")"; b="$(get "$w" BUCKET)"
  aws_as "$a" s3 ls "s3://$b/$pfx"
}

size_of() {   # <account> <key> -> bytes, or empty when it is not there
  aws_as "$1" s3api head-object --bucket "$(get "$(who "$1")" BUCKET)" --key "$2" --query ContentLength --output text 2>/dev/null
}

cmd_copy() {
  local from="$1" spfx="$2" to="$3" dpfx="" go=0; shift 3
  while [ $# -gt 0 ]; do case "$1" in --go) go=1 ;; *) dpfx="$1" ;; esac; shift; done
  local fw tw sb db; fw="$(who "$from")"; tw="$(who "$to")"; sb="$(get "$fw" BUCKET)"; db="$(get "$tw" BUCKET)"
  [ "$fw" = "$tw" ] && { echo "From and to are the same account; use the app or aws s3 cp for that."; exit 2; }
  echo "from $from s3://$sb/$spfx   to $to s3://$db/$dpfx   $([ "$go" = 1 ] && echo 'COPYING' || echo 'DRY RUN (add --go to copy)')"
  local n=0 skip=0 fail=0 bytes=0 key size dkey have
  while IFS=$'\t' read -r key size; do
    [ -z "$key" ] || [ "$key" = "None" ] && continue
    case "$key" in */) continue ;; esac
    dkey="$dpfx${key#"$spfx"}"
    have="$(size_of "$to" "$dkey")"
    if [ "$have" = "$size" ]; then skip=$((skip+1)); continue; fi
    n=$((n+1)); bytes=$((bytes+size))
    if [ "$go" = 1 ]; then
      aws_as "$from" s3 cp "s3://$sb/$key" - --quiet | aws_as "$to" s3 cp - "s3://$db/$dkey" --expected-size "$size" --quiet
      st=("${PIPESTATUS[@]}")
      have="$(size_of "$to" "$dkey")"
      if [ "${st[0]}" = 0 ] && [ "${st[1]}" = 0 ] && [ "$have" = "$size" ]; then echo "copied  $key ($size bytes)"; else echo "FAILED  $key (read ${st[0]}, write ${st[1]}, size there: ${have:-none})"; fail=$((fail+1)); fi
    else
      echo "would copy  $key ($size bytes)"
    fi
  done < <(aws_as "$from" s3api list-objects-v2 --bucket "$sb" --prefix "$spfx" --query 'Contents[].[Key,Size]' --output text)
  echo "---- to copy: $n files, $bytes bytes | already there (same size): $skip | failed: $fail"
  [ "$fail" = 0 ]
}

case "${1:-}" in
  check) cmd_check ;;
  ls)    [ $# -ge 2 ] || { echo "ls <lucas|binc> [prefix]"; exit 2; }; cmd_ls "$2" "${3:-}" ;;
  copy)  [ $# -ge 4 ] || { echo "copy <from> <prefix> <to> [dest-prefix] [--go]"; exit 2; }; shift; cmd_copy "$@" ;;
  *)     sed -n '2,17p' "$0"; exit 2 ;;
esac
