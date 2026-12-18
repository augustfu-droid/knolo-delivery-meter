#!/usr/bin/env node
/**
 * Optional ffmpeg oracle for the Delivery Meter fixture suite.
 *
 *   node scripts/oracle.mjs            verify committed oracle values + meter
 *   node scripts/oracle.mjs --write    (re)record oracle values in the manifest
 *
 * ffmpeg is optional. `npm test` never invokes it: tests compare the meter
 * against the oracle values committed in fixtures/manifest.json. When ffmpeg
 * is installed this script re-derives those values with
 * `ffmpeg -filter_complex ebur128=peak=true` and checks the meter against
 * them within the manifest tolerances.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MANIFEST_PATH = path.join(ROOT, 'fixtures', 'manifest.json');

function ffmpegVersion() {
  const r = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (r.error || r.status !== 0) return null;
  const m = /ffmpeg version (\S+)/.exec(r.stdout ?? '');
  return m ? m[1] : null;
}

export function parseEbur128Summary(stderr) {
  const at = stderr.lastIndexOf('Summary:');
  if (at === -1) throw new Error('ffmpeg output contains no ebur128 Summary block.');
  const summary = stderr.slice(at);
  const integrated = /Integrated loudness:\s*I:\s+(-?[\d.]+)\s+LUFS/.exec(summary);
  const truePeak = /True peak:\s*Peak:\s+(-?[\d.]+)\s+dBFS/.exec(summary);
  const lra = /LRA:\s+(-?[\d.]+)\s+LU/.exec(summary);
  if (!integrated) throw new Error('Could not parse integrated loudness from ffmpeg summary.');
  if (!truePeak) throw new Error('Could not parse true peak from ffmpeg summary.');
  return {
    integratedLufs: Number(integrated[1]),
    truePeakDbtp: Number(truePeak[1]),
    loudnessRangeLu: lra ? Number(lra[1]) : null,
  };
}

export function runFfmpeg(file) {
  const args = ['-hide_banner', '-nostats', '-i', file, '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-'];
  const r = spawnSync('ffmpeg', args, { encoding: 'utf8' });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(`ffmpeg exited ${r.status} for ${path.basename(file)}:\n${(r.stderr ?? '').slice(-1200)}`);
  }
  return parseEbur128Summary(r.stderr ?? '');
}

function fmt(n, sign = true) {
  if (n === null || n === undefined) return 'n/a';
  const s = typeof n === 'number' ? n.toFixed(2) : String(n);
  return sign && typeof n === 'number' && n > 0 ? `+${s}` : s;
}

function main() {
  const write = process.argv.includes('--write');
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  const version = ffmpegVersion();
  if (!version) {
    if (write) {
      console.error('ffmpeg not found; cannot record oracle values. Tests do not need it.');
      process.exit(1);
    }
    console.log('ffmpeg not found — oracle skipped. `npm test` uses committed oracle values and needs no ffmpeg.');
    return;
  }

  const tolerances = manifest.tolerances;
  let failures = 0;
  let checked = 0;
  const rows = [];
  for (const fixture of manifest.fixtures) {
    const file = path.join(ROOT, fixture.file);
    if (!fixture.measurable) {
      if (write) fixture.oracle = null;
      continue;
    }
    let fresh;
    try {
      fresh = runFfmpeg(file);
    } catch (err) {
      console.error(`oracle failed for ${fixture.id}: ${err.message}`);
      failures += 1;
      continue;
    }
    checked += 1;
    if (write) {
      fixture.oracle = {
        integratedLufs: fresh.integratedLufs,
        truePeakDbtp: fresh.truePeakDbtp,
        loudnessRangeLu: fresh.loudnessRangeLu,
      };
    } else {
      const rec = fixture.oracle;
      if (!rec) {
        console.error(`${fixture.id}: manifest has no oracle record (run with --write)`);
        failures += 1;
        continue;
      }
      const oracleDrift = Math.max(
        Math.abs(rec.integratedLufs - fresh.integratedLufs),
        Math.abs(rec.truePeakDbtp - fresh.truePeakDbtp)
      );
      if (oracleDrift > 0.051) {
        console.error(
          `${fixture.id}: recorded oracle differs from this ffmpeg by ${oracleDrift.toFixed(2)} dB/LU ` +
            `(recorded I=${rec.integratedLufs} TP=${rec.truePeakDbtp}; fresh I=${fresh.integratedLufs} TP=${fresh.truePeakDbtp})`
        );
        failures += 1;
      }
      const dI = fixture.meter.integratedLufs - fresh.integratedLufs;
      const dTp = fixture.meter.truePeakDbtp - fresh.truePeakDbtp;
      const okI = Math.abs(dI) <= tolerances.integratedLufs;
      const okTp = Math.abs(dTp) <= tolerances.truePeakDbtp;
      if (!okI || !okTp) {
        console.error(
          `${fixture.id}: meter outside oracle tolerance: dI=${dI.toFixed(2)} LU (limit ${tolerances.integratedLufs}), ` +
            `dTP=${dTp.toFixed(2)} dB (limit ${tolerances.truePeakDbtp})`
        );
        failures += 1;
      }
      rows.push({
        id: fixture.id,
        meterI: fixture.meter.integratedLufs,
        ffI: fresh.integratedLufs,
        dI,
        meterTp: fixture.meter.truePeakDbtp,
        ffTp: fresh.truePeakDbtp,
        dTp,
        ok: okI && okTp,
      });
    }
  }

  if (write) {
    manifest.oracle = {
      name: 'ffmpeg',
      version,
      filter: 'ebur128=peak=true',
      command: 'ffmpeg -hide_banner -nostats -i <fixture> -filter_complex ebur128=peak=true -f null -',
      note: 'Recorded from ffmpeg during pack preparation. Tests read these committed values; ffmpeg is not needed to run tests.',
    };
    writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`Recorded ffmpeg ${version} oracle values for ${checked} measurable fixtures.`);
    for (const fixture of manifest.fixtures) {
      if (fixture.measurable) {
        console.log(
          `  ${fixture.id.padEnd(16)} ffmpeg I=${fmt(fixture.oracle.integratedLufs)} TP=${fmt(fixture.oracle.truePeakDbtp)} LRA=${fmt(fixture.oracle.loudnessRangeLu, false)}` +
            `   meter I=${fmt(fixture.meter.integratedLufs)} TP=${fmt(fixture.meter.truePeakDbtp)}`
        );
      }
    }
    return;
  }

  console.log(`ffmpeg ${version} ebur128=peak=true oracle check (${checked} fixtures)`);
  console.log('id                meterI  ffmpegI   dI    meterTP ffmpegTP  dTP   ok');
  for (const r of rows) {
    console.log(
      `${r.id.padEnd(16)} ${fmt(r.meterI)}  ${fmt(r.ffI).padStart(7)} ${fmt(r.dI).padStart(6)}   ` +
        `${fmt(r.meterTp).padStart(7)} ${fmt(r.ffTp).padStart(8)} ${fmt(r.dTp).padStart(6)}   ${r.ok ? 'yes' : 'NO'}`
    );
  }
  if (failures > 0) {
    console.error(`\n${failures} oracle check(s) failed.`);
    process.exit(1);
  }
  console.log(
    `\nAll ${checked} measurable fixtures agree: |dI| <= ${tolerances.integratedLufs} LU, |dTP| <= ${tolerances.truePeakDbtp} dB.`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
