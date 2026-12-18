---
name: integrated-loudness
rule_id: R2
description: Measure integrated programme loudness as a gated mean per ITU-R BS.1770-4, never as RMS or an average of dB block values.
---

# R2 — Integrated loudness is gated, not RMS

Integrated programme loudness (`integratedLufs`) is the ITU-R BS.1770-4 gated mean, not a whole-file RMS.

## BS.1770-4 method used here

- K-weight every channel: the high-shelf pre-filter then the RLB high-pass. Coefficients are derived for the actual sample rate; 48 kHz reproduces the BS.1770-4 table.
- Channel weights: mono weight 1.0; stereo L/R weight 1.0 each. LFE is excluded (this pack accepts only mono/stereo).
- Cut 400 ms blocks with a 100 ms hop (75% overlap). For each block, sum the channel-weighted mean-square of K-weighted samples to get power P, then l = -0.691 + 10*log10(P).
- Absolute gate: drop blocks with l <= -70 LUFS. Average the remaining block powers.
- Relative gate: drop blocks with l <= (absolute-gated loudness - 10 LU). Average the remaining block powers. Integrated = -0.691 + 10*log10(mean power).

## What to avoid

- Whole-file RMS is not integrated loudness. On a quiet intro followed by loud programme it reads several LU low; gating drops the quiet blocks. This pack reports it only as the diagnostic `naiveUngatedRmsLufs`.
- Never average dB values; average powers.
- Silence has no gated blocks: `integratedLufs` is null and the verdict is `HOLD` (`SILENT_PROGRAMME` or `NO_BLOCKS_ABOVE_ABSOLUTE_GATE`). Never PASS a silent file.
- Mono versus dual-mono with identical samples differs by about 3.01 LU. Channel count is part of the measurement.

Rule id: R2. See `delivery-decision` (R5) for the guard band.
