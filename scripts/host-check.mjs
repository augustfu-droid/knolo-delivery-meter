#!/usr/bin/env node
/**
 * Host-side gate for decision evidence.
 *
 *   node scripts/host-check.mjs
 *
 * A receipt verifies that a query was run and what the image said. It does
 * NOT say the query is the right rule, that the target is the right target,
 * that the measured file is the requested fixture, or that PASS is justified.
 * This module is a small example host policy that refuses those cases:
 *
 *   1. the target must exist;
 *   2. the submitted decision must equal re-measuring the requested fixture
 *      against the requested target (measurement is the meter's job);
 *   3. every one of the five rule cards must be cited with a valid receipt
 *      bundle whose pack pin matches the image and whose query matches the
 *      rule's recorded query (a gating receipt alone cannot authorize a pass);
 *   4. the target-scoped delivery-targets receipt must have been collected
 *      for the requested target (the EBU receipt is refused for ATSC);
 *   5. bundle bytes are re-verified with `knolo receipt verify` (tamper fails).
 *
 * It writes evidence/host-check.json with the expected and actual outcome of
 * each case. All negative controls are executable here and in the tests.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EVIDENCE,
  RECEIPTS_DIR,
  ROOT,
  assert,
  compactError,
  loadPins,
  readJson,
  runKnolo,
  writeJson,
} from './lib.mjs';
import { RULES, RULE_IDS } from '../src/queries.mjs';
import { analyzeWavBuffer } from '../src/analyze.mjs';
import { decideDelivery, getTarget } from '../src/decision.mjs';

const MANIFEST = readJson(path.join(ROOT, 'fixtures', 'manifest.json'));

function fingerprint(decided) {
  return {
    decision: decided.decision,
    reasonCodes: decided.reasonCodes,
    targetId: decided.target?.id ?? null,
    integratedLufs: decided.measurement?.integratedLufs ?? null,
    truePeakDbtp: decided.measurement?.truePeakDbtp ?? null,
    samplePeakDbfs: decided.measurement?.samplePeakDbfs ?? null,
  };
}

function fixtureDecision(fixtureId, targetId) {
  const fixture = MANIFEST.fixtures.find((f) => f.id === fixtureId);
  if (!fixture) return { error: `unknown fixture ${fixtureId}` };
  const bytes = readFileSync(path.join(ROOT, fixture.file));
  return { fixture, decided: decideDelivery(analyzeWavBuffer(bytes), targetId) };
}

function verifyBundle(bundlePath, packPath, cache) {
  if (cache && cache.has(bundlePath)) return cache.get(bundlePath);
  const r = runKnolo('cli', ['receipt', 'verify', bundlePath, '--pack', packPath]);
  let out = null;
  try {
    out = r.stdout ? JSON.parse(r.stdout) : null;
  } catch {
    out = null;
  }
  const value = { status: r.status, output: out, stderr: r.stderr };
  if (cache) cache.set(bundlePath, value);
  return value;
}

/**
 * Evaluate one host request. Returns { accepted, code, detail, checks }.
 */
export function checkHostRequest(request, context) {
  const { packPath, queryMap, pin, cache } = context;
  const checks = [];
  const refuse = (code, detail) => ({ accepted: false, code, detail, checks });
  const allow = (detail = 'all host gates passed') => ({ accepted: true, code: 'ACCEPT', detail, checks });

  if (!request || typeof request !== 'object') return refuse('REQUEST_INVALID', 'request must be an object');
  if (!request.target) return refuse('TARGET_REQUIRED', 'request has no delivery target; the host will not assume one');
  const target = getTarget(request.target);
  if (!target) return refuse('UNKNOWN_TARGET', `unknown delivery target ${request.target}`);

  const required = queryMap.rules;
  if (!Array.isArray(required) || required.length !== RULE_IDS.length) {
    return refuse('QUERY_MAP_INVALID', 'query map does not describe all five rules');
  }

  // 2. The decision must be the meter's result for this exact fixture/target.
  const { fixture, decided, error } = fixtureDecision(request.fixture, request.target);
  if (error) return refuse('FIXTURE_UNKNOWN', error);
  if (!request.decision || typeof request.decision !== 'object') {
    return refuse('DECISION_REQUIRED', 'request has no decision report to check');
  }
  const expectedFp = fingerprint(decided);
  const claimedFp = fingerprint(request.decision);
  if (JSON.stringify(expectedFp) !== JSON.stringify(claimedFp)) {
    return refuse(
      'DECISION_MISMATCH',
      `submitted decision does not match remeasuring ${request.fixture} for ${request.target}: ` +
        `claimed ${JSON.stringify(claimedFp)}, measured ${JSON.stringify(expectedFp)}`
    );
  }
  checks.push({ gate: 'decision', ok: true, fixture: request.fixture, target: request.target, decision: decided.decision });

  // 3. Every rule must be cited. A single gating receipt is not enough.
  const citations = request.citations ?? {};
  const missing = RULE_IDS.filter((id) => typeof citations[id] !== 'string' || citations[id].length === 0);
  if (missing.length > 0) {
    return refuse(
      'EVIDENCE_INCOMPLETE',
      `missing required rule receipts: ${missing.join(', ')}. A receipt for one rule cannot authorize a pass.`
    );
  }

  // 4/5. Verify each bundle and bind it to the expected rule and target.
  for (const rule of required) {
    const bundlePath = path.resolve(ROOT, citations[rule.ruleId]);
    const relBundle = path.relative(ROOT, bundlePath);
    const bundleLabel = relBundle.startsWith('..') || path.isAbsolute(relBundle) ? `<temp copy>/${path.basename(bundlePath)}` : relBundle;
    let bundle;
    try {
      bundle = readJson(bundlePath);
    } catch {
      return refuse('BUNDLE_INVALID', `${rule.ruleId}: receipt bundle is missing or not JSON`);
    }
    const v = verifyBundle(bundlePath, packPath, cache);
    if (v.status !== 0 || !v.output || v.output.ok !== true) {
      return refuse(
        'BUNDLE_INVALID',
        `${rule.ruleId}: knolo receipt verify rejected ${bundleLabel}: ${compactError('', v.stderr, 300)}`
      );
    }
    if (v.output.byteSha256 !== pin.sha256 || v.output.stateRoot !== pin.stateRoot) {
      return refuse('PIN_MISMATCH', `${rule.ruleId}: verified bundle pin does not equal the current pack pin`);
    }
    if (v.output.decision !== 'allow' || v.output.type !== 'openclaw-knolo-query-v1') {
      return refuse('BUNDLE_INVALID', `${rule.ruleId}: bundle is not an allowed query receipt`);
    }
    if (bundle?.receipt?.query !== rule.query) {
      return refuse(
        'RULE_MISMATCH',
        `${rule.ruleId}: cited bundle was collected with query "${bundle?.receipt?.query}", expected "${rule.query}" for ${rule.skill}`
      );
    }
    if (Array.isArray(rule.targetScope) && rule.targetScope.length > 0 && !rule.targetScope.includes(target.id)) {
      return refuse(
        'TARGET_MISMATCH',
        `${rule.ruleId}: receipt query "${rule.query}" was collected for ${rule.targetScope.join('/')}, not ${target.id}. A valid receipt for one target cannot authorize another.`
      );
    }
    checks.push({ gate: `rule-${rule.ruleId}`, ok: true, skill: rule.skill, query: rule.query, bundle: citations[rule.ruleId] });
  }

  return allow(`host accepted ${decided.decision} for ${request.fixture} against ${target.id} with ${RULE_IDS.length}/${RULE_IDS.length} verified rule receipts`);
}

function buildCases() {
  const bundle = (skill) => path.join(RECEIPTS_DIR, `${skill}.receipt.json`);
  const allCitations = Object.fromEntries(RULES.map((r) => [r.ruleId, bundle(r.skill)]));
  const cite = (rule) => bundle(RULES.find((r) => r.ruleId === rule).skill);
  const decisionOf = (fixture, target) => fixtureDecision(fixture, target).decided;

  const cases = [];
  const add = (id, description, request, expected) => cases.push({ id, description, request, expected });

  add(
    'accept-valid-ebu-pass',
    'A complete, pin-matching five-rule receipt set plus the correct meter verdict for pass-ebu/ebu is accepted.',
    { fixture: 'pass-ebu', target: 'ebu', decision: decisionOf('pass-ebu', 'ebu'), citations: allCitations },
    { accepted: true, code: 'ACCEPT' }
  );

  add(
    'refuse-wrong-target',
    'The same valid receipt set was collected for an EBU target request and is refused for an ATSC request.',
    { fixture: 'pass-ebu', target: 'atsc', decision: decisionOf('pass-ebu', 'atsc'), citations: allCitations },
    { accepted: false, code: 'TARGET_MISMATCH' }
  );

  add(
    'refuse-wrong-rule',
    'A valid true-peak receipt is cited where the integrated-loudness rule is required.',
    {
      fixture: 'pass-ebu',
      target: 'ebu',
      decision: decisionOf('pass-ebu', 'ebu'),
      citations: { ...allCitations, R2: cite('R3') },
    },
    { accepted: false, code: 'RULE_MISMATCH' }
  );

  add(
    'refuse-gating-receipt-alone',
    'A valid receipt for the gating rule alone cannot authorize a pass: four required rule receipts are missing.',
    {
      fixture: 'pass-ebu',
      target: 'ebu',
      decision: decisionOf('pass-ebu', 'ebu'),
      citations: { R2: cite('R2') },
    },
    { accepted: false, code: 'EVIDENCE_INCOMPLETE' }
  );

  add(
    'refuse-missing-target',
    'No target was supplied; the host refuses rather than picking a default profile.',
    {
      fixture: 'pass-ebu',
      target: null,
      decision: decisionOf('pass-ebu', null),
      citations: allCitations,
    },
    { accepted: false, code: 'TARGET_REQUIRED' }
  );

  add(
    'refuse-decision-from-other-fixture',
    'A valid five-rule bundle set presented with the PASS verdict measured for pass-ebu, but the request names tp-burst; the host re-measures and refuses.',
    {
      fixture: 'tp-burst',
      target: 'ebu',
      decision: decisionOf('pass-ebu', 'ebu'),
      citations: allCitations,
    },
    { accepted: false, code: 'DECISION_MISMATCH' }
  );

  add(
    'refuse-silent-file-as-pass',
    'A silent 1 s file claimed as PASS is refused because remeasuring yields HOLD/SILENT_PROGRAMME.',
    {
      fixture: 'silence',
      target: 'ebu',
      decision: { decision: 'PASS', reasonCodes: ['PASS'], target: { id: 'ebu' } },
      citations: allCitations,
    },
    { accepted: false, code: 'DECISION_MISMATCH' }
  );

  return cases;
}

export function runHostChecks(options = {}) {
  const pin = loadPins();
  const queryMap = readJson(path.join(EVIDENCE, 'query-map.json'));
  assert(queryMap.pin.byteSha256 === pin.sha256 && queryMap.pin.stateRoot === pin.stateRoot, 'query-map pin does not match the pack pin');
  const packPath = path.join(EVIDENCE, 'skills.v5');
  const cache = new Map();
  const context = { packPath, queryMap, pin, cache };
  const cases = buildCases();
  const results = [];
  let failed = 0;

  // Tampered-bundle case is constructed in a temp dir.
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'knolo-dm-host-'));
  try {
    const original = readJson(path.join(RECEIPTS_DIR, 'delivery-targets.receipt.json'));
    const tampered = structuredClone(original);
    tampered.receipt.query = 'unrelated delivery question';
    const tamperedPath = path.join(tmp, 'tampered-targets.receipt.json');
    writeFileSync(tamperedPath, `${JSON.stringify(tampered, null, 2)}\n`);
    const decision = fixtureDecision('pass-ebu', 'ebu').decided;
    cases.push({
      id: 'refuse-tampered-bundle',
      description: 'A query-tampered copy of the delivery-targets bundle is refused by receipt verification inside the host gate.',
      request: {
        fixture: 'pass-ebu',
        target: 'ebu',
        decision,
        citations: {
          ...Object.fromEntries(RULES.map((r) => [r.ruleId, path.join(RECEIPTS_DIR, `${r.skill}.receipt.json`)])),
          R1: tamperedPath,
        },
      },
      expected: { accepted: false, code: 'BUNDLE_INVALID' },
    });

    for (const c of cases) {
      const actual = checkHostRequest(c.request, { ...context, cache: new Map(cache) });
      const passed = actual.accepted === c.expected.accepted && actual.code === c.expected.code;
      if (!passed) failed += 1;
      results.push({
        id: c.id,
        description: c.description,
        expected: c.expected,
        actual: { accepted: actual.accepted, code: actual.code, detail: actual.detail },
        passed,
      });
      console.log(
        `${passed ? 'ok  ' : 'FAIL'} ${c.id.padEnd(36)} expected=${c.expected.accepted ? 'accept' : c.expected.code} actual=${actual.accepted ? 'accept' : actual.code}`
      );
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  const report = {
    schema: 'delivery-meter-host-check-v1',
    checkedAt: new Date().toISOString(),
    policy: {
      requiredRules: RULE_IDS,
      targetScopedRules: RULES.filter((r) => Array.isArray(r.targetScope) && r.targetScope.length > 0).map((r) => ({
        ruleId: r.ruleId,
        query: r.query,
        targetScope: r.targetScope,
      })),
      note:
        'Host policy: a decision must match the meter for the requested fixture+target, cite all five rule cards with verified bundles, and use a target-scoped delivery-targets receipt collected for that target. Receipts authenticate retrieval; they do not make a measurement true.',
    },
    summary: { cases: results.length, passed: results.length - failed, failed, allPassed: failed === 0 },
    cases: results,
  };
  if (options.write !== false) {
    writeJson(path.join(EVIDENCE, 'host-check.json'), report);
    console.log(`\nWrote evidence/host-check.json (${results.length - failed}/${results.length} cases passed).`);
  }
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const report = runHostChecks();
    if (!report.summary.allPassed) process.exit(1);
  } catch (error) {
    console.error(`host-check failed: ${error.stack ?? error.message}`);
    process.exit(1);
  }
}
