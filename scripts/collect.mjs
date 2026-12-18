#!/usr/bin/env node
/**
 * Real MCP collection and redacted receipt export.
 *
 *   node scripts/collect.mjs
 *
 * Steps: mount the exported image by digest (isolated temp config) -> start
 * the published @knolo/mcp server over stdio -> initialize with
 * protocolVersion 2025-11-25 -> tools/list -> one distinct knolo_search per
 * rule card -> knolo_get each hit -> knolo_verify -> export one redacted
 * receipt bundle per rule -> write evidence/mcp-collect.json and
 * evidence/query-map.json.
 *
 * Only synthetic query strings are used and --redact is always on.
 */

import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EVIDENCE,
  RECEIPTS_DIR,
  ROOT,
  assert,
  compactError,
  ensureDir,
  loadPins,
  readJson,
  runKnolo,
  sha256Hex,
  writeJson,
} from './lib.mjs';
import { RULES } from '../src/queries.mjs';
import { McpStdioClient } from './mcp-client.mjs';

function parseSource(excerpt) {
  const source = /^source: (.+)$/m.exec(excerpt ?? '')?.[1] ?? null;
  const locator = /^locator: (.+)$/m.exec(excerpt ?? '')?.[1] ?? null;
  return { source, locator };
}

async function main() {
  const pin = loadPins();
  const base = mkdtempSync(path.join(os.tmpdir(), 'knolo-dm-recv-'));
  const configPath = path.join(base, 'knolo-mcp.json');
  const auditDir = ensureDir(path.join(base, 'audit'));
  let client = null;
  try {
    const mount = runKnolo('cli', [
      'mount',
      'add',
      `sha256:${pin.sha256}`,
      '--path',
      path.join(EVIDENCE, 'skills.v5'),
      '--policy',
      path.join(EVIDENCE, 'policy.json'),
      '--config',
      configPath,
      '--id',
      'skills',
      '--agent',
      'receiver',
      '--audit-dir',
      auditDir,
    ]);
    assert(mount.status === 0 && mount.json?.ok, `knolo mount add failed: ${compactError(mount.stdout, mount.stderr)}`);
    assert(mount.json.sha256 === pin.sha256, 'mount sha256 does not match the pack pin');
    assert(mount.json.stateRoot === pin.stateRoot, 'mount stateRoot does not match the pack pin');
    assert(mount.json.principal === 'box:reader', `unexpected mount principal ${mount.json.principal}`);

    client = await new McpStdioClient({ configPath }).start();
    const init = await client.initialize();
    assert(init.protocolVersion === '2025-11-25', `negotiated protocolVersion ${init.protocolVersion}`);
    assert(init.serverInfo?.name === 'knolo', 'unexpected MCP server name');
    assert(init.serverInfo?.version === '0.2.5', `unexpected MCP server version ${init.serverInfo?.version}`);

    const toolsResult = await client.listTools();
    const toolNames = (toolsResult.tools ?? []).map((t) => t.name).sort();
    assert(
      JSON.stringify(toolNames) === JSON.stringify(['knolo_get', 'knolo_search', 'knolo_status', 'knolo_verify']),
      `unexpected MCP tools: ${toolNames.join(', ')}`
    );

    const ruleResults = [];
    for (const rule of RULES) {
      const search = await client.callTool('knolo_search', {
        imageIds: ['skills'],
        query: rule.query,
        limit: 5,
      });
      const payload = search.parsed;
      assert(payload && Array.isArray(payload.hits), `${rule.ruleId}: search returned no hits array`);
      assert(payload.hits.length > 0, `${rule.ruleId}: search returned no hits`);
      assert(payload.hits[0].match === 'all', `${rule.ruleId}: top hit match is ${payload.hits[0].match}`);
      assert(
        Array.isArray(payload.receipts) && payload.receipts.length === 1,
        `${rule.ruleId}: expected exactly one search receipt`
      );
      const receipt = payload.receipts[0];
      const receiptId = receipt.receiptId;
      assert(/^qr_[a-f0-9]{24}$/.test(receiptId), `${rule.ruleId}: invalid receipt id ${receiptId}`);
      assert(existsSync(path.join(auditDir, `${receiptId}.json`)), `${rule.ruleId}: audit receipt file missing`);

      const sources = payload.hits.map((hit) => parseSource(hit.excerpt));
      const expectedSource = `skills/${rule.skill}/SKILL.md`;
      assert(
        sources[0].source === expectedSource,
        `${rule.ruleId}: top hit source ${sources[0].source} != ${expectedSource}`
      );
      assert(
        sources.every((s) => s.source === expectedSource),
        `${rule.ruleId}: every hit must come from ${expectedSource}, got ${sources.map((s) => s.source).join(', ')}`
      );

      const gets = [];
      for (const hit of payload.hits) {
        const got = await client.callTool('knolo_get', {
          imageId: hit.imageId,
          objectId: hit.objectId,
          stateRoot: hit.stateRoot,
          start: hit.start ?? 0,
          end: hit.end,
        });
        assert(got.parsed?.content, `${rule.ruleId}: knolo_get returned no content`);
        assert(
          got.parsed.content.startsWith('source: '),
          `${rule.ruleId}: knolo_get content lacks a citation header`
        );
        assert(got.parsed.objectId === hit.objectId, `${rule.ruleId}: knolo_get objectId mismatch`);
        assert(got.parsed.stateRoot === pin.stateRoot, `${rule.ruleId}: knolo_get stateRoot mismatch`);
        gets.push({
          objectId: hit.objectId,
          start: got.parsed.start,
          end: got.parsed.end,
          contentBytes: Buffer.byteLength(got.parsed.content),
          contentSha256: sha256Hex(got.parsed.content),
          source: parseSource(got.parsed.content).source,
        });
      }

      ruleResults.push({
        ruleId: rule.ruleId,
        skill: rule.skill,
        query: rule.query,
        targetScope: rule.targetScope,
        match: payload.hits[0].match,
        hitCount: payload.hits.length,
        receiptId,
        receiptStateRoot: receipt.stateRoot,
        receiptResultRoot: receipt.resultRoot,
        topSource: sources[0].source,
        topLocator: sources[0].locator,
        sources,
        gets,
      });
      console.log(
        `${rule.ruleId} ${rule.skill.padEnd(20)} hits=${payload.hits.length} top=${sources[0].source} receipt=${receiptId}`
      );
    }

    const verify = await client.callTool('knolo_verify', {});
    const verifyResults = verify.parsed?.results ?? [];
    assert(verifyResults.length === 1, 'knolo_verify should report one image');
    assert(verifyResults[0].valid === true, 'knolo_verify valid is not true');
    assert(verifyResults[0].stateRoot === pin.stateRoot, 'knolo_verify stateRoot mismatch');
    assert(verifyResults[0].byteSha256 === pin.sha256, 'knolo_verify byteSha256 mismatch');
    assert(verifyResults[0].imageId === 'skills', 'knolo_verify imageId mismatch');

    await client.close();
    client = null;

    // Export the five redacted receipt bundles to a fresh directory, then
    // atomically replace evidence/receipts/ with the new set.
    const freshReceipts = ensureDir(path.join(base, 'receipts'));
    const exported = [];
    for (const rr of ruleResults) {
      const out = path.join(freshReceipts, `${rr.skill}.receipt.json`);
      const exp = runKnolo('cli', [
        'receipt',
        'export',
        rr.receiptId,
        '--config',
        configPath,
        '--redact',
        '--out',
        out,
      ]);
      assert(exp.status === 0 && exp.json?.ok, `receipt export for ${rr.skill} failed: ${compactError(exp.stdout, exp.stderr)}`);
      assert(existsSync(out), `receipt export did not write ${out}`);
      const bundle = readJson(out);
      assert(bundle.version === 'knolo-receipt-bundle-v1', `${rr.skill}: unexpected bundle version`);
      assert(bundle.type === 'openclaw-knolo-query-v1', `${rr.skill}: unexpected bundle type`);
      assert(bundle.pack.byteSha256 === pin.sha256, `${rr.skill}: bundle byteSha256 mismatch`);
      assert(bundle.pack.stateRoot === pin.stateRoot, `${rr.skill}: bundle stateRoot mismatch`);
      assert(bundle.redacted?.caller === true, `${rr.skill}: bundle is not caller-redacted`);
      assert(bundle.receipt.query === rr.query, `${rr.skill}: bundle query differs from the collected query`);
      assert(bundle.receipt.receiptId === rr.receiptId, `${rr.skill}: bundle receiptId mismatch`);
      assert(bundle.receipt.caller === undefined, `${rr.skill}: redacted bundle still has a caller`);
      assert(bundle.receipt.recordDigest === undefined, `${rr.skill}: redacted bundle still has a recordDigest`);
      exported.push({ ruleId: rr.ruleId, skill: rr.skill, file: `evidence/receipts/${rr.skill}.receipt.json`, receiptId: rr.receiptId });
    }

    ensureDir(path.dirname(RECEIPTS_DIR));
    rmSync(RECEIPTS_DIR, { recursive: true, force: true });
    ensureDir(RECEIPTS_DIR);
    for (const e of exported) {
      copyFileSync(path.join(freshReceipts, `${e.skill}.receipt.json`), path.join(RECEIPTS_DIR, `${e.skill}.receipt.json`));
    }

    writeJson(path.join(EVIDENCE, 'query-map.json'), {
      schema: 'delivery-meter-query-map-v1',
      pin: { byteSha256: pin.sha256, stateRoot: pin.stateRoot },
      note: 'Rule id -> expected retrieval query -> receipt bundle. The host requires the query text to match and the target-scoped delivery-targets receipt to have been collected for the requested target.',
      rules: RULES.map((rule) => ({
        ruleId: rule.ruleId,
        skill: rule.skill,
        query: rule.query,
        targetScope: rule.targetScope,
        receiptFile: `evidence/receipts/${rule.skill}.receipt.json`,
        receiptId: ruleResults.find((r) => r.ruleId === rule.ruleId)?.receiptId ?? null,
      })),
    });

    const auditFiles = readdirSync(auditDir).filter((n) => n.startsWith('qr_') || n.startsWith('er_'));
    const collectEvidence = {
      schema: 'delivery-meter-mcp-collect-v1',
      collectedAt: new Date().toISOString(),
      protocolVersion: init.protocolVersion,
      clientInfo: { name: 'delivery-meter-evidence-client', version: '1.0.0' },
      serverInfo: init.serverInfo,
      tools: toolNames,
      transport: 'stdio (newline-delimited JSON-RPC 2.0)',
      mount: {
        id: 'skills',
        sha256: pin.sha256,
        stateRoot: pin.stateRoot,
        principal: mount.json.principal,
        agentId: 'receiver',
        auditDir: 'temporary (outside repository)',
      },
      rules: ruleResults,
      verify: { results: verifyResults },
      auditReceiptCount: auditFiles.length,
      redaction: 'receipt export --redact: caller and recordDigest omitted; synthetic query text kept.',
      note: 'Real published @knolo/mcp 0.2.5 process over stdio; no network access; one distinct query per rule card.',
    };
    writeJson(path.join(EVIDENCE, 'mcp-collect.json'), collectEvidence);
    console.log(`\nWrote evidence/receipts/*.json (${exported.length}), evidence/query-map.json, evidence/mcp-collect.json`);
    console.log(`knolo_verify: ${JSON.stringify(verifyResults[0])}`);
  } finally {
    if (client) {
      try {
        await client.close();
      } catch {
        // ignore
      }
    }
    rmSync(base, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  console.error(`collect failed: ${error.stack ?? error.message}`);
  process.exit(1);
}
