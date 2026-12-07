# ADR-086: Slack messages for the Queue's jobs and for pods

**Date:** 2026-12-07
**Status:** Accepted; built (`libs/core/src/slackjobs.ts`), released in v1.11.1. Not yet posted to a real channel.
**Related:** ADR-050 (publishing and its Slack webhook).

## Context

Slack said only what was published. The people following a job could not see that work was running when nothing had been delivered yet.

## Decision

1. **Same webhook and channel** as publishing. Settings: Connect, Slack, *Job Messages*. **Everything is off until chosen**; *Select Everything* ticks all, then Save.
2. **Which jobs:** ComfyUI workflow runs, renders, round imports / outputs / previews, syncs and downloads, pods started and stopped. **When:** start, finish, fail, cancel.
3. **A finish says what was made** (a run: files by type, e.g. DPX and MP4 counts; a render: shot, version, ProRes MOV / MP4), the pod, how long, and for a failure the first error line. Text goes through the publish redaction.
4. **One listener on History** for what ended, plus a start announcement for what began. Messages within 20 seconds are one post; the same failure recorded twice is one line.
5. **Left out:** publishing (it has its own message), automatic syncs unless they fail, finished chunks before the last.

## Consequences

- Only the process that did the work posts, so the app must be running. Two PCs with *Pods* ticked can both report the same pod.
- Volume and bucket copies announce their start; some have no finish message.
