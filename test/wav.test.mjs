import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { WavError, encodeWavPcm, parseWav } from '../src/wav.mjs';
import { fixtureBytes, ROOT } from './helpers.mjs';

function makeSine(seconds, amp, sampleRate = 48000) {
  const n = Math.round(seconds * sampleRate);
  const a = new Float64Array(n);
  for (let i = 0; i < n; i += 1) a[i] = amp * Math.sin((2 * Math.PI * 1000 * i) / sampleRate);
  return a;
}

test('parseWav reads RIFF/WAVE PCM metadata and samples', () => {
  const src = makeSine(0.25, 0.25);
  const buf = encodeWavPcm({ sampleRate: 48000, bitsPerSample: 16, channels: [src, src] });
  const wav = parseWav(buf);
  assert.equal(wav.container, 'RIFF/WAVE');
  assert.equal(wav.encoding, 'PCM');
  assert.equal(wav.formatTag, 1);
  assert.equal(wav.sampleRate, 48000);
  assert.equal(wav.bitsPerSample, 16);
  assert.equal(wav.channels, 2);
  assert.equal(wav.frames, 12000);
  assert.ok(Math.abs(wav.durationSec - 0.25) < 1e-12);
  assert.equal(wav.samples.length, 2);
  // 16-bit decode uses /32768; 0.25 amplitude is close to the decoded maximum.
  let peak = 0;
  for (const s of wav.samples[0]) peak = Math.max(peak, Math.abs(s));
  assert.ok(peak > 0.249 && peak <= 0.25 + 1e-4);
  assert.deepEqual(Array.from(wav.samples[0].subarray(0, 4)), Array.from(wav.samples[1].subarray(0, 4)));
});

test('24-bit decode and encode round-trip keeps sign and scale', () => {
  const n = 2400;
  const a = new Float64Array(n);
  const b = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    a[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000);
    b[i] = -a[i];
  }
  const buf = encodeWavPcm({ sampleRate: 48000, bitsPerSample: 24, channels: [a, b] });
  assert.equal(buf.length, 44 + n * 2 * 3);
  const wav = parseWav(buf);
  assert.equal(wav.bitsPerSample, 24);
  assert.equal(wav.channels, 2);
  assert.ok(Math.abs(wav.samples[0][100]) > 0.1);
  // Channels should be exact negations after symmetric quantisation.
  for (let i = 0; i < 50; i += 1) {
    assert.ok(Math.abs(wav.samples[0][i] + wav.samples[1][i]) < 2e-6);
  }
  const peak = Math.max(...Array.from(wav.samples[0], Math.abs));
  assert.ok(peak > 0.499 && peak <= 0.5001);
});

test('44.1 kHz frames round-trip exactly (no resampling)', () => {
  const a = makeSine(0.1, 0.3, 44100);
  const buf = encodeWavPcm({ sampleRate: 44100, bitsPerSample: 16, channels: [a] });
  const wav = parseWav(buf);
  assert.equal(wav.sampleRate, 44100);
  assert.equal(wav.frames, 4410);
  assert.equal(wav.channels, 1);
  assert.ok(Math.abs(wav.samples[0][12] - Math.round(a[12] * 32767) / 32768) < 1e-6);
});

test('rejects non-WAV and truncated containers with named errors', () => {
  assert.throws(
    () => parseWav(Buffer.from('not a wave file at all')),
    (e) => e instanceof WavError && e.code === 'NOT_WAV'
  );
  const good = fixtureBytes('pass-ebu');
  assert.throws(
    () => parseWav(good.subarray(0, good.length - 1000)),
    (e) => e instanceof WavError && e.code === 'TRUNCATED_CHUNK'
  );
  const head = good.subarray(0, 44);
  assert.throws(
    () => parseWav(head),
    (e) => e instanceof WavError && e.code === 'TRUNCATED_CHUNK'
  );
});

test('rejects invalid header arithmetic', () => {
  const good = fixtureBytes('pass-ebu');
  const bad = Buffer.from(good);
  bad.writeUInt16LE(1234, 32); // blockAlign no longer channels * bytes/sample
  assert.throws(
    () => parseWav(bad),
    (e) => e instanceof WavError && e.code === 'INVALID_HEADER'
  );
});

test('unsupported fixtures produce named WavError codes', () => {
  const cases = [
    ['unsupported-float32', 'UNSUPPORTED_FORMAT'],
    ['unsupported-96k', 'UNSUPPORTED_SAMPLE_RATE'],
    ['unsupported-8bit', 'UNSUPPORTED_BIT_DEPTH'],
    ['unsupported-6ch', 'UNSUPPORTED_CHANNEL_COUNT'],
  ];
  for (const [id, code] of cases) {
    assert.throws(
      () => parseWav(fixtureBytes(id)),
      (e) => e instanceof WavError && e.code === code,
      `${id} should fail with ${code}`
    );
  }
});

test('fixture WAV files exist on disk and are byte-identical to manifest hashes', async () => {
  const { createHash } = await import('node:crypto');
  const { readManifest } = await import('./helpers.mjs');
  const manifest = readManifest();
  for (const f of manifest.fixtures) {
    const bytes = readFileSync(path.join(ROOT, f.file));
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.equal(digest, f.sha256, `${f.id} sha256`);
    assert.equal(bytes.length, f.bytes, `${f.id} byte length`);
  }
});
