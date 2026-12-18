import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EVIDENCE,
  RECEIPTS_DIR,
  ROOT,
  loadPins,
  readJson,
  runCmd,
  runKnolo,
  sha256File,
} from '../scripts/lib.mjs';
import { runHostChecks } from '../scripts/host-check.mjs';
import { RULES } from '../src/queries.mjs';

// The committed pin is frozen in the README and in these assertions.
// Changing any skill text or card count must change this pin deliberately.
const PIN = {
  sha256: '10015c8e588b7cc7f83cca212fcbb1b47a26eade4d58e928d89c2d92ec211bb5',
  stateRoot: 'sha256-869ceb51290d931c73193c20615f93a7bd4d49dbb4ab29f8ab646f21d96f4078',
  sourceDigest: '937ed1946872d084b483eff334844863e1ad029729d3539224bda80b116fbc99',
  bytes: 30403,
  chunks: 25,
};

test('committed pin, image, export report and build metadata agree', () => {
  const pin = loadPins();
  assert.equal(pin.sha256, PIN.sha256);
  assert.equal(pin.stateRoot, PIN.stateRoot);
  assert.equal(pin.sourceDigest, PIN.sourceDigest);
  assert.equal(pin.bytes, PIN.bytes);
  assert.equal(pin.chunks, PIN.chunks);
  assert.equal(pin.report.license, 'Apache-2.0');
  assert.deepEqual(pin.report.findings, []);
  assert.deepEqual(pin.report.overrides, []);
  assert.deepEqual(pin.report.confirmations, []);
  assert.equal(pin.report.images.length, 1);
  assert.equal(pin.report.images[0].path, 'evidence/skills.v5');
  assert.equal(sha256File(path.join(EVIDENCE, 'skills.v5')), PIN.sha256);
  const policy = readJson(path.join(EVIDENCE, 'policy.json'));
  assert.equal(policy.version, 1);
  assert.equal(policy.default, 'deny');
  assert.ok(policy.rules.some((r) => r.action === 'query' && r.effect === 'allow'));

  const build = readJson(path.join(EVIDENCE, 'build.json'));
  assert.equal(build.pin.sha256, PIN.sha256);
  assert.equal(build.pin.stateRoot, PIN.stateRoot);
  assert.equal(build.boxVerify.ok, true);
  assert.equal(build.boxVerify.strict, true);
  assert.equal(build.knoloVerify.verified, true);
  assert.equal(build.packages['@knolo/cli'], '6.2.12');
  assert.equal(build.packages['@knolo/box'], '0.1.3');
  assert.equal(build.packages['@knolo/mcp'], '0.2.5');
  assert.equal(build.packages['@knolo/core'], '6.2.6');
  assert.match(build.isolation, /temp HOME/i);
});

test('knolo verify accepts the committed image and reports the pinned stateRoot', () => {
  const r = runKnolo('cli', ['verify', path.join(EVIDENCE, 'skills.v5')]);
  assert.equal(r.status, 0);
  assert.equal(r.json?.verified, true);
  assert.equal(r.json?.format, 'v5-knowledge-image');
  assert.equal(r.json?.stateRoot, PIN.stateRoot);
});

test('five redacted receipt bundles match the pin, the query map and the recorded verify/cite output', () => {
  const map = readJson(path.join(EVIDENCE, 'query-map.json'));
  assert.equal(map.rules.length, 5);
  assert.equal(map.pin.byteSha256, PIN.sha256);
  assert.equal(map.pin.stateRoot, PIN.stateRoot);
  assert.deepEqual(map.rules.map((r) => r.ruleId), ['R1', 'R2', 'R3', 'R4', 'R5']);
  assert.deepEqual(map.rules.map((r) => r.skill), RULES.map((r) => r.skill));

  const check = readJson(path.join(EVIDENCE, 'receipt-check.json'));
  assert.equal(check.summary.allPassed, true);
  assert.equal(check.verify.length, 5);
  assert.equal(check.cite.length, 5);
  assert.ok(check.negatives.length >= 6);
  assert.ok(check.negatives.every((n) => n.passed === true && n.exitCode !== 0));

  for (const rule of RULES) {
    const file = path.join(RECEIPTS_DIR, `${rule.skill}.receipt.json`);
    const bundle = readJson(file);
    assert.equal(bundle.version, 'knolo-receipt-bundle-v1');
    assert.equal(bundle.type, 'openclaw-knolo-query-v1');
    assert.equal(bundle.pack.byteSha256, PIN.sha256);
    assert.equal(bundle.pack.stateRoot, PIN.stateRoot);
    assert.equal(bundle.redacted.caller, true);
    assert.equal(bundle.receipt.query, rule.query);
    assert.equal(bundle.receipt.caller, undefined);
    assert.equal(bundle.receipt.recordDigest, undefined);
    assert.equal(bundle.receipt.imageId, 'skills');
    assert.match(bundle.receipt.receiptId, /^qr_[a-f0-9]{24}$/);
    assert.equal(map.rules.find((r) => r.ruleId === rule.ruleId).receiptId, bundle.receipt.receiptId);
    assert.equal(map.rules.find((r) => r.ruleId === rule.ruleId).query, rule.query);

    const v = check.verify.find((x) => x.ruleId === rule.ruleId);
    assert.equal(v.exitCode, 0);
    assert.equal(v.output.ok, true);
    assert.equal(v.output.version, 'knolo-receipt-bundle-v1');
    assert.equal(v.output.type, 'openclaw-knolo-query-v1');
    assert.equal(v.output.integrity, 'record-and-replay');
    assert.equal(v.output.decision, 'allow');
    assert.equal(v.output.byteSha256, PIN.sha256);
    assert.equal(v.output.stateRoot, PIN.stateRoot);
    assert.equal(v.output.redactedCaller, true);

    const c = check.cite.find((x) => x.ruleId === rule.ruleId);
    assert.equal(c.exitCode, 0);
    assert.equal(c.output.version, 'knolo-verified-answer-v1');
    assert.equal(c.output.bundleSha256, `sha256-${sha256File(file)}`);
    assert.equal(c.output.bundleSha256, c.output.bundleSha256.toLowerCase());
    assert.equal(c.output.pack.byteSha256, PIN.sha256);
    assert.equal(c.output.pack.stateRoot, PIN.stateRoot);
  }
  assert.deepEqual(readdirSync(RECEIPTS_DIR).sort(), RULES.map((r) => `${r.skill}.receipt.json`).sort());
});

test('host gate executes the negative controls (wrong target, wrong rule, gating only, other fixture, tamper)', () => {
  const report = runHostChecks({ write: false });
  assert.equal(report.summary.allPassed, true);
  assert.equal(report.summary.failed, 0);
  assert.equal(report.summary.cases, 8);
  const byId = Object.fromEntries(report.cases.map((c) => [c.id, c]));
  assert.equal(byId['accept-valid-ebu-pass'].actual.accepted, true);
  assert.equal(byId['refuse-wrong-target'].actual.code, 'TARGET_MISMATCH');
  assert.equal(byId['refuse-wrong-rule'].actual.code, 'RULE_MISMATCH');
  assert.equal(byId['refuse-gating-receipt-alone'].actual.code, 'EVIDENCE_INCOMPLETE');
  assert.equal(byId['refuse-missing-target'].actual.code, 'TARGET_REQUIRED');
  assert.equal(byId['refuse-decision-from-other-fixture'].actual.code, 'DECISION_MISMATCH');
  assert.equal(byId['refuse-silent-file-as-pass'].actual.code, 'DECISION_MISMATCH');
  assert.equal(byId['refuse-tampered-bundle'].actual.code, 'BUNDLE_INVALID');
  for (const c of report.cases) assert.equal(c.passed, true, c.id);
});

test('tampered query and changed pack make knolo receipt verify exit non-zero', () => {
  const bundlePath = path.join(RECEIPTS_DIR, 'integrated-loudness.receipt.json');
  const original = readJson(bundlePath);
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dm-test-receipt-'));
  try {
    const tampered = structuredClone(original);
    tampered.receipt.query = 'unrelated question';
    const tamperedPath = path.join(tmp, 'tampered.receipt.json');
    writeFileSync(tamperedPath, `${JSON.stringify(tampered, null, 2)}\n`);
    const r = runKnolo('cli', ['receipt', 'verify', tamperedPath, '--pack', path.join(EVIDENCE, 'skills.v5')]);
    assert.notEqual(r.status, 0, 'a changed query must fail verify');
    assert.match(r.stderr, /query text does not match|mismatch/i);

    const badPack = path.join(tmp, 'bad.v5');
    copyFileSync(path.join(EVIDENCE, 'skills.v5'), badPack);
    const bytes = readFileSync(badPack);
    bytes[5000] ^= 0x01;
    writeFileSync(badPack, bytes);
    const r2 = runKnolo('cli', ['receipt', 'verify', bundlePath, '--pack', badPack]);
    assert.notEqual(r2.status, 0, 'a changed pack byte must fail verify');
    assert.match(r2.stderr, /digest mismatch|state root|mismatch/i);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('MCP collection evidence shows the real server, protocol, tools, queries, gets and verify', () => {
  const m = readJson(path.join(EVIDENCE, 'mcp-collect.json'));
  assert.equal(m.protocolVersion, '2025-11-25');
  assert.equal(m.serverInfo.name, 'knolo');
  assert.equal(m.serverInfo.version, '0.2.5');
  assert.match(m.transport, /stdio/);
  assert.deepEqual(m.tools, ['knolo_get', 'knolo_search', 'knolo_status', 'knolo_verify']);
  assert.equal(m.rules.length, 5);
  for (const rule of RULES) {
    const r = m.rules.find((x) => x.ruleId === rule.ruleId);
    assert.equal(r.query, rule.query);
    assert.equal(r.match, 'all');
    assert.equal(r.topSource, `skills/${rule.skill}/SKILL.md`);
    assert.equal(r.gets.length, r.hitCount);
    assert.ok(r.gets.every((g) => g.source === `skills/${rule.skill}/SKILL.md`));
    assert.match(r.receiptId, /^qr_[a-f0-9]{24}$/);
    assert.equal(r.sources[0].source, `skills/${rule.skill}/SKILL.md`);
  }
  assert.equal(m.verify.results.length, 1);
  assert.equal(m.verify.results[0].valid, true);
  assert.equal(m.verify.results[0].byteSha256, PIN.sha256);
  assert.equal(m.verify.results[0].stateRoot, PIN.stateRoot);
});

test('five skills exist with stable rule ids, hashes and chunks below the 1600-byte search excerpt', () => {
  const index = readJson(path.join(EVIDENCE, 'skills-index.json'));
  assert.equal(index.skills.length, 5);
  for (const entry of index.skills) {
    const rule = RULES.find((r) => r.ruleId === entry.ruleId);
    assert.ok(rule, `unknown rule ${entry.ruleId}`);
    assert.equal(entry.skill, rule.skill);
    assert.equal(entry.path, `skills/${rule.skill}/SKILL.md`);
    const file = path.join(ROOT, entry.path);
    const bytes = readFileSync(file);
    assert.equal(bytes.length, entry.bytes);
    assert.equal(sha256File(file), entry.sha256);
    const text = bytes.toString('utf8');
    assert.match(text, new RegExp(`^rule_id: ${rule.ruleId}$`, 'm'));
    assert.match(text, /^description: /m);
    assert.match(text, /^name: /m);
    // Reproduce the box chunker: split at markdown headings, 80-line windows.
    const lines = text.split(/\r?\n/);
    const breaks = [0];
    for (let i = 1; i < lines.length; i += 1) if (/^#{1,6}\s+\S/.test(lines[i])) breaks.push(i);
    breaks.push(lines.length);
    for (let b = 0; b < breaks.length - 1; b += 1) {
      const start = breaks[b];
      const end = breaks[b + 1];
      for (let w = start; w < end; w += 80) {
        const body = lines.slice(w, Math.min(w + 80, end)).join('\n').trim();
        if (!body) continue;
        const header = `source: ${entry.path}\nlocator: lines ${w + 1}-${Math.min(w + 80, end)}\n\n`;
        assert.ok(
          Buffer.byteLength(header + body) < 1600,
          `${entry.skill}: chunk at line ${w + 1} is ${Buffer.byteLength(header + body)} bytes (limit 1600)`
        );
      }
    }
  }
});

test('demo refuses Object.prototype target ids without NaN output', () => {
  for (const key of ['constructor', '__proto__', 'toString']) {
    const r = runCmd(process.execPath, ['scripts/demo.mjs', '--fixture', 'pass-ebu', '--target', key]);
    assert.notEqual(r.status, 0, `demo accepted target ${key}`);
    assert.match(r.stderr, /Unknown target/);
    assert.ok(!/NaN/.test(r.stdout + r.stderr), `NaN leaked for ${key}`);
  }
  const ok = runCmd(process.execPath, ['scripts/demo.mjs', '--fixture', 'pass-ebu', '--target', 'ebu']);
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /verdict: PASS/);
});

test('README and LICENSE carry the Apache-2.0 grant, AI disclosure and stated limits', () => {
  const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const license = readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
  assert.match(license, /Apache License\s+Version 2\.0, January 2004/);
  assert.match(readme, /Apache-2\.0/);
  assert.match(readme, /AI disclosure/i);
  assert.match(readme, /Limits and non-goals/i);
  assert.match(readme, /No LRA/);
  assert.match(readme, /receipt/i);
  assert.match(readme, new RegExp(PIN.sha256));
  assert.match(readme, new RegExp(PIN.stateRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('offline demo page is self-contained and covers every fixture and target', () => {
  const html = readFileSync(path.join(ROOT, 'docs', 'index.html'), 'utf8');
  assert.match(html, /Delivery Meter — offline demo/);
  assert.match(html, /static replay/i);
  assert.ok(!/https?:\/\//.test(html), 'demo page must not load external resources');
  const m = /<script id="dm-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, 'embedded data script not found');
  const data = JSON.parse(m[1]);
  assert.equal(data.fixtures.length, 18);
  assert.deepEqual(Object.keys(data.targets).sort(), ['atsc', 'ebu', 'podcast']);
  assert.equal(data.pin.sha256, PIN.sha256);
  for (const f of data.fixtures) {
    assert.deepEqual(Object.keys(f.matrix).sort(), ['atsc', 'ebu', 'podcast']);
    assert.equal(f.matrix[f.defaultTarget].decision, f.expectedDecision, f.id);
  }
});
