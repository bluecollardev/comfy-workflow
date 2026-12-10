#!/usr/bin/env bash
# wasabi-replicate: set up Wasabi CROSS-ACCOUNT REPLICATION from Lucas's bincvfx to Binc's
# runpod-output, so Wasabi copies everything datacenter to datacenter (nothing passes through
# this machine). Follows Wasabi's own recipe:
#   https://docs.wasabi.com/docs/cross-account-replication-with-the-wasabi-s3-api
#
#   wasabi-replicate.sh plan                 read-only: accounts, versioning, existing role/rule/policy, what would change
#   wasabi-replicate.sh source               your account: create the replication policy + role (skips what exists)
#   wasabi-replicate.sh dest-policy [--apply]  Binc's bucket policy naming your role. Writes the JSON to the Desktop;
#                                            with --apply it is put on runpod-output with Binc's key (refuses to overwrite one)
#   wasabi-replicate.sh rule                 your account: the replication rule on bincvfx -> Binc's account/runpod-output
#   wasabi-replicate.sh batch                start the job for the objects that are ALREADY in bincvfx
#   wasabi-replicate.sh status               the rule, and object counts and sizes on both sides
#   wasabi-replicate.sh teardown [--dest]    remove the rule, role and policy (and Binc's bucket policy with --dest). Never touches objects.
#
# Needs ~/.wasabi-bridge.env (see wasabi-bridge.sh). Delete markers are NOT replicated and nothing is ever
# deleted on Binc's side by this script. KNOWN BLOCKER (2026-12-10): Wasabi refuses bucket replication on
# trial accounts ("not allowed for trial accounts"); convert the account to paid first, or ask Wasabi Support.
#
# The role's trust policy is the one Wasabi documents (Principal AWS "*"). That lets any authenticated Wasabi
# account assume the role, which can read the source bucket: run `teardown` when the transfer is done.

set -u
ENV_FILE="${WASABI_BRIDGE_ENV:-$HOME/.wasabi-bridge.env}"
[ -r "$ENV_FILE" ] || { echo "No $ENV_FILE"; exit 1; }
# shellcheck disable=SC1090
. "$ENV_FILE"
command -v aws >/dev/null || { echo "aws cli needed"; exit 1; }

SRC_BUCKET="${LUCAS_BUCKET:-bincvfx}"; DST_BUCKET="${BINC_BUCKET:-runpod-output}"
NAME="${REPL_ROLE_NAME:-Replicate-${SRC_BUCKET}-to-${DST_BUCKET}}"
TRUST_PRINCIPAL="${REPL_TRUST_PRINCIPAL:-*}"
IAM=https://iam.wasabisys.com
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT

aws_l() { AWS_ACCESS_KEY_ID="$LUCAS_KEY" AWS_SECRET_ACCESS_KEY="$LUCAS_SECRET" AWS_DEFAULT_REGION="$LUCAS_REGION" AWS_EC2_METADATA_DISABLED=true AWS_PAGER="" aws "$@"; }
aws_b() { AWS_ACCESS_KEY_ID="$BINC_KEY" AWS_SECRET_ACCESS_KEY="$BINC_SECRET" AWS_DEFAULT_REGION="$BINC_REGION" AWS_EC2_METADATA_DISABLED=true AWS_PAGER="" aws "$@"; }
iam_l() { aws_l iam "$@" --endpoint-url "$IAM" --region us-east-1; }
iam_b() { aws_b iam "$@" --endpoint-url "$IAM" --region us-east-1; }
s3_l()  { aws_l s3api "$@" --endpoint-url "$LUCAS_ENDPOINT"; }
s3_b()  { aws_b s3api "$@" --endpoint-url "$BINC_ENDPOINT"; }

L_ACCT="$(iam_l get-user --query User.Arn --output text 2>/dev/null | cut -d: -f5)"
B_ACCT="$(iam_b get-user --query User.Arn --output text 2>/dev/null | cut -d: -f5)"
[ -n "$L_ACCT" ] && [ -n "$B_ACCT" ] || { echo "Could not read the account ids (check the keys in $ENV_FILE)."; exit 1; }
ROLE_ARN="arn:aws:iam::$L_ACCT:role/$NAME"

# ---- the documents (Wasabi's recipe, bucket names filled in) ----
cat > "$WORK/policy.json" <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow",
      "Action": ["s3:ListBucket","s3:GetReplicationConfiguration","s3:GetObjectVersionForReplication","s3:GetObjectVersionAcl","s3:GetObjectVersionTagging","s3:GetObjectRetention","s3:GetObjectLegalHold"],
      "Resource": ["arn:aws:s3:::$SRC_BUCKET","arn:aws:s3:::$SRC_BUCKET/*","arn:aws:s3:::$DST_BUCKET","arn:aws:s3:::$DST_BUCKET/*"] },
    { "Effect": "Allow",
      "Action": ["s3:ReplicateObject","s3:ReplicateDelete","s3:ReplicateTags"],
      "Resource": ["arn:aws:s3:::$SRC_BUCKET/*","arn:aws:s3:::$DST_BUCKET/*"] }
  ]
}
EOF
cat > "$WORK/trust.json" <<EOF
{ "Version": "2012-10-17",
  "Statement": [ { "Effect": "Allow", "Principal": { "AWS": "$TRUST_PRINCIPAL" }, "Action": "sts:AssumeRole" } ] }
EOF
cat > "$WORK/dest-policy.json" <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    { "Sid": "Set-permissions-for-objects", "Effect": "Allow",
      "Principal": { "AWS": "$ROLE_ARN" },
      "Action": ["s3:ReplicateObject","s3:ReplicateDelete","s3:ReplicateTags"],
      "Resource": "arn:aws:s3:::$DST_BUCKET/*" },
    { "Sid": "Set permissions on bucket", "Effect": "Allow",
      "Principal": { "AWS": "$ROLE_ARN" },
      "Action": ["s3:List*","s3:GetBucketVersioning","s3:PutBucketVersioning"],
      "Resource": "arn:aws:s3:::$DST_BUCKET" }
  ]
}
EOF
cat > "$WORK/replication.json" <<EOF
{ "Role": "$ROLE_ARN",
  "Rules": [ { "ID": "$NAME", "Priority": 1, "Status": "Enabled", "Filter": {},
      "DeleteMarkerReplication": { "Status": "Disabled" },
      "Destination": { "Bucket": "arn:aws:s3:::$DST_BUCKET", "Account": "$B_ACCT", "AccessControlTranslation": { "Owner": "Destination" } } } ] }
EOF

versioning() { "$1" get-bucket-versioning --bucket "$2" --query Status --output text 2>&1 | sed 's/^None$/not versioned/'; }
role_exists() { iam_l get-role --role-name "$NAME" >/dev/null 2>&1; }
policy_arn() { iam_l list-policies --scope Local --query "Policies[?PolicyName=='$NAME'].Arn | [0]" --output text 2>/dev/null | sed 's/^None$//'; }
trial_hint() { grep -qi 'trial' <<<"$1" && echo "  >> BLOCKER: Wasabi refuses replication on trial accounts. Convert account $L_ACCT to paid (console: Billing) or contact Wasabi Support, then rerun." ; }

cmd_plan() {
  for d in policy trust dest-policy replication; do python3 -I -c "import json,sys; json.load(open(sys.argv[1]))" "$WORK/$d.json" || { echo "document $d.json is not valid JSON"; exit 1; }; done; echo "documents: policy, trust, dest-policy, replication are valid JSON"
  echo "source account (yours) : $L_ACCT   bucket $SRC_BUCKET   $(versioning s3_l "$SRC_BUCKET")"
  echo "dest account (Binc)    : $B_ACCT   bucket $DST_BUCKET   $(versioning s3_b "$DST_BUCKET")"
  echo "role that will be used : $ROLE_ARN   $(role_exists && echo '(exists)' || echo '(not created yet)')"
  echo "policy                 : $NAME   $([ -n "$(policy_arn)" ] && echo '(exists)' || echo '(not created yet)')"
  out="$(s3_l get-bucket-replication --bucket "$SRC_BUCKET" 2>&1)"; echo "replication rule on $SRC_BUCKET: $(grep -v '^$' <<<"$out" | head -1 | cut -c1-200)"; trial_hint "$out"
  out="$(s3_b get-bucket-policy --bucket "$DST_BUCKET" 2>&1)"; echo "bucket policy on $DST_BUCKET: $(grep -v '^$' <<<"$out" | head -1 | cut -c1-120)"
  echo "versioning must be the same on both sides. Delete markers are not replicated; nothing is deleted on Binc's side."
}

cmd_source() {
  local pa; pa="$(policy_arn)"
  if [ -z "$pa" ]; then pa="$(iam_l create-policy --policy-name "$NAME" --policy-document "file://$WORK/policy.json" --query Policy.Arn --output text)" || exit 1; echo "created policy $pa"; else echo "policy exists: $pa"; fi
  if role_exists; then echo "role exists: $ROLE_ARN"; else iam_l create-role --role-name "$NAME" --assume-role-policy-document "file://$WORK/trust.json" --query Role.Arn --output text || exit 1; fi
  iam_l attach-role-policy --role-name "$NAME" --policy-arn "$pa" && echo "policy attached to role"
  echo "next: wasabi-replicate.sh dest-policy   (then Binc's bucket policy must be in place before: rule)"
}

cmd_dest_policy() {
  local f="$HOME/Desktop/$DST_BUCKET-bucket-policy.json"
  python3 -I -c "import json,sys; json.load(open(sys.argv[1]))" "$WORK/dest-policy.json" || exit 1
  LC_ALL=C tr -cd '\11\12\15\40-\176' < "$WORK/dest-policy.json" > "$f"; echo "wrote $f (plain ASCII)"
  if [ "${1:-}" = "--apply" ]; then
    if s3_b get-bucket-policy --bucket "$DST_BUCKET" >/dev/null 2>&1; then echo "$DST_BUCKET already has a bucket policy: not overwriting. Merge it by hand in Binc's console."; exit 1; fi
    s3_b put-bucket-policy --bucket "$DST_BUCKET" --policy "file://$f" && echo "applied to $DST_BUCKET with Binc's key"
  else
    echo "In Binc's console: Buckets > $DST_BUCKET > Settings > Permissions > Edit, paste that file, Save. (or rerun with --apply)"
  fi
}

cmd_rule() {
  out="$(s3_l put-bucket-replication --bucket "$SRC_BUCKET" --replication-configuration "file://$WORK/replication.json" 2>&1)" || { echo "$out" | grep -v '^$' | head -3; trial_hint "$out"; exit 1; }
  echo "rule created"; s3_l get-bucket-replication --bucket "$SRC_BUCKET" --output json | head -40
  echo "next: wasabi-replicate.sh batch   (replicates what is already there; the rule alone only covers new objects)"
}

cmd_batch() {
  s3_l get-bucket-replication --bucket "$SRC_BUCKET" >/dev/null 2>&1 || { echo "No replication rule on $SRC_BUCKET yet: run rule first."; exit 1; }
  curl -sS -X PUT --aws-sigv4 "aws:amz:${LUCAS_REGION}:s3" --user "${LUCAS_KEY}:${LUCAS_SECRET}" "${LUCAS_ENDPOINT}/${SRC_BUCKET}?manifestCreateAndProcess" -w '\nhttp %{http_code}\n'
}

cmd_status() {
  s3_l get-bucket-replication --bucket "$SRC_BUCKET" --query 'ReplicationConfiguration.Rules[].[ID,Status]' --output text 2>&1 | head -3
  for side in l b; do
    local b ep; if [ $side = l ]; then b=$SRC_BUCKET; ep=$LUCAS_ENDPOINT; else b=$DST_BUCKET; ep=$BINC_ENDPOINT; fi
    echo -n "$b: "; "aws_$side" s3 ls "s3://$b/" --recursive --summarize --human-readable --endpoint-url "$ep" 2>&1 | tail -2 | tr '\n' ' '; echo
  done
}

cmd_teardown() {
  s3_l delete-bucket-replication --bucket "$SRC_BUCKET" 2>&1 | grep -v '^$' | head -2
  local pa; pa="$(policy_arn)"
  if role_exists; then [ -n "$pa" ] && iam_l detach-role-policy --role-name "$NAME" --policy-arn "$pa"; iam_l delete-role --role-name "$NAME" && echo "role deleted"; fi
  [ -n "$pa" ] && iam_l delete-policy --policy-arn "$pa" && echo "policy deleted"
  if [ "${1:-}" = "--dest" ]; then s3_b delete-bucket-policy --bucket "$DST_BUCKET" && echo "bucket policy removed from $DST_BUCKET"; fi
  echo "objects were not touched"
}

case "${1:-}" in
  plan) cmd_plan ;; source) cmd_source ;; dest-policy) shift; cmd_dest_policy "${1:-}" ;;
  rule) cmd_rule ;; batch) cmd_batch ;; status) cmd_status ;; teardown) shift; cmd_teardown "${1:-}" ;;
  *) sed -n '2,20p' "$0"; exit 2 ;;
esac
