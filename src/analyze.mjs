/**
 * Delivery Meter analysis: WAV bytes in, JSON-safe measurements out.
 *
 * This module never decides PASS/REJECT/HOLD; that is src/decision.mjs.
 */

import { WavError, parseWav } from './wav.mjs';
import { measureLoudness, naiveUngatedRmsLufs } from './loudness.mjs';
import { measureTruePeak } from './true-peak.mjs';

export function round(value, places = 3) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function formatFromDetails(details, buffer) {
  if (!details) return null;
  const out = {
    encoding: details.formatTag === 1 ? 'PCM' : `format-tag-${details.formatTag}`,
    formatTag: details.formatTag ?? null,
    sampleRate: details.sampleRate ?? null,
    bitsPerSample: details.bitsPerSample ?? null,
    channels: details.channels ?? null,
    frames: null,
    durationSec: null,
  };
  if (typeof details.dataBytes === 'number' && details.blockAlign) {
    const frames = Math.floor(details.dataBytes / details.blockAlign);
    out.frames = frames;
    if (details.sampleRate) out.durationSec = round(frames / details.sampleRate);
  }
  return out;
}

/**
 * Analyze a PCM WAV Buffer.
 *
 * Returns a plain JSON-safe object. Unsupported, truncated, too-short and
 * silent inputs return { measurable: false, reasonCode, reason } instead of
 * throwing, so the decision layer can return HOLD with a named reason.
 */
export function analyzeWavBuffer(buffer) {
  let wav;
  try {
    wav = parseWav(buffer);
  } catch (err) {
    if (err instanceof WavError) {
      return {
        measurable: false,
        reasonCode: err.code,
        reason: err.message,
        format: formatFromDetails(err.details, buffer),
        metrics: null,
      };
    }
    throw err;
  }

  const format = {
    encoding: 'PCM',
    formatTag: wav.formatTag,
    sampleRate: wav.sampleRate,
    bitsPerSample: wav.bitsPerSample,
    channels: wav.channels,
    frames: wav.frames,
    durationSec: round(wav.durationSec),
  };

  const blockSamples = Math.round(wav.sampleRate * 0.4);
  if (wav.frames < blockSamples) {
    return {
      measurable: false,
      reasonCode: 'PROGRAM_TOO_SHORT',
      reason: `Programme is ${wav.durationSec.toFixed(3)} s; one 400 ms block (${blockSamples} frames) is the minimum.`,
      format,
      metrics: null,
    };
  }

  const loudness = measureLoudness(wav.samples, wav.sampleRate);
  if (loudness.silent || loudness.integratedLufs === null) {
    const reasonCode = loudness.silent ? 'SILENT_PROGRAMME' : 'NO_BLOCKS_ABOVE_ABSOLUTE_GATE';
    return {
      measurable: false,
      reasonCode,
      reason: loudness.silent
        ? 'Every sample is zero; there is no programme to measure.'
        : 'No 400 ms block is above the -70 LUFS absolute gate.',
      format,
      metrics: {
        integratedLufs: null,
        blockCount: loudness.blockCount,
        blocksAboveAbsoluteGate: loudness.blocksAboveAbsoluteGate,
        blocksAboveRelativeGate: loudness.blocksAboveRelativeGate,
        samplePeakDbfs: null,
        truePeakDbtp: null,
      },
    };
  }

  const truePeak = measureTruePeak(wav.samples);
  const naive = naiveUngatedRmsLufs(wav.samples);

  return {
    measurable: true,
    reasonCode: 'OK',
    reason: 'Measured.',
    format,
    metrics: {
      integratedLufs: round(loudness.integratedLufs),
      truePeakDbtp: round(truePeak.truePeakDbtp),
      samplePeakDbfs: round(truePeak.samplePeakDbfs),
      naiveUngatedRmsLufs: round(naive),
      blockCount: loudness.blockCount,
      blocksAboveAbsoluteGate: loudness.blocksAboveAbsoluteGate,
      blocksAboveRelativeGate: loudness.blocksAboveRelativeGate,
      absoluteGateLufs: loudness.absoluteGateLufs,
      relativeGateLu: loudness.relativeGateLu,
      relativeThresholdLufs: round(loudness.relativeThresholdLufs),
      absoluteGatedLufs: round(loudness.absoluteGatedLufs),
      channelWeights: loudness.channelWeights,
      blockSeconds: loudness.blockSeconds,
      hopSeconds: loudness.hopSeconds,
      blockSamples: loudness.blockSamples,
      hopSamples: loudness.hopSamples,
      oversampling: truePeak.oversampling,
      truePeakMethod: truePeak.method,
      truePeakBoundary: truePeak.boundary,
      durationSec: round(wav.durationSec),
      sampleRate: wav.sampleRate,
      bitsPerSample: wav.bitsPerSample,
      channels: wav.channels,
      frames: wav.frames,
    },
  };
}
