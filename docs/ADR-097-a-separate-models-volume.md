# ADR-097: A separate volume for models

Status: decided, a RunPod volume in the pods' datacenter (see the end); volume created 2026-12-09; the Models Only mark and its refusals built in v1.11.12; pods fetching models from it not built. Date: 2026-12-08.

## Asked

A separate RunPod network volume, only for models, that cannot be deleted in the UI.

## What exists

The **Shared** volume (`set_shared_volume`, the button in Volumes): marked Shared, the target of model
downloads, and its deletion is refused while it is marked. No volume is marked on our Mac today.
The mark is ours only: RunPod's own console can still delete the volume.

## The constraint

A pod mounts **one** network volume, in its own datacenter (ADR-042). A pod working on the production
volume therefore cannot read models that sit only on another volume. The separate volume can be the
protected **master**, with models copied onto each working volume (Clone and the volume sync already
copy between volumes; it costs the storage twice and a pod's time).

## The goal

Owner, same day: this keeps things off the main volume. So models must not be copied onto it.

## Options

1. **Models volume, fetched to the pod's own disk (recommended, not yet proven):** mark the models
   volume Shared; a pod mounts the working volume and, at start, reads the models it needs from the
   models volume over RunPod's S3 API onto its container disk. Nothing lands on the working volume.
   Costs: start time for every new pod, a bigger container disk, both volumes in a datacenter with the
   S3 API. Transfer speed has to be measured before building.
2. **Protected master, copied to working volumes:** simple, but the models take space on the working
   volume again, so it does not meet the goal.
3. **Mark only:** one volume for work and models, protected from deletion. Does not meet the goal.

## Added after discussion

- A pod mounts one network volume, so a models volume is not visible to a pod that mounts the working
  volume. Files cross over the network.
- RunPod's S3 API does not accept signed links (ADR-045: 401), so option 1 puts S3 keys on the pod.
  As far as we know they are account-wide, so such a pod could also change the working volume.
- Without keys: a second pod on the models volume sends the files over a one-time SSH key, as Clone
  does. It costs that pod each time.
- **Option 4, a separate Wasabi bucket for models:** the pod fetches with short-lived signed links made
  on this PC, no keys on the pod, no datacenter tie. Fetching this way is not built, and its speed to a
  pod is not measured. Deletion would be refused in the app, not in Wasabi's own console.

Whichever is chosen: refuse Erase and file deletion on the models volume too, and do not let an MCP
call clear its mark.

Creating a volume spends money each month and waits for a yes with a size and a datacenter.

## Set up, 2026-12-08

- The owner asked for a separate bucket to be set up.
- Bucket `bincvfx-models`, Wasabi `eu-central-1` (near the pods' EU-RO-1), private: only the account has access.
- In the app as the storage **Wasabi Models**, switched off, no events, so no output is ever pushed to it.
- Checked: a signed link downloads a file (200), the same address unsigned is refused (403).
- Empty. Still to build: loading models into it, fetching them onto a pod, refusing deletion. To
  measure: speed from the bucket to a pod.

## Requirement (as understood, 2026-12-08)

Owner: whoever's account holds the keys can do this. So the models store is not tied to our account or
to a bucket name: the app should set it up and use it with whatever storage keys the person has saved.
Today's bucket was made by hand with a one-off script; that setup is not in the app yet.

## Decided, 2026-12-08: a RunPod volume in the pods' datacenter

The owner wants the models on RunPod storage in the same datacenter. This replaces option 4: the models
store is its own RunPod network volume in EU-RO-1, read over RunPod's S3 API (option 1), so a pod holds
the S3 key while it fetches. The Wasabi bucket stays empty and unused.

- Size: the real model files on the working volume total about 400 GB, so 650 GB (that plus 250 GB),
  about USD 45.50 a month. Created 2026-12-09 as `models-eu-ro-1`; empty.
- Copying to the new volume does not remove anything from the working volume. Removing weights there
  needs its own explicit instruction.

## Built (v1.11.12): Models Only

Owner, 2026-12-09: "we don't transfer models to a volume, this volume is for MODELS only." The volume
`models-eu-ro-1` had been listed under every sync-rule event as "Copy to volume ... Not built yet", as if
outputs might go to it. They never go there. A volume can now be marked **Models Only**.

**The mark.** A switch on the volume's row in Network Volumes. It is kept in its own small file,
`models-only.json`, in the config folder (mode 0600, with a `.bak` copy beside it), not in the
configuration, so saving, importing or resetting the configuration cannot change it and `config_export`
does not carry it. A missing file means nothing is marked; a damaged one falls back to the copy, then to
what this process last read, and says so; it never throws. The mark is **window only**: there is no MCP
tool or core call that sets it from an agent (`mcp/parity.mjs` lists it as window-only), so an agent cannot
clear it. `list_volumes` and `get_volume_info` show `models_only`. The Default Configuration's volume cannot
be marked (every output goes there): make another volume the default first.

**Never a destination.** A marked volume is left out of every destination list (Configure Sync on a volume
and on This PC, the Sync window's To list, Clone's target, a new pod's volume, Import Round, the Default
Configuration's volume), and the core refuses it as the target of: a Copy To Volume sync rule, a push or
Auto Sync push, an import of a round (planned or queued, one or many), a round pull or placement, a clone
onto it, a file written to it, a pod created on it or a pod configuration that names it, workflow runs and
renders on a pod that is on it, and becoming the Default Configuration's volume. It can be the Shared volume, which is what the Models window loads onto. The Sync window opened
on it offers only the volume itself as the source. Last line of defence: `podpull.defaultAws`, the one
function every `aws` call of the app goes through, refuses any write, move or delete against its bucket,
so a code path added later cannot reach it by accident.

**Never deleted from.** Refused, with a message that says the volume is Models Only: Delete Volume, Erase,
removing empty files, Remove Round, deleting model files, clearing a depth cache, the depth working passes
cleanup after a run (it removes nothing there and says so in the History), `rm`, `sync --delete` and
`mv` out of it. The window shows no Delete, Erase or Use As Default on its row and no Delete in the Models
window. The refusal is a 409 with the code `models_only`.

**Still works.** Reading it (the Models window and its file list, browse, `list_volumes`, a sync or clone
*from* it), fetching models onto it from Hugging Face (the app's short-lived service pods may mount it for
that), and making it larger. RunPod's own console can still delete it: the mark is ours only.

**Not built.**
- Pods fetching models from it. A pod still mounts one volume, so a pod on a working volume cannot see the
  models volume. Options 1 to 3 above are unchanged and nothing here chooses between them.
- Loading models into it beyond the existing fetch from Hugging Face (no copy from the working volume, which
  would need a Models-Only-aware source and an explicit instruction before anything is removed there).
- Protection against deletion outside this app (RunPod's console, another PC with its own config folder,
  the RunPod API with the key). The mark file is per PC: marking on one Mac does not mark on another.
- The Wasabi bucket `bincvfx-models` is untouched and unused.

## Amendment 2026-12-09 (v1.11.14): nothing is pulled from it by Auto Sync, and no "Copy to volume" rows

Owner: "Pull from models-eu-ro-1" must not be offered under Auto Sync (When a Volume Changes).

**No standing pull.** This PC's Configure Sync (`LocalSyncRules`) takes its volume list from the destination
list, so a marked volume already had no Pull from, Push to, Mapped Folders Too or event-tick row; the panel now
filters `models_only` itself, and the browser specs cover both panels, marked and unmarked. The core now also
refuses and skips: `autosyncstore.write` throws the 409 `models_only` "Models Only: nothing is pulled from it"
when a volume's entry (or a pod known to be on it) is saved with Auto Sync on and Pull on (turning it off, or
on with Pull and Push off, is allowed; the MCP `auto_sync set_volume` and `set` go through it, and so does a
configuration's `auto_sync`). A pull saved before the mark, or arriving later, is **kept as saved and
skipped**: `autosync.ts` does not read the volume's journal or listing for a pull of a marked volume (the
pod tick, the catch-up when Auto Sync is turned on, the fast path after a run, the volume-to-storage change feed
and the reconciler's volume list), shows "Models Only: nothing is pulled from it" on the item, and writes one
History line (`auto sync pull skipped`) per volume until it is unmarked. Unmarking resumes it. Still allowed, as
one-off jobs and reads: the Sync window from it, Browse, Clone from it, Fetch onto it, and a person's Sync Now.

**Not built, not listed.** Volume to volume copy is not built, so the disabled "Copy to volume: {name} / Not
built yet" rows (Configure Sync's Push and Pull lists on a volume, the Sync window's To list) are removed for every
volume (locale `volumes.rulesSendsVolume` deleted). The To list keeps this volume as the route's own target and
as "This is the source". Everything else marked Not Built Yet stays (see ADR-067 and ADR-069, whose "volume
shown disabled" is superseded for volumes).

**Gaps.** The per-event rules (Generated, Approved, Published to This PC or a storage, `syncrules`) are not
refused for a marked volume: it never receives outputs, so they cannot fire. A person's Sync Now on a pod whose
volume is marked still pulls.
