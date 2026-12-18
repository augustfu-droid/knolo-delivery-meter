---
name: true-peak
rule_id: R3
description: Measure true peak with exact zero-extended band-limited 8x interpolation; never use sample peak or RMS for a dBTP ceiling, and never ignore the boundary convention or uncertainty allowance.
---

# R3 — True peak is not sample peak

`samplePeakDbfs` is the largest sample value. `truePeakDbtp` estimates the largest inter-sample waveform value using exact band-limited interpolation at 8x (BS.1770-4 asks for at least 4x). A dBTP ceiling applies to true peak.

## Method used here

- Treat samples outside the file as zero (zero-extension). Zero-pad the spectrum of a block and inverse-FFT to evaluate the exact band-limited sinc reconstruction on an 8x grid; take the maximum of original samples and all 8x grid points in the file duration.
- Long files use overlapping 262,144-sample chunks with 4,096 samples of context, so memory stays bounded.
- Report `truePeakDbtp = 20*log10(peak)` and `samplePeakDbfs = 20*log10(max |sample|)`.

## Boundary and uncertainty

- Zero-extension is a convention. On a file ending on a non-zero sample, the discontinuity to silence rings: the reading can exceed ffmpeg ebur128's true peak (which attenuates edges). That is conservative (HOLD/REJECT only, never a false PASS).
- 8x sampling can miss a continuous peak by up to about 0.17 dB at Nyquist. The decision layer adds a 0.2 dB uncertainty allowance to the measured value before comparing with the ceiling (R5). So the measured reading must be at least 0.3 dB under the ceiling to PASS.

## Worked evidence

- A 10 ms 12 kHz burst (0.9 amplitude, 45 degrees phase) inside a 1 kHz bed: sample peak about -3.93 dBFS, 8x true peak about -0.82 dBTP. A -1 dBTP ceiling looks safe on sample peak and fails on true peak: REJECT.
- Wideband seed-999 noise: exact 8x about -19.67 dBTP; the old 49-tap 4x windowed-sinc read -20.39 (0.72 dB under, unsafe). The exact 8x method matches the independent numpy reference; ffmpeg ebur128 reads about -20.9 and is not used as the true-peak oracle there.
- Near-Nyquist 21 kHz endings: exact 8x about -4.28 / -3.74 dBTP vs ffmpeg -6.0. The spread is measured and documented, not hidden.

## Limits

- True peak is an estimate, not a broadcaster's acceptance meter or a certification. A passing sample peak or RMS never satisfies a dBTP ceiling.

Rule id: R3.
