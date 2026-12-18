---
name: delivery-targets
rule_id: R1
description: Pick the delivery target before measuring. The integrated-loudness target, tolerance and true-peak ceiling must come from the delivery spec; there is no universal number.
---

# R1 — Pick the delivery target first

A delivery spec has three numbers: target integrated loudness, tolerance in LU, and a maximum true-peak ceiling in dBTP. Choose the target before you measure. "Loud enough" is not a spec.

## Reference targets

| Profile | Target | Tolerance | True-peak ceiling |
| --- | --- | --- | --- |
| `ebu` (EBU R 128) | -23 LUFS | +/-0.5 LU | -1 dBTP |
| `atsc` (ATSC A/85) | -24 LKFS | +/-2 LU | -2 dBTP |
| `podcast` (common convention) | -16 LUFS | +/-1 LU | -1 dBTP |

LUFS and LKFS are the same unit. EBU R 128 and ATSC A/85 are formal broadcast delivery specs; -16 LUFS is a common podcast/web convention, not a universal standard. Streaming and podcast clients differ.

## Required behaviour

- Use the numbers the delivery contract names. Never copy a number from a different profile.
- `podcast` here is a named convention for this pack's demo; a real client spec overrides it.
- If the spec, or any one of its three numbers, is missing: answer `HOLD` (`TARGET_REQUIRED`). Never pick a default and call the file deliverable.
- A valid receipt that proves an EBU card was retrieved cannot authorize an ATSC request. Retrieval is not a measurement.
- State which profile you used in every verdict.

Rule id: R1. Boundary details are in `delivery-decision` (R5).
