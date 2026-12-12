# ADR-097: A separate volume for models

Status: decided, a RunPod volume in the pods' datacenter (see the end); volume created 2026-12-09; the Models Only mark and its refusals built in v1.11.12; pods mounting it as a second network volume built in v1.11.15 (amendment at the end, not yet tried on a real pod). Date: 2026-12-08.

## Asked

A separate RunPod network volume, only for models, that cannot be deleted in the UI.

## What exists

The **Shared** volume (`set_shared_volume`, the button in Volumes): marked Shared, the target of model
downloads, and its deletion is refused while it is marked. No volume is marked on our Mac today.
The mark is ours only: RunPod's own console can still delete the volume.

## The constraint

(Out of date since 2026-12-09, see the amendment at the end: RunPod now allows up to four network volumes on a pod.)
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
- ~~Pods fetching models from it.~~ Superseded: a pod can mount two network volumes (see "Amendment, 2026-12-09"
  below), so a pod reads the models volume directly and nothing is fetched or copied. Options 1 to 3 above are
  moot for pods.
- Loading models into it beyond the existing fetch from Hugging Face (no copy from the working volume, which
  would need a Models-Only-aware source and an explicit instruction before anything is removed there).
- Protection against deletion outside this app (RunPod's console, another PC with its own config folder,
  the RunPod API with the key). The mark file is per PC: marking on one Mac does not mark on another.
- The Wasabi bucket `bincvfx-models` is untouched and unused.

## Amendment 2026-12-09 (v1.11.14): nothing is pulled from it by Auto Sync, and no "Copy to volume" rows

Owner: "Pull from models-eu-ro-1" must not be offered under Auto Sync (When a Volume Changes).

**No standing pull.** This PC's Configure Sync (`LocalSyncRules`) takes its volume list from the destination
list, so a marked volume already had no Pull from, Push to, Mapped Folders Too (a switch gone since 2026-12-13, ADR-074 amendment) or event-tick row; the panel now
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

## Amendment, 2026-12-09: pods mount the models volume (v1.11.15)

Owner decision: "pods should use models in the models volume". A pod mounts TWO network volumes in one datacenter,
the working volume at `/workspace` as before and the models volume at `/models-volume`, and ComfyUI reads the
shared models from the second first. This replaces the "one volume per pod" constraint above, so options 1 to 4 are
no longer needed for pods (no S3 keys on the pod, nothing copied onto the working volume, no fetch at start).

### What RunPod's documentation says (read 2026-12-09, not trusted from memory)

| Question | Answer in the docs | Source |
|---|---|---|
| How many network volumes on a pod? | "A Pod supports up to four network volumes, all in the Pod's data center, and one global volume at a time." | https://docs.runpod.io/storage/globalvolume/globalvolume-pods.md and https://docs.runpod.io/pods/storage/types.md ("one global volume and up to four network volumes") |
| Which API creates one? | REST **v2**: `POST https://api.runpod.io/v2/pods` with `mounts.network`, an array (`maxItems: 4`) of `{ volumeId, path }`, both required, "No default: must be specified explicitly". `mounts.persistent` (the volume disk) cannot be combined with `network`. | https://docs.runpod.io/api-reference-v2/pods/create-a-pod.md |
| Rules on the list | "Every network volume must be in the pod's data center, each volume may be listed once, and mount paths must not overlap; a request that breaks one of these is rejected." | same page, schema `Mounts` |
| Placement and the rest of the body | `dataCenterIds: [..]`, `gpu: { id, count, allowedCudaVersions }`, `cloud` SECURE or COMMUNITY (default SECURE; no `ALL`), `image`, `disk`, `env` as an object, `ports` as an array, `registry` (a credential id), `startSsh`. Success is `201` with `{ id, ... }`. `400` is used both for a broken rule and for "no capacity" (no machine-readable code); `422` for a body that does not match the contract. | same page |
| Mount after creation | `PATCH https://api.runpod.io/v2/pods/{id}` with `mounts.network: [{ volumeId, path }]` mounts a volume the pod lacks, moves one it has, or `remove: true` unmounts; at most 4 network volumes afterwards. | https://docs.runpod.io/api-reference-v2/pods/update-a-pod.md and https://docs.runpod.io/storage/network-volumes.md ("mount or unmount a network volume on an existing Pod with `mounts`") |
| Mount path | "The mount path is set at deploy time and does not change while the Pod is running." RunPod's own second paths are `/workspace-global` and `/workspace-2`, i.e. siblings of `/workspace`, never inside it. | globalvolume-pods.md |
| Nested paths | Not stated. "Mount paths must not overlap" suggests a path under `/workspace` is refused. | create-a-pod.md |
| Stop and resume with two volumes | Not stated. The pod record (`mounts` is part of the pod object returned by create, get, and start/stop) keeps its mounts and "a stopped pod keeps its machine assignment and resumes onto the same host". Network volumes "aren't copied" by pod migration, "the new pod attaches the same volume". | https://docs.runpod.io/api-reference-v2/pods/trigger-a-pod-state-transition.md, https://docs.runpod.io/pods/troubleshooting/pod-migration.md |
| GraphQL | Nothing says `podFindAndDeployOnDemand` takes more than one volume; the docs show one `networkVolumeId` (the app's one-volume path). The GraphQL schema page is a stub. | https://docs.runpod.io/sdks/graphql/manage-pods.md, https://docs.runpod.io/references/graphql-spec.md |
| Is REST v1 still there? | **No.** "REST API v1 is deprecated and no longer available" (retirement date given as November 15, 2026). The base URL moved from `rest.runpod.io/v1` to `api.runpod.io/v2`; GraphQL users are told to migrate too (no date given for GraphQL). | https://docs.runpod.io/api-reference-v2/ (index) and https://docs.runpod.io/api-reference-v2/migrate-from-v1.md |

The owner's brief named `rest.runpod.io/v1/pods`; that is the old host. The field names there (`networkVolumeId`)
are not what v2 uses. v2 is what was built.

**Confidence.** High that RunPod supports it and that the v2 body above is the documented shape (read from the
published OpenAPI text). Medium that it works end to end with our image on a real card: it has never been run.
Low for the three things the docs are silent on: that a stopped two-volume pod resumes with both mounted (it
should, the mounts are on the record), that RunPod's GraphQL `networkVolumeId` of such a pod names the working
volume and not the models one (the app writes the pair down at creation and does not depend on it), and that a
`PATCH` adding a volume to a STOPPED pod works (documented, untried).

### What was built

- **Setting `models_volume_id`** (Default Configuration, a pod's own configuration, the window's Volume tab as
  **Models Volume**, MCP `set_configuration`, `config_export` and `config_import` in the Volume section; empty
  = off; an older file reads as empty). Validated like the other mounts settings: it needs the working volume
  (`network_volume_id`), is not that volume, has the shape of a volume id, and the working `mount_path` may not
  overlap `/models-volume`. The window's Save and `set_configuration` also ask RunPod (only when the models or the
  working volume changed) and refuse a volume that does not exist or is in another datacenter, saying so.
- **Creation.** A pod made with a models volume is created over **REST v2** (`runpod.createPodV2`; the body is
  `runpod.createBodyV2`, a pure function the tests assert exactly): `mounts.network = [{ working, mount_path },
  { models, "/models-volume" }]`, `cloud: SECURE`, `dataCenterIds: [the volumes' datacenter]`, `env.MODELS_VOLUME_PATH`.
  A pod without the setting is created exactly as before, over GraphQL with one `networkVolumeId`.
  Because v2 answers 400 for "no capacity" as for a broken rule, a 400 moves on to the next card; if none places,
  the "No card available" message carries RunPod's last words. A 422 stops at once. A create is never repeated
  after a lost answer. Before anything is spent the app checks both volumes against RunPod (`modelsmount.check`):
  both exist, not the same, same datacenter, else a 404 or 409 in words.
- **The Models Only guard.** v1.11.12 still refuses a Models Only volume as a pod's volume (primary), as every
  destination, as a pod configuration's volume, and so on. The one exception is this second mount. Nothing in the
  app or the image writes to `/models-volume`. A models volume that is not marked Models Only is allowed with a
  warning in the History (RunPod mounts have no read-only flag, so the app cannot make the mount read-only; the
  mark only stops the app itself). The app's short-lived service pods (fetch, browse, clone source, pull) never
  get the second volume.
- **Resume.** `resume` asks RunPod's pod record (`GET /v2/pods/{id}`) which network volumes the pod has; when the
  configuration (the pod's own, else the Default's) names a models volume and the pod has the working volume but
  not the models one (a pod made before the setting), it `PATCH`es the models volume on before starting. Best
  effort: a refusal never holds the resume; the answer and the History say "NOT mounted". A pod that already has
  both, none, or an unreadable record is left alone. **Recreate** goes through creation, so it mounts both from the
  pod's configuration.
- **Which volume a pod is "on".** The app writes down, at creation, `pod id -> { working, models }`
  (`pod-models-volumes.json`, `podvolume.rememberPair`). Every guard and output path that means "the pod's volume"
  goes through `podvolume.workingOf`, so even if RunPod's own record names the models volume as `networkVolumeId`
  the app does not mistake it for the pod's volume (which the Models Only guard would then refuse for runs).
- **Image.** `apps/comfy-app/docker/models-volume.sh` (below). **The image has to be rebuilt and pushed for this
  to have any effect; this change did not build or push it.** A pod on an older image still mounts both volumes
  and ignores `MODELS_VOLUME_PATH`.
- **The checks that compare models.** `models_status`, `models_wanted`, `models_load_wanted`, `models_fetch`,
  `models_delete` and the Models window default to the Shared volume, else the configuration's models volume,
  else the Default Configuration's volume (`modelsmount.modelsTarget`). The pre-run "is this model on the pod's
  volume" check (`foreignpaths.missingOnVolume`) looks at the pod's models volume AND its working volume and reports
  a model missing only when it is on neither. `pod_models` lists what the running ComfyUI offers, which covers both
  volumes already. Not changed: `models_delete` still works on the volume it is given only and a Models Only volume
  still refuses it.
- **No-spend mode.** The same checks run against the simulated volumes; the simulated pod carries
  `models_volume_id`, `models_volume_path` and `simulated_request`, the exact v2 body that a real create would have
  sent. The pod card shows a Models Volume row.

### How ComfyUI finds the models (the exact mechanism)

`entrypoint.sh` calls `/opt/comfy-app/models-volume.sh` when `MODELS_VOLUME_PATH` is set. If
`$MODELS_VOLUME_PATH/comfy-shared/models` is a directory, the script writes `/tmp/extra_model_paths.models-volume.yaml`:
a copy of `extra_model_paths.yaml` with the section renamed `models_volume` and `base_path` set to that folder, and the
entrypoint passes it **before** the working volume's file: `--extra-model-paths-config <models-volume yaml>
/opt/comfy-app/extra_model_paths.yaml` (ComfyUI accepts several files, `nargs='+'`, and registers each file's paths in
the order given; a name is looked up in that order, so the models volume wins and the working volume's
`comfy-shared/models` is the fallback). Verified in the ComfyUI source at the Mac's pin (`comfy/cli_args.py`,
`utils/extra_config.py`, `folder_paths.add_model_folder_path`). No `is_default`, so ComfyUI never chooses the models
volume to save into. If the mount or the folder is missing the script says why on stderr and the pod starts on the
working volume alone. The models are expected on the models volume under `comfy-shared/models/<folder>/`, the same
layout the Models window loads onto a Shared volume. A symlink was rejected: it would need write access to make
the links and a link per file or folder.

### Not tested against real RunPod (the owner's first steps)

See the report that went with this change and `CHANGELOG.md` (v1.11.15): create one pod, check `df`, `ls
/models-volume/comfy-shared/models`, the ComfyUI log's "Adding extra search path" lines, a loader's file list; stop,
resume, recreate; delete; and the `networkVolumeId` RunPod reports for that pod.
