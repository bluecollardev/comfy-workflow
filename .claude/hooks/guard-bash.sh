#!/usr/bin/env bash
# PreToolUse hook (Bash): refuse shell routes that go around the pod-manager MCP,
# which is where the spend rules are enforced (approved_by, when switched on in the
# app's settings; shared/governance/policy/agent-permissions.md). Exit 2 blocks and tells the agent
# which tool to use. Heuristic on purpose: it catches the common bypasses, not every one.
cmd="$(python3 -c 'import sys,json
print(json.load(sys.stdin).get("tool_input",{}).get("command",""))' 2>/dev/null)"
nl=$'\n'; cmd="${cmd//\\$nl/ }"   # a command continued over lines is one command
deny() { echo "blocked: $1" >&2; exit 2; }
re() { printf '%s' "$cmd" | grep -Eq "$1"; }

re '(^|[;&| (])runpodctl( |$)' && deny "runpodctl bypasses the spend gate. Use the pod-manager MCP (create_pod, stop_pod, resume_pod, delete_pod, ...)."
re '(rest\.runpod\.io|api\.runpod\.io|runpod\.io/graphql|s3api-[a-z0-9-]+\.runpod\.io)' && deny "direct RunPod API/S3 calls bypass the spend gate. Use the pod-manager MCP (volume_files, volume_clone, create_volume, ...)."
re 'start\.sh +pod +(create|resume|recreate|delete)|cli/index\.mjs +pod +(create|resume|recreate|delete)' && deny "the pod CLI skips the app's spend rules. Use the pod-manager MCP tool."
re '(start\.sh|cli/index\.mjs|npm +run +(-s +|--silent +)?cli( +--)?) +(sync|pull)($|[^A-Za-z0-9_-])' && deny "the CLI's sync and pull go around the app. Use the pod-manager MCP (sync, sync_status, source_sync). If the tool is blocked in Connect > MCP, ask the person; do not copy another way."
# ssh, scp, sftp and rsync to a RunPod pod, known by its RunPod host name, or by the direct form the app uses
# (root@<address>, a mapped port of four or five digits and /workspace together). Other hosts are left alone.
pod_copy="a shell route into a RunPod pod goes around the app. Use the pod-manager MCP (sync, sync_status, source_sync, get_logs, get_comfy_logs). If the tool is blocked in Connect > MCP, ask the person; do not copy another way."
remote='(^|[;&| ("`/'"'"'])(ssh|scp|sftp|rsync)[[:space:]]'
re "$remote"'([^;&|]*[@[:space:]"'"'"'=])?[A-Za-z0-9._-]*\.runpod\.(io|net)($|[^A-Za-z0-9._-])' && deny "$pod_copy"
re "$remote" && re 'root@([0-9]{1,3}\.){3}[0-9]{1,3}' && re '(^|[[:space:]"'"'"'])(-[pP] *|-o *Port=)[0-9]{4,5}($|[^0-9])' && re '(^|[:[:space:]"'"'"'=])/workspace($|[^A-Za-z0-9_-])' && deny "$pod_copy"
re 'aws +s3(api)? .*(rm|rb|mv|sync|cp|put-object|delete-object)( |$).*bh-panama-exchange|bh-panama-exchange.*aws +s3 +(rm|rb|mv)' && deny "BH's bucket is read-only and a download of BH rounds goes through the app. Use panama_pull or plan_round_import / import_round."
re '(^|[;&| (])(rm|rmdir|mv|chmod|truncate|tee)\b[^|;&]*projects/desktop|sed +-i[^|;&]*projects/desktop|>>? *[^ ]*projects/desktop/|git +add[^|;&]*projects/desktop|cp\b[^|;&]* [^ ]*projects/desktop/[^ ]* *($|[;&|])' && deny "projects/desktop/ is Binc's read-only mirror (.claude/rules/binc-tree.md). Copy out of it, never into it."
exit 0
