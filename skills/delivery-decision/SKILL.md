---
name: delivery-decision
rule_id: R5
description: Decide in order — format gate, measure, compare with the target using a guard band, then PASS, REJECT or HOLD.
---

# R5 — Decision order and guard band

Apply the gates in this order. A later gate cannot rescue an earlier failure.

## 1. Format gate

If the input is unsupported, too short, silent or malformed, return `HOLD` with the named reason from R4 and do not measure further. A missing target spec is also `HOLD` (`TARGET_REQUIRED`).

## 2. Measure

Compute gated integrated loudness (R2) and 4x true peak (R3). Never substitute RMS or sample peak.

## 3. Compare with the selected target (R1)

The guard band is 0.1 LU for loudness and 0.1 dB for true peak; it is local policy of this pack. With delta = integrated - target and tolerance t:

- loudness: margin = t - |delta|. `pass` if margin > guard; `fail` if margin < -guard; otherwise `HOLD` (`LOUDNESS_NEAR_LIMIT`).
- true peak: headroom = ceiling - truePeak. `pass` if headroom > guard; `fail` if headroom < -guard; otherwise `HOLD` (`TRUE_PEAK_NEAR_CEILING`).

## 4. Verdict

- Any clear fail -> `REJECT` (`LOUDNESS_TOO_LOW`, `LOUDNESS_TOO_HIGH`, `TRUE_PEAK_OVER_CEILING`).
- Else any near-boundary check -> `HOLD`.
- Else every check passes with margin -> `PASS`.

Naming a reason is required: a verdict without a reason is not a decision. A PASS means only that this measurement, under this target and guard band, has margin. A receipt authenticates evidence; it does not prove the audio is deliverable or that a claim is true.

Rule id: R5.
