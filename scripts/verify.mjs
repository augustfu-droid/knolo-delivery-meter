#!/usr/bin/env node
/**
 * Full acceptance run for the Delivery Meter pack.
 *
 *   node scripts/verify.mjs        (npm run verify)
 *
 * Runs, in order:
 *   1. scripts/build.mjs --twice   isolated-HOME build twice, pin equality,
 *                                  export, knolo verify, committed-pin match
 *   2. scripts/receipts.mjs        five verify+cite pairs and six negatives
 *   3. scripts/host-check.mjs      target/rule/fixture gating negatives
 *   4. scripts/oracle.mjs          ffmpeg cross-check when ffmpeg is installed
 *   5. node --test test/*.test.mjs  full test suite (never needs ffmpeg)
 *
 * Writes evidence/checked.json with the previous agents' exact outputs and a
 * pass/fail summary. Exits non-zero when any step fails.
 */

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  EVIDENCE,
  RECEIPTS_DIR,
  ROOT,
  assert,
  ensureDir,
  loadPins,
  packageVersions,
  readJson,
  sha256File,
  writeJson,
} from './lib.mjs';
import { RULES } from '../src/queries.mjs';

const NODE_BIN = process.execPath;

function runNode(args, timeout = 300000) {
  const r = spawnSync(NODE_BIN, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout,
    env: { ...process.env },
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ?? null };
}

function cleanStderr(text) {
  return String(text ?? '')
    .split('\n')
    .filter((line) => !/^\(node:\d+\) Warning:/.test(line) && !/^\(Use `node --trace-warnings/.test(line))
    .join('\n')
    .trim();
}

function parseTap(text) {
  const tests = [...text.matchAll(/^# tests (\d+)\s*$/gm)].map((m) => Number(m[1]));
  const pass = [...text.matchAll(/^# pass (\d+)\s*$/gm)].map((m) => Number(m[1]));
  const fail = [...text.matchAll(/^# fail (\d+)\s*$/gm)].map((m) => Number(m[1]));
  if (tests.length === 0) return null;
  return { tests: tests.at(-1), pass: pass.at(-1) ?? 0, fail: fail.at(-1) ?? 0 };
}

function main() {
  ensureDir(EVIDENCE);
  const checks = {};
  const failures = [];

  const record = (name, ok, data) => {
    checks[name] = { ok, ...data };
    if (!ok) failures.push(name);
  };

  // 1. Build twice, verify pins, export. This overwrites evidence/skills.v5,
  // pins.json, policy.json, export-report.json and build.json only with the
  // same deterministic pin or fails on drift.
  try {
    const r = runNode(['scripts/build.mjs', '--twice']);
    let buildOut = null;
    try {
      buildOut = JSON.parse(r.stdout);
    } catch {
      buildOut = null;
    }
    const ok =
      r.status === 0 &&
      buildOut?.ok === true &&
      buildOut?.repeatedBuild?.imageBytesIdentical === true &&
      buildOut?.repeatedBuild?.exportReportsIdentical === true &&
      buildOut?.boxVerify?.ok === true &&
      buildOut?.boxVerify?.strict === true &&
      buildOut?.knoloVerify?.verified === true;
    record('build', ok, {
      command: 'node scripts/build.mjs --twice',
      exitCode: r.status,
      output: buildOut,
      stderr: cleanStderr(r.stderr).slice(0, 2000),
    });
    if (!ok) console.error(`build step FAILED (exit ${r.status}): ${r.stderr.slice(-1500)}`);
  } catch (error) {
    record('build', false, { error: error.message });
    console.error(error);
  }

  // 2. Receipt verify/cite and negatives.
  if (checks.build?.ok) {
    try {
      const r = runNode(['scripts/receipts.mjs']);
      const rc = readJson(path.join(EVIDENCE, 'receipt-check.json'));
      const ok =
        r.status === 0 &&
        rc.summary?.allPassed === true &&
        rc.verify?.length === RULES.length &&
        rc.cite?.length === RULES.length &&
        rc.negatives?.length >= 6 &&
        rc.negatives.every((n) => n.passed === true);
      record('receipts', ok, {
        command: 'node scripts/receipts.mjs',
        exitCode: r.status,
        summary: rc.summary,
        verifyCount: rc.verify?.length ?? 0,
        citeCount: rc.cite?.length ?? 0,
        negatives: (rc.negatives ?? []).map((n) => ({ name: n.name, exitCode: n.exitCode, passed: n.passed })),
        stderr: cleanStderr(r.stderr).slice(0, 2000),
      });
      if (!ok) console.error(`receipts step FAILED: ${r.stderr.slice(-1500)}`);
    } catch (error) {
      record('receipts', false, { error: error.message });
      console.error(error);
    }

    // 3. Host gate negatives.
    try {
      const r = runNode(['scripts/host-check.mjs']);
      const hc = readJson(path.join(EVIDENCE, 'host-check.json'));
      const ok = r.status === 0 && hc.summary?.allPassed === true && hc.summary?.cases >= 7;
      record('hostCheck', ok, {
        command: 'node scripts/host-check.mjs',
        exitCode: r.status,
        summary: hc.summary,
        cases: (hc.cases ?? []).map((c) => ({ id: c.id, expected: c.expected, actual: c.actual, passed: c.passed })),
        stderr: cleanStderr(r.stderr).slice(0, 2000),
      });
      if (!ok) console.error(`host-check step FAILED: ${r.stderr.slice(-1500)}`);
    } catch (error) {
      record('hostCheck', false, { error: error.message });
      console.error(error);
    }
  } else {
    record('receipts', false, { skipped: true, reason: 'build step failed' });
    record('hostCheck', false, { skipped: true, reason: 'build step failed' });
  }

  // 4. Optional ffmpeg oracle.
  try {
    const r = runNode(['scripts/oracle.mjs']);
    const skipped = /ffmpeg not found/.test(r.stdout);
    const ok = r.status === 0;
    record('oracle', ok, {
      command: 'node scripts/oracle.mjs',
      status: skipped ? 'skipped (ffmpeg not installed; committed oracle values still tested)' : r.status === 0 ? 'ran' : 'failed',
      exitCode: r.status,
      summary: r.stdout.trim().split('\n').slice(-3).join('\n'),
      stderr: cleanStderr(r.stderr).slice(0, 1000),
    });
    if (!ok) console.error(`oracle step FAILED: ${r.stderr.slice(-1000)}`);
  } catch (error) {
    record('oracle', false, { error: error.message });
  }

  // 5. Tests (never require ffmpeg or network).
  try {
    const testFiles = readdirSync(path.join(ROOT, 'test'))
      .filter((n) => n.endsWith('.test.mjs'))
      .sort()
      .map((n) => path.join('test', n));
    const r = runNode(['--test', '--test-reporter=tap', ...testFiles], 300000);
    const tap = parseTap(r.stdout);
    const ok = Boolean(r.status === 0 && tap && tap.fail === 0 && tap.tests === tap.pass);
    record('tests', ok, {
      command: `node --test --test-reporter=tap ${testFiles.join(' ')}`,
      exitCode: r.status,
      summary: tap,
      files: testFiles,
      stderr: cleanStderr(r.stderr).slice(-2000),
    });
    if (!ok) console.error(`test step FAILED:\n${r.stdout.slice(-4000)}\n${r.stderr.slice(-2000)}`);
  } catch (error) {
    record('tests', false, { error: error.message });
    console.error(error);
  }

  const overall = failures.length === 0;
  let pin = null;
  let pinError = null;
  try {
    const p = loadPins();
    pin = {
      byteSha256: p.sha256,
      stateRoot: p.stateRoot,
      sourceDigest: p.sourceDigest,
      bytes: p.bytes,
      chunks: p.chunks,
      skillsImageSha256: sha256File(path.join(EVIDENCE, 'skills.v5')),
    };
  } catch (error) {
    pinError = error.message;
  }
  let receiptCheck = null;
  let hostCheck = null;
  let mcpCollect = null;
  let buildInfo = null;
  let queryMap = null;
  let skillsIndex = null;
  try {
    receiptCheck = readJson(path.join(EVIDENCE, 'receipt-check.json'));
  } catch {
    /* handled by checks */
  }
  try {
    hostCheck = readJson(path.join(EVIDENCE, 'host-check.json'));
  } catch {
    /* handled */
  }
  try {
    mcpCollect = readJson(path.join(EVIDENCE, 'mcp-collect.json'));
  } catch {
    /* optional in failure path */
  }
  try {
    buildInfo = readJson(path.join(EVIDENCE, 'build.json'));
  } catch {
    /* handled */
  }
  try {
    queryMap = readJson(path.join(EVIDENCE, 'query-map.json'));
  } catch {
    /* handled */
  }
  try {
    skillsIndex = readJson(path.join(EVIDENCE, 'skills-index.json'));
  } catch {
    /* handled */
  }

  const checked = {
    schema: 'delivery-meter-checked-v1',
    ok: overall,
    failures,
    node: process.version,
    packages: (() => {
      try {
        return packageVersions();
      } catch {
        return null;
      }
    })(),
    pinnedPackages: {
      '@knolo/cli': '6.2.12',
      '@knolo/box': '0.1.3',
      '@knolo/mcp': '0.2.5',
      '@knolo/core': '6.2.6',
    },
    pin: pin ?? { error: pinError },
    checks,
    build: buildInfo,
    knoloVerify: buildInfo?.knoloVerify ?? null,
    boxVerify: buildInfo?.boxVerify ?? null,
    exportReport: (() => {
      try {
        return readJson(path.join(EVIDENCE, 'export-report.json'));
      } catch {
        return null;
      }
    })(),
    mcp: mcpCollect
      ? {
          protocolVersion: mcpCollect.protocolVersion,
          serverInfo: mcpCollect.serverInfo,
          tools: mcpCollect.tools,
          transport: mcpCollect.transport,
          rules: (mcpCollect.rules ?? []).map((r) => ({
            ruleId: r.ruleId,
            skill: r.skill,
            query: r.query,
            match: r.match,
            hitCount: r.hitCount,
            receiptId: r.receiptId,
            topSource: r.topSource,
            gets: (r.gets ?? []).length,
          })),
          verify: mcpCollect.verify,
        }
      : null,
    receipts: receiptCheck
      ? {
          commands: receiptCheck.commands,
          verify: receiptCheck.verify,
          cite: receiptCheck.cite,
          negatives: receiptCheck.negatives,
          summary: receiptCheck.summary,
        }
      : null,
    hostCheck: hostCheck
      ? { policy: hostCheck.policy, summary: hostCheck.summary, cases: hostCheck.cases }
      : null,
    queryMap: queryMap
      ? { rules: queryMap.rules, pin: queryMap.pin }
      : null,
    skillsIndex,
    receiptsOnDisk: (() => {
      try {
        return readdirSync(RECEIPTS_DIR).sort();
      } catch {
        return [];
      }
    })(),
    commands: {
      reproduce:
        'npm ci --ignore-scripts --no-audit --no-fund && npm test && npm run build && npm run verify',
      build: 'npm run build            # node scripts/build.mjs (add -- --twice to rebuild twice)',
      evidence: 'npm run evidence         # node scripts/collect.mjs (real MCP, fresh receipts)',
      receipts: 'npm run receipts         # node scripts/receipts.mjs',
      hostCheck: 'npm run host-check       # node scripts/host-check.mjs',
      oracle: 'npm run oracle           # optional ffmpeg ebur128 cross-check',
      demo: 'npm run demo -- --fixture tp-burst --target podcast',
    },
    limitations: [
      'No LRA, max-momentary or short-form measurement; gated integrated loudness and 4x true peak only.',
      'PCM WAV only: mono/stereo, 44.1 or 48 kHz, 16 or 24-bit. No compressed codecs, float WAV, multichannel or resampling.',
      'True peak is a 4x windowed-sinc estimate, not a vendor acceptance meter; readings can differ by fractions of a dB from other oversamplers.',
      'The 0.1 LU / 0.1 dB guard band is local policy of this pack, not part of BS.1770 or EBU R 128.',
      'The `podcast` target is a common -16 LUFS convention, not a formal standard; a real delivery contract overrides it.',
      'A receipt authenticates a retrieval record and pins; it does not prove a measurement is correct or that a file is deliverable.',
      'Host gates in scripts/host-check.mjs are an example policy, not a security boundary.',
      'Not a certification or legal compliance statement.',
    ],
  };

  assert(checked, 'checked report was not built');
  writeJson(path.join(EVIDENCE, 'checked.json'), checked);

  console.log('\n=== Delivery Meter verify summary ===');
  for (const name of Object.keys(checks)) {
    console.log(`${checks[name].ok ? 'ok  ' : 'FAIL'} ${name}`);
  }
  console.log(`pin sha256: ${pin?.byteSha256 ?? pinError}`);
  console.log(`stateRoot:  ${pin?.stateRoot ?? pinError}`);
  console.log(`overall: ${overall ? 'PASS' : 'FAIL'}  -> evidence/checked.json`);
  if (!overall) {
    console.error(`failed steps: ${failures.join(', ')}`);
    process.exit(1);
  }
}

try {
  main();
} catch (error) {
  console.error(`verify failed: ${error.stack ?? error.message}`);
  process.exit(1);
}
