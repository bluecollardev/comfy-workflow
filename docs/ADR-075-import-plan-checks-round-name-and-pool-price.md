# ADR-075: The import plan checks the round name and prices the Auto pool card

**Date:** 2026-12-03
**Status:** Accepted, **amended the same day (v1.9.3)**; built in `libs/core/src/queue.ts` and `pods.ts` (`roundNameProblem`), tests in `libs/core/tests/queue.test.ts`.
**Related:** ADR-038 (the import queue), ADR-044 (a round run in place on a volume), ADR-039 (a pod's round).

## Context

Two gaps, both found importing a round for CANALV2 (Lucas, 2026-12-03):

1. **"A round name is at most 120 characters and has no slash"** came out of the queue, not the import form. The plan (`planImport`, `planVolumeImport`) never checked the round name; the first check was in `pods.create`, when the queue made the first pod for the run tasks. A round given as a path (`rounds/<round>`) planned fine, queued, pulled, and only then failed.
2. **"The pool card has no price: choose a card for the shots"** blocked the plan of a volume round. The pool card is the Default Configuration's card. When it is `auto` (the default), the card menu has no price for it, so the estimate was always null and the import could not be queued without choosing a card for every shot. The message also did not say which card or why (not in stock at the volume's datacenter, or RunPod not reachable).

## Decision

- One rule for a round name, `pods.roundNameProblem`, now used by the plan: both `planImport` (the Panama and volume paths) and `planVolumeImport` refuse a name over 120 characters or with a slash, with the name shown and "give the round's own folder name, not a path", before anything is listed, queued or spent. The pod forms keep their own check (same text).
- `cardPrice('auto')` is the price of the cheapest card in stock among the cards Auto may pick, the card Auto chooses at creation, so a pool on `auto` is priced and the cap applies as for any card.
- When the pool card still has no price (not in stock at the volume's datacenter, RunPod unreachable) the message names the card and both causes, and says what to do: a card per shot, or another default card.

## Amendment 2026-12-03 (v1.9.3): a volume round's id has a folder, and the rule must allow it

v1.9.2 made the rule "no slash" at the plan, and it refused the app's own round ids. A round on a volume is listed as `<folder>/<round>` when an adapter holds it in a folder (ADR-073, `volumeround.roundId`: `canalv2/nf-4k-v18_pod_2026-12-03_v001`), so the import dialog offered a name the plan, and before it the pod, then rejected ("A round name is at most 120 characters and has no slash"). Two rules for one thing: the storage adapter's id (`roundId`: up to three folder names) and the pod's round (no slash at all).

**Decision:** one rule, `pods.roundNameProblem`, shaped like `roundId`: at most 120 characters, up to three folder names split by `/`, no backslash, no empty part, no `.` or `..`. The pod create form, a pod's round (`setRound`), and the import plan all call it, so a name the round list shows is a name a pod accepts. The slash is kept, not swapped for another character: the id is also the path under `workflows/` and `rounds/` on the volume and the key that groups pods by round, so a swapped character would stop matching the folder. A Panama (BH bucket) round is still one folder name (`podpull.ts` `ROUND`); that source has no folders. Shot names keep the no-slash rule.

**Rule for next time:** a name the app lists must pass every check the app applies to it. A new place that validates a round name calls `pods.roundNameProblem`; it does not write its own pattern. Tests: `queue.test.ts` (a volume id with its folder passes the name rule; backslash, `..`, empty parts, four folders and 121 characters are refused) and `podrounds.test.ts`.

## Consequences

- A bad round name fails at the plan, with nothing queued and nothing spent.
- An `auto` pool no longer blocks a volume import. The estimate assumes the cheapest in-stock card; if that card is gone when a pod is made, the pod may get a dearer one and the cap (checked as pods start) still holds.
- Not done: the same check for a shot name at the plan (`pods.ts` checks it at set time).
