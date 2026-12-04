# ADR-077: The pod image can be "Latest": the newest build, found when a pod is created

**Date:** 2026-12-04
**Status:** Accepted; built: `libs/core/src/imagelatest.ts`, `pods.create` / `resolveImage`, `images.latest` (IPC, MCP `image_latest`), the Image field of Default Configuration. Tests: `libs/core/tests/imagelatest.test.ts`, `e2e/configuration.spec.js`.
**Related:** ADR-020 (images built on GitHub Actions), ADR-024 (the default image), ADR-030 (the `-cu13` image for Blackwell cards), ADR-076.

## Context

The Default Configuration's image was a pinned reference (`ghcr.io/bluecollardev/comfy-app@sha256:c0b6...`, the 2026-11-15 `contract-v27` build). Every rebuild (the `nf-v019` image of 2026-12-03, the next one for pack dependencies) meant finding the new reference and pasting it. Lucas (2026-12-04): "a selection in the default configuration ... a caret for the dropdown ... a clear x ... an option that finds and reads the latest image ... if latest is selected it will use the latest image build; default to this".

## Decision

1. **`latest` is a value of the image.** It is the default for a new configuration (`COMFY_IMAGE` still overrides it; a saved image wins over both, so an existing configuration keeps what it has until someone chooses Latest).
2. **Found when a pod is created.** `imagelatest.latest()` lists the versions of our package on GitHub's registry (`/users/<owner>/packages/container/<name>/versions`), keeps the builds' own tags (not the `<tag>-<short sha>` twin, not the Blackwell `-cu13` variant, which `gpus.imageFor` adds by card) and takes the most recently pushed. The pod boots that tag (`ghcr.io/bluecollardev/comfy-app:nf-v019`). The result is remembered for a minute.
3. **Never silently another image.** The lookup needs a GitHub token that can read packages (`GITHUB_TOKEN` / `GH_TOKEN`, else `gh auth token`, else the account connected in the app). Without one, with a token that cannot read packages, with no package or no tagged build, the create fails with that sentence and no pod is made. The pool never falls back to the stock image for `latest`.
4. **The window.** The Image field is an input with a caret dropdown (Latest, then the newest builds with their push time, then Refresh) and a clear x circle that empties it; with Latest chosen, a line says which build it is now. `image_latest` is the MCP tool (ADR-028).

## Consequences

- A rebuild is picked up by the next pod with nothing to paste. A pod already running keeps its image; Recreate takes the new one.
- "Latest" is the newest push of any main tag (`nf-v019` and `contract-v27` are both main tags): a build of another variant pushed last becomes latest. Pin a tag from the dropdown when that matters.
- A `-cu13` image is chosen by card from the tag Latest found; if that tag has no `-cu13` build, the Blackwell pod fails to pull it, as a pinned tag would.
- A machine with no GitHub token (Binc's) must type a reference, or run `gh auth login`.
