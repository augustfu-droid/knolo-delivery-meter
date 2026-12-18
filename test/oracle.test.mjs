import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeFixture, readManifest } from './helpers.mjs';

const manifest = readManifest();

test('the committed manifest carries live-checkable exact and ffmpeg oracle values and tolerances', () => {
  assert.equal(manifest.oracle.name, 'ffmpeg');
  assert.match(manifest.oracle.version, /^9\.0\.1/);
  assert.equal(manifest.oracle.filter, 'ebur128=peak=true');
  assert.equal(manifest.exactReference.name, 'zero-extended band-limited 8x FFT');
  assert.equal(manifest.exactReference.oversampling, 8);
  assert.equal(manifest.tolerances.integratedLufs, 0.25);
  assert.equal(manifest.tolerances.truePeakExactDbtp, 0.05);
  assert.equal(manifest.tolerances.truePeakFfmpegComparableDbtp, 0.5);

  const measurable = manifest.fixtures.filter((f) => f.measurable);
  assert.equal(measurable.length, 12);
  for (const f of measurable) {
    assert.ok(f.exact, `${f.id} has no exact true-peak reference`);
    assert.ok(Number.isFinite(f.exact.truePeakDbtp), `${f.id} exact TP`);
    assert.equal(f.exact.oversampling, 8);
    assert.equal(f.exact.boundary, 'zero-extension');
    assert.ok(f.oracle, `${f.id} has no ffmpeg oracle`);
    assert.ok(Number.isFinite(f.oracle.integratedLufs), `${f.id} oracle I`);
    assert.ok(Number.isFinite(f.oracle.ffmpegTruePeakDbtp), `${f.id} ffmpeg TP`);
    assert.equal(typeof f.oracle.ffmpegTruePeakComparable, 'boolean');
  }
  for (const f of manifest.fixtures.filter((x) => !x.measurable)) {
    assert.equal(f.oracle, null, `${f.id} should have no oracle`);
    assert.equal(f.exact, null, `${f.id} should have no exact reference`);
    assert.equal(f.meter, null, `${f.id} should have no meter`);
  }
});

test('the LIVE meter (not just the committed manifest) agrees with every oracle', () => {
  const t = manifest.tolerances;
  const checked = [];
  for (const f of manifest.fixtures.filter((x) => x.measurable)) {
    const live = analyzeFixture(f.id);
    assert.equal(live.measurable, true, `${f.id}: live meter says not measurable`);
    // The manifest meter is a recording of this same meter; it must not drift.
    assert.equal(live.metrics.integratedLufs, f.meter.integratedLufs, `${f.id}: live I != manifest meter I`);
    assert.equal(live.metrics.truePeakDbtp, f.meter.truePeakDbtp, `${f.id}: live TP != manifest meter TP`);

    const dI = live.metrics.integratedLufs - f.oracle.integratedLufs;
    assert.ok(
      Math.abs(dI) <= t.integratedLufs,
      `${f.id}: |dI| = ${Math.abs(dI).toFixed(3)} LU exceeds ${t.integratedLufs} (live ${live.metrics.integratedLufs}, ffmpeg ${f.oracle.integratedLufs})`
    );

    const dExact = live.metrics.truePeakDbtp - f.exact.truePeakDbtp;
    assert.ok(
      Math.abs(dExact) <= t.truePeakExactDbtp,
      `${f.id}: |dTP vs exact| = ${Math.abs(dExact).toFixed(3)} dB exceeds ${t.truePeakExactDbtp} (live ${live.metrics.truePeakDbtp}, exact ${f.exact.truePeakDbtp})`
    );

    if (f.oracle.ffmpegTruePeakComparable) {
      const dFf = live.metrics.truePeakDbtp - f.oracle.ffmpegTruePeakDbtp;
      assert.ok(
        Math.abs(dFf) <= t.truePeakFfmpegComparableDbtp,
        `${f.id}: |dTP vs ffmpeg| = ${Math.abs(dFf).toFixed(3)} dB exceeds ${t.truePeakFfmpegComparableDbtp} (live ${live.metrics.truePeakDbtp}, ffmpeg ${f.oracle.ffmpegTruePeakDbtp})`
      );
    }
    checked.push(f.id);
  }
  assert.equal(checked.length, 12);
  assert.equal(new Set(checked).size, 12);
});

test('true-peak oracle covers wideband noise and near-Nyquist boundaries, with honest provenance', () => {
  const byId = Object.fromEntries(manifest.fixtures.map((f) => [f.id, f]));

  const noise = byId['wideband-noise'];
  assert.equal(noise.measurable, true);
  assert.equal(noise.sampleRate, 44100);
  assert.equal(noise.channels, 2);
  assert.equal(noise.durationSec, 10);
  assert.equal(noise.oracle.ffmpegTruePeakComparable, false);
  assert.ok(Math.abs(noise.exact.truePeakDbtp - -19.669) < 0.01);
  // The old 49-tap 4x estimator read about -20.39 here (0.72 dB under): the
  // committed live meter must now be at the exact value, not under it.
  assert.ok(noise.meter.truePeakDbtp > -19.8, `wideband TP ${noise.meter.truePeakDbtp}`);

  const b1 = byId['nyq-boundary'];
  const b2 = byId['nyq-boundary-p118'];
  for (const b of [b1, b2]) {
    assert.equal(b.measurable, true);
    assert.equal(b.bitsPerSample, 24);
    assert.equal(b.sampleRate, 44100);
    assert.equal(b.channels, 1);
    assert.equal(b.oracle.ffmpegTruePeakComparable, false);
    assert.ok(Math.abs(b.oracle.integratedLufs - -5.7) < 0.05);
    // Zero-extension convention: the exact 8x reading is above the sample peak
    // AND above ffmpeg ebur128's edge-attenuated true peak (conservative).
    assert.ok(b.meter.truePeakDbtp > b.meter.samplePeakDbfs + 1.5, `${b.id}: boundary over-read`);
    assert.ok(b.meter.truePeakDbtp > b.oracle.ffmpegTruePeakDbtp + 1.0, `${b.id}: conservative vs ffmpeg`);
    assert.ok(Math.abs(b.oracle.ffmpegTruePeakDbtp - -6.0) < 0.06);
  }
  assert.ok(Math.abs(b1.exact.truePeakDbtp - -4.284) < 0.01);
  assert.ok(Math.abs(b2.exact.truePeakDbtp - -3.738) < 0.01);
  // Spread of the boundary convention vs ffmpeg is measured, not vague.
  assert.ok(b2.meter.truePeakDbtp - b2.oracle.ffmpegTruePeakDbtp > 2.0);
});

test('the committed oracle anchors demonstrate the two traps', () => {
  const gated = manifest.fixtures.find((f) => f.id === 'gated-intro');
  assert.ok(Math.abs(gated.oracle.integratedLufs - -16.1) < 0.05);
  assert.ok(gated.meter.naiveUngatedRmsLufs < -19.5);
  assert.ok(gated.oracle.integratedLufs - gated.meter.naiveUngatedRmsLufs > 3.0);

  const burst = manifest.fixtures.find((f) => f.id === 'tp-burst');
  assert.ok(Math.abs(burst.oracle.integratedLufs - -15.7) < 0.05);
  assert.ok(Math.abs(burst.oracle.ffmpegTruePeakDbtp - -0.8) < 0.05);
  assert.ok(burst.meter.samplePeakDbfs > -4.0 && burst.meter.samplePeakDbfs < -1.0);
  assert.ok(burst.meter.truePeakDbtp > -1.0);
  assert.ok(Math.abs(burst.meter.truePeakDbtp - burst.exact.truePeakDbtp) < 0.01);
});

test('measured fixtures include both 16-bit, 24-bit, 44.1 kHz and 48 kHz coverage', () => {
  const measurable = manifest.fixtures.filter((f) => f.measurable);
  assert.ok(measurable.some((f) => f.bitsPerSample === 24));
  assert.ok(measurable.some((f) => f.sampleRate === 44100));
  assert.ok(measurable.some((f) => f.sampleRate === 48000));
  assert.ok(measurable.some((f) => f.channels === 1));
  assert.ok(measurable.some((f) => f.channels === 2));
  const ids = manifest.fixtures.map((f) => f.id);
  for (const id of [
    'gated-intro',
    'tp-burst',
    'mono-tone',
    'dual-mono-tone',
    'pass-ebu',
    'pass-atsc',
    'pass-24bit',
    'pass-44k',
    'guard-band',
    'wideband-noise',
    'nyq-boundary',
    'nyq-boundary-p118',
    'short-200ms',
    'silence',
    'unsupported-float32',
    'unsupported-96k',
    'unsupported-8bit',
    'unsupported-6ch',
  ]) {
    assert.ok(ids.includes(id), `missing fixture ${id}`);
  }
  assert.equal(manifest.fixtures.length, 18);
});

test('tests do not shell out to ffmpeg; only scripts/oracle.mjs does', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { ROOT } = await import('./helpers.mjs');
  for (const name of readdirSync(join(ROOT, 'test'))) {
    if (name === 'oracle.test.mjs' || name === 'helpers.mjs') continue;
    const text = readFileSync(join(ROOT, 'test', name), 'utf8');
    assert.ok(!/child_process|spawnSync|execFileSync/.test(text), `${name} must not invoke ffmpeg or spawn a process`);
  }
  for (const name of ['wav.mjs', 'loudness.mjs', 'true-peak.mjs', 'decision.mjs', 'analyze.mjs']) {
    const text = readFileSync(join(ROOT, 'src', name), 'utf8');
    assert.ok(!/child_process|spawnSync|execFileSync/.test(text), `src/${name} must not spawn`);
  }
});
