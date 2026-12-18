import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeWavBuffer } from '../src/analyze.mjs';
import { decideDelivery } from '../src/decision.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function readManifest() {
  return JSON.parse(readFileSync(path.join(ROOT, 'fixtures', 'manifest.json'), 'utf8'));
}

export function manifestFixture(id) {
  const m = readManifest();
  const f = m.fixtures.find((x) => x.id === id);
  if (!f) throw new Error(`Unknown fixture ${id}`);
  return f;
}

export function fixtureBytes(id) {
  const f = manifestFixture(id);
  return readFileSync(path.join(ROOT, f.file));
}

const analysisCache = new Map();

export function analyzeFixture(id) {
  if (!analysisCache.has(id)) analysisCache.set(id, analyzeWavBuffer(fixtureBytes(id)));
  return analysisCache.get(id);
}

const decisionCache = new Map();

export function decideFixture(id, target = manifestFixture(id).target) {
  const key = `${id}::${target}`;
  if (!decisionCache.has(key)) decisionCache.set(key, decideDelivery(analyzeFixture(id), target));
  return decisionCache.get(key);
}
