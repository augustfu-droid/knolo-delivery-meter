/**
 * Strict PCM WAV reader and PCM WAV writer for the Delivery Meter pack.
 *
 * Supported input: RIFF/WAVE, linear PCM (format tag 1), mono or stereo,
 * 44.1 kHz or 48 kHz, 16-bit or 24-bit. Everything else is refused with a
 * named error so the caller can turn it into a HOLD rather than a guess.
 *
 * No dependencies. No network. No decoding of compressed audio.
 */

export class WavError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'WavError';
    this.code = code;
    this.details = details;
  }
}

const RIFF = 0x46464952; // "RIFF"
const WAVE = 0x45564157; // "WAVE"
const FMT = 0x20746d66; // "fmt "
const DATA = 0x61746164; // "data"

export const SUPPORTED_SAMPLE_RATES = Object.freeze([44100, 48000]);
export const SUPPORTED_BIT_DEPTHS = Object.freeze([16, 24]);
export const SUPPORTED_CHANNELS = Object.freeze([1, 2]);

function ascii(buf, offset, length) {
  return buf.toString('ascii', offset, offset + length);
}

/**
 * Parse a PCM WAV buffer into per-channel Float64Array samples in [-1, 1).
 *
 * Throws WavError for anything this meter cannot measure. Callers that only
 * want a decision should use analyzeWavBuffer() in src/analyze.mjs.
 */
export function parseWav(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new WavError('NOT_A_BUFFER', 'Expected a Buffer of WAV bytes.');
  }
  if (buffer.length < 12) {
    throw new WavError('NOT_WAV', 'File is shorter than a RIFF/WAVE header.');
  }
  if (ascii(buffer, 0, 4) !== 'RIFF') {
    throw new WavError('NOT_WAV', 'Missing RIFF container signature.');
  }
  if (ascii(buffer, 8, 4) !== 'WAVE') {
    throw new WavError('NOT_WAV', 'RIFF container is not WAVE.');
  }

  let fmt = null;
  let data = null;
  let cursor = 12;
  while (cursor + 8 <= buffer.length) {
    const id = ascii(buffer, cursor, 4);
    const size = buffer.readUInt32LE(cursor + 4);
    const payload = cursor + 8;
    if (payload + size > buffer.length) {
      throw new WavError(
        'TRUNCATED_CHUNK',
        `Chunk "${id}" declares ${size} bytes but only ${buffer.length - payload} remain.`
      );
    }
    if (id === 'fmt ') {
      if (size < 16) throw new WavError('INVALID_FMT', 'fmt chunk is shorter than 16 bytes.');
      fmt = {
        formatTag: buffer.readUInt16LE(payload),
        channels: buffer.readUInt16LE(payload + 2),
        sampleRate: buffer.readUInt32LE(payload + 4),
        byteRate: buffer.readUInt32LE(payload + 8),
        blockAlign: buffer.readUInt16LE(payload + 12),
        bitsPerSample: buffer.readUInt16LE(payload + 14),
      };
    } else if (id === 'data' && data === null) {
      data = { offset: payload, size };
    }
    // Chunks are word-aligned: an odd size is followed by one pad byte.
    cursor = payload + size + (size % 2);
  }

  if (!fmt) throw new WavError('MISSING_FMT', 'No fmt chunk found.');
  if (!data) throw new WavError('MISSING_DATA', 'No data chunk found.');

  const details = { ...fmt, dataBytes: data.size };

  if (fmt.formatTag !== 1) {
    throw new WavError(
      'UNSUPPORTED_FORMAT',
      `WAV format tag ${fmt.formatTag} is not linear PCM (tag 1). Compressed or float WAV is out of scope.`,
      details
    );
  }
  if (!SUPPORTED_SAMPLE_RATES.includes(fmt.sampleRate)) {
    throw new WavError(
      'UNSUPPORTED_SAMPLE_RATE',
      `Sample rate ${fmt.sampleRate} Hz is not one of 44100 or 48000 Hz.`,
      details
    );
  }
  if (!SUPPORTED_BIT_DEPTHS.includes(fmt.bitsPerSample)) {
    throw new WavError(
      'UNSUPPORTED_BIT_DEPTH',
      `${fmt.bitsPerSample}-bit PCM is not one of 16 or 24 bits.`,
      details
    );
  }
  if (!SUPPORTED_CHANNELS.includes(fmt.channels)) {
    throw new WavError(
      'UNSUPPORTED_CHANNEL_COUNT',
      `${fmt.channels} channels is not mono (1) or stereo (2).`,
      details
    );
  }
  const blockAlign = fmt.channels * (fmt.bitsPerSample / 8);
  if (fmt.blockAlign !== blockAlign) {
    throw new WavError(
      'INVALID_HEADER',
      `fmt blockAlign ${fmt.blockAlign} does not equal channels * bytesPerSample (${blockAlign}).`,
      details
    );
  }
  const expectedByteRate = fmt.sampleRate * blockAlign;
  if (fmt.byteRate !== expectedByteRate) {
    throw new WavError(
      'INVALID_HEADER',
      `fmt byteRate ${fmt.byteRate} does not equal sampleRate * blockAlign (${expectedByteRate}).`,
      details
    );
  }
  if (data.size % blockAlign !== 0) {
    throw new WavError(
      'TRUNCATED_DATA',
      `data chunk size ${data.size} is not a whole number of ${blockAlign}-byte frames.`,
      details
    );
  }

  const frames = data.size / blockAlign;
  const channels = Array.from({ length: fmt.channels }, () => new Float64Array(frames));
  const bytesPerSample = fmt.bitsPerSample / 8;
  let p = data.offset;
  for (let n = 0; n < frames; n += 1) {
    for (let c = 0; c < fmt.channels; c += 1) {
      let value;
      if (bytesPerSample === 2) {
        value = buffer.readInt16LE(p) / 32768;
      } else {
        const raw = buffer[p] | (buffer[p + 1] << 8) | (buffer[p + 2] << 16);
        value = (raw & 0x800000 ? raw - 0x1000000 : raw) / 8388608;
      }
      channels[c][n] = value;
      p += bytesPerSample;
    }
  }

  return {
    container: 'RIFF/WAVE',
    formatTag: fmt.formatTag,
    encoding: 'PCM',
    sampleRate: fmt.sampleRate,
    bitsPerSample: fmt.bitsPerSample,
    channels: fmt.channels,
    frames,
    durationSec: frames / fmt.sampleRate,
    dataBytes: data.size,
    samples: channels,
  };
}

/**
 * Encode channel Float64Array samples as PCM WAV. Used by the fixture
 * generator and by tests. `bitsPerSample` must be 16 or 24.
 *
 * Samples are quantised with round-half-away-from-zero and clipped only when
 * a caller explicitly asks for clipping (the generator never relies on it).
 */
export function encodeWavPcm({ sampleRate, bitsPerSample, channels, clamp = true }) {
  if (!SUPPORTED_SAMPLE_RATES.includes(sampleRate)) {
    throw new WavError('UNSUPPORTED_SAMPLE_RATE', `Cannot encode ${sampleRate} Hz.`);
  }
  if (!SUPPORTED_BIT_DEPTHS.includes(bitsPerSample)) {
    throw new WavError('UNSUPPORTED_BIT_DEPTH', `Cannot encode ${bitsPerSample}-bit PCM.`);
  }
  if (!Array.isArray(channels) || channels.length < 1 || channels.length > 2) {
    throw new WavError('UNSUPPORTED_CHANNEL_COUNT', 'Encode expects 1 or 2 channels.');
  }
  const frameCount = channels[0].length;
  if (!channels.every((ch) => ch.length === frameCount)) {
    throw new WavError('INVALID_CHANNEL_DATA', 'All channels must have the same length.');
  }
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = channels.length * bytesPerSample;
  const dataBytes = frameCount * blockAlign;
  const out = Buffer.alloc(44 + dataBytes);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + dataBytes, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(channels.length, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * blockAlign, 28);
  out.writeUInt16LE(blockAlign, 32);
  out.writeUInt16LE(bitsPerSample, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(dataBytes, 40);

  const scale = bitsPerSample === 16 ? 32767 : 8388607;
  let p = 44;
  for (let n = 0; n < frameCount; n += 1) {
    for (let c = 0; c < channels.length; c += 1) {
      let s = channels[c][n];
      if (clamp) s = Math.max(-1, Math.min(1, s));
      const v = Math.round(s * scale);
      if (bitsPerSample === 16) {
        out.writeInt16LE(v, p);
      } else {
        out.writeIntLE(v, p, 3);
      }
      p += bytesPerSample;
    }
  }
  return out;
}
