/**
 * Shared helpers for the Delivery Meter evidence scripts.
 * Paths are resolved from this file so scripts work from any directory.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EVIDENCE = path.join(ROOT, 'evidence');
export const RECEIPTS_DIR = path.join(EVIDENCE, 'receipts');
export const SKILLS_DIR = path.join(ROOT, 'skills');
export const FIXTURES_DIR = path.join(ROOT, 'fixtures');
export const CLI_BIN = path.join(ROOT, 'node_modules', '@knolo', 'cli', 'bin', 'knolo.mjs');
export const BOX_BIN = path.join(ROOT, 'node_modules', '@knolo', 'box', 'bin', 'knolo-box.mjs');
export const MCP_BIN = path.join(ROOT, 'node_modules', '@knolo', 'mcp', 'bin', 'knolo-mcp.mjs');

export const PINNED_PACKAGES = {
  '@knolo/cli': '6.2.12',
  '@knolo/box': '0.1.3',
  '@knolo/mcp': '0.2.5',
  '@knolo/core': '6.2.6',
};

export function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function sha256File(file) {
  return sha256Hex(readFileSync(file));
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

export function packageVersions() {
  const out = {};
  for (const pkg of Object.keys(PINNED_PACKAGES)) {
    out[pkg] = readJson(path.join(ROOT, 'node_modules', ...pkg.split('/'), 'package.json')).version;
  }
  return out;
}

/**
 * Run a Knolo CLI command (`knolo` or `knolo-box`).
 * Returns { status, stdout, stderr, json } without throwing for a non-zero exit.
 */
export function runKnolo(kind, args, { env = {}, cwd = ROOT } = {}) {
  const bin = kind === 'box' ? BOX_BIN : CLI_BIN;
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  let json = null;
  const stdout = (result.stdout ?? '').trim();
  try {
    json = stdout ? JSON.parse(stdout) : null;
  } catch {
    json = null;
  }
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', json };
}

export function runCmd(command, args, { env = {}, cwd = ROOT } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error: result.error ?? null };
}

export function compactError(stdout, stderr, max = 800) {
  const text = `${stderr ?? ''}\n${stdout ?? ''}`.trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function loadPins() {
  const pins = readJson(path.join(EVIDENCE, 'pins.json'));
  const scope = pins.scopes?.skills;
  const report = readJson(path.join(EVIDENCE, 'export-report.json'));
  const image = report.images?.find((i) => i.scope === 'skills');
  assert(scope, 'evidence/pins.json has no skills scope');
  assert(image, 'evidence/export-report.json has no skills image');
  return {
    pins,
    scope,
    report,
    image,
    sha256: scope.sha256,
    stateRoot: scope.stateRoot,
    sourceDigest: scope.sourceDigest,
    bytes: image.bytes,
    chunks: image.chunks,
  };
}

export function exists(file) {
  return existsSync(file);
}
