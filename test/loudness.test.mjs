import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ABSOLUTE_GATE_LUFS,
  channelWeights,
  kWeightingCoefficients,
  kWeightChannel,
  measureLoudness,
  naiveUngatedRmsLufs,
} from '../src/loudness.mjs';
import { analyzeWavBuffer } from '../src/analyze.mjs';
import { encodeWavPcm } from '../src/wav.mjs';
import { analyzeFixture, fixtureBytes } from './helpers.mjs';

function sine(seconds, amp, freq = 1000, sampleRate = 48000) {
  const n = Math.round(seconds * sampleRate);
  const a = new Float64Array(n);
  for (let i = 0; i < n; i += 1) a[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  return a;
}

function toneWav(channels, seconds, amp, sampleRate = 48000, freq = 1000) {
  const chans = Array.from({ length: channels }, () => sine(seconds, amp, freq, sampleRate));
  return encodeWavPcm({ sampleRate, bitsPerSample: 16, channels: chans });
}

test('48 kHz K-weighting coefficients equal the BS.1770-4 printed coefficients', () => {
  const c = kWeightingCoefficients(48000);
  assert.deepEqual(
    c.shelf.b.map((x) => Number(x.toFixed(12))),
    [1.535124859587, -2.691696189406, 1.198392810853]
  );
  assert.deepEqual(
    c.shelf.a.map((x) => Number(x.toFixed(12))),
    [1, -1.690659293182, 0.732480774216]
  );
  assert.deepEqual(c.rlb.b, [1, -2, 1]);
  assert.deepEqual(
    c.rlb.a.map((x) => Number(x.toFixed(12))),
    [1, -1.990047454834, 0.990072250366]
  );
});

test('K-weighting is causal and stable (zero output before an impulse)', () => {
  const impulse = new Float64Array(512);
  impulse[100] = 1;
  const out = kWeightChannel(impulse, 48000);
  for (let i = 0; i < 100; i += 1) assert.equal(out[i], 0, `pre-ringing at ${i}`);
  let maxAbs = 0;
  for (const v of out) {
    assert.ok(Number.isFinite(v));
    maxAbs = Math.max(maxAbs, Math.abs(v));
  }
  assert.ok(maxAbs > 0.1 && maxAbs < 3);
});

test('channel weights: mono 1.0, stereo 1.0/1.0; LFE is not accepted', () => {
  assert.deepEqual(channelWeights(1), [1.0]);
  assert.deepEqual(channelWeights(2), [1.0, 1.0]);
  assert.throws(() => channelWeights(6), /Unsupported channel count/);
});

test('block math: 400 ms blocks with 100 ms hop (75% overlap)', () => {
  const a = analyzeFixture('pass-ebu');
  assert.equal(a.metrics.blockSamples, 19200);
  assert.equal(a.metrics.hopSamples, 4800);
  // floor((192000 - 19200) / 4800) + 1 = 37 blocks in 4 s.
  assert.equal(a.metrics.blockCount, 37);
  const wide = analyzeFixture('gated-intro');
  // floor((480000 - 19200) / 4800) + 1 = 97 blocks in 10 s.
  assert.equal(wide.metrics.blockCount, 97);
  const r44 = analyzeFixture('pass-44k');
  assert.equal(r44.metrics.blockSamples, 17640);
  assert.equal(r44.metrics.hopSamples, 4410);
  assert.equal(r44.metrics.blockCount, 37);
});

test('exactly 400 ms yields one block; 399 ms yields none', () => {
  const exact = analyzeWavBuffer(toneWav(2, 0.4, 0.1));
  assert.equal(exact.measurable, true);
  assert.equal(exact.metrics.blockCount, 1);
  const short = analyzeWavBuffer(toneWav(2, 0.399, 0.1));
  assert.equal(short.measurable, false);
  assert.equal(short.reasonCode, 'PROGRAM_TOO_SHORT');
});

test('mono vs dual-mono: identical samples differ by 3.01 LU', () => {
  const mono = analyzeFixture('mono-tone');
  const dual = analyzeFixture('dual-mono-tone');
  assert.ok(Math.abs(mono.metrics.integratedLufs - -9.024) < 0.02);
  assert.ok(Math.abs(dual.metrics.integratedLufs - -6.014) < 0.02);
  const diff = dual.metrics.integratedLufs - mono.metrics.integratedLufs;
  assert.ok(Math.abs(diff - 3.0103) < 0.005, `expected 3.0103 LU difference, got ${diff}`);
  assert.equal(mono.metrics.samplePeakDbfs, dual.metrics.samplePeakDbfs);
});

test('gated integrated loudness rejects the quiet intro instead of averaging it in', () => {
  const a = analyzeFixture('gated-intro');
  const m = a.metrics;
  assert.ok(Math.abs(m.integratedLufs - -16.133) < 0.05);
  // Naive ungated RMS-equivalent is about -19.7 LUFS: more than 3.5 LU lower.
  assert.ok(m.naiveUngatedRmsLufs < -19.5);
  assert.ok(m.integratedLufs - m.naiveUngatedRmsLufs > 3.0);
  assert.equal(m.blockCount, 97);
  assert.equal(m.blocksAboveAbsoluteGate, 97);
  // Only the loud half (and boundary blocks) survives the relative gate.
  assert.ok(m.blocksAboveRelativeGate > 40 && m.blocksAboveRelativeGate < 60);
  assert.ok(Math.abs(m.relativeThresholdLufs - (m.absoluteGatedLufs - 10)) < 0.001);
  // The relative gate really is -10 LU below the absolute-gated mean
  // (the absolute-gated mean still includes the quiet intro, so ~ -29 LUFS).
  assert.ok(m.relativeThresholdLufs < -28 && m.relativeThresholdLufs > -30);
});

test('integrated loudness averages block powers, not block dB values', () => {
  const loud = measureLoudness([sine(3, 0.1), sine(3, 0.1)], 48000);
  // Reconstruct the power means from the per-block loudness values.
  const kept = loud.blockLoudnessLufs.filter((l) => l > loud.relativeThresholdLufs);
  assert.equal(kept.length, loud.blocksAboveRelativeGate);
  const powers = kept.map((l) => 10 ** ((l + 0.691) / 10));
  const meanPower = powers.reduce((s, p) => s + p, 0) / powers.length;
  const recomputed = -0.691 + 10 * Math.log10(meanPower);
  assert.ok(Math.abs(recomputed - loud.integratedLufs) < 1e-9);
  // Mean of dB values would be visibly different for a non-constant signal.
  const dBMean = kept.reduce((s, v) => s + v, 0) / kept.length;
  const gated = analyzeFixture('gated-intro').metrics;
  assert.ok(Math.abs(dBMean - loud.integratedLufs) < 0.01, 'constant tone: both agree');
  assert.ok(gated.blocksAboveRelativeGate > 0);
});

test('absolute gate: a program entirely below -70 LUFS has no gated loudness', () => {
  const veryQuiet = toneWav(2, 1, 1e-4); // far below the -70 LUFS gate, but not quantised to zero
  const a = analyzeWavBuffer(veryQuiet);
  assert.equal(a.measurable, false);
  assert.equal(a.reasonCode, 'NO_BLOCKS_ABOVE_ABSOLUTE_GATE');
  const raw = measureLoudness([sine(1, 1e-5), sine(1, 1e-5)], 48000);
  assert.equal(raw.integratedLufs, null);
  assert.equal(raw.blocksAboveAbsoluteGate, 0);
  assert.equal(raw.silent, false);
  assert.equal(ABSOLUTE_GATE_LUFS, -70);
});

test('absolute gate excludes sub -70 LUFS blocks from the absolute-gated mean', () => {
  // 1.2 s of near-silence (below -70 LUFS) followed by 2 s at about -20 LUFS.
  const quiet = sine(1.2, 1e-4);
  const loud = sine(2, 0.1);
  const ch = new Float64Array(quiet.length + loud.length);
  ch.set(quiet, 0);
  ch.set(loud, quiet.length);
  const r = measureLoudness([ch, ch], 48000);
  assert.ok(r.blockCount > r.blocksAboveAbsoluteGate, 'some blocks must fail the absolute gate');
  assert.ok(r.blocksAboveAbsoluteGate >= r.blocksAboveRelativeGate);
  assert.ok(r.integratedLufs > -20.5 && r.integratedLufs < -19.0);
});

test('silence is not a pass: all-zero input is HOLD with SILENT_PROGRAMME', () => {
  const a = analyzeFixture('silence');
  assert.equal(a.measurable, false);
  assert.equal(a.reasonCode, 'SILENT_PROGRAMME');
});

test('44.1 kHz uses its own coefficients and still lands on -23.0 LUFS', () => {
  const c44 = kWeightingCoefficients(44100);
  const c48 = kWeightingCoefficients(48000);
  assert.notEqual(c44.shelf.b[1], c48.shelf.b[1]);
  const a = analyzeFixture('pass-44k');
  assert.ok(Math.abs(a.metrics.integratedLufs - -23.0) < 0.05);
  assert.ok(Math.abs(a.metrics.truePeakDbtp - -23.0) < 0.1);
});

test('24-bit decoding yields the same loudness as the 16-bit twin', () => {
  const a16 = analyzeFixture('pass-ebu');
  const a24 = analyzeFixture('pass-24bit');
  assert.ok(Math.abs(a24.metrics.integratedLufs - a16.metrics.integratedLufs) < 0.02);
  assert.ok(Math.abs(a24.metrics.truePeakDbtp - a16.metrics.truePeakDbtp) < 0.02);
});

test('diagnostic naive RMS differs from gated loudness and is labelled as such', () => {
  const a = analyzeFixture('tp-burst');
  assert.ok(a.metrics.naiveUngatedRmsLufs !== null);
  assert.ok(Math.abs(a.metrics.naiveUngatedRmsLufs - a.metrics.integratedLufs) > 0.5);
  assert.equal(naiveUngatedRmsLufs([new Float64Array(4), new Float64Array(4)]), null);
});

test('analysis output is JSON-safe (no NaN or Infinity)', () => {
  for (const id of ['gated-intro', 'tp-burst', 'pass-ebu', 'silence', 'short-200ms', 'unsupported-96k']) {
    const a = analyzeFixture(id);
    const round = JSON.parse(JSON.stringify(a));
    assert.deepEqual(round, a);
    const walk = (v) => {
      if (typeof v === 'number') assert.ok(Number.isFinite(v), `${id}: non-finite number`);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(a);
  }
  // Unsupported formats still report what was seen.
  const bad = analyzeFixture('unsupported-96k');
  assert.equal(bad.format.sampleRate, 96000);
  assert.equal(bad.metrics, null);
});

test('empty/encoded input sanity checks throw for programmer errors, not bad audio', () => {
  assert.throws(() => measureLoudness([], 48000), /non-empty/);
  assert.throws(() => measureLoudness([new Float64Array(10), new Float64Array(11)], 48000), /same length/);
  assert.throws(() => channelWeights(3), /Unsupported/);
});
