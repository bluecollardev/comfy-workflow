# ADR-078: How images are named

**Date:** 2026-12-04
**Status:** Accepted; built in `.github/workflows/comfy-image.yml` (the build-tag step) and `libs/core/src/imagelatest.ts` (`isMainTag`). The images before this date keep their `<set>-<short sha>` build tags.
**Related:** ADR-020 (images on Actions), ADR-030 (`-cu13`), ADR-077 (Latest).

## Context

Images were named for the node-pack set they carry (`contract-v27`, `nf-v019`), each with a twin `<set>-<short sha>`. Lucas (2026-12-04): "pick a standard and stick to it". The twin had no date, so a list of tags could not be read by when, and nothing said which tag moves and which does not.

## Decision

One repository, `ghcr.io/bluecollardev/comfy-app`. Two kinds of tag, always:

| Tag | Form | Moves? | For |
|---|---|---|---|
| Channel | `<set>`, and `<set>-cu13` for the CUDA 13 (Blackwell) image | yes, on every build of that set | what Default Configuration's **Latest** follows; a pod you want on "the current X" |
| Build | `<set>-<YYYYMMDD>-<short sha>`, and `<set>-cu13-<YYYYMMDD>-<short sha>` | never | an exact build: pin it, or put it in a report |

- `<set>` is a name in `shared/nodes/sets.json` (`contract-v27`, `nf-v019`) or an explicit list of versions. A new set is a new name; a name is never reused for a different set.
- The date is UTC, the day the build ran; the short sha is this repo's commit (it fixes the `shared/nodes` pin and the app files).
- The digest (`sha256:...`) is the one thing that cannot change under a reference, and the build's summary prints it. The image labels carry the pack commit (`dev.bluecollar.comfy-node-packs`), the set (`dev.bluecollar.shotpipe`) and the CUDA (`dev.bluecollar.cuda`).
- **Latest** takes the most recently pushed **channel** tag (not a build tag, not `-cu13`); `isMainTag` tells them apart by the trailing `-<hex sha>` and the `-cu13` suffix.

## Consequences

- Both kinds are pushed by the same step, so there is no build without a build tag.
- Old `<set>-<short sha>` tags stay and are still recognised as build tags.
- Not done: removing old tags. Nothing is deleted from the registry.

## Amendment 2026-12-04: the channel tag can be a release version

Lucas: bind the image to the release version rather than reuse `contract-v27`. `contract-vNN` is the interface version (an app and an image that work together) and a pack change does not alter it, so a build can now be named by `--name <tag>`: `./start.sh comfy-image --remote --wait --name 1.9.11` pushes the branch `image/<set>__<name>-<time>`; the workflow takes the packs from `<set>` (the `--shotpipe` default, `contract-v27`), the channel tag from `<name>`, and the build tag is still `<name>-<YYYYMMDD>-<sha>` (never moves). Without `--name` nothing changes: the tag is the set name. "Latest" follows the newest push of any channel tag, so a version-named image is picked up the same way.
