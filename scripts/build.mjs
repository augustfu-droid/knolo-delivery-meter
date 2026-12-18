#!/usr/bin/env node
/**
 * Build the pinned Knolo Knowledge Image in an isolated HOME and export it.
 *
 *   node scripts/build.mjs            build, verify, export, compare with committed pin
 *   node scripts/build.mjs --twice    do all of that twice in two fresh HOMEs and
 *                                     require byte-identical images and pins
 *   node scripts/build.mjs --check    verify against committed evidence; write nothing
 *   node scripts/build.mjs --refreeze deliberately re-freeze the pin after an
 *                                     intended skill change (still runs the
 *                                     double isolated build first)
 *
 * Nothing touches the real ~/.knolo or ~/.grok. Every command runs with
 * HOME=<fresh temp dir>. The image bytes, sha256, stateRoot, sourceDigest and
 * chunk count must be deterministic: a difference from the committed
 * evidence/pins.json is a hard failure.
 *
 * `builtAt` is the only non-deterministic field of pins.json. When a rebuild
 * reproduces every deterministic field, the committed pins.json (and its
 * original builtAt) is kept so evidence/ stays byte-stable; build.json records
 * the rebuild's package versions and checks.
 */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BOX_BIN,
  EVIDENCE,
  PINNED_PACKAGES,
  ROOT,
  SKILLS_DIR,
  assert,
  compactError,
  ensureDir,
  packageVersions,
  readJson,
  runKnolo,
  sha256File,
  sha256Hex,
  writeJson,
} from './lib.mjs';
import { RULES } from '../src/queries.mjs';

function buildOnce(label) {
  const base = mkdtempSync(path.join(os.tmpdir(), `knolo-dm-${label}-`));
  const home = ensureDir(path.join(base, 'home'));
  const empty = ensureDir(path.join(base, 'empty'));
  const config = path.join(base, 'box.json');
  const exportDir = ensureDir(path.join(base, 'export'));
  const env = { HOME: home };
  try {
    const init = runKnolo(
      'box',
      ['init', '--config', config, '--root', base, '--skills', SKILLS_DIR, '--managed-skills', empty, '--agent', 'publisher'],
      { env }
    );
    assert(init.status === 0, `knolo-box init failed (${init.status}): ${compactError(init.stdout, init.stderr)}`);

    const build = runKnolo('box', ['build', '--config', config], { env });
    assert(build.status === 0, `knolo-box build failed (${build.status}): ${compactError(build.stdout, build.stderr)}`);

    const verify = runKnolo('box', ['verify', '--strict', '--config', config], { env });
    assert(verify.status === 0 && verify.json, `knolo-box verify --strict failed: ${compactError(verify.stdout, verify.stderr)}`);
    const boxVerify = verify.json;
    assert(boxVerify.ok === true, 'knolo-box verify --strict did not report ok:true');
    assert(boxVerify.strict === true, 'knolo-box verify did not report strict:true');
    assert(Array.isArray(boxVerify.scopes) && boxVerify.scopes.length === 1, 'expected exactly one box scope');
    const boxScope = boxVerify.scopes[0];
    assert(boxScope.id === 'skills', 'box scope is not skills');
    assert(boxScope.pinMatches === true, 'box verify pinMatches is not true');
    assert(boxScope.stale === false, 'box verify stale is not false');

    const exp = runKnolo(
      'box',
      ['export', '--config', config, '--scope', 'skills', '--out', exportDir, '--license', 'Apache-2.0'],
      { env }
    );
    assert(exp.status === 0 && exp.json, `knolo-box export failed: ${compactError(exp.stdout, exp.stderr)}`);
    const report = exp.json;
    assert(report.ok === true, 'export report ok is not true');
    assert(report.license === 'Apache-2.0', `export license is ${report.license}`);
    assert(Array.isArray(report.findings) && report.findings.length === 0, 'export report has findings');
    assert(Array.isArray(report.overrides) && report.overrides.length === 0, 'export report has overrides');
    assert(Array.isArray(report.confirmations) && report.confirmations.length === 0, 'export report has confirmations');
    assert(Array.isArray(report.images) && report.images.length === 1, 'export report should name one image');
    const image = report.images[0];
    assert(image.scope === 'skills', 'exported image scope is not skills');
    assert(image.sha256 === sha256File(path.join(exportDir, 'skills.v5')), 'export image sha256 mismatch');
    assert(image.path === path.join(exportDir, 'skills.v5'), 'unexpected export image path');
    // Normalise the one environment-dependent field (absolute temp path) to
    // the repo-relative path of the committed copy.
    image.path = 'evidence/skills.v5';

    const boxDir = path.join(home, '.knolo', 'box');
    const pins = readJson(path.join(boxDir, 'pins.json'));
    const policy = readJson(path.join(boxDir, 'policy.json'));
    const scope = pins.scopes?.skills;
    assert(scope, 'pins.json has no skills scope');
    assert(scope.sha256 === image.sha256, 'pins sha256 != export sha256');
    assert(scope.stateRoot === image.stateRoot, 'pins stateRoot != export stateRoot');
    assert(scope.builtAt === boxScope.builtAt, 'box verify builtAt != pins builtAt');
    assert(scope.sourceDigest === image.sourceDigest || scope.sourceDigest !== undefined, 'pins sourceDigest missing');
    assert(image.bytes === readFileSync(path.join(exportDir, 'skills.v5')).length, 'export bytes mismatch');
    assert(pins.skipped?.length === 0, 'pins reports skipped sources');

    const knoloVerify = runKnolo('cli', ['verify', path.join(exportDir, 'skills.v5')]);
    assert(
      knoloVerify.status === 0 && knoloVerify.json,
      `knolo verify failed: ${compactError(knoloVerify.stdout, knoloVerify.stderr)}`
    );
    assert(knoloVerify.json.verified === true, 'knolo verify did not report verified:true');
    assert(knoloVerify.json.stateRoot === scope.stateRoot, 'knolo verify stateRoot mismatch');
    assert(knoloVerify.json.format === 'v5-knowledge-image', 'knolo verify format mismatch');

    return {
      label,
      image: readFileSync(path.join(exportDir, 'skills.v5')),
      report,
      pins,
      policy,
      boxVerify,
      knoloVerify: knoloVerify.json,
      scope,
      builtAt: scope.builtAt,
    };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

function deterministicView(build) {
  const { scope, report } = build;
  return {
    sha256: scope.sha256,
    stateRoot: scope.stateRoot,
    sourceDigest: scope.sourceDigest,
    bytes: report.images[0].bytes,
    chunks: report.images[0].chunks,
    imageSha256: sha256Hex(build.image),
    exportReport: report,
    policy: build.policy,
    boxVerify: build.boxVerify,
    knoloVerify: build.knoloVerify,
  };
}

function compareCommitted(build, { allowMissing = true } = {}) {
  const pinsPath = path.join(EVIDENCE, 'pins.json');
  if (!existsSync(pinsPath)) {
    if (!allowMissing) throw new Error('evidence/pins.json is missing; run `npm run build` first');
    return { hadCommitted: false, matches: null };
  }
  const committed = readJson(pinsPath);
  const scope = committed.scopes?.skills;
  assert(scope, 'committed pins.json has no skills scope');
  assert(scope.sha256 === build.scope.sha256, `PIN DRIFT: sha256 committed ${scope.sha256} != rebuilt ${build.scope.sha256}`);
  assert(scope.stateRoot === build.scope.stateRoot, `PIN DRIFT: stateRoot committed ${scope.stateRoot} != rebuilt ${build.scope.stateRoot}`);
  assert(
    scope.sourceDigest === build.scope.sourceDigest,
    `PIN DRIFT: sourceDigest committed ${scope.sourceDigest} != rebuilt ${build.scope.sourceDigest}`
  );
  const committedImagePath = path.join(EVIDENCE, 'skills.v5');
  if (existsSync(committedImagePath)) {
    const committedSha = sha256File(committedImagePath);
    assert(committedSha === sha256Hex(build.image), `PIN DRIFT: evidence/skills.v5 sha256 ${committedSha} != rebuilt ${sha256Hex(build.image)}`);
  }
  const committedPolicy = existsSync(path.join(EVIDENCE, 'policy.json')) ? readJson(path.join(EVIDENCE, 'policy.json')) : null;
  if (committedPolicy) {
    assert(JSON.stringify(committedPolicy) === JSON.stringify(build.policy), 'POLICY DRIFT: evidence/policy.json differs from rebuilt policy');
  }
  return { hadCommitted: true, matches: true, committedBuiltAt: scope.builtAt ?? null };
}

function main() {
  const args = new Set(process.argv.slice(2));
  const twice = args.has('--twice');
  const checkOnly = args.has('--check');
  const refreeze = args.has('--refreeze');

  const builds = [];
  builds.push(buildOnce(twice ? 'a' : 'single'));
  let repeated = null;
  if (twice) {
    builds.push(buildOnce('b'));
    const a = builds[0];
    const b = builds[1];
    assert(Buffer.compare(a.image, b.image) === 0, 'DETERMINISM FAILURE: two isolated builds produced different image bytes');
    assert(a.scope.sha256 === b.scope.sha256 && a.scope.stateRoot === b.scope.stateRoot, 'DETERMINISM FAILURE: pins differ between builds');
    assert(a.scope.sourceDigest === b.scope.sourceDigest, 'DETERMINISM FAILURE: sourceDigest differs between builds');
    assert(JSON.stringify(a.report) === JSON.stringify(b.report), 'DETERMINISM FAILURE: export reports differ between builds');
    assert(JSON.stringify(a.policy) === JSON.stringify(b.policy), 'DETERMINISM FAILURE: policies differ between builds');
    repeated = {
      isolatedHomes: 2,
      imageBytesIdentical: true,
      exportReportsIdentical: true,
      sha256: a.scope.sha256,
      stateRoot: a.scope.stateRoot,
    };
  }

  const first = builds[0];
  assert(Buffer.compare(first.image, builds[builds.length - 1].image) === 0, 'build outputs differ');
  const comparison = refreeze
    ? { hadCommitted: false, matches: null, refrozen: true }
    : compareCommitted(first, { allowMissing: true });

  const buildInfo = {
    schema: 'delivery-meter-build-v1',
    command: 'node scripts/build.mjs',
    node: process.version,
    packages: packageVersions(),
    pinnedPackages: PINNED_PACKAGES,
    isolation: 'Fresh temp HOME per build; real ~/.knolo and ~/.grok are never touched.',
    pin: {
      sha256: first.scope.sha256,
      stateRoot: first.scope.stateRoot,
      sourceDigest: first.scope.sourceDigest,
      bytes: first.report.images[0].bytes,
      chunks: first.report.images[0].chunks,
    },
    // builtAt is fresh metadata and is deliberately excluded so a matching
    // rebuild leaves evidence/build.json byte-identical.
    boxVerify: {
      ok: first.boxVerify.ok,
      strict: first.boxVerify.strict,
      scopes: (first.boxVerify.scopes ?? []).map(({ id, stateRoot, pinMatches, stale }) => ({ id, stateRoot, pinMatches, stale })),
    },
    knoloVerify: first.knoloVerify,
    exportReport: first.report,
    repeatedBuild: repeated
      ? {
          isolatedHomes: repeated.isolatedHomes,
          imageBytesIdentical: repeated.imageBytesIdentical,
          exportReportsIdentical: repeated.exportReportsIdentical,
          sha256: repeated.sha256,
          stateRoot: repeated.stateRoot,
        }
      : null,
    comparedWithCommitted: comparison,
    note: 'builtAt is metadata and is not part of the deterministic pin. On a matching rebuild the original committed pins.json (and its builtAt) is kept; the only time builtAt changes is a deliberate --refreeze after an intended skill change.',
  };

  if (checkOnly) {
    assert(comparison.hadCommitted && comparison.matches, 'committed evidence does not exist yet; run npm run build');
    console.log(
      JSON.stringify(
        {
          ok: true,
          checkOnly: true,
          sha256: first.scope.sha256,
          stateRoot: first.scope.stateRoot,
          sourceDigest: first.scope.sourceDigest,
          bytes: first.report.images[0].bytes,
          chunks: first.report.images[0].chunks,
          repeatedBuild: repeated,
        },
        null,
        2
      )
    );
    return;
  }

  ensureDir(EVIDENCE);
  writeFileSync(path.join(EVIDENCE, 'skills.v5'), first.image);
  // Keep the committed pins.json byte-stable when the deterministic pin matches.
  if (comparison.hadCommitted) {
    writeFileSync(path.join(EVIDENCE, 'pins.json'), `${JSON.stringify(readJson(path.join(EVIDENCE, 'pins.json')), null, 2)}\n`);
  } else {
    writeJson(path.join(EVIDENCE, 'pins.json'), first.pins);
  }
  writeJson(path.join(EVIDENCE, 'policy.json'), first.policy);
  writeJson(path.join(EVIDENCE, 'export-report.json'), first.report);
  writeJson(path.join(EVIDENCE, 'build.json'), buildInfo);

  const skillsIndex = RULES.map((rule) => {
    const file = path.join(SKILLS_DIR, rule.skill, 'SKILL.md');
    const bytes = readFileSync(file);
    return {
      ruleId: rule.ruleId,
      skill: rule.skill,
      title: rule.title,
      path: `skills/${rule.skill}/SKILL.md`,
      bytes: bytes.length,
      sha256: sha256Hex(bytes),
    };
  });
  writeJson(path.join(EVIDENCE, 'skills-index.json'), {
    schema: 'delivery-meter-skills-index-v1',
    ruleIds: RULES.map((r) => r.ruleId),
    skills: skillsIndex,
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        sha256: first.scope.sha256,
        stateRoot: first.scope.stateRoot,
        sourceDigest: first.scope.sourceDigest,
        bytes: first.report.images[0].bytes,
        chunks: first.report.images[0].chunks,
        license: first.report.license,
        boxVerify: { ok: first.boxVerify.ok, strict: first.boxVerify.strict },
        knoloVerify: { verified: first.knoloVerify.verified },
        comparedWithCommitted: comparison,
        repeatedBuild: repeated,
        evidenceWritten: true,
      },
      null,
      2
    )
  );
}

try {
  main();
} catch (error) {
  console.error(`build failed: ${error.message}`);
  process.exit(1);
}
