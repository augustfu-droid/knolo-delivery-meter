/**
 * Gated integrated programme loudness following ITU-R BS.1770-4.
 *
 * Scope: mono and stereo PCM at 44.1 kHz or 48 kHz. Channel weights are 1.0
 * for L/R (LFE is not accepted because multi-channel input is rejected).
 *
 * The two K-weighting biquads are derived for the actual sample rate rather
 * than hard-coded for 48 kHz. The 48 kHz case reproduces the coefficients
 * printed in BS.1770-4; 44.1 kHz recalculates them with the same formula
 * (f0 = 1681.974450955533 Hz, G = 3.999843853973347 dB, Q = 0.7071752369554196
 * for the shelf; f0 = 38.13547087602444 Hz, Q = 0.5003270373238773 for the
 * RLB high-pass).
 *
 * Gating: 400 ms blocks, 100 ms hop (75% overlap), absolute gate -70 LUFS,
 * relative gate -10 LU below the absolute-gated mean. A block is kept when
 * its loudness is strictly greater than the gate threshold. Integrated
 * loudness averages block *powers*, not block dB values.
 */

export const ABSOLUTE_GATE_LUFS = -70;
export const RELATIVE_GATE_LU = -10;
export const BLOCK_SECONDS = 0.4;
export const HOP_SECONDS = 0.1;

const SHELF_F0 = 1681.974450955533;
const SHELF_GAIN_DB = 3.999843853973347;
const SHELF_Q = 0.7071752369554196;
const RLB_F0 = 38.13547087602444;
const RLB_Q = 0.5003270373238773;

/** BS.1770 channel weights for the channel counts this pack accepts. */
export function channelWeights(channelCount) {
  if (channelCount === 1) return [1.0];
  if (channelCount === 2) return [1.0, 1.0];
  throw new RangeError(`Unsupported channel count ${channelCount}; only mono and stereo are defined.`);
}

/**
 * K-weighting filter coefficients for the given sample rate, normalised so
 * a[0] === 1. Returns { shelf: {b, a}, rlb: {b, a} }.
 */
export function kWeightingCoefficients(sampleRate) {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new RangeError('sampleRate must be a positive number.');
  }
  const kShelf = Math.tan((Math.PI * SHELF_F0) / sampleRate);
  const vh = 10 ** (SHELF_GAIN_DB / 20);
  const vb = vh ** 0.4996667741545416;
  const a0s = 1 + kShelf / SHELF_Q + kShelf * kShelf;
  const shelf = {
    b: [
      (vh + (vb * kShelf) / SHELF_Q + kShelf * kShelf) / a0s,
      (2 * (kShelf * kShelf - vh)) / a0s,
      (vh - (vb * kShelf) / SHELF_Q + kShelf * kShelf) / a0s,
    ],
    a: [
      1,
      (2 * (kShelf * kShelf - 1)) / a0s,
      (1 - kShelf / SHELF_Q + kShelf * kShelf) / a0s,
    ],
  };

  const kRlb = Math.tan((Math.PI * RLB_F0) / sampleRate);
  const a0r = 1 + kRlb / RLB_Q + kRlb * kRlb;
  const rlb = {
    b: [1, -2, 1],
    a: [1, (2 * (kRlb * kRlb - 1)) / a0r, (1 - kRlb / RLB_Q + kRlb * kRlb) / a0r],
  };
  return { shelf, rlb, sampleRate };
}

/** Transposed direct-form II biquad over a Float64Array; returns a new array. */
function biquad(input, { b, a }) {
  const out = new Float64Array(input.length);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < input.length; i += 1) {
    const x = input[i];
    const y = b[0] * x + s1;
    s1 = b[1] * x - a[1] * y + s2;
    s2 = b[2] * x - a[2] * y;
    out[i] = y;
  }
  return out;
}

/** Apply the two K-weighting stages to one channel. */
export function kWeightChannel(channel, sampleRate) {
  const { shelf, rlb } = kWeightingCoefficients(sampleRate);
  return biquad(biquad(channel, shelf), rlb);
}

/** Mean square of a Float64Array. Returns 0 for an empty array. */
export function meanSquare(samples) {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
  return sum / samples.length;
}

/**
 * Measure gated integrated loudness.
 *
 * @param {Float64Array[]} channels  mono or stereo samples in [-1, 1)
 * @param {number} sampleRate
 * @returns {{
 *   integratedLufs: number|null, silent: boolean, blockCount: number,
 *   blocksAboveAbsoluteGate: number, blocksAboveRelativeGate: number,
 *   absoluteGateLufs: number, relativeGateLu: number,
 *   relativeThresholdLufs: number|null, absoluteGatedLufs: number|null,
 *   blockLoudnessLufs: number[], channelWeights: number[], blockSeconds: number,
 *   hopSeconds: number, blockSamples: number, hopSamples: number
 * }}
 */
export function measureLoudness(channels, sampleRate) {
  if (!Array.isArray(channels) || channels.length === 0) {
    throw new TypeError('channels must be a non-empty array of Float64Array.');
  }
  const weights = channelWeights(channels.length);
  const frames = channels[0].length;
  if (!channels.every((ch) => ch.length === frames)) {
    throw new RangeError('All channels must have the same length.');
  }
  const blockSamples = Math.round(sampleRate * BLOCK_SECONDS);
  const hopSamples = Math.round(sampleRate * HOP_SECONDS);
  if (frames < blockSamples) {
    return {
      integratedLufs: null,
      silent: false,
      blockCount: 0,
      blocksAboveAbsoluteGate: 0,
      blocksAboveRelativeGate: 0,
      absoluteGateLufs: ABSOLUTE_GATE_LUFS,
      relativeGateLu: RELATIVE_GATE_LU,
      relativeThresholdLufs: null,
      absoluteGatedLufs: null,
      blockLoudnessLufs: [],
      channelWeights: weights,
      blockSeconds: BLOCK_SECONDS,
      hopSeconds: HOP_SECONDS,
      blockSamples,
      hopSamples,
    };
  }

  // Prefix sums of squared K-weighted samples give exact block energies with
  // one pass over the signal per channel.
  const prefixes = channels.map((ch) => {
    const weighted = kWeightChannel(ch, sampleRate);
    const prefix = new Float64Array(weighted.length + 1);
    let acc = 0;
    for (let i = 0; i < weighted.length; i += 1) {
      acc += weighted[i] * weighted[i];
      prefix[i + 1] = acc;
    }
    return prefix;
  });

  const blockCount = Math.floor((frames - blockSamples) / hopSamples) + 1;
  const blockPower = new Float64Array(blockCount);
  const blockLoudness = new Array(blockCount);
  let maxPower = 0;
  for (let j = 0; j < blockCount; j += 1) {
    const start = j * hopSamples;
    const end = start + blockSamples;
    let power = 0;
    for (let c = 0; c < channels.length; c += 1) {
      const e = (prefixes[c][end] - prefixes[c][start]) / blockSamples;
      power += weights[c] * e;
    }
    blockPower[j] = power;
    if (power > maxPower) maxPower = power;
    blockLoudness[j] = power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity;
  }

  const absoluteKept = [];
  for (let j = 0; j < blockCount; j += 1) {
    if (blockLoudness[j] > ABSOLUTE_GATE_LUFS) absoluteKept.push(j);
  }
  if (absoluteKept.length === 0 || maxPower === 0) {
    return {
      integratedLufs: null,
      silent: maxPower === 0,
      blockCount,
      blocksAboveAbsoluteGate: 0,
      blocksAboveRelativeGate: 0,
      absoluteGateLufs: ABSOLUTE_GATE_LUFS,
      relativeGateLu: RELATIVE_GATE_LU,
      relativeThresholdLufs: null,
      absoluteGatedLufs: null,
      blockLoudnessLufs: blockLoudness,
      channelWeights: weights,
      blockSeconds: BLOCK_SECONDS,
      hopSeconds: HOP_SECONDS,
      blockSamples,
      hopSamples,
    };
  }

  let absSum = 0;
  for (const j of absoluteKept) absSum += blockPower[j];
  const absMean = absSum / absoluteKept.length;
  const absoluteGatedLufs = -0.691 + 10 * Math.log10(absMean);
  const relativeThresholdLufs = absoluteGatedLufs + RELATIVE_GATE_LU;

  let relSum = 0;
  let relCount = 0;
  for (const j of absoluteKept) {
    if (blockLoudness[j] > relativeThresholdLufs) {
      relSum += blockPower[j];
      relCount += 1;
    }
  }
  const integratedLufs = relCount > 0 ? -0.691 + 10 * Math.log10(relSum / relCount) : null;

  return {
    integratedLufs,
    silent: false,
    blockCount,
    blocksAboveAbsoluteGate: absoluteKept.length,
    blocksAboveRelativeGate: relCount,
    absoluteGateLufs: ABSOLUTE_GATE_LUFS,
    relativeGateLu: RELATIVE_GATE_LU,
    relativeThresholdLufs,
    absoluteGatedLufs,
    blockLoudnessLufs: blockLoudness,
    channelWeights: weights,
    blockSeconds: BLOCK_SECONDS,
    hopSeconds: HOP_SECONDS,
    blockSamples,
    hopSamples,
  };
}

/**
 * Diagnostic only: an ungated, K-weighting-free RMS "loudness-equivalent".
 * This is what a naive RMS shortcut produces; it is NOT BS.1770 loudness and
 * is never used by the delivery decision. Kept so examples can show the gap.
 */
export function naiveUngatedRmsLufs(channels) {
  let sum = 0;
  for (const ch of channels) sum += meanSquare(ch);
  if (sum === 0) return null;
  return -0.691 + 10 * Math.log10(sum);
}
