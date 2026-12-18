---
name: delivery-decision
rule_id: R5
description: Decide in order — format gate, measure, compare with the target using the true-peak uncertainty allowance and guard band, then PASS, REJECT or HOLD.
---

# R5 — Decision order and guard band

Apply the gates in this order. A later gate cannot rescue an earlier failure.

## 1. Format gate

If the input is unsupported, too short, silent or malformed, return `HOLD` with the named reason from R4 and do not measure further. A missing target spec is also `HOLD` (`TARGET_REQUIRED`). Unknown target ids are `HOLD` (`UNKNOWN_TARGET`); only own target keys count.

## 2. Measure

Compute gated integrated loudness (R2) and exact zero-extended 8x true peak (R3). Never substitute RMS or sample peak. If a measurement is not finite, return `HOLD` (`MEASUREMENT_INVALID`) instead of doing arithmetic on it.

## 3. Compare with the selected target (R1)

The guard band is 0.1 LU for loudness and 0.1 dB for true peak. The guard is local policy of this pack, not BS.1770 or EBU R 128. With delta = integrated - target and tolerance t:

- loudness: margin = t - |delta|. `pass` if margin > guard; `fail` if margin < -guard; otherwise `HOLD` (`LOUDNESS_NEAR_LIMIT`).
- true peak: upper bound = truePeakDbtp + 0.2 dB uncertainty allowance (8x grid can miss a continuous peak by up to about 0.17 dB). headroom = ceiling - upperBound. `pass` if headroom > guard; `fail` if headroom < -guard; otherwise `HOLD` (`TRUE_PEAK_NEAR_CEILING`).

So a true-peak reading needs 0.3 dB of margin under the ceiling to PASS; a reading more than 0.1 dB over is a clear REJECT. The allowance makes a false PASS from 8x-grid under-read impossible for supported PCM.

## 4. Verdict

- Any clear fail -> `REJECT` (`LOUDNESS_TOO_LOW`, `LOUDNESS_TOO_HIGH`, `TRUE_PEAK_OVER_CEILING`).
- Else any near-boundary check -> `HOLD`.
- Else every check passes with margin -> `PASS`.

Naming a reason is required: a verdict without a reason is not a decision. A PASS means only that this measurement, under this target, boundary convention and guard, has margin. A receipt authenticates evidence; it does not prove the audio is deliverable or that a claim is true.

Rule id: R5.
