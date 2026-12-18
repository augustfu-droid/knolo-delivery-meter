import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OVERSAMPLING,
  TRUE_PEAK_BOUNDARY,
  TRUE_PEAK_METHOD,
  TRUE_PEAK_UNCERTAINTY_DB,
  measureTruePeak,
} from '../src/true-peak.mjs';
import { analyzeFixture } from './helpers.mjs';

function sine(seconds, amp, freq, sampleRate = 48000, phase = 0) {
  const n = Math.round(seconds * sampleRate);
  const a = new Float64Array(n);
  for (let i = 0; i < n; i += 1) a[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate + phase);
  return a;
}

test('the estimator is exact 8x FFT interpolation with zero-extension at the boundary', () => {
  assert.equal(OVERSAMPLING, 8);
  assert.equal(TRUE_PEAK_BOUNDARY, 'zero-extension');
  assert.match(TRUE_PEAK_METHOD, /band-limited 8x FFT/);
  assert.equal(TRUE_PEAK_UNCERTAINTY_DB, 0.2);
});

test('8x oversampling finds the inter-sample peak of a 12 kHz tone that sample peak misses', () => {
  // 12 kHz at 48 kHz = 4 samples per cycle; 45 degree phase puts every sample
  // at +/- 0.7071 * amplitude, while the continuous peak is the amplitude.
  const x = sine(0.5, 0.9, 12000, 48000, Math.PI / 4);
  const tp = measureTruePeak([x]);
  const expectedSample = 20 * Math.log10(0.9 * Math.SQRT1_2);
  assert.ok(Math.abs(tp.samplePeakDbfs - expectedSample) < 0.01);
  assert.ok(Math.abs(tp.truePeakDbtp - -0.827) < 0.02, `true peak ${tp.truePeakDbtp}`);
  assert.ok(tp.truePeakDbtp - tp.samplePeakDbfs > 3.0, 'true peak should be >3 dB above sample peak');
  assert.equal(tp.oversampling, 8);
  assert.equal(tp.boundary, 'zero-extension');
  assert.equal(tp.chunked, false);
});

test('true peak equals sample peak for an aligned low-frequency sine', () => {
  const x = sine(1, 0.5, 48, 48000);
  const tp = measureTruePeak([x]);
  assert.ok(Math.abs(tp.samplePeakDbfs - -6.0206) < 0.001);
  assert.ok(Math.abs(tp.truePeakDbtp - tp.samplePeakDbfs) < 0.001);
});

test('true peak is never below sample peak and works per channel', () => {
  const quiet = sine(0.5, 0.1, 1000);
  const hot = sine(0.5, 0.8, 1000);
  const tp = measureTruePeak([quiet, hot]);
  assert.ok(tp.truePeakLinear >= tp.samplePeakLinear);
  assert.ok(Math.abs(tp.samplePeakDbfs - 20 * Math.log10(0.8)) < 0.01);
  assert.ok(tp.truePeakDbtp >= tp.samplePeakDbfs);
});

test('silence yields null dB values, not -Infinity or NaN', () => {
  const tp = measureTruePeak([new Float64Array(100)]);
  assert.equal(tp.samplePeakLinear, 0);
  assert.equal(tp.truePeakLinear, 0);
  assert.equal(tp.samplePeakDbfs, null);
  assert.equal(tp.truePeakDbtp, null);
  assert.ok(JSON.stringify(tp).includes('null'));
});

test('tp-burst: sample peak "passes" -1 dBTP but the 8x true peak does not', () => {
  const a = analyzeFixture('tp-burst');
  const m = a.metrics;
  assert.ok(m.samplePeakDbfs > -4.0 && m.samplePeakDbfs < -3.8, `sample peak ${m.samplePeakDbfs}`);
  assert.ok(m.truePeakDbtp > -0.9 && m.truePeakDbtp < -0.75, `true peak ${m.truePeakDbtp}`);
  assert.ok(m.truePeakDbtp - m.samplePeakDbfs > 3.0);
  assert.ok(m.truePeakDbtp > -1.0, 'a sample-peak-only check would wrongly allow this');
  assert.equal(m.oversampling, 8);
  assert.match(m.truePeakMethod, /8x FFT/);
  assert.equal(m.truePeakBoundary, 'zero-extension');
});

test('wideband noise: the old 4x windowed-sinc under-read is fixed; live matches exact 8x', () => {
  const m = analyzeFixture('wideband-noise').metrics;
  const exact = -19.669;
  assert.ok(Math.abs(m.truePeakDbtp - exact) < 0.01, `wideband TP ${m.truePeakDbtp} vs exact ${exact}`);
  // The old 49-tap 4x estimator returned about -20.386: 0.72 dB below exact.
  assert.ok(m.truePeakDbtp > -19.8, 'must not reproduce the old 0.72 dB under-read');
  assert.ok(m.truePeakDbtp - m.samplePeakDbfs > 6.0);
  assert.equal(m.oversampling, 8);
});

test('near-Nyquist non-zero boundary: zero-extension is an explicit conservative over-read', () => {
  for (const [id, exact] of [
    ['nyq-boundary', -4.284],
    ['nyq-boundary-p118', -3.738],
  ]) {
    const a = analyzeFixture(id);
    const m = a.metrics;
    assert.ok(Math.abs(m.truePeakDbtp - exact) < 0.01, `${id}: ${m.truePeakDbtp}`);
    assert.ok(m.truePeakDbtp > m.samplePeakDbfs + 1.5, `${id}: zero-extension ringing over-reads the sample peak`);
    assert.equal(m.oversampling, 8);
    assert.equal(m.truePeakBoundary, 'zero-extension');
  }
});

test('the chunked long-input path agrees with the full-signal FFT path', () => {
  let s = 12345;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const n = 48000;
  const noise = new Float64Array(n);
  for (let i = 0; i < n; i += 1) noise[i] = (rnd() * 2 - 1) * 0.2;
  const full = measureTruePeak([noise]);
  const chunked = measureTruePeak([noise], { chunkFrames: 4800, context: 2048 });
  assert.equal(chunked.chunked, true);
  assert.ok(
    Math.abs(full.truePeakDbtp - chunked.truePeakDbtp) < 0.02,
    `chunked ${chunked.truePeakDbtp} vs full ${full.truePeakDbtp}`
  );
});

test('true-peak dBTP follows 20*log10 of the linear peak', () => {
  const x = sine(0.25, 0.25, 1000);
  const tp = measureTruePeak([x]);
  const expect = 20 * Math.log10(tp.truePeakLinear);
  assert.ok(Math.abs(tp.truePeakDbtp - expect) < 1e-12);
  assert.ok(Math.abs(tp.samplePeakDbfs - 20 * Math.log10(0.25)) < 0.01);
});

test('gated-intro true peak is far below the ceiling', () => {
  const m = analyzeFixture('gated-intro').metrics;
  assert.ok(m.truePeakDbtp < -10);
  assert.ok(Math.abs(m.truePeakDbtp - m.samplePeakDbfs) < 0.1);
});
