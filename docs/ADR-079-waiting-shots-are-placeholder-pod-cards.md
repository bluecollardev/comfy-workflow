# ADR-079: A shot waiting for a free card is a placeholder pod card

**Date:** 2026-12-04
**Status:** Accepted; built: `src/stores/queuewait.js`, `src/components/PodWaitCard.vue`, `Dashboard.vue` (the sections), `libs/core/src/queue.ts` (`MAX_CARD_WAITS`, the price guess). Tests: `e2e/dashboard.spec.js`, `libs/core/tests/volumeround.test.ts`, `e2e/import-round.spec.js`.
**Related:** ADR-038 (Import Round queue), ADR-042 section 19 (Retry Later), ADR-044 (volume rounds), ADR-063 (ranked default cards).

## Context

Lucas (2026-12-04): importing a round failed because the cards were out of stock, and the wizard did not open with the default cards: "why can't we just have an auto waiter", "placeholder pods", "like our recreate". Three things were wrong:

1. A card with none in stock has no price; the volume plan needed a price for the estimate and cap, and refused the import ("the pool card has no price") before the queue's waiter could run.
2. The waiter (one try a minute when RunPod answers "no card available") gave up after 30 tries.
3. The wait was visible only in the Queue window, not where the pod will appear.

## Decision

- **A missing price does not refuse the import.** The volume plan prices the pool card at the dearest card that has a price (`cardPrice('dearest')`) and says so in the assumption line; the cap check therefore never undercounts. With no price anywhere (RunPod unreachable) the plan still says the cost cannot be estimated.
- **The waiter waits 12 hours** (`MAX_CARD_WAITS` 720 at one try a minute), the same give-up as Retry Later.
- **Each shot that is trying for a card is a placeholder pod card** in its round: a run task in state `waiting`, with no pod and a `retry_at` (set after the first "no card free"). The card shows what a waiting Recreate shows (a spinner, "Waiting for a free <card> · trying every 1 min · next try hh:mm · tried n×") and a Cancel that cancels that task. When a card frees, the queue makes the pod and the real card replaces the placeholder. A shot waiting for its pull or for a pod slot under the pod limit shows no card: it is not waiting on RunPod.
- **Step 3 of Import Round(s) opens with the Default Configuration's cards chosen** (the ranked list, else the one default card) at the volume's datacenter.

## Consequences

- The queue file is read every 6 s by the Dashboard (no RunPod request). A round whose pods are not made yet gets a section so its placeholders show.
- The estimate for an out-of-stock card is high on purpose: the real price is known only when a pod is made, and the spend cap still applies.
- Not done: the placeholders are cards of the queue, not of the Retry Later watches, so the Waiting list at the top (`PodWatchList`) does not include them.
