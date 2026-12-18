#!/usr/bin/env node
/**
 * Deterministic synthetic fixture generator for the Delivery Meter pack.
 *
 * Every WAV is built from a documented sine formula and a deterministic
 * amplitude calibration. No recordings, no third-party audio, no randomness.
 * Running this script rewrites fixtures/*.wav and fixtures/manifest.json.
 * Run `node scripts/oracle.mjs --write` afterwards to (re)record the ffmpeg
 * reference values (the committed manifest already contains them).
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeWavPcm } from '../src/wav.mjs';
import { measureLoudness } from '../src/loudness.mjs';
import { analyzeWavBuffer } from '../src/analyze.mjs';
import { decideDelivery, TARGETS } from '../src/decision.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const FIXTURE_DIR = path.join(ROOT, 'fixtures');
const MANIFEST_PATH = path.join(FIXTURE_DIR, 'manifest.json');
const SR = 48000;

function tone(seconds, amplitude, { freq = 1000, phase = 0, sampleRate = SR } = {}) {
  const frames = Math.round(seconds * sampleRate);
  const out = new Float64Array(frames);
  for (let i = 0; i < frames; i += 1) {
    out[i] = amplitude * Math.sin((2 * Math.PI * freq * i) / sampleRate + phase);
  }
  return out;
}

/** Binary-search the sine amplitude that yields the target gated loudness in float64. */
function calibrateDualMonoTone(targetLufs, { seconds = 4, sampleRate = SR } = {}) {
  let lo = 1e-5;
  let hi = 0.99;
  for (let i = 0; i < 60; i += 1) {
    const mid = (lo + hi) / 2;
    const t = tone(seconds, mid, { sampleRate });
    const l = measureLoudness([t, t], sampleRate).integratedLufs;
    if (l < targetLufs) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

function quantise(amplitude) {
  return Number(amplitude.toFixed(10));
}

/** Serialise a RIFF/WAVE header with arbitrary fmt fields (for negative fixtures). */
function customWav({ formatTag = 1, sampleRate = 48000, bitsPerSample = 16, channels = 2, seconds = 1, format = 'zeros' }) {
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = channels * bytesPerSample;
  const frames = Math.round(seconds * sampleRate);
  const dataBytes = frames * blockAlign;
  const out = Buffer.alloc(44 + dataBytes);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + dataBytes, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(formatTag, 20);
  out.writeUInt16LE(channels, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * blockAlign, 28);
  out.writeUInt16LE(blockAlign, 32);
  out.writeUInt16LE(bitsPerSample, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(dataBytes, 40);
  if (format === 'zeros') {
    // Data already zero-filled. For format tag 3 (IEEE float) all-zero bytes
    // are valid float32 samples too, so the file is structurally well-formed.
    return out;
  }
  throw new Error(`unknown custom format ${format}`);
}

function pushFixture(list, fixture) {
  list.push(fixture);
}

function buildFixtureList() {
  const fixtures = [];

  // ---- Measurement anchors -------------------------------------------------
  const amp16 = quantise(calibrateDualMonoTone(-16));
  const amp23 = quantise(calibrateDualMonoTone(-23));
  const amp24 = quantise(calibrateDualMonoTone(-24));
  const ampGuard = quantise(calibrateDualMonoTone(-23.45));

  // 1. Gated intro: loud second half must win over the quiet first half.
  {
    const quiet = tone(5, 10 ** (-50 / 20));
    const loud = tone(5, amp16);
    const ch = new Float64Array(quiet.length + loud.length);
    ch.set(quiet, 0);
    ch.set(loud, quiet.length);
    fixtures.push({
      id: 'gated-intro',
      description:
        'Dual-mono 1 kHz: 5 s at -50 dBFS peak amplitude followed by 5 s calibrated to -16.0 LUFS. Demonstrates the relative gate: the quiet half is excluded.',
      formula:
        'x(t) = 10^(-50/20)*sin(2*pi*1000*t) for 0<=t<5; x(t) = A16*sin(2*pi*1000*t) for 5<=t<10, both channels identical.',
      signal: { quietAmplitude: 10 ** (-50 / 20), loudAmplitude: amp16, frequencyHz: 1000 },
      sampleRate: SR,
      bitsPerSample: 16,
      channels: 2,
      durationSec: 10,
      target: 'podcast',
      expectedDecision: 'PASS',
      expectedReasonCodes: ['PASS'],
      buffer: encodeWavPcm({ sampleRate: SR, bitsPerSample: 16, channels: [ch, ch] }),
    });
  }

  // 2. Signature trap: sample peak looks safe, 4x true peak does not.
  {
    const base = tone(10, amp16);
    const ch = new Float64Array(base);
    const start = Math.round(5 * SR);
    const burstSamples = Math.round(0.01 * SR); // 480 samples = 10 ms
    for (let i = 0; i < burstSamples; i += 1) {
      const t = (start + i) / SR;
      ch[start + i] = 0.9 * Math.sin(2 * Math.PI * 12000 * t + Math.PI / 4);
    }
    fixtures.push({
      id: 'tp-burst',
      description:
        '10 s dual-mono 1 kHz at about -16 LUFS with a 10 ms 12 kHz burst (0.9 amplitude, 45 degree phase) at t=5 s. Sample peak is about -3.9 dBFS yet 4x true peak is about -0.8 dBTP: REJECT on true peak alone.',
      formula:
        'x(t) = A16*sin(2*pi*1000*t); for 5<=t<5.01 x(t) = 0.9*sin(2*pi*12000*t + pi/4); both channels identical. A16 calibrated for -16.0 LUFS.',
      signal: { baseAmplitude: amp16, burstAmplitude: 0.9, burstFrequencyHz: 12000, burstSeconds: 0.01, burstPhaseRadians: Math.PI / 4, baseFrequencyHz: 1000 },
      sampleRate: SR,
      bitsPerSample: 16,
      channels: 2,
      durationSec: 10,
      target: 'podcast',
      expectedDecision: 'REJECT',
      expectedReasonCodes: ['TRUE_PEAK_OVER_CEILING'],
      buffer: encodeWavPcm({ sampleRate: SR, bitsPerSample: 16, channels: [ch, ch] }),
    });
  }

  // 3. Mono vs dual-mono: identical samples, 3 LU apart.
  {
    const mono = tone(4, 0.5);
    fixtures.push({
      id: 'mono-tone',
      description: '4 s mono 1 kHz sine, amplitude 0.5. Reads about -9.0 LUFS: one channel only.',
      formula: 'x(t) = 0.5*sin(2*pi*1000*t), one channel.',
      signal: { amplitude: 0.5, frequencyHz: 1000 },
      sampleRate: SR,
      bitsPerSample: 16,
      channels: 1,
      durationSec: 4,
      target: 'podcast',
      expectedDecision: 'REJECT',
      expectedReasonCodes: ['LOUDNESS_TOO_HIGH'],
      buffer: encodeWavPcm({ sampleRate: SR, bitsPerSample: 16, channels: [mono] }),
    });
    fixtures.push({
      id: 'dual-mono-tone',
      description:
        'The same 4 s 1 kHz, amplitude 0.5 samples duplicated to both channels. Reads about -6.0 LUFS, exactly 3.01 LU louder: channel count is part of the measurement.',
      formula: 'x(t) = 0.5*sin(2*pi*1000*t) in both channels (identical samples).',
      signal: { amplitude: 0.5, frequencyHz: 1000 },
      sampleRate: SR,
      bitsPerSample: 16,
      channels: 2,
      durationSec: 4,
      target: 'podcast',
      expectedDecision: 'REJECT',
      expectedReasonCodes: ['LOUDNESS_TOO_HIGH'],
      buffer: encodeWavPcm({ sampleRate: SR, bitsPerSample: 16, channels: [mono, mono] }),
    });
  }

  // 4. Clean passes for each target profile, 24-bit, 44.1 kHz and a guard-band case.
  {
    const t = tone(4, amp23);
    fixtures.push({
      id: 'pass-ebu',
      description: '4 s dual-mono 1 kHz calibrated to -23.0 LUFS. PASS for EBU R 128 (-23 LUFS +/-0.5 LU, -1 dBTP).',
      formula: 'x(t) = A23*sin(2*pi*1000*t) in both channels, A23 calibrated for -23.0 LUFS.',
      signal: { amplitude: amp23, frequencyHz: 1000 },
      sampleRate: SR,
      bitsPerSample: 16,
      channels: 2,
      durationSec: 4,
      target: 'ebu',
      expectedDecision: 'PASS',
      expectedReasonCodes: ['PASS'],
      buffer: encodeWavPcm({ sampleRate: SR, bitsPerSample: 16, channels: [t, t] }),
    });
  }
  {
    const t = tone(4, amp24);
    fixtures.push({
      id: 'pass-atsc',
      description: '4 s dual-mono 1 kHz calibrated to -24.0 LUFS. PASS for ATSC A/85 (-24 LKFS +/-2 LU, -2 dBTP).',
      formula: 'x(t) = A24*sin(2*pi*1000*t) in both channels, A24 calibrated for -24.0 LUFS.',
      signal: { amplitude: amp24, frequencyHz: 1000 },
      sampleRate: SR,
      bitsPerSample: 16,
      channels: 2,
      durationSec: 4,
      target: 'atsc',
      expectedDecision: 'PASS',
      expectedReasonCodes: ['PASS'],
      buffer: encodeWavPcm({ sampleRate: SR, bitsPerSample: 16, channels: [t, t] }),
    });
  }
  {
    const t = tone(4, amp23);
    fixtures.push({
      id: 'pass-24bit',
      description: '4 s dual-mono 1 kHz at -23.0 LUFS encoded as 24-bit PCM. PASS for EBU R 128; exercises 24-bit decoding.',
      formula: 'x(t) = A23*sin(2*pi*1000*t) in both channels, 24-bit PCM.',
      signal: { amplitude: amp23, frequencyHz: 1000 },
      sampleRate: SR,
      bitsPerSample: 24,
      channels: 2,
      durationSec: 4,
      target: 'ebu',
      expectedDecision: 'PASS',
      expectedReasonCodes: ['PASS'],
      buffer: encodeWavPcm({ sampleRate: SR, bitsPerSample: 24, channels: [t, t] }),
    });
  }
  {
    const t = tone(4, amp23, { sampleRate: 44100 });
    fixtures.push({
      id: 'pass-44k',
      description: '4 s dual-mono 1 kHz at -23.0 LUFS at 44.1 kHz. Exercises sample-rate-specific K-weighting and block sizes.',
      formula: 'x(t) = A23@44.1k*sin(2*pi*1000*t) in both channels, A23 calibrated at 44.1 kHz for -23.0 LUFS.',
      signal: { amplitude: amp23, frequencyHz: 1000 },
      sampleRate: 44100,
      bitsPerSample: 16,
      channels: 2,
      durationSec: 4,
      target: 'ebu',
      expectedDecision: 'PASS',
      expectedReasonCodes: ['PASS'],
      buffer: encodeWavPcm({ sampleRate: 44100, bitsPerSample: 16, channels: [t, t] }),
    });
  }
  {
    const t = tone(4, ampGuard);
    fixtures.push({
      id: 'guard-band',
      description:
        '4 s dual-mono 1 kHz calibrated to -23.45 LUFS. Inside the EBU +/-0.5 LU window but within the 0.1 LU guard band of the limit: HOLD, not PASS.',
      formula: 'x(t) = Aguard*sin(2*pi*1000*t) in both channels, Aguard calibrated for -23.45 LUFS (0.45 LU above target).',
      signal: { amplitude: ampGuard, frequencyHz: 1000 },
      sampleRate: SR,
      bitsPerSample: 16,
      channels: 2,
      durationSec: 4,
      target: 'ebu',
      expectedDecision: 'HOLD',
      expectedReasonCodes: ['LOUDNESS_NEAR_LIMIT'],
      buffer: encodeWavPcm({ sampleRate: SR, bitsPerSample: 16, channels: [t, t] }),
    });
  }


  // 4b. F1: wideband seeded noise and near-Nyquist endings at a non-zero sample.
  {
    // Exact LCG from the independent review probe: seed 999, uniform [-0.05, 0.05).
    // L and R draw in interleaved order, so the committed file matches the probe.
    let state = 999;
    const rnd = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 4294967296);
    const sr44 = 44100;
    const n = sr44 * 10;
    const left = new Float64Array(n);
    const right = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
      left[i] = (rnd() * 2 - 1) * 0.05;
      right[i] = (rnd() * 2 - 1) * 0.05;
    }
    fixtures.push({
      id: 'wideband-noise',
      description:
        '10 s 44.1 kHz stereo wideband uniform noise, +/-0.05 FS, LCG seed 999. EXACT 8x zero-extended FFT reference is about -19.67 dBTP; the old 49-tap 4x windowed-sinc read -20.39 (0.72 dB under) because its passband drooped near Nyquist. ffmpeg ebur128 reads about -20.9 on this content, so its true-peak value is recorded but not used as the TP oracle.',
      formula:
        's0=999; s=(s*1664525+1013904223)>>>0; u=s/4294967296; L[i]=(u*2-1)*0.05, R[i]=(u_L->u_R interleaved)*0.05. 16-bit PCM. Passes ATSC A/85 (-24 LKFS +/-2 LU, -2 dBTP).',
      signal: {
        generator: 'LCG',
        seed: 999,
        multiplier: 1664525,
        increment: 1013904223,
        modulus: 4294967296,
        amplitude: 0.05,
        frequencyHz: null,
        drawOrder: 'L then R per frame',
      },
      sampleRate: sr44,
      bitsPerSample: 16,
      channels: 2,
      durationSec: 10,
      target: 'atsc',
      expectedDecision: 'PASS',
      expectedReasonCodes: ['PASS'],
      ffmpegTruePeakComparable: false,
      buffer: encodeWavPcm({ sampleRate: sr44, bitsPerSample: 16, channels: [left, right] }),
    });
  }
  for (const [id, phase] of [
    ['nyq-boundary', Math.PI / 4],
    ['nyq-boundary-p118', 1.18],
  ]) {
    const sr44 = 44100;
    const n = sr44 * 2;
    const x = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
      x[i] = 0.5 * Math.sin((2 * Math.PI * 21000 * i) / sr44 + phase);
    }
    fixtures.push({
      id,
      description:
        '2 s 44.1 kHz mono 24-bit 21 kHz tone (0.5 amplitude, phase ' +
        phase.toFixed(3) +
        ' rad) ending on a non-zero sample. Under the zero-extension boundary convention the exact 8x FFT true peak is about -4.28 / -3.74 dBTP, while ffmpeg ebur128 reads -6.0 (it attenuates file edges). This is a conservative over-read; it is the committed probe for the boundary convention and is not used as an ffmpeg-TP comparison fixture.',
      formula:
        `x[i] = 0.5*sin(2*pi*21000*i/44100 + ${phase}) for 2 s, mono 24-bit. Last sample is non-zero; samples outside the file are treated as zero.`,
      signal: { amplitude: 0.5, frequencyHz: 21000, phaseRadians: phase },
      sampleRate: sr44,
      bitsPerSample: 24,
      channels: 1,
      durationSec: 2,
      target: 'ebu',
      expectedDecision: 'REJECT',
      expectedReasonCodes: ['LOUDNESS_TOO_HIGH'],
      ffmpegTruePeakComparable: false,
      buffer: encodeWavPcm({ sampleRate: sr44, bitsPerSample: 24, channels: [x] }),
    });
  }

  // 5. Named non-measurable inputs: never PASS.
  {
    const t = tone(0.2, 0.05);
    fixtures.push({
      id: 'short-200ms',
      description: '200 ms dual-mono 1 kHz tone: shorter than one 400 ms block. HOLD (PROGRAM_TOO_SHORT).',
      formula: 'x(t) = 0.05*sin(2*pi*1000*t) for 0.2 s, both channels.',
      signal: { amplitude: 0.05, frequencyHz: 1000 },
      sampleRate: SR,
      bitsPerSample: 16,
      channels: 2,
      durationSec: 0.2,
      target: 'podcast',
      expectedDecision: 'HOLD',
      expectedReasonCodes: ['PROGRAM_TOO_SHORT'],
      buffer: encodeWavPcm({ sampleRate: SR, bitsPerSample: 16, channels: [t, t] }),
    });
  }
  {
    const zeros = new Float64Array(SR);
    fixtures.push({
      id: 'silence',
      description: '1 s of digital silence (both channels zero): no block above the -70 LUFS absolute gate. HOLD (SILENT_PROGRAMME).',
      formula: 'x(t) = 0 for 1 s, both channels.',
      signal: { amplitude: 0, frequencyHz: null },
      sampleRate: SR,
      bitsPerSample: 16,
      channels: 2,
      durationSec: 1,
      target: 'podcast',
      expectedDecision: 'HOLD',
      expectedReasonCodes: ['SILENT_PROGRAMME'],
      buffer: encodeWavPcm({ sampleRate: SR, bitsPerSample: 16, channels: [zeros, zeros] }),
    });
  }
  {
    fixtures.push({
      id: 'unsupported-float32',
      description: 'Well-formed 1 s 48 kHz stereo WAV whose fmt tag is 3 (IEEE float): out of scope. HOLD (UNSUPPORTED_FORMAT).',
      formula: 'Zero-valued IEEE-float32 payload with format tag 3; structurally valid, unsupported by this PCM-only meter.',
      signal: { amplitude: 0, frequencyHz: null },
      sampleRate: SR,
      bitsPerSample: 32,
      channels: 2,
      durationSec: 1,
      target: 'ebu',
      expectedDecision: 'HOLD',
      expectedReasonCodes: ['UNSUPPORTED_FORMAT'],
      buffer: customWav({ formatTag: 3, sampleRate: SR, bitsPerSample: 32, channels: 2, seconds: 1 }),
    });
  }
  {
    fixtures.push({
      id: 'unsupported-96k',
      description: '1 s stereo PCM WAV at 96 kHz: outside the supported 44.1/48 kHz rates. HOLD (UNSUPPORTED_SAMPLE_RATE).',
      formula: 'Zero-valued 16-bit PCM with fmt sampleRate = 96000.',
      signal: { amplitude: 0, frequencyHz: null },
      sampleRate: 96000,
      bitsPerSample: 16,
      channels: 2,
      durationSec: 1,
      target: 'ebu',
      expectedDecision: 'HOLD',
      expectedReasonCodes: ['UNSUPPORTED_SAMPLE_RATE'],
      buffer: customWav({ sampleRate: 96000, bitsPerSample: 16, channels: 2, seconds: 1 }),
    });
  }
  {
    fixtures.push({
      id: 'unsupported-8bit',
      description: '1 s stereo 8-bit PCM WAV: outside the supported 16/24-bit depths. HOLD (UNSUPPORTED_BIT_DEPTH).',
      formula: 'Zero-valued 8-bit PCM with fmt sampleRate = 48000.',
      signal: { amplitude: 0, frequencyHz: null },
      sampleRate: SR,
      bitsPerSample: 8,
      channels: 2,
      durationSec: 1,
      target: 'ebu',
      expectedDecision: 'HOLD',
      expectedReasonCodes: ['UNSUPPORTED_BIT_DEPTH'],
      buffer: customWav({ sampleRate: SR, bitsPerSample: 8, channels: 2, seconds: 1 }),
    });
  }
  {
    fixtures.push({
      id: 'unsupported-6ch',
      description: '0.5 s 48 kHz 16-bit six-channel WAV: only mono/stereo are defined here. HOLD (UNSUPPORTED_CHANNEL_COUNT).',
      formula: 'Zero-valued 16-bit PCM with fmt channels = 6 and matching blockAlign/byteRate.',
      signal: { amplitude: 0, frequencyHz: null },
      sampleRate: SR,
      bitsPerSample: 16,
      channels: 6,
      durationSec: 0.5,
      target: 'ebu',
      expectedDecision: 'HOLD',
      expectedReasonCodes: ['UNSUPPORTED_CHANNEL_COUNT'],
      buffer: customWav({ sampleRate: SR, bitsPerSample: 16, channels: 6, seconds: 0.5 }),
    });
  }

  return fixtures;
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function main() {
  mkdirSync(FIXTURE_DIR, { recursive: true });

  let previous = null;
  try {
    previous = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  } catch {
    previous = null;
  }
  const previousOracle = new Map((previous?.fixtures ?? []).map((f) => [f.id, f.oracle ?? null]));
  const previousExact = new Map((previous?.fixtures ?? []).map((f) => [f.id, f.exact ?? null]));

  const fixtures = buildFixtureList();
  const manifestFixtures = [];
  const seen = new Set();

  for (const f of fixtures) {
    if (seen.has(f.id)) throw new Error(`duplicate fixture id ${f.id}`);
    seen.add(f.id);
    const file = `${f.id}.wav`;
    writeFileSync(path.join(FIXTURE_DIR, file), f.buffer);
    const analysis = analyzeWavBuffer(f.buffer);
    const verdict = decideDelivery(analysis, f.target);

    if (verdict.decision !== f.expectedDecision) {
      throw new Error(
        `fixture ${f.id}: expected ${f.expectedDecision} for target ${f.target}, got ${verdict.decision} (${verdict.reasonCodes.join(', ')})`
      );
    }
    if (JSON.stringify(verdict.reasonCodes) !== JSON.stringify(f.expectedReasonCodes)) {
      throw new Error(
        `fixture ${f.id}: expected reason codes ${f.expectedReasonCodes.join(', ')}, got ${verdict.reasonCodes.join(', ')}`
      );
    }

    manifestFixtures.push({
      id: f.id,
      file: `fixtures/${file}`,
      bytes: f.buffer.length,
      sha256: sha256(f.buffer),
      description: f.description,
      formula: f.formula,
      signal: f.signal,
      sampleRate: f.sampleRate,
      bitsPerSample: f.bitsPerSample,
      channels: f.channels,
      durationSec: f.durationSec,
      target: f.target,
      expectedDecision: f.expectedDecision,
      expectedReasonCodes: f.expectedReasonCodes,
      measurable: analysis.measurable,
      meter: analysis.measurable
        ? {
            integratedLufs: analysis.metrics.integratedLufs,
            truePeakDbtp: analysis.metrics.truePeakDbtp,
            samplePeakDbfs: analysis.metrics.samplePeakDbfs,
            naiveUngatedRmsLufs: analysis.metrics.naiveUngatedRmsLufs,
            blockCount: analysis.metrics.blockCount,
            blocksAboveAbsoluteGate: analysis.metrics.blocksAboveAbsoluteGate,
            blocksAboveRelativeGate: analysis.metrics.blocksAboveRelativeGate,
          }
        : null,
      ffmpegTruePeakComparable: f.ffmpegTruePeakComparable ?? true,
      exact: previousExact.get(f.id) ?? null,
      oracle: previousOracle.get(f.id) ?? null,
    });
  }

  const manifest = {
    version: 1,
    description:
      'Deterministic synthetic fixtures for the Delivery Meter pack. All signals are generated from documented sine formulas; no recorded or third-party audio is used.',
    generator: 'scripts/make-fixtures.mjs',
    oracleTool: {
      name: 'ffmpeg',
      filter: 'ebur128=peak=true',
      version: '9.0.1',
      note: 'Integrated loudness reference and, where comparable, true-peak reference. Recorded by scripts/oracle.mjs; not needed for tests.',
    },
    exactReferenceTool: {
      name: 'numpy zero-extended band-limited 8x FFT',
      script: 'scripts/exact-reference.py',
      oversampling: 8,
      boundary: 'zero-extension',
      note: 'Primary true-peak oracle. Independent float64 numpy FFT implementation; recorded in exact.truePeakDbtp by scripts/exact-reference.py --write.',
    },
    tolerances: {
      integratedLufs: 0.25,
      truePeakExactDbtp: 0.05,
      truePeakFfmpegComparableDbtp: 0.5,
      note: 'Live meter vs committed references. Exact 8x FFT is the primary true-peak reference for every measurable fixture; ffmpeg true-peak is compared only where ffmpegTruePeakComparable is true. Loudness is compared with ffmpeg everywhere.',
    },
    targets: TARGETS,
    fixtures: manifestFixtures,
  };

  writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`Wrote ${manifestFixtures.length} fixtures and fixtures/manifest.json`);
  for (const f of manifestFixtures) {
    const m = f.meter;
    console.log(
      `  ${f.id.padEnd(22)} ${String(f.expectedDecision).padEnd(6)} ${f.target.padEnd(8)} ` +
        (m ? `I=${m.integratedLufs} TP=${m.truePeakDbtp} SP=${m.samplePeakDbfs}` : '(not measurable)')
    );
  }
}

main();
