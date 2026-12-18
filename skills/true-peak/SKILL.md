---
name: true-peak
rule_id: R3
description: Measure true peak with at least 4x oversampling per BS.1770; never use sample peak or RMS for a dBTP ceiling.
---

# R3 — True peak is not sample peak

`samplePeakDbfs` is the largest sample value. `truePeakDbtp` estimates the largest inter-sample waveform value using 4x oversampling (ITU-R BS.1770-4 recommends at least 4x). A dBTP ceiling applies to true peak.

## Method used here

- Oversample each channel 4x with a 49-tap Kaiser-windowed sinc polyphase interpolator (phases at 1/4, 1/2 and 3/4 of a sample). Take the maximum absolute value of the original samples and the interpolated samples.
- Report `truePeakDbtp = 20*log10(peak)` and `samplePeakDbfs = 20*log10(max |sample|)`.
- Compare the ceiling only against true peak, keeping the guard band defined in `delivery-decision` (R5).

## Worked trap

A 10 ms 12 kHz burst (0.9 amplitude, 45 degrees phase) inside a 1 kHz sequence has sample peak about -3.9 dBFS but true peak about -0.8 dBTP. For a -1 dBTP ceiling the sample-peak reading looks safe and the true-peak reading breaches. Verdict: REJECT.

## Limits

- True peak is implementation-sensitive: other oversamplers move readings by fractions of a dB. Treat a reading within the guard band as HOLD, not PASS.
- A passing sample peak never satisfies a dBTP ceiling. RMS is not a peak measure.
- This is an estimate, not a broadcaster's acceptance meter and not a certification.

Rule id: R3.
