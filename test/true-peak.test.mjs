import test from 'node:test';
import assert from 'node:assert/strict';
import { OVERSAMPLING, interpolationKernel, measureTruePeak } from '../src/true-peak.mjs';
import { analyzeFixture } from './helpers.mjs';

function sine(seconds, amp, freq, sampleRate = 48000, phase = 0) {
  const n = Math.round(seconds * sampleRate);
  const a = new Float64Array(n);
  for (let i = 0; i < n; i += 1) a[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate + phase);
  return a;
}

test('4x interpolation kernel is normalised, delayed and odd-length', () => {
  assert.equal(OVERSAMPLING, 4);
  for (const phase of [1, 2, 3]) {
    const h = interpolationKernel(phase);
    assert.equal(h.length % 2, 1);
    const sum = h.reduce((s, v) => s + v, 0);
    assert.ok(Math.abs(sum - 1) < 1e-12, `phase ${phase} DC gain ${sum}`);
    // A constant DC signal must be interpolated without level change.
    const half = (h.length - 1) / 2;
    let dc = 0;
    for (let i = 0; i < h.length; i += 1) dc += h[i];
    assert.ok(Math.abs(dc - 1) < 1e-12);
    // The kernel is a delayed sinc: its energy is centred one quarter-sample
    // to the right of the middle tap for phase 1.
    let weighted = 0;
    for (let i = 0; i < h.length; i += 1) weighted += (i - half) * h[i];
    assert.ok(Math.abs(weighted - phase / 4) < 0.02, `phase ${phase} centroid ${weighted}`);
  }
});

test('4x oversampling finds an inter-sample peak that sample peak misses', () => {
  // 12 kHz at 48 kHz = 4 samples per cycle. With a 45 degree phase the samples
  // all land at +/- 0.7071 * amplitude, while the continuous peak is amplitude.
  const sr = 48000;
  const x = sine(0.5, 0.9, 12000, sr, Math.PI / 4);
  const tp = measureTruePeak([x]);
  const expectedSample = 20 * Math.log10(0.9 * Math.SQRT1_2);
  assert.ok(Math.abs(tp.samplePeakDbfs - expectedSample) < 0.05);
  assert.ok(tp.truePeakDbtp > -1.2 && tp.truePeakDbtp < -0.5, `true peak ${tp.truePeakDbtp}`);
  assert.ok(tp.truePeakDbtp - tp.samplePeakDbfs > 2.5, 'true peak should be >2.5 dB above sample peak');
  assert.equal(tp.oversampling, 4);
  assert.match(tp.method, /4x polyphase windowed-sinc/);
});

test('true peak equals sample peak for an aligned low-frequency sine', () => {
  // 48 Hz = exactly 1000 samples per cycle: the sample grid hits the crest.
  const x = sine(1, 0.5, 48, 48000);
  const tp = measureTruePeak([x]);
  assert.ok(Math.abs(tp.samplePeakDbfs - -6.0206) < 0.01);
  assert.ok(Math.abs(tp.truePeakDbtp - tp.samplePeakDbfs) < 0.05);
});

test('true peak is never below sample peak and works per channel', () => {
  const quiet = sine(0.5, 0.1, 1000);
  const hot = sine(0.5, 0.8, 1000);
  const tp = measureTruePeak([quiet, hot]);
  assert.ok(tp.truePeakLinear >= tp.samplePeakLinear);
  assert.ok(Math.abs(tp.samplePeakDbfs - 20 * Math.log10(0.8)) < 0.05);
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

test('tp-burst: sample peak "passes" -1 dBTP but 4x true peak does not', () => {
  const a = analyzeFixture('tp-burst');
  const m = a.metrics;
  assert.ok(m.samplePeakDbfs > -4.0 && m.samplePeakDbfs < -3.8, `sample peak ${m.samplePeakDbfs}`);
  assert.ok(m.truePeakDbtp > -1.0 && m.truePeakDbtp < -0.6, `true peak ${m.truePeakDbtp}`);
  assert.ok(m.truePeakDbtp - m.samplePeakDbfs > 2.9);
  assert.ok(m.truePeakDbtp > -1.0, 'a sample-peak-only check would wrongly allow this');
  assert.equal(m.oversampling, 4);
  assert.match(m.truePeakMethod, /4x/);
});

test('gated-intro true peak is far below the ceiling', () => {
  const m = analyzeFixture('gated-intro').metrics;
  assert.ok(m.truePeakDbtp < -10);
  assert.ok(Math.abs(m.truePeakDbtp - m.samplePeakDbfs) < 0.1);
});

test('true-peak dBTP follows 20*log10 of the linear peak', () => {
  const x = sine(0.25, 0.25, 1000);
  const tp = measureTruePeak([x]);
  const expect = 20 * Math.log10(tp.truePeakLinear);
  assert.ok(Math.abs(tp.truePeakDbtp - expect) < 1e-12);
  assert.ok(Math.abs(tp.samplePeakDbfs - 20 * Math.log10(0.25)) < 0.01);
});
