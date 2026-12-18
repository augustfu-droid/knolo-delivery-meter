/**
 * Inter-sample true-peak estimate by 4x oversampling and a windowed-sinc
 * interpolation filter, following the method described in ITU-R BS.1770-4
 * Annex 2 (the standard recommends at least 4x oversampling).
 *
 * Each input interval is evaluated at 1/4, 2/4 and 3/4 of a sample using a
 * separate 49-tap Kaiser-windowed sinc kernel per phase. Phase 0 is the
 * original sample. The reported true peak is max(|x|, |interpolated samples|).
 *
 * This is an estimate, not a vendor acceptance meter. Different resamplers
 * move the reading by fractions of a dB; the decision layer keeps a guard
 * band and the README states the method explicitly.
 */

export const OVERSAMPLING = 4;
const HALF_TAPS = 24; // 49 taps per non-trivial phase
const KAISER_BETA = 8.6;

function besselI0(x) {
  let sum = 1;
  let term = 1;
  const half = x / 2;
  for (let k = 1; k < 40; k += 1) {
    term *= (half / k) * (half / k);
    sum += term;
    if (term < 1e-18 * sum) break;
  }
  return sum;
}

function sinc(x) {
  if (x === 0) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

function kaiserWindow(t, halfTaps) {
  if (t <= -halfTaps || t >= halfTaps) return 0;
  const r = t / halfTaps;
  return besselI0(KAISER_BETA * Math.sqrt(1 - r * r)) / besselI0(KAISER_BETA);
}

/**
 * Build the interpolation kernel for fractional offset d = phase / 4.
 * Returns 49 coefficients for input samples x[n-24 .. n+24].
 */
export function interpolationKernel(phase, halfTaps = HALF_TAPS) {
  const d = phase / OVERSAMPLING;
  const taps = 2 * halfTaps + 1;
  const h = new Float64Array(taps);
  let sum = 0;
  for (let k = -halfTaps; k <= halfTaps; k += 1) {
    // y(n + d) = sum_k x[n + k] * sinc(d - k) * window(d - k)
    const t = d - k;
    const w = kaiserWindow(t, halfTaps);
    const value = sinc(t) * w;
    h[k + halfTaps] = value;
    sum += value;
  }
  // Normalise DC gain to exactly 1 so the interpolator adds no level bias.
  for (let i = 0; i < h.length; i += 1) h[i] /= sum;
  return h;
}

const KERNELS = [null, interpolationKernel(1), interpolationKernel(2), interpolationKernel(3)];

/**
 * Measure sample peak and 4x true peak across all channels.
 *
 * @param {Float64Array[]} channels
 * @returns {{
 *   samplePeakLinear: number, samplePeakDbfs: number|null,
 *   truePeakLinear: number, truePeakDbtp: number|null,
 *   oversampling: number, method: string
 * }}
 */
export function measureTruePeak(channels) {
  let samplePeak = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i += 1) {
      const a = Math.abs(ch[i]);
      if (a > samplePeak) samplePeak = a;
    }
  }

  let truePeak = samplePeak;
  for (const x of channels) {
    const n = x.length;
    for (let phase = 1; phase < OVERSAMPLING; phase += 1) {
      const h = KERNELS[phase];
      const taps = h.length;
      const half = (taps - 1) / 2;
      for (let i = 0; i < n; i += 1) {
        // y at i + phase/4 = sum_k x[i + k] * h[k + half]
        const kMin = Math.max(-half, -i);
        const kMax = Math.min(half, n - 1 - i);
        let y = 0;
        for (let k = kMin; k <= kMax; k += 1) {
          y += x[i + k] * h[k + half];
        }
        const a = Math.abs(y);
        if (a > truePeak) truePeak = a;
      }
    }
  }

  const toDb = (v) => (v > 0 ? 20 * Math.log10(v) : null);
  return {
    samplePeakLinear: samplePeak,
    samplePeakDbfs: toDb(samplePeak),
    truePeakLinear: truePeak,
    truePeakDbtp: toDb(truePeak),
    oversampling: OVERSAMPLING,
    method: `4x polyphase windowed-sinc (Kaiser beta ${KAISER_BETA}, ${2 * HALF_TAPS + 1} taps per phase)`,
  };
}
