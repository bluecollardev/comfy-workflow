# RunPod GPU availability, all datacenters (2026-12-07 16:08 UTC)

A snapshot, not a reference: stock changes by the minute. Secure cloud only.

A fresh one, with every card as a row, available or not, is `./start.sh availability` ([`AVAILABILITY-REPORT.md`](./AVAILABILITY-REPORT.md)). This page is kept as the record of 2026-12-07.

Read over a few minutes, so a card can move between lists.

## How to read it

- `Low`, `Medium`, `High` are RunPod's own stock levels for a pod of that many GPUs; `-` means none can be placed.
- **RunPod gives no GPU counts**: `maxUnreservedGpuCount` and `availableGpuCounts` came back empty. The 1x / 2x / 4x columns are the nearest thing.
- `$/h per GPU` is the card's list price, not a datacenter's.
- A network volume works only in its own datacenter. Ours (`brynley-rounds-eu-ro-1`) is in EU-RO-1: using another means a second volume with models and plates copied over.
- "S3" marks the datacenters whose volumes the app can reach without a pod.
- Source: RunPod GraphQL, `gpuTypes { lowestPrice(input: { gpuCount, dataCenterId, secureCloud: true }) { stockStatus } }`, one query per datacenter.

## What it means for the nf-v030 queue

Its 49 runs asked for 2 GPUs of B200, RTX PRO 6000 (server or workstation), A100 (PCIe or SXM) or RTX A6000. Where EU-RO-1 has one of those at 1x but not 2x, switching with **Use 1x For All Waiting** (v1.11.7) lets runs start.

## Totals

Card TYPES per datacenter, not physical GPUs (RunPod does not report those). `*` below marks a card the app's image cannot run. Datacenters offering nothing are not listed.

| Datacenter | S3 | Card types | In stock | Out of stock |
|---|---|---|---|---|
| EU-RO-1 | yes | 15 | 3 | 12 |
| AP-IN-1 | no | 1 | 1 | 0 |
| AP-IN-2 | no | 1 | 0 | 1 |
| AP-JP-1 | no | 2 | 2 | 0 |
| CA-MTL-1 | no | 3 | 2 | 1 |
| CA-MTL-3 | no | 5 | 3 | 2 |
| CA-MTL-4 | no | 1 | 0 | 1 |
| EU-CZ-1 | yes | 6 | 2 | 4 |
| EU-FR-1 | no | 2 | 1 | 1 |
| EU-NL-1 | no | 3 | 1 | 2 |
| EU-SE-1 | no | 3 | 1 | 2 |
| EUR-IS-1 | yes | 13 | 5 | 8 |
| EUR-IS-2 | no | 11 | 2 | 9 |
| EUR-IS-3 | no | 1 | 1 | 0 |
| EUR-IS-4 | no | 1 | 1 | 0 |
| EUR-IS-5 | no | 1 | 1 | 0 |
| EUR-NO-1 | yes | 2 | 0 | 2 |
| EUR-NO-2 | no | 1 | 1 | 0 |
| OC-AU-1 | no | 1 | 0 | 1 |
| US-CA-2 | yes | 9 | 4 | 5 |
| US-CO-1 | no | 2 | 1 | 1 |
| US-GA-2 | yes | 4 | 2 | 2 |
| US-IL-1 | yes | 4 | 0 | 4 |
| US-KS-2 | yes | 10 | 4 | 6 |
| US-MD-1 | yes | 2 | 1 | 1 |
| US-MO-1 | yes | 4 | 2 | 2 |
| US-MO-2 | yes | 2 | 1 | 1 |
| US-NC-1 | yes | 4 | 1 | 3 |
| US-NC-2 | yes | 2 | 2 | 0 |
| US-NC-3 | no | 3 | 1 | 2 |
| US-NE-1 | yes | 5 | 1 | 4 |
| US-PA-1 | no | 3 | 2 | 1 |
| US-TX-1 | no | 1 | 1 | 0 |
| US-TX-3 | no | 2 | 0 | 2 |
| US-TX-4 | no | 2 | 1 | 1 |
| US-WA-1 | yes | 4 | 1 | 3 |
| US-WA-2 | no | 1 | 1 | 0 |
| **All 37** | | **137** | **53** | **84** |

## By card (in stock)

Split by whether the datacenter's network volumes support S3 (the app can then list, upload and download without a pod).

### With S3 volumes

| Card | 1x | 2x | 4x |
|---|---|---|---|
| B300 (288 GB) | EUR-IS-1 | EUR-IS-1 | EUR-IS-1 |
| B200 (180 GB) | US-CA-2, US-NC-2 | US-CA-2 | - |
| H200 SXM (141 GB) | US-CA-2, US-GA-2, US-NC-1 | US-CA-2, US-GA-2 | US-CA-2, US-GA-2 |
| RTX PRO 6000 (96 GB) | EU-RO-1, EU-CZ-1, EUR-IS-1, US-NC-2 | EUR-IS-1, US-NC-2 | US-NC-2 |
| RTX PRO 6000 WK (96 GB) | EU-CZ-1 | - | - |
| H100 NVL (94 GB) | US-CA-2, US-KS-2 | US-KS-2 | US-KS-2 |
| H100 SXM (80 GB) | EUR-IS-1, US-CA-2, US-GA-2, US-MO-1, US-NE-1 | EUR-IS-1, US-CA-2, US-GA-2, US-MO-1, US-NE-1 | US-GA-2, US-MO-1, US-NE-1 |
| A100 PCIe (80 GB) | US-KS-2 | - | - |
| A100 SXM (80 GB) | EUR-IS-1, US-KS-2, US-MD-1, US-MO-1, US-WA-1 | US-KS-2, US-MD-1, US-WA-1 | US-KS-2, US-MD-1 |
| L40S (48 GB) | EUR-IS-1 | - | - |
| RTX PRO 4500 (32 GB) | EU-RO-1 | EU-RO-1 | EU-RO-1 |
| RTX PRO 4500 SE (32 GB) | US-KS-2 | US-KS-2 | - |
| RTX PRO 4000 (24 GB) | EU-RO-1 | - | - |
| L4 (24 GB) | US-MO-2 | - | - |

### Without S3 volumes

| Card | 1x | 2x | 4x |
|---|---|---|---|
| B300 (288 GB) | EU-NL-1, US-WA-2 | EU-NL-1, US-WA-2 | EU-NL-1 |
| H200 SXM (141 GB) | AP-JP-1, CA-MTL-3, EUR-IS-4, EUR-IS-5, US-CO-1, US-PA-1, US-TX-4 | AP-JP-1, CA-MTL-3, EUR-IS-4, EUR-IS-5 | CA-MTL-3, EUR-IS-4 |
| RTX PRO 6000 (96 GB) | EUR-IS-2, US-NC-3, US-PA-1 | EUR-IS-2, US-PA-1 | - |
| H100 SXM (80 GB) | AP-IN-1, AP-JP-1, CA-MTL-1, EU-FR-1, EUR-IS-3, EUR-NO-2 | AP-IN-1, AP-JP-1, CA-MTL-1, EU-FR-1, EUR-IS-3, EUR-NO-2 | AP-IN-1, AP-JP-1, CA-MTL-1, EUR-NO-2 |
| A100 PCIe (80 GB) | CA-MTL-3 | - | - |
| A40 (48 GB) | CA-MTL-1, EU-SE-1 | - | - |
| RTX A6000 (48 GB) | CA-MTL-3, US-TX-1 | - | - |
| PRO 6000 MIG 24GB (24 GB) | EUR-IS-2 | EUR-IS-2 | EUR-IS-2 |

## By datacenter

### EU-RO-1 (our volume) · S3

**Total: 15 card types** · 3 in stock · 12 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| RTX PRO 6000 (96 GB) | 2.69 | Low | - | - |
| RTX PRO 4500 (32 GB) | 0.72 | Low | Low | Low |
| RTX PRO 4000 (24 GB) | 0.57 | Low | - | - |

**Out of stock:** B200 (180 GB), RTX PRO 6000 WK (96 GB), A100 PCIe (80 GB), A100 SXM (80 GB), RTX A6000 (48 GB), RTX 5090 (32 GB), L4 (24 GB), RTX 4000 Ada (20 GB), RTX 2000 Ada (16 GB), RTX A4000 (16 GB), RTX A4500 *, MI300X *

### AP-IN-1 · no S3

**Total: 1 card type** · 1 in stock · 0 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H100 SXM (80 GB) | 4.39 | Low | Low | Low |

### AP-IN-2 · no S3

**Total: 1 card type** · 0 in stock · 1 out of stock

**Out of stock:** H100 SXM (80 GB)

### AP-IN-3 · no S3

No cards offered.

### AP-JP-1 · no S3

**Total: 2 card types** · 2 in stock · 0 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H200 SXM (141 GB) | 5.29 | Low | Low | - |
| H100 SXM (80 GB) | 4.39 | Low | Low | Low |

### CA-MTL-1 · no S3

**Total: 3 card types** · 2 in stock · 1 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H100 SXM (80 GB) | 4.39 | Low | Low | Low |
| A40 (48 GB) | 0.59 | Low | - | - |

**Out of stock:** RTX A5000 (24 GB)

### CA-MTL-2 · no S3

No cards offered.

### CA-MTL-3 · no S3

**Total: 5 card types** · 3 in stock · 2 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H200 SXM (141 GB) | 5.29 | Low | Low | Low |
| A100 PCIe (80 GB) | 2.09 | Low | - | - |
| RTX A6000 (48 GB) | 0.69 | Low | - | - |

**Out of stock:** RTX PRO 6000 (96 GB), RTX 4090 (24 GB)

### CA-MTL-4 · no S3

**Total: 1 card type** · 0 in stock · 1 out of stock

**Out of stock:** H200 SXM (141 GB)

### EU-CZ-1 · S3

**Total: 6 card types** · 2 in stock · 4 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| RTX PRO 6000 (96 GB) | 2.69 | Low | - | - |
| RTX PRO 6000 WK (96 GB) | 2.79 | Low | - | - |

**Out of stock:** RTX 5090 (32 GB), RTX PRO 4500 (32 GB), RTX 3090 (24 GB), RTX 4090 (24 GB)

### EU-DK-1 · no S3

No cards offered.

### EU-FR-1 · no S3

**Total: 2 card types** · 1 in stock · 1 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H100 SXM (80 GB) | 4.39 | Low | Low | - |

**Out of stock:** H200 SXM (141 GB)

### EU-NL-1 · no S3

**Total: 3 card types** · 1 in stock · 2 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| B300 (288 GB) | 9.29 | Low | Low | Low |

**Out of stock:** RTX PRO 6000 (96 GB), L40S (48 GB)

### EU-SE-1 · no S3

**Total: 3 card types** · 1 in stock · 2 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| A40 (48 GB) | 0.59 | Low | - | - |

**Out of stock:** RTX A6000 (48 GB), RTX A5000 (24 GB)

### EU-SE-2 · no S3

No cards offered.

### EUR-IS-1 · S3

**Total: 13 card types** · 5 in stock · 8 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| B300 (288 GB) | 9.29 | Low | Low | Low |
| RTX PRO 6000 (96 GB) | 2.69 | Low | Low | - |
| A100 SXM (80 GB) | 2.19 | Low | - | - |
| H100 SXM (80 GB) | 4.39 | Low | Low | - |
| L40S (48 GB) | 1.09 | Low | - | - |

**Out of stock:** RTX PRO 6000 WK (96 GB), RTX 5090 (32 GB), RTX PRO 4500 (32 GB), RTX 4090 (24 GB), L4 (24 GB), RTX 4000 Ada (20 GB), RTX A4000 (16 GB), RTX 2000 Ada (16 GB)

### EUR-IS-2 · no S3

**Total: 11 card types** · 2 in stock · 9 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| RTX PRO 6000 (96 GB) | 2.69 | Low | Low | - |
| PRO 6000 MIG 24GB (24 GB) | 0.69 | Low | Low | Low |

**Out of stock:** H200 SXM (141 GB), L40S (48 GB), L40 (48 GB), PRO 6000 MIG 48GB (48 GB) *, RTX 5090 (32 GB), RTX 4090 (24 GB), RTX 3090 (24 GB), L4 (24 GB), RTX 4000 Ada (20 GB)

### EUR-IS-3 · no S3

**Total: 1 card type** · 1 in stock · 0 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H100 SXM (80 GB) | 4.39 | Low | Low | - |

### EUR-IS-4 · no S3

**Total: 1 card type** · 1 in stock · 0 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H200 SXM (141 GB) | 5.29 | Low | Low | Low |

### EUR-IS-5 · no S3

**Total: 1 card type** · 1 in stock · 0 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H200 SXM (141 GB) | 5.29 | Low | Low | - |

### EUR-NO-1 · S3

**Total: 2 card types** · 0 in stock · 2 out of stock

**Out of stock:** RTX 5090 (32 GB), RTX 4090 (24 GB)

### EUR-NO-2 · no S3

**Total: 1 card type** · 1 in stock · 0 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H100 SXM (80 GB) | 4.39 | Low | Low | Low |

### OC-AU-1 · no S3

**Total: 1 card type** · 0 in stock · 1 out of stock

**Out of stock:** L40S (48 GB)

### SEA-SG-1 · no S3

No cards offered.

### US-CA-1 · no S3

No cards offered.

### US-CA-2 · S3

**Total: 9 card types** · 4 in stock · 5 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| B200 (180 GB) | 8.99 | Low | Low | - |
| H200 SXM (141 GB) | 5.29 | Low | Low | Low |
| H100 NVL (94 GB) | 3.19 | Low | - | - |
| H100 SXM (80 GB) | 4.39 | Low | Low | - |

**Out of stock:** RTX PRO 6000 (96 GB), A100 SXM (80 GB), RTX 4090 (24 GB), RTX A5000 (24 GB), RTX 4000 Ada (20 GB)

### US-CO-1 · no S3

**Total: 2 card types** · 1 in stock · 1 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H200 SXM (141 GB) | 5.29 | Low | - | - |

**Out of stock:** RTX PRO 6000 (96 GB)

### US-DE-1 · no S3

No cards offered.

### US-GA-1 · no S3

No cards offered.

### US-GA-2 · S3

**Total: 4 card types** · 2 in stock · 2 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H200 SXM (141 GB) | 5.29 | Low | Low | Low |
| H100 SXM (80 GB) | 4.39 | Low | Low | Low |

**Out of stock:** H100 NVL (94 GB), L4 (24 GB)

### US-IL-1 · S3

**Total: 4 card types** · 0 in stock · 4 out of stock

**Out of stock:** RTX 6000 Ada (48 GB), L40S (48 GB), RTX 4090 (24 GB), RTX A5000 (24 GB)

### US-KS-1 · no S3

No cards offered.

### US-KS-2 · S3

**Total: 10 card types** · 4 in stock · 6 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H100 NVL (94 GB) | 3.19 | Low | Low | Low |
| A100 PCIe (80 GB) | 2.09 | Low | - | - |
| A100 SXM (80 GB) | 2.19 | Low | Low | Low |
| RTX PRO 4500 SE (32 GB) | 0.72 | Low | Low | - |

**Out of stock:** RTX PRO 6000 (96 GB), H100 SXM (80 GB), H100 PCIe (80 GB), L40 (48 GB), RTX 6000 Ada (48 GB), RTX A6000 (48 GB)

### US-KS-3 · no S3

No cards offered.

### US-MD-1 · S3

**Total: 2 card types** · 1 in stock · 1 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| A100 SXM (80 GB) | 2.19 | Low | Low | Low |

**Out of stock:** H200 NVL (143 GB)

### US-MO-1 · S3

**Total: 4 card types** · 2 in stock · 2 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| A100 SXM (80 GB) | 2.19 | Low | - | - |
| H100 SXM (80 GB) | 4.39 | Low | Low | Low |

**Out of stock:** A100 PCIe (80 GB), A40 (48 GB)

### US-MO-2 · S3

**Total: 2 card types** · 1 in stock · 1 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| L4 (24 GB) | 0.69 | Low | - | - |

**Out of stock:** RTX PRO 6000 (96 GB)

### US-NC-1 · S3

**Total: 4 card types** · 1 in stock · 3 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H200 SXM (141 GB) | 5.29 | Low | - | - |

**Out of stock:** RTX PRO 6000 (96 GB), L40S (48 GB), RTX 4090 (24 GB)

### US-NC-2 · S3

**Total: 2 card types** · 2 in stock · 0 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| B200 (180 GB) | 8.99 | Low | - | - |
| RTX PRO 6000 (96 GB) | 2.69 | Low | Low | Low |

### US-NC-3 · no S3

**Total: 3 card types** · 1 in stock · 2 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| RTX PRO 6000 (96 GB) | 2.69 | Low | - | - |

**Out of stock:** B300 (288 GB), PRO 6000 MIG 48GB (48 GB) *

### US-NE-1 · S3

**Total: 5 card types** · 1 in stock · 4 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H100 SXM (80 GB) | 4.39 | Low | Low | Low |

**Out of stock:** B200 (180 GB), RTX PRO 6000 (96 GB), PRO 6000 MIG 48GB (48 GB) *, PRO 6000 MIG 24GB (24 GB) *

### US-OR-1 · no S3

No cards offered.

### US-OR-2 · no S3

No cards offered.

### US-PA-1 · no S3

**Total: 3 card types** · 2 in stock · 1 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H200 SXM (141 GB) | 5.29 | Low | - | - |
| RTX PRO 6000 (96 GB) | 2.69 | Low | Low | - |

**Out of stock:** PRO 6000 MIG 48GB (48 GB) *

### US-TX-1 · no S3

**Total: 1 card type** · 1 in stock · 0 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| RTX A6000 (48 GB) | 0.69 | Low | - | - |

### US-TX-2 · no S3

No cards offered.

### US-TX-3 · no S3

**Total: 2 card types** · 0 in stock · 2 out of stock

**Out of stock:** L40S (48 GB), RTX 4090 (24 GB)

### US-TX-4 · no S3

**Total: 2 card types** · 1 in stock · 1 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| H200 SXM (141 GB) | 5.29 | Low | - | - |

**Out of stock:** L40S (48 GB)

### US-TX-5 · no S3

No cards offered.

### US-TX-6 · no S3

No cards offered.

### US-TX-7 · no S3

No cards offered.

### US-WA-1 · S3

**Total: 4 card types** · 1 in stock · 3 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| A100 SXM (80 GB) | 2.19 | Low | Low | - |

**Out of stock:** PRO 6000 MIG 48GB (48 GB) *, RTX 6000 Ada (48 GB), PRO 6000 MIG 24GB (24 GB) *

### US-WA-2 · no S3

**Total: 1 card type** · 1 in stock · 0 out of stock

| Card | $/h per GPU | 1x | 2x | 4x |
|---|---|---|---|---|
| B300 (288 GB) | 9.29 | Low | Low | - |
