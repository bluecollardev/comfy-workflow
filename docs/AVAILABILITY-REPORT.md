# The RunPod availability report

One command writes a PDF of every card type in every RunPod datacenter, in stock or not, with the pod sizes (1, 2, 4, 8 GPUs) RunPod will place now.
It reads RunPod and changes nothing there: it starts, stops and creates nothing, and spends nothing.

```bash
./start.sh availability                     # reads RunPod (about 45 seconds), writes the PDF, HTML and JSON
./start.sh availability --open              # and opens the PDF (macOS)
./start.sh availability --out ~/Desktop     # into a folder of your choice
./start.sh availability --no-pdf            # the HTML and JSON only (no browser needed)
./start.sh availability --from FILE.json    # build it again from a saved read: no RunPod calls, no key
```

Also an IntelliJ run configuration, **availability report (pdf)** (`.run/`), and a VS Code task, **availability: report (PDF)** (Terminal > Run Task). The script is
`apps/runpod-dashboard/scripts/availability-report.mjs`, a thin reader over the core (`libs/core/dist`, built by `start.sh` when stale).

## What it writes

In `--out` (default `~/.config/runpod-pod-manager/availability-reports/<time>/`):

| File | What |
|---|---|
| `runpod-availability-all-datacenters-<date>.pdf` | the report, 12 pages at the time of writing, a bookmark per section and datacenter |
| `runpod-availability-all-datacenters-<date>.html` | the same as a page |
| `runpod-availability-all-datacenters-<date>.json` | what was read; `--from` renders it again |

The PDF is printed by headless Chrome, Chromium or Edge: found in the usual Mac places, then on `PATH` (`google-chrome`, `chromium`), or set `CHROME_PATH`.
With none of them the HTML and JSON are still written, the script says where, and exits 1; print the HTML to PDF from any browser.
The RunPod key is `RUNPOD_API_KEY` from the environment, `.env` at the repo root, or the app's settings (Default Configuration).

## What is in the PDF

1. **How to read it.**
2. **Totals**: per datacenter *Region*, *Datacenter*, *Available*, *Unavailable*, *Total*, in two tables: the **S3-compatible datacenters** first, then the **datacenters without S3**. Each table is ordered by region (Europe, United States, Canada, Asia Pacific, Oceania), then by datacenter. A datacenter that offers no cards is named under its table.
3. **By datacenter**, one section for each group: a table per datacenter with **every** card type it offers as a row: card, GB, `$/GPU-h`, *Status* (Available or Unavailable), *Stock level* (Low, Medium, High, or Out of stock) and one column per pod size (1x, 2x, 4x, 8x). The heading of each says `N card types = A available + U unavailable`. Cards are ordered by memory, biggest first.
4. **By card, across datacenters**: for each card type, in each group, how many datacenters offer it (*Total*), in how many it is *Available* and *Unavailable*, and in which datacenters each pod size can be placed.

**Only S3-compatible datacenters are usable by us**, so everything about the datacenters without S3 (their totals, their sections, their by-card table) is greyed out, with a line saying why. Unavailable cards are *not* greyed: they are ordinary rows with Status "Unavailable".
Which datacenters have S3 is `S3_DATACENTERS` in `libs/core/src/pods.ts` (RunPod's S3 documentation, 2026-10-21); when RunPod adds one, change it there and the report follows.

## How to read the numbers

- **Total = available + unavailable**, per datacenter and per card within a group. It is a count of **card types**, not of physical GPUs, and the totals of two datacenters are not added together (the same card is in many).
- **RunPod does not say how many physical GPUs a datacenter has.** `totalCount`, `rentedCount`, `rentalPercentage`, `maxUnreservedGpuCount` and `availableGpuCounts` came back empty for every card in every datacenter, with and without a datacenter, secure or community cloud (checked 2026-12-11). What RunPod does answer is a **stock level for a pod of N GPUs** (`lowestPrice(input: { gpuCount: N, dataCenterId, secureCloud: true })`): that is what the size columns show. A level means a pod that size can be placed now at that level; `-` means it cannot. The app creates pods of 1, 2 or 4 ([ADR-087](./ADR-087-gpus-per-pod-and-retry-on-more-gpus.md)); 8x is shown because RunPod has it on some cards.
- **Available** is RunPod's own flag for the card in that datacenter (`dataCenters { gpuAvailability { available stockStatus } }`). A card can be Available with `-` in every size column: RunPod reports stock but no pod size could be priced at that moment. The PDF lists those at its end.
- **`$/GPU-h`** is the card's lowest hourly price per GPU, anywhere it is in stock now (a list price, not a datacenter's). A config costs the count times that. `-` is in stock nowhere.
- **`*`** after a card: it has no entry in the app's GPU table (`libs/core/src/gpus.ts`; AMD, or a card the app does not offer), so the app cannot make a pod with it.
- Secure cloud only: a network volume pins its pods to the datacenter and they pay the secure-cloud price.
- A network volume works only in its own datacenter. Ours (`brynley-rounds-eu-ro-1`) is in EU-RO-1; using another datacenter means a second volume with the models and plates copied over (`volume_clone`).

## Limits

- **A snapshot.** Stock moves within minutes; two runs ten minutes apart differ (2026-12-11: 39 then 43 cards available in the S3 datacenters between 10:22 and 10:31 UTC). The PDF carries its read time in the heading and every page footer.
- RunPod answers 500 now and then to the bigger queries. The pod sizes are read three datacenters at a time and each query is tried four times; one that still fails is skipped and the script prints `sizes for ... not read`. That datacenter's size columns then show `-`. Run it again, or look at the console, before trusting a row of dashes.
- The report lists RunPod's listed datacenters (`dataCenters { listed }`), 36 on 2026-12-11. A datacenter RunPod does not list is not in it.
- The older dated snapshot, [`RUNPOD-AVAILABILITY-2026-12-07.md`](./RUNPOD-AVAILABILITY-2026-12-07.md), is kept as a record. It named the cards that were out of stock in a line under each datacenter; this report makes each a row.

## Tests

`apps/runpod-dashboard/scripts/availability-report.test.mjs`, in `npm run dpx:test` and so in `./start.sh test`: the groups and the sums (US-CA-2 is 9 card types = 4 available + 5 unavailable), the region order, that every card is a row, that the non-S3 group is greyed and the S3 group never, the `*`, escaping, finding Chrome, and the reading itself against a fake core (queries only, no mutation). No RunPod calls.

**Live:** `./start.sh availability-live` (`scripts/availability-report.live.test.mjs`, `RUNPOD_LIVE=1`; not in the gate, it needs the network and a key). Read-only, spends nothing, a minute or two (it reads RunPod twice, about 45 seconds each: once for the data, once through the command itself). It asserts what must hold whatever the stock is, never a number of cards: only queries were sent; every datacenter's S3 flag is the core's `S3_DATACENTERS`; every available card has a stock level and every pod size is a level or nothing; available + unavailable = total per datacenter and per card; S3 and non-S3 datacenters never mix and every datacenter is in one group; the page has one status cell per card, plain tables for the S3 datacenters and greyed ones for the others; the command writes the JSON, the HTML and a real PDF, `--from` renders the same page again offline, and an unknown option exits 2. One test is a canary: it fails when RunPod starts reporting physical GPU counts, which is the day this report can show them.
