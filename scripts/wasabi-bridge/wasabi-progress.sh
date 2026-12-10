#!/usr/bin/env bash
# wasabi-progress: one line every N seconds (default 60) while Wasabi replicates bincvfx -> runpod-output.
# Counts what has arrived in the destination against what is in the source, shows the rate and an ETA,
# and exits when everything is there (or when nothing has arrived for 10 checks in a row).
#   wasabi-progress.sh [seconds]
set -u
ENV_FILE="${WASABI_BRIDGE_ENV:-$HOME/.wasabi-bridge.env}"
# shellcheck disable=SC1090
. "$ENV_FILE" || exit 1
INTERVAL="${1:-60}"

# count + bytes of a bucket: <bucket> <endpoint> <key> <secret> <region>   (s3 ls --summarize reads every page)
tot() {
  AWS_ACCESS_KEY_ID="$3" AWS_SECRET_ACCESS_KEY="$4" AWS_DEFAULT_REGION="$5" AWS_EC2_METADATA_DISABLED=true AWS_PAGER="" \
    aws s3 ls "s3://$1/" --recursive --summarize --endpoint-url "$2" 2>/dev/null | awk '/Total Objects:/{n=$3} /Total Size:/{s=$3} END{ if (n != "") print n, s }'
}

read -r SN SB < <(tot "$LUCAS_BUCKET" "$LUCAS_ENDPOINT" "$LUCAS_KEY" "$LUCAS_SECRET" "$LUCAS_REGION")
[ -n "${SB:-}" ] || { echo "ERROR: could not list the source bucket $LUCAS_BUCKET"; exit 1; }
printf 'source %s: %s objects, %s GiB. Checking %s every %ss.\n' "$LUCAS_BUCKET" "$SN" "$(awk -v b="$SB" 'BEGIN{printf "%.1f", b/1073741824}')" "$BINC_BUCKET" "$INTERVAL"

prev_b=0; prev_t=$(date +%s); same=0
while true; do
  read -r DN DB < <(tot "$BINC_BUCKET" "$BINC_ENDPOINT" "$BINC_KEY" "$BINC_SECRET" "$BINC_REGION")
  now=$(date +%s)
  if [ -z "${DB:-}" ]; then echo "$(date +%H:%M:%S) ERROR: could not list $BINC_BUCKET (will retry)"; sleep "$INTERVAL"; continue; fi
  [ "$DN" = None ] && { DN=0; DB=0; }
  line="$(awk -v dn="$DN" -v db="$DB" -v sn="$SN" -v sb="$SB" -v pb="$prev_b" -v dt="$((now - prev_t))" 'BEGIN{
      g=1073741824; pct=(sb>0)?100*db/sb:0; rate=(dt>0)?(db-pb)/dt:0; rem=sb-db;
      eta=(rate>1048576 && rem>0)? sprintf("%.0f min left", rem/rate/60) : (rem<=0 ? "done" : "waiting for rate");
      printf "%d/%d objects  %.1f/%.1f GiB (%.1f%%)  %.0f MiB/s  %s", dn, sn, db/g, sb/g, pct, rate/1048576, eta }')"
  echo "$(date +%H:%M:%S) $line"
  # done: every source object and byte is there (the destination also holds one small test file)
  if [ "$DN" -ge "$SN" ] && [ "$DB" -ge "$SB" ]; then echo "DONE: all $SN objects are in $BINC_BUCKET. Next: wasabi-replicate.sh teardown --dest"; exit 0; fi
  if [ "$DB" = "$prev_b" ]; then same=$((same + 1)); else same=0; fi
  if [ "$same" -ge 10 ]; then echo "STALLED: nothing new in $BINC_BUCKET for $((same * INTERVAL))s at $DN/$SN objects. Check the job in the Wasabi console (Object Replication)."; exit 2; fi
  prev_b="$DB"; prev_t="$now"
  sleep "$INTERVAL"
done
