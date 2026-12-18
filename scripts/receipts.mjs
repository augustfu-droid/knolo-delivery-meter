#!/usr/bin/env node
/**
 * Recorded `knolo receipt verify` / `knolo receipt cite` evidence and negative
 * controls.
 *
 *   node scripts/receipts.mjs
 *
 * For each of the five redacted bundles: verify against evidence/skills.v5,
 * cite against it, and check the exact fields the pack README promises.
 * Negative controls (all in a temp dir, never touching evidence/):
 *   - changed query text            -> verify exits non-zero
 *   - changed queryResult objectId  -> verify exits non-zero
 *   - changed hitCount              -> verify exits non-zero
 *   - changed policy                -> verify exits non-zero
 *   - changed principal             -> verify exits non-zero
 *   - changed image pack byte       -> verify exits non-zero
 * Writes evidence/receipt-check.json. Exits non-zero if any positive or
 * negative control does not behave as expected.
 */

import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EVIDENCE, RECEIPTS_DIR, assert, compactError, loadPins, readJson, runKnolo, sha256File, writeJson } from './lib.mjs';
import { RULES } from '../src/queries.mjs';

function runVerify(bundlePath, packPath, extra = []) {
  const r = runKnolo('cli', ['receipt', 'verify', bundlePath, '--pack', packPath, ...extra]);
  let out = null;
  try {
    out = r.stdout ? JSON.parse(r.stdout) : null;
  } catch {
    out = null;
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, output: out };
}

function runCite(bundlePath, packPath) {
  const r = runKnolo('cli', ['receipt', 'cite', bundlePath, '--pack', packPath]);
  let out = null;
  try {
    out = r.stdout ? JSON.parse(r.stdout) : null;
  } catch {
    out = null;
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, output: out };
}

function main() {
  const pin = loadPins();
  const packPath = path.join(EVIDENCE, 'skills.v5');
  const report = {
    schema: 'delivery-meter-receipt-check-v1',
    checkedAt: new Date().toISOString(),
    pin: { byteSha256: pin.sha256, stateRoot: pin.stateRoot },
    commands: {
      verify: 'node node_modules/@knolo/cli/bin/knolo.mjs receipt verify evidence/receipts/<rule>.receipt.json --pack evidence/skills.v5',
      cite: 'node node_modules/@knolo/cli/bin/knolo.mjs receipt cite evidence/receipts/<rule>.receipt.json --pack evidence/skills.v5',
    },
    verify: [],
    cite: [],
    negatives: [],
  };

  for (const rule of RULES) {
    const bundlePath = path.join(RECEIPTS_DIR, `${rule.skill}.receipt.json`);
    const bundle = readJson(bundlePath);
    assert(bundle.receipt.query === rule.query, `${rule.skill}: bundle query does not match the query map`);

    const v = runVerify(bundlePath, packPath);
    assert(v.status === 0 && v.output, `${rule.skill}: receipt verify failed: ${compactError(v.stdout, v.stderr)}`);
    const vo = v.output;
    assert(vo.ok === true, `${rule.skill}: verify ok is not true`);
    assert(vo.version === 'knolo-receipt-bundle-v1', `${rule.skill}: verify version`);
    assert(vo.type === 'openclaw-knolo-query-v1', `${rule.skill}: verify type`);
    assert(vo.integrity === 'record-and-replay', `${rule.skill}: verify integrity`);
    assert(vo.decision === 'allow', `${rule.skill}: verify decision is not allow`);
    assert(vo.byteSha256 === pin.sha256, `${rule.skill}: verify byteSha256 does not match pin`);
    assert(vo.stateRoot === pin.stateRoot, `${rule.skill}: verify stateRoot does not match pin`);
    assert(vo.principal === 'box:reader', `${rule.skill}: verify principal`);
    assert(vo.redactedCaller === true, `${rule.skill}: verify redactedCaller is not true`);
    report.verify.push({ ruleId: rule.ruleId, skill: rule.skill, file: `evidence/receipts/${rule.skill}.receipt.json`, exitCode: v.status, output: vo });

    const c = runCite(bundlePath, packPath);
    assert(c.status === 0 && c.output, `${rule.skill}: receipt cite failed: ${compactError(c.stdout, c.stderr)}`);
    const co = c.output;
    const expectedBundleSha = `sha256-${sha256File(bundlePath)}`;
    assert(co.version === 'knolo-verified-answer-v1', `${rule.skill}: cite version`);
    assert(co.bundleSha256 === expectedBundleSha, `${rule.skill}: cite bundleSha256 != sha256 of bundle file`);
    assert(co.pack.byteSha256 === pin.sha256, `${rule.skill}: cite byteSha256 does not match pin`);
    assert(co.pack.stateRoot === pin.stateRoot, `${rule.skill}: cite stateRoot does not match pin`);
    report.cite.push({
      ruleId: rule.ruleId,
      skill: rule.skill,
      file: `evidence/receipts/${rule.skill}.receipt.json`,
      fileSha256: sha256File(bundlePath),
      exitCode: c.status,
      output: co,
    });
    console.log(`${rule.ruleId} ${rule.skill.padEnd(20)} verify=ok cite=${co.bundleSha256.slice(0, 24)}…`);
  }

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'knolo-dm-negative-'));
  const baseBundlePath = path.join(RECEIPTS_DIR, `${RULES[0].skill}.receipt.json`);
  const baseBundle = readJson(baseBundlePath);
  let negativeFailures = 0;

  const expectNonZero = (name, description, result) => {
    const passed = result.status !== 0;
    if (!passed) negativeFailures += 1;
    report.negatives.push({
      name,
      description,
      expected: 'verify exits non-zero',
      exitCode: result.status,
      passed,
      stderr: (result.stderr ?? '').trim().slice(0, 500),
      stdout: (result.stdout ?? '').trim().slice(0, 500),
    });
    console.log(`${passed ? 'ok  ' : 'FAIL'} negative ${name} -> exit ${result.status}`);
  };

  try {
    const writeMutated = (name, mutate) => {
      const copy = structuredClone(baseBundle);
      mutate(copy);
      const file = path.join(tmp, `${name}.receipt.json`);
      writeFileSync(file, `${JSON.stringify(copy, null, 2)}\n`);
      return file;
    };

    expectNonZero(
      'tampered-query-text',
      'Change the human-readable query to an unrelated question; the plan no longer matches.',
      runVerify(
        writeMutated('tampered-query-text', (b) => {
          b.receipt.query = 'unrelated delivery question';
        }),
        packPath
      )
    );

    expectNonZero(
      'tampered-query-result',
      'Change the first hit objectId inside the replayed queryResult.',
      runVerify(
        writeMutated('tampered-query-result', (b) => {
          const id = b.receipt.queryResult.hits[0].objectId;
          b.receipt.queryResult.hits[0].objectId = id.slice(0, -1) + (id.endsWith('0') ? '1' : '0');
        }),
        packPath
      )
    );

    expectNonZero(
      'tampered-hit-count',
      'Increment hitCount so it no longer agrees with the allowed hits.',
      runVerify(
        writeMutated('tampered-hit-count', (b) => {
          b.receipt.hitCount += 1;
        }),
        packPath
      )
    );

    expectNonZero(
      'tampered-policy',
      'Change the policy to default allow; the policy root no longer matches the image.',
      runVerify(
        writeMutated('tampered-policy', (b) => {
          b.policy.default = 'allow';
          b.policy.rules = [];
        }),
        packPath
      )
    );

    expectNonZero(
      'tampered-principal',
      'Change the bundle principal; the authorization no longer matches.',
      runVerify(
        writeMutated('tampered-principal', (b) => {
          b.principal = 'intruder:reader';
        }),
        packPath
      )
    );

    const badPack = path.join(tmp, 'skills-changed.v5');
    copyFileSync(packPath, badPack);
    const raw = readFileSync(badPack);
    raw[5000] = raw[5000] ^ 0x01;
    writeFileSync(badPack, raw);
    expectNonZero(
      'changed-pack-byte',
      'Flip one byte of a copy of the image; verify must reject the pack digest.',
      runVerify(baseBundlePath, badPack)
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  report.summary = {
    verifyCount: report.verify.length,
    citeCount: report.cite.length,
    negativeCount: report.negatives.length,
    negativeFailures,
    allPassed: negativeFailures === 0,
  };

  writeJson(path.join(EVIDENCE, 'receipt-check.json'), report);
  console.log(`\nWrote evidence/receipt-check.json (${report.verify.length} verify, ${report.cite.length} cite, ${report.negatives.length} negatives).`);
  if (negativeFailures > 0) {
    console.error(`${negativeFailures} negative control(s) did not fail as expected.`);
    process.exit(1);
  }
}

try {
  main();
} catch (error) {
  console.error(`receipts failed: ${error.stack ?? error.message}`);
  process.exit(1);
}
