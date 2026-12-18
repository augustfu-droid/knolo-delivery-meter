/**
 * Delivery-meter decision layer: target profiles, guard bands and the
 * PASS / REJECT / HOLD verdict.
 *
 * Decision order (see skills/delivery-decision/SKILL.md):
 *   1. format / minimum-duration / silence gate  -> HOLD when not measurable
 *   2. target must be known                      -> HOLD when missing
 *   3. compare gated integrated loudness with the target window
 *   4. compare 4x true peak with the ceiling
 *   5. PASS only when every check passes with margin outside the guard band;
 *      REJECT on a clear breach; HOLD on any near-boundary reading.
 *
 * The guard band is a local policy of this pack (0.1 LU / 0.1 dB by default),
 * not part of BS.1770 or EBU R 128. Thresholds below are the delivery targets,
 * not measured values.
 */

export const TARGETS = Object.freeze({
  ebu: Object.freeze({
    id: 'ebu',
    standard: 'EBU R 128',
    label: 'EBU R 128 broadcast (-23 LUFS, +/-0.5 LU, -1 dBTP)',
    targetLufs: -23,
    toleranceLu: 0.5,
    truePeakCeilingDbtp: -1,
  }),
  atsc: Object.freeze({
    id: 'atsc',
    standard: 'ATSC A/85',
    label: 'ATSC A/85 broadcast (-24 LKFS, +/-2 LU, -2 dBTP)',
    targetLufs: -24,
    toleranceLu: 2,
    truePeakCeilingDbtp: -2,
  }),
  podcast: Object.freeze({
    id: 'podcast',
    standard: 'Common podcast/web convention (not a formal standard)',
    label: 'Podcast / web convention (-16 LUFS, +/-1 LU, -1 dBTP)',
    targetLufs: -16,
    toleranceLu: 1,
    truePeakCeilingDbtp: -1,
  }),
});

import { TRUE_PEAK_UNCERTAINTY_DB } from './true-peak.mjs';

export const DEFAULT_GUARD = Object.freeze({ loudnessLu: 0.1, truePeakDb: 0.1, truePeakUncertaintyDb: TRUE_PEAK_UNCERTAINTY_DB });

export function getTarget(targetId) {
  if (typeof targetId !== 'string') return null;
  // Own-property lookup only: prototype keys such as "constructor",
  // "__proto__" or "toString" must never be accepted as target ids.
  return Object.hasOwn(TARGETS, targetId) ? TARGETS[targetId] : null;
}

function checkLoudness(measuredLufs, target, guardLu) {
  // Round the reported values first so a boundary exactly on the guard is a
  // HOLD, never a floating-point-epsilon PASS.
  const deltaLu = Number((measuredLufs - target.targetLufs).toFixed(3));
  const marginLu = Number((target.toleranceLu - Math.abs(deltaLu)).toFixed(3));
  let status;
  if (marginLu > guardLu) status = 'pass';
  else if (marginLu < -guardLu) status = 'fail';
  else status = 'hold';
  return {
    status,
    measuredLufs,
    targetLufs: target.targetLufs,
    toleranceLu: target.toleranceLu,
    lowerBoundLufs: Number((target.targetLufs - target.toleranceLu).toFixed(3)),
    upperBoundLufs: Number((target.targetLufs + target.toleranceLu).toFixed(3)),
    deltaLu: Number(deltaLu.toFixed(3)),
    marginLu: Number(marginLu.toFixed(3)),
    guardLu,
    reasonCode:
      status === 'pass'
        ? 'LOUDNESS_WITHIN_TOLERANCE'
        : status === 'hold'
          ? 'LOUDNESS_NEAR_LIMIT'
          : deltaLu < 0
            ? 'LOUDNESS_TOO_LOW'
            : 'LOUDNESS_TOO_HIGH',
  };
}

function checkTruePeak(measuredDbtp, target, guardDb, uncertaintyDb) {
  // Conservative decision: add the true-peak uncertainty allowance to the
  // measured value, then compare that upper bound with the ceiling. This
  // makes the effective true-peak margin (uncertainty + guard) wider than the
  // loudness guard so an 8x-grid miss or estimator shortfall cannot PASS a
  // file that is actually over the ceiling.
  const upperBoundDbtp = Number((measuredDbtp + uncertaintyDb).toFixed(3));
  const headroomDb = Number((target.truePeakCeilingDbtp - upperBoundDbtp).toFixed(3));
  const measuredHeadroomDb = Number((target.truePeakCeilingDbtp - measuredDbtp).toFixed(3));
  let status;
  if (headroomDb > guardDb) status = 'pass';
  else if (headroomDb < -guardDb) status = 'fail';
  else status = 'hold';
  return {
    status,
    measuredDbtp,
    upperBoundDbtp,
    uncertaintyDb,
    ceilingDbtp: target.truePeakCeilingDbtp,
    headroomDb: Number(headroomDb.toFixed(3)),
    measuredHeadroomDb,
    guardDb,
    reasonCode:
      status === 'pass'
        ? 'TRUE_PEAK_WITHIN_CEILING'
        : status === 'hold'
          ? 'TRUE_PEAK_NEAR_CEILING'
          : 'TRUE_PEAK_OVER_CEILING',
  };
}

function holdForFormat(analysis, target, guard, reasonCode, summary) {
  return {
    decision: 'HOLD',
    reasonCodes: [reasonCode],
    summary,
    target: target ? { ...target } : null,
    guard: {
      loudnessLu: guard.loudnessLu,
      truePeakDb: guard.truePeakDb,
      truePeakUncertaintyDb: guard.truePeakUncertaintyDb ?? TRUE_PEAK_UNCERTAINTY_DB,
    },
    format: analysis.format ?? null,
    measurement: analysis.metrics ?? null,
    checks: {
      format: { status: 'hold', reasonCode },
      loudness: { status: 'not_evaluated' },
      truePeak: { status: 'not_evaluated' },
    },
  };
}

/**
 * Turn an analysis (from analyzeWavBuffer) plus a target id into a verdict.
 *
 * @param {object} analysis
 * @param {string|null} targetId
 * @param {{loudnessLu?: number, truePeakDb?: number}} [options]
 */
export function decideDelivery(analysis, targetId, options = {}) {
  const guard = {
    loudnessLu: options.guardLu ?? options.loudnessLu ?? DEFAULT_GUARD.loudnessLu,
    truePeakDb: options.guardDb ?? options.truePeakDb ?? DEFAULT_GUARD.truePeakDb,
    truePeakUncertaintyDb:
      options.truePeakUncertaintyDb ?? DEFAULT_GUARD.truePeakUncertaintyDb,
  };
  const target = getTarget(targetId);

  if (!analysis || analysis.measurable !== true) {
    const code = analysis?.reasonCode ?? 'NOT_MEASURED';
    const summary =
      analysis?.reason ??
      'Input was not measurable; the delivery decision is HOLD rather than a guess.';
    return holdForFormat(analysis ?? {}, target, guard, code, summary);
  }

  if (!target) {
    const code = targetId ? 'UNKNOWN_TARGET' : 'TARGET_REQUIRED';
    return holdForFormat(
      analysis,
      target,
      guard,
      code,
      targetId
        ? `Unknown target "${String(targetId)}"; no delivery window was supplied.`
        : 'No delivery target supplied. Pick the target before measuring; a spec is required.'
    );
  }

  const m = analysis.metrics;
  if (
    !m ||
    !Number.isFinite(m.integratedLufs) ||
    !Number.isFinite(m.truePeakDbtp)
  ) {
    return holdForFormat(
      { ...analysis, metrics: null },
      target,
      guard,
      'MEASUREMENT_INVALID',
      'Analysis did not produce finite integrated loudness and true peak; refusing to do arithmetic on it.'
    );
  }
  const loudness = checkLoudness(m.integratedLufs, target, guard.loudnessLu);
  const truePeak = checkTruePeak(m.truePeakDbtp, target, guard.truePeakDb, guard.truePeakUncertaintyDb);

  const failCodes = [];
  const holdCodes = [];
  for (const check of [loudness, truePeak]) {
    if (check.status === 'fail') failCodes.push(check.reasonCode);
    if (check.status === 'hold') holdCodes.push(check.reasonCode);
  }

  let decision;
  let reasonCodes;
  let summary;
  if (failCodes.length > 0) {
    decision = 'REJECT';
    reasonCodes = [...failCodes, ...holdCodes];
    summary = `REJECT: ${failCodes.join(', ')} against ${target.standard}.`;
  } else if (holdCodes.length > 0) {
    decision = 'HOLD';
    reasonCodes = holdCodes;
    summary = `HOLD: measurement is inside the guard band (${holdCodes.join(', ')}); do not ship on this reading.`;
  } else {
    decision = 'PASS';
    reasonCodes = ['PASS'];
    summary = `PASS: gated loudness and 4x true peak are inside ${target.standard} with margin.`;
  }

  return {
    decision,
    reasonCodes,
    summary,
    target: { ...target },
    guard: {
      loudnessLu: guard.loudnessLu,
      truePeakDb: guard.truePeakDb,
      truePeakUncertaintyDb: guard.truePeakUncertaintyDb,
    },
    format: analysis.format,
    measurement: m,
    checks: {
      format: { status: 'pass', reasonCode: 'OK' },
      loudness,
      truePeak,
    },
  };
}
