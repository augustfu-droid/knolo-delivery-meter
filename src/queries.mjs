/**
 * The five rule cards and the one distinct retrieval query used for each.
 *
 * The queries are synthetic (no private data) and are also used by
 * scripts/collect.mjs, scripts/receipts.mjs and scripts/host-check.mjs.
 * `targetScope` is a host-side policy: the delivery-targets receipt was
 * retrieved with a query naming EBU R 128, so this evidence bundle is only
 * accepted for an `ebu` request. A receipt for the right rule is not a licence
 * for a different target.
 */

export const RULES = Object.freeze([
  Object.freeze({
    ruleId: 'R1',
    skill: 'delivery-targets',
    query: 'EBU delivery target tolerance',
    targetScope: Object.freeze(['ebu']),
    title: 'Pick the delivery target first',
  }),
  Object.freeze({
    ruleId: 'R2',
    skill: 'integrated-loudness',
    query: 'gated integrated loudness relative gate blocks',
    targetScope: null,
    title: 'Integrated loudness is gated, not RMS',
  }),
  Object.freeze({
    ruleId: 'R3',
    skill: 'true-peak',
    query: 'true peak sample peak oversampling',
    targetScope: null,
    title: 'True peak is not sample peak',
  }),
  Object.freeze({
    ruleId: 'R4',
    skill: 'format-and-channels',
    query: 'PCM WAV channels sample rate bit depth',
    targetScope: null,
    title: 'Format and channel preconditions',
  }),
  Object.freeze({
    ruleId: 'R5',
    skill: 'delivery-decision',
    query: 'PASS REJECT HOLD guard band decision',
    targetScope: null,
    title: 'Decision order and guard band',
  }),
]);

export const RULE_IDS = Object.freeze(RULES.map((r) => r.ruleId));

export function ruleForSkill(skill) {
  return RULES.find((r) => r.skill === skill) ?? null;
}

/** Rules a host requires before it accepts a delivery decision. */
export const REQUIRED_RULE_IDS = RULE_IDS;
