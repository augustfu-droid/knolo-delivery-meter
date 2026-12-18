import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_GUARD, TARGETS, decideDelivery, getTarget } from '../src/decision.mjs';
import { analyzeFixture, decideFixture, readManifest } from './helpers.mjs';

test('target profiles are pinned and distinct', () => {
  assert.deepEqual(Object.keys(TARGETS).sort(), ['atsc', 'ebu', 'podcast']);
  assert.equal(TARGETS.ebu.targetLufs, -23);
  assert.equal(TARGETS.ebu.toleranceLu, 0.5);
  assert.equal(TARGETS.ebu.truePeakCeilingDbtp, -1);
  assert.equal(TARGETS.atsc.targetLufs, -24);
  assert.equal(TARGETS.atsc.toleranceLu, 2);
  assert.equal(TARGETS.atsc.truePeakCeilingDbtp, -2);
  assert.equal(TARGETS.podcast.targetLufs, -16);
  assert.equal(TARGETS.podcast.toleranceLu, 1);
  assert.equal(TARGETS.podcast.truePeakCeilingDbtp, -1);
  assert.equal(getTarget('nope'), null);
  assert.equal(DEFAULT_GUARD.loudnessLu, 0.1);
  assert.equal(DEFAULT_GUARD.truePeakDb, 0.1);
});

test('every fixture produces the committed expected decision and reason codes', () => {
  const manifest = readManifest();
  for (const f of manifest.fixtures) {
    const verdict = decideFixture(f.id);
    assert.equal(verdict.decision, f.expectedDecision, `${f.id}: decision`);
    assert.deepEqual(verdict.reasonCodes, f.expectedReasonCodes, `${f.id}: reasonCodes`);
    assert.ok(['PASS', 'REJECT', 'HOLD'].includes(verdict.decision));
  }
});

test('gated-intro PASSES podcast while an RMS shortcut would reject it', () => {
  const v = decideFixture('gated-intro', 'podcast');
  assert.equal(v.decision, 'PASS');
  assert.equal(v.checks.loudness.status, 'pass');
  assert.equal(v.checks.truePeak.status, 'pass');
  assert.ok(v.measurement.integratedLufs > -16.5 && v.measurement.integratedLufs < -15.5);
  // If the ungated RMS-equivalent were used, it would be outside -16 +/-1.
  assert.ok(Math.abs(v.measurement.naiveUngatedRmsLufs - -16) > 1.5);
  assert.equal(v.target.id, 'podcast');
});

test('tp-burst REJECTS on true peak only; sample peak alone would pass', () => {
  const v = decideFixture('tp-burst', 'podcast');
  assert.equal(v.decision, 'REJECT');
  assert.deepEqual(v.reasonCodes, ['TRUE_PEAK_OVER_CEILING']);
  assert.equal(v.checks.loudness.status, 'pass');
  assert.equal(v.checks.truePeak.status, 'fail');
  assert.ok(v.measurement.samplePeakDbfs < -1, 'sample peak is below the -1 dBTP ceiling');
  assert.ok(v.measurement.truePeakDbtp > -1, '4x true peak is above the -1 dBTP ceiling');
  assert.ok(v.checks.truePeak.headroomDb < -0.1);
});

test('EBU and ATSC targets disagree on the same file: target selection matters', () => {
  const atscFile = decideFixture('pass-atsc', 'atsc');
  assert.equal(atscFile.decision, 'PASS');
  const atscAsEbu = decideFixture('pass-atsc', 'ebu');
  assert.equal(atscAsEbu.decision, 'REJECT');
  assert.deepEqual(atscAsEbu.reasonCodes, ['LOUDNESS_TOO_LOW']);

  const ebuFile = decideFixture('pass-ebu', 'ebu');
  assert.equal(ebuFile.decision, 'PASS');
  // -23 is also inside the wider ATSC window, and far below its -2 dBTP ceiling.
  assert.equal(decideFixture('pass-ebu', 'atsc').decision, 'PASS');
  // -23 for podcast (-16 +/-1) is a clear low-loudness reject.
  assert.equal(decideFixture('pass-ebu', 'podcast').decision, 'REJECT');
});

test('guard band: a reading inside tolerance but near the limit is HOLD, not PASS', () => {
  const v = decideFixture('guard-band', 'ebu');
  assert.equal(v.decision, 'HOLD');
  assert.deepEqual(v.reasonCodes, ['LOUDNESS_NEAR_LIMIT']);
  assert.equal(v.checks.loudness.status, 'hold');
  assert.equal(v.checks.truePeak.status, 'pass');
  assert.ok(v.checks.loudness.marginLu > -0.1 && v.checks.loudness.marginLu < 0.1);
  // Same measurement, but with the guard disabled, is a pass: the guard is local policy.
  const noGuard = decideDelivery(analyzeFixture('guard-band'), 'ebu', { guardLu: 0, guardDb: 0 });
  assert.equal(noGuard.decision, 'PASS');
});

test('guard band also applies to true peak: a reading within 0.1 dB of the ceiling is HOLD', () => {
  const a = analyzeFixture('pass-ebu');
  // Synthesise a measurement sitting 0.05 dB below the -1 dBTP ceiling.
  const fake = {
    ...a,
    metrics: { ...a.metrics, integratedLufs: -23.0, truePeakDbtp: -1.05 },
  };
  const v = decideDelivery(fake, 'ebu');
  assert.equal(v.decision, 'HOLD');
  assert.deepEqual(v.reasonCodes, ['TRUE_PEAK_NEAR_CEILING']);
  const clear = decideDelivery({ ...fake, metrics: { ...fake.metrics, truePeakDbtp: -1.11 } }, 'ebu');
  assert.equal(clear.decision, 'PASS');
});

test('missing target or unknown target is HOLD, never an assumed default', () => {
  const a = analyzeFixture('pass-ebu');
  for (const target of [null, undefined, '']) {
    const v = decideDelivery(a, target);
    assert.equal(v.decision, 'HOLD');
    assert.equal(v.reasonCodes[0], 'TARGET_REQUIRED');
    assert.equal(v.target, null);
  }
  const unknown = decideDelivery(a, 'spotify');
  assert.equal(unknown.decision, 'HOLD');
  assert.deepEqual(unknown.reasonCodes, ['UNKNOWN_TARGET']);
});

test('format, too-short and silent inputs are HOLD with the original named reason', () => {
  const cases = [
    ['short-200ms', 'PROGRAM_TOO_SHORT'],
    ['silence', 'SILENT_PROGRAMME'],
    ['unsupported-float32', 'UNSUPPORTED_FORMAT'],
    ['unsupported-96k', 'UNSUPPORTED_SAMPLE_RATE'],
    ['unsupported-8bit', 'UNSUPPORTED_BIT_DEPTH'],
    ['unsupported-6ch', 'UNSUPPORTED_CHANNEL_COUNT'],
  ];
  for (const [id, code] of cases) {
    const v = decideFixture(id);
    assert.equal(v.decision, 'HOLD', id);
    assert.equal(v.reasonCodes[0], code, id);
    assert.equal(v.checks.format.status, 'hold');
    assert.equal(v.checks.loudness.status, 'not_evaluated');
    assert.equal(v.checks.truePeak.status, 'not_evaluated');
  }
});

test('REJECT takes precedence over HOLD when one check clearly fails', () => {
  const a = analyzeFixture('pass-ebu');
  // Loudness inside guard band (hold), true peak clearly over the ceiling (fail).
  const v = decideDelivery({ ...a, metrics: { ...a.metrics, integratedLufs: -23.45, truePeakDbtp: 0.5 } }, 'ebu');
  assert.equal(v.decision, 'REJECT');
  assert.deepEqual(v.reasonCodes, ['TRUE_PEAK_OVER_CEILING', 'LOUDNESS_NEAR_LIMIT']);
});

test('verdict is JSON-safe and records its own bounds and guard', () => {
  const v = decideFixture('tp-burst', 'podcast');
  const round = JSON.parse(JSON.stringify(v));
  assert.deepEqual(round, v);
  assert.equal(v.target.targetLufs, -16);
  assert.equal(v.guard.loudnessLu, 0.1);
  assert.equal(v.guard.truePeakDb, 0.1);
  assert.equal(v.checks.loudness.lowerBoundLufs, -17);
  assert.equal(v.checks.loudness.upperBoundLufs, -15);
  const walk = (x) => {
    if (typeof x === 'number') assert.ok(Number.isFinite(x));
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
  };
  walk(v);
});
