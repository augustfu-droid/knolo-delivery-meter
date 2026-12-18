import test from 'node:test';
import assert from 'node:assert/strict';
import { readManifest } from './helpers.mjs';

const manifest = readManifest();

test('the committed manifest carries ffmpeg oracle values and tolerances', () => {
  assert.equal(manifest.oracle.name, 'ffmpeg');
  assert.match(manifest.oracle.version, /^9\.0\.1/);
  assert.equal(manifest.oracle.filter, 'ebur128=peak=true');
  assert.equal(manifest.tolerances.integratedLufs, 0.25);
  assert.equal(manifest.tolerances.truePeakDbtp, 0.5);
  const measurable = manifest.fixtures.filter((f) => f.measurable);
  assert.equal(measurable.length, 9);
  for (const f of measurable) {
    assert.ok(f.oracle, `${f.id} has no oracle`);
    assert.ok(Number.isFinite(f.oracle.integratedLufs), `${f.id} oracle I`);
    assert.ok(Number.isFinite(f.oracle.truePeakDbtp), `${f.id} oracle TP`);
  }
  for (const f of manifest.fixtures.filter((x) => !x.measurable)) {
    assert.equal(f.oracle, null, `${f.id} should have no oracle`);
    assert.equal(f.meter, null, `${f.id} should have no meter`);
  }
});

test('the 4x true-peak meter agrees with the ffmpeg ebur128 reference', () => {
  const t = manifest.tolerances;
  const checked = [];
  for (const f of manifest.fixtures.filter((x) => x.measurable)) {
    const dTp = f.meter.truePeakDbtp - f.oracle.truePeakDbtp;
    const dI = f.meter.integratedLufs - f.oracle.integratedLufs;
    assert.ok(
      Math.abs(dTp) <= t.truePeakDbtp,
      `${f.id}: |dTP| = ${Math.abs(dTp).toFixed(3)} dB exceeds ${t.truePeakDbtp} (meter ${f.meter.truePeakDbtp}, ffmpeg ${f.oracle.truePeakDbtp})`
    );
    assert.ok(
      Math.abs(dI) <= t.integratedLufs,
      `${f.id}: |dI| = ${Math.abs(dI).toFixed(3)} LU exceeds ${t.integratedLufs} (meter ${f.meter.integratedLufs}, ffmpeg ${f.oracle.integratedLufs})`
    );
    checked.push(f.id);
  }
  assert.deepEqual(checked.sort(), [
    'dual-mono-tone',
    'gated-intro',
    'guard-band',
    'mono-tone',
    'pass-24bit',
    'pass-44k',
    'pass-atsc',
    'pass-ebu',
    'tp-burst',
  ]);
});

test('the committed oracle anchors actually demonstrate the two traps', () => {
  const gated = manifest.fixtures.find((f) => f.id === 'gated-intro');
  // ffmpeg reads the gated programme near -16, while the naive mean is far lower.
  assert.ok(Math.abs(gated.oracle.integratedLufs - -16.1) < 0.05);
  assert.ok(gated.meter.naiveUngatedRmsLufs < -19.5);
  assert.ok(gated.oracle.integratedLufs - gated.meter.naiveUngatedRmsLufs > 3.0);

  const burst = manifest.fixtures.find((f) => f.id === 'tp-burst');
  assert.ok(Math.abs(burst.oracle.integratedLufs - -15.7) < 0.05);
  assert.ok(Math.abs(burst.oracle.truePeakDbtp - -0.8) < 0.05);
  assert.ok(burst.meter.samplePeakDbfs > -4.0 && burst.meter.samplePeakDbfs < -1.0);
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
    'short-200ms',
    'silence',
    'unsupported-float32',
    'unsupported-96k',
    'unsupported-8bit',
    'unsupported-6ch',
  ]) {
    assert.ok(ids.includes(id), `missing fixture ${id}`);
  }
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
