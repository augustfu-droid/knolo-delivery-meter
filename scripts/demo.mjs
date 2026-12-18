#!/usr/bin/env node
/**
 * Local delivery preflight demo.
 *
 *   npm run demo -- --fixture tp-burst --target podcast
 *   npm run demo -- --all
 *   npm run demo -- --fixture pass-ebu --target ebu --json
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, readJson } from './lib.mjs';
import { analyzeWavBuffer } from '../src/analyze.mjs';
import { decideDelivery, TARGETS } from '../src/decision.mjs';

function parseArgs(argv) {
  const out = { json: false, all: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--all') out.all = true;
    else if (a === '--fixture') out.fixture = argv[++i];
    else if (a === '--target') out.target = argv[++i];
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return out;
}

function usage() {
  console.log('Usage: npm run demo -- --fixture <id> [--target ebu|atsc|podcast] [--json]');
  console.log('       npm run demo -- --all');
}

function verdictFor(fixtureId, targetId) {
  const fixture = MANIFEST.fixtures.find((f) => f.id === fixtureId);
  if (!fixture) throw new Error(`Unknown fixture "${fixtureId}". Known: ${MANIFEST.fixtures.map((f) => f.id).join(', ')}`);
  if (targetId !== undefined && targetId !== null && !Object.hasOwn(TARGETS, targetId)) {
    throw new Error(`Unknown target "${targetId}". Known: ${Object.keys(TARGETS).join(', ')}`);
  }
  const bytes = readFileSync(path.join(ROOT, fixture.file));
  const analysis = analyzeWavBuffer(bytes);
  const target = targetId === undefined ? fixture.target : targetId;
  return { fixture, analysis, verdict: decideDelivery(analysis, target) };
}

function fmt(n, digits = 2) {
  return n === null || n === undefined ? 'n/a' : Number(n).toFixed(digits);
}

function printVerdict({ fixture, verdict }) {
  const m = verdict.measurement ?? {};
  const checks = verdict.checks ?? {};
  console.log(`\nDelivery Meter — fixture ${fixture.id} -> target ${verdict.target?.id ?? '(missing)'}`);
  console.log(`file: ${fixture.file} (${fixture.durationSec} s, ${fixture.channels === 1 ? 'mono' : 'stereo'}, ${fixture.sampleRate} Hz, ${fixture.bitsPerSample}-bit PCM)`);
  if (verdict.target) console.log(`target: ${verdict.target.label}`);
  if (verdict.measurement) {
    console.log(`integrated loudness: ${fmt(m.integratedLufs)} LUFS  (gated BS.1770-4; naive ungated RMS ${fmt(m.naiveUngatedRmsLufs)} LUFS, diagnostic only)`);
    console.log(`true peak:           ${fmt(m.truePeakDbtp)} dBTP  (8x FFT oversampling, zero-extension; sample peak ${fmt(m.samplePeakDbfs)} dBFS, not the ceiling measure)`);
    console.log(`blocks: ${m.blockCount} total, ${m.blocksAboveAbsoluteGate} above the -70 LUFS gate, ${m.blocksAboveRelativeGate} above the relative gate (${fmt(m.relativeThresholdLufs)} LUFS)`);
  }
  if (checks.loudness?.status && checks.loudness.status !== 'not_evaluated') {
    const l = checks.loudness;
    console.log(`loudness check: ${l.status}  (delta ${fmt(l.deltaLu)} LU; margin ${fmt(l.marginLu)} LU; guard ${l.guardLu} LU)`);
  }
  if (checks.truePeak?.status && checks.truePeak.status !== 'not_evaluated') {
    const t = checks.truePeak;
    console.log(`true-peak check: ${t.status}  (measured ${fmt(t.measuredDbtp)} + ${fmt(t.uncertaintyDb, 1)} dB allowance = upper bound ${fmt(t.upperBoundDbtp)} dBTP; headroom ${fmt(t.headroomDb)} dB; ceiling ${t.ceilingDbtp} dBTP; guard ${t.guardDb} dB)`);
  }
  console.log(`verdict: ${verdict.decision}`);
  console.log(`reasons: ${verdict.reasonCodes.join(', ')}`);
  console.log(`${verdict.summary}`);
}

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  usage();
  process.exit(2);
}
if (args.help) {
  usage();
  process.exit(0);
}

const MANIFEST = readJson(path.join(ROOT, 'fixtures', 'manifest.json'));

try {
  if (args.all) {
    if (args.json) {
      const rows = MANIFEST.fixtures.map((f) => {
        const v = verdictFor(f.id, f.target).verdict;
        return {
          fixture: f.id,
          target: f.target,
          decision: v.decision,
          reasons: v.reasonCodes,
          integratedLufs: v.measurement?.integratedLufs ?? null,
          truePeakDbtp: v.measurement?.truePeakDbtp ?? null,
          samplePeakDbfs: v.measurement?.samplePeakDbfs ?? null,
        };
      });
      console.log(JSON.stringify(rows, null, 2));
    } else {
      console.log('fixture'.padEnd(22), 'target'.padEnd(8), 'decision'.padEnd(7), 'I LUFS'.padStart(8), 'TP dBTP'.padStart(9), 'SP dBFS'.padStart(9));
      for (const f of MANIFEST.fixtures) {
        const v = verdictFor(f.id, f.target).verdict;
        const m = v.measurement ?? {};
        console.log(
          f.id.padEnd(22),
          f.target.padEnd(8),
          v.decision.padEnd(7),
          fmt(m.integratedLufs, 2).padStart(8),
          fmt(m.truePeakDbtp, 2).padStart(9),
          fmt(m.samplePeakDbfs, 2).padStart(9)
        );
      }
    }
  } else {
    const r = verdictFor(args.fixture ?? 'tp-burst', args.target);
    if (args.json) console.log(JSON.stringify(r.verdict, null, 2));
    else printVerdict(r);
  }
} catch (error) {
  console.error(`demo failed: ${error.message}`);
  process.exit(1);
}
