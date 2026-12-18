#!/usr/bin/env node
/**
 * Optional oracle checks for the Delivery Meter fixture suite.
 *
 *   node scripts/oracle.mjs            run the LIVE meter and compare it with
 *                                      the committed exact / ffmpeg references
 *   node scripts/oracle.mjs --write    (re)record ffmpeg ebur128 values in the
 *                                      manifest (the live meter is used too)
 *
 * Three independent comparisons for every measurable fixture:
 *   1. live integrated loudness vs committed ffmpeg ebur128 integrated loudness
 *      (tolerance 0.25 LU, all 12 measurable fixtures);
 *   2. live true peak vs the committed exact zero-extended band-limited 8x FFT
 *      reference from scripts/exact-reference.py (tolerance 0.05 dB, all 12);
 *   3. live true peak vs committed ffmpeg ebur128 true peak (tolerance 0.5 dB)
 *      ONLY where ffmpegTruePeakComparable is true. ffmpeg's edge handling and
 *      its resampler under-read near-Nyquist / wideband content; those
 *      fixtures record its value but use the exact FFT reference instead.
 *
 * The manifest meter values (produced by the same code at fixture generation)
 * are also checked against the live meter for drift. ffmpeg is optional for
 * the check; `--write` needs it. numpy is only needed to regenerate the exact
 * reference with scripts/exact-reference.py, not for this script.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeWavBuffer } from '../src/analyze.mjs';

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

function fmt(n, digits = 3) {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a';
  return n.toFixed(digits);
}

function main() {
  const write = process.argv.includes('--write');
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  const version = ffmpegVersion();
  if (write && !version) {
    console.error('ffmpeg not found; cannot record oracle values. Tests do not need it.');
    process.exit(1);
  }

  const tol = manifest.tolerances;
  let failures = 0;
  let liveCount = 0;
  const rows = [];

  for (const fixture of manifest.fixtures) {
    if (!fixture.measurable) {
      if (write) fixture.oracle = null;
      continue;
    }
    liveCount += 1;
    const file = path.join(ROOT, fixture.file);
    const live = analyzeWavBuffer(readFileSync(file));
    if (!live.measurable) {
      console.error(`${fixture.id}: LIVE METER says not measurable: ${live.reasonCode}`);
      failures += 1;
      continue;
    }
    const liveI = live.metrics.integratedLufs;
    const liveTp = live.metrics.truePeakDbtp;

    // live meter must reproduce the committed manifest meter (drift guard).
    if (liveI !== fixture.meter.integratedLufs || liveTp !== fixture.meter.truePeakDbtp) {
      console.error(
        `${fixture.id}: LIVE METER drifted from manifest meter: live I=${liveI} TP=${liveTp}, manifest I=${fixture.meter.integratedLufs} TP=${fixture.meter.truePeakDbtp}`
      );
      failures += 1;
    }

    if (!fixture.exact || typeof fixture.exact.truePeakDbtp !== 'number') {
      console.error(`${fixture.id}: no committed exact true-peak reference (run python3 scripts/exact-reference.py --write)`);
      failures += 1;
      continue;
    }
    const dExact = liveTp - fixture.exact.truePeakDbtp;
    const okExact = Math.abs(dExact) <= tol.truePeakExactDbtp;

    let fresh = null;
    if (version) {
      try {
        fresh = runFfmpeg(file);
      } catch (error) {
        console.error(`ffmpeg failed for ${fixture.id}: ${error.message}`);
        failures += 1;
        continue;
      }
    }

    if (write) {
      fixture.oracle = {
        integratedLufs: fresh.integratedLufs,
        ffmpegTruePeakDbtp: fresh.truePeakDbtp,
        loudnessRangeLu: fresh.loudnessRangeLu,
        ffmpegTruePeakComparable: fixture.ffmpegTruePeakComparable !== false,
      };
    }

    const oracle = fixture.oracle;
    if (!oracle) {
      console.error(`${fixture.id}: no committed oracle record (run with --write)`);
      failures += 1;
      continue;
    }

    const dI = liveI - oracle.integratedLufs;
    const okI = Math.abs(dI) <= tol.integratedLufs;
    const dFf = liveTp - oracle.ffmpegTruePeakDbtp;
    const comparable = oracle.ffmpegTruePeakComparable === true;
    const okFf = !comparable || Math.abs(dFf) <= tol.truePeakFfmpegComparableDbtp;
    const ok = okExact && okI && okFf;

    if (fresh) {
      // The committed oracle must still be reproducible by this ffmpeg.
      const drift = Math.max(
        Math.abs(oracle.integratedLufs - fresh.integratedLufs),
        Math.abs(oracle.ffmpegTruePeakDbtp - fresh.truePeakDbtp)
      );
      if (drift > 0.051) {
        console.error(
          `${fixture.id}: recorded ffmpeg oracle drifted by ${drift.toFixed(2)} from this ffmpeg ` +
            `(recorded I=${oracle.integratedLufs} TP=${oracle.ffmpegTruePeakDbtp}; fresh I=${fresh.integratedLufs} TP=${fresh.truePeakDbtp})`
        );
        failures += 1;
      }
    }

    if (!ok) {
      failures += 1;
      console.error(
        `${fixture.id}: LIVE METER outside oracle tolerance: ` +
          `dI=${dI.toFixed(3)} (limit ${tol.integratedLufs}), dExact=${dExact.toFixed(3)} (limit ${tol.truePeakExactDbtp}), ` +
          `dFfmpeg=${dFf.toFixed(3)} (comparable=${comparable}, limit ${tol.truePeakFfmpegComparableDbtp})`
      );
    }
    rows.push({
      id: fixture.id,
      liveI,
      ffI: oracle.integratedLufs,
      dI,
      liveTp,
      exactTp: fixture.exact.truePeakDbtp,
      dExact,
      ffTp: oracle.ffmpegTruePeakDbtp,
      dFf,
      comparable,
      ok,
    });
  }

  if (write) {
    manifest.oracle = {
      name: 'ffmpeg',
      version,
      filter: 'ebur128=peak=true',
      command: 'ffmpeg -hide_banner -nostats -i <fixture> -filter_complex ebur128=peak=true -f null -',
      note: 'Recorded from ffmpeg during pack preparation. Integrated loudness is compared for every fixture; ffmpeg true peak only where ffmpegTruePeakComparable is true. Tests read these committed values; ffmpeg is not needed to run tests.',
    };
    writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`Recorded ffmpeg ${version} oracle values for ${liveCount} measurable fixtures.`);
  }

  console.log(
    `\nDelivery Meter oracle check — LIVE meter vs committed references${version ? ` (ffmpeg ${version} re-read)` : ' (ffmpeg not installed: committed ffmpeg values used)'}`
  );
  console.log('id                 liveI   ffI     dI    liveTP   exactTP dExact   ffTP   dFf  ffTPcmp ok');
  for (const r of rows) {
    console.log(
      `${r.id.padEnd(18)} ${fmt(r.liveI, 2).padStart(6)} ${fmt(r.ffI, 2).padStart(6)} ${fmt(r.dI, 2).padStart(6)}   ` +
        `${fmt(r.liveTp, 2).padStart(6)} ${fmt(r.exactTp, 2).padStart(8)} ${fmt(r.dExact, 2).padStart(6)}   ` +
        `${fmt(r.ffTp, 2).padStart(6)} ${fmt(r.dFf, 2).padStart(6)}  ${r.comparable ? 'yes' : 'no '}       ${r.ok ? 'yes' : 'NO'}`
    );
  }
  if (failures > 0) {
    console.error(`\n${failures} oracle check(s) failed.`);
    process.exit(1);
  }
  console.log(
    `\nAll ${liveCount} measurable fixtures: live meter vs exact 8x FFT |dTP| <= ${tol.truePeakExactDbtp} dB; ` +
      `vs ffmpeg |dI| <= ${tol.integratedLufs} LU; ffmpeg TP only where comparable (<= ${tol.truePeakFfmpegComparableDbtp} dB).`
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
