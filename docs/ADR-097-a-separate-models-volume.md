# ADR-097: A separate volume for models

Status: decided, a RunPod volume in the pods' datacenter (see the end); volume created 2026-12-09, fetching not built. Date: 2026-12-08.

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
