---
name: format-and-channels
rule_id: R4
description: Preconditions for measuring — PCM WAV, 44.1 or 48 kHz, 16 or 24-bit PCM, mono or stereo, at least 400 ms.
---

# R4 — Format and channel preconditions

Measure only input this rule defines. A file that fails a precondition gets a named reason and `HOLD`; it never gets PASS.

## Accepted input

- Container: RIFF/WAVE with a valid `fmt ` and `data` chunk; `blockAlign = channels * bytesPerSample`; data is a whole number of frames.
- Encoding: linear PCM only (`formatTag = 1`). Float, compressed and other tags are refused; WAVE_FORMAT_EXTENSIBLE (`0xFFFE`) 24-bit PCM is also refused as `UNSUPPORTED_FORMAT` in v1.
- Sample rate: 44.1 kHz or 48 kHz. K-weighting coefficients are recalculated for 44.1 kHz.
- Bit depth: 16-bit or 24-bit PCM. Other depths are refused.
- Channels: mono (1) or stereo (2). Channel weights are 1.0 each; LFE is not accepted. No 5.1 or other layouts.
- Duration: at least 400 ms, the length of one BS.1770 block. A shorter file cannot be measured.

## Named HOLD reasons

| Reason | Meaning |
| --- | --- |
| `UNSUPPORTED_FORMAT` | Not linear PCM |
| `UNSUPPORTED_SAMPLE_RATE` | Not 44.1 or 48 kHz |
| `UNSUPPORTED_BIT_DEPTH` | Not 16 or 24-bit |
| `UNSUPPORTED_CHANNEL_COUNT` | Not mono or stereo |
| `PROGRAM_TOO_SHORT` | Fewer than 400 ms |
| `SILENT_PROGRAMME` | All-zero audio |
| `TRUNCATED_CHUNK`, `TRUNCATED_DATA`, `INVALID_HEADER` | Malformed WAV |

## Channel count matters

The same 1 kHz samples at amplitude 0.5 read about -9.0 LUFS in one channel and -6.0 LUFS duplicated to both channels (about +3.01 LU). State the channel count and never silently downmix or upmix.

Rule id: R4.
