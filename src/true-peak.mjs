/**
 * Inter-sample true-peak estimate by exact band-limited interpolation, 8x
 * oversampling, with zero-extension at the file boundaries.
 *
 * Method
 * ------
 * A finite PCM signal is treated as zero outside its sample range. Its
 * band-limited (sinc) reconstruction is evaluated on an 8x grid by
 * zero-padding the spectrum of a zero-padded block and inverse-FFTing it
 * (standard FFT interpolation; no windowed-sinc approximation). Each output
 * sample is therefore the exact value of the zero-extended band-limited
 * signal at that 8x grid point, up to float64 rounding. We take the maximum
 * |value| over the original samples and every 8x grid point in [0, n).
 *
 * This replaces the earlier 49-tap Kaiser-windowed-sinc 4x estimator, which
 * measurably under-read wideband content (up to ~0.7 dB on the committed
 * seed-999 noise fixture) because its response drooped near Nyquist. The FFT
 * method is its own exact reference for the 8x grid; an independent numpy
 * implementation records the oracle values in fixtures/manifest.json.
 *
 * Boundary convention
 * -------------------
 * Samples outside the file are zeros. On a programme that ends on a non-zero
 * sample at a high frequency, the discontinuity to silence rings and the
 * zero-extended reconstruction can read HIGHER than ffmpeg ebur128's
 * true-peak value (ffmpeg's resampler attenuates the file edges). That
 * direction is conservative - it can cause HOLD/REJECT, never a false PASS.
 * `fixtures/nyq-boundary.wav` is the committed probe for this convention.
 *
 * Grid uncertainty
 * ----------------
 * 8x sampling can miss a continuous peak by a fraction of a dB: the worst
 * case is about 0.17 dB for content at Nyquist. The decision layer therefore
 * adds a conservative 0.2 dB uncertainty allowance to the measured true peak
 * before comparing it with the ceiling (see src/decision.mjs and R3/R5).
 *
 * Long inputs are processed in overlapping chunks so memory stays bounded;
 * the chunk context is 4096 original samples, far beyond the sinc tail that
 * matters at float64 precision. Files up to 500,000 frames per channel use
 * one FFT and are exact for the whole signal.
 */

export const OVERSAMPLING = 8;
export const TRUE_PEAK_METHOD = 'exact zero-extended band-limited 8x FFT interpolation';
export const TRUE_PEAK_BOUNDARY = 'zero-extension';
export const TRUE_PEAK_UNCERTAINTY_DB = 0.2;

const FULL_FFT_FRAME_LIMIT = 500000;
const CHUNK_FRAMES = 262144;
const CHUNK_CONTEXT = 4096;
const FFT_TAIL_PAD = 8192;

function nextPow2(n) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/** In-place iterative radix-2 complex FFT. */
function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wRe = Math.cos(ang);
    const wIm = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let j = 0; j < half; j += 1) {
        const aRe = re[i + j];
        const aIm = im[i + j];
        const bRe = re[i + j + half] * curRe - im[i + j + half] * curIm;
        const bIm = re[i + j + half] * curIm + im[i + j + half] * curRe;
        re[i + j] = aRe + bRe;
        im[i + j] = aIm + bIm;
        re[i + j + half] = aRe - bRe;
        im[i + j + half] = aIm - bIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
  if (inverse) {
    const inv = 1 / n;
    for (let i = 0; i < n; i += 1) {
      re[i] *= inv;
      im[i] *= inv;
    }
  }
}

/**
 * Peak of the exact 8x band-limited interpolation of `segment`, evaluated only
 * at 8x positions whose original-sample coordinate is in [from, to).
 * The segment is zero-extended at its own ends for the FFT block.
 */
function segmentPeak(segment, from, to, oversampling) {
  const len = segment.length;
  const M = nextPow2(len + FFT_TAIL_PAD);
  const re = new Float64Array(M);
  re.set(segment);
  const im = new Float64Array(M);
  fft(re, im, false);

  const N = M * oversampling;
  const yRe = new Float64Array(N);
  const yIm = new Float64Array(N);
  const half = M >> 1;
  // Rebuild the Hermitian spectrum of the real input, then zero-pad it.
  yRe[0] = re[0];
  yIm[0] = im[0];
  for (let k = 1; k < half; k += 1) {
    yRe[k] = re[k];
    yIm[k] = im[k];
    yRe[N - k] = re[k];
    yIm[N - k] = -im[k];
  }
  yRe[half] = re[half];
  yIm[half] = im[half];
  yRe[N - half] = re[half];
  yIm[N - half] = -im[half];

  fft(yRe, yIm, true);

  let peak = 0;
  const lo = Math.max(0, Math.floor(from * oversampling));
  const hi = Math.min(N, Math.ceil(to * oversampling));
  for (let i = lo; i < hi; i += 1) {
    const a = Math.abs(yRe[i]) * oversampling;
    if (a > peak) peak = a;
  }
  return peak;
}

/**
 * Measure sample peak and true peak across all channels.
 *
 * @param {Float64Array[]} channels
 * @param {{chunkFrames?: number, context?: number, oversampling?: number}} [options]
 * @returns {{
 *   samplePeakLinear: number, samplePeakDbfs: number|null,
 *   truePeakLinear: number, truePeakDbtp: number|null,
 *   oversampling: number, method: string, boundary: string, chunked: boolean
 * }}
 */
export function measureTruePeak(channels, options = {}) {
  const oversampling = options.oversampling ?? OVERSAMPLING;
  const chunkFrames = options.chunkFrames ?? CHUNK_FRAMES;
  const context = options.context ?? CHUNK_CONTEXT;

  let samplePeak = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i += 1) {
      const a = Math.abs(ch[i]);
      if (a > samplePeak) samplePeak = a;
    }
  }

  let truePeak = samplePeak;
  let chunked = false;
  const forceChunked = options.chunkFrames !== undefined;
  for (const x of channels) {
    const n = x.length;
    if (!forceChunked && n <= FULL_FFT_FRAME_LIMIT) {
      const p = segmentPeak(x, 0, n, oversampling);
      if (p > truePeak) truePeak = p;
    } else {
      chunked = true;
      for (let start = 0; start < n; start += chunkFrames) {
        const end = Math.min(n, start + chunkFrames);
        const segStart = Math.max(0, start - context);
        const segEnd = Math.min(n, end + context);
        const segment = x.subarray(segStart, segEnd);
        const p = segmentPeak(segment, start - segStart, end - segStart, oversampling);
        if (p > truePeak) truePeak = p;
      }
    }
  }

  const toDb = (v) => (v > 0 ? 20 * Math.log10(v) : null);
  return {
    samplePeakLinear: samplePeak,
    samplePeakDbfs: toDb(samplePeak),
    truePeakLinear: truePeak,
    truePeakDbtp: toDb(truePeak),
    oversampling,
    method: TRUE_PEAK_METHOD,
    boundary: TRUE_PEAK_BOUNDARY,
    chunked,
  };
}
