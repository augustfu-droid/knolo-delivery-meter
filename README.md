# Delivery Meter — loudness and true-peak preflight

**A delivery spec says −16 LUFS ±1 LU and −1 dBTP. The file's sample peak is −3.93 dBFS, so it looks safe. Is the master deliverable?** No. Its 4× true peak is **−0.82 dBTP**. Delivery Meter returns **REJECT** with the reason `TRUE_PEAK_OVER_CEILING`.

Delivery Meter is an original, local-first **Knolo Lane 3 Knowledge Pack** and a dependency-free Node.js meter for **EBU R 128 / ITU-R BS.1770 programme loudness and true-peak delivery preflight**. Given a PCM WAV and a delivery target it returns `PASS` / `REJECT` / `HOLD` from **gated integrated loudness** and **4× oversampled true peak** — never from RMS or sample peak — and the five rule cards it applies are retrievable from a pinned Knolo Knowledge Image through the shipped read-only `@knolo/mcp` server and portable, redacted receipts.

- **Pin:** `sha256 492eea2c94bad2f645a4ee59dd6cdd512ace7054afe7949f4073fd6fa044b34d` · `stateRoot sha256-80e003d165e67db27730436cbbb5f64745b57aed4303b26ecdc82930aafe6c79` · 28,039 bytes · 24 chunks
- **License:** Apache-2.0 (`LICENSE`) · **AI disclosure:** see below
- **Pinned tools:** `@knolo/cli 6.2.12`, `@knolo/box 0.1.3`, `@knolo/mcp 0.2.5`, `@knolo/core 6.2.6` (all pinned in `package.json` / `package-lock.json`)
- **Runs on:** Node.js ≥ 22 (tested with Node 22.23.2 and Node 24.24.0; 56 tests pass on both). No network, no model, no hosted service. `ffmpeg` is optional and only used by `npm run oracle`.

> A receipt authenticates a retrieval record and the knowledge-image pins. It does **not** make a measurement true and it is not a certification. The meter's maths, the target table, and the guard band are the substance; the receipts are the evidence trail.

## Quickstart

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run build
npm run verify
npm run demo -- --fixture tp-burst --target podcast
```

Expected demo verdict for the signature fixture:

```text
Delivery Meter — fixture tp-burst -> target podcast
integrated loudness: -15.70 LUFS  (gated BS.1770-4; naive ungated RMS -16.56 LUFS, diagnostic only)
true peak:           -0.82 dBTP  (4x oversampling; sample peak -3.93 dBFS, not the ceiling measure)
loudness check: pass  (delta 0.30 LU; margin 0.70 LU; guard 0.1 LU)
true-peak check: fail  (headroom -0.18 dB; ceiling -1 dBTP; guard 0.1 dB)
verdict: REJECT
reasons: TRUE_PEAK_OVER_CEILING
```

Fresh end-to-end receipt collection (needs no network; it runs the real local MCP server and writes new receipts):

```bash
npm run evidence          # mount by digest -> MCP 2025-11-25 -> search/get/verify -> receipt export --redact
npm run receipts          # receipt verify + cite for all five + six negative controls
npm run host-check        # in-repo host gate: wrong target/rule/fixture/tamper negatives
npm run verify            # build twice, verify, test, optional ffmpeg oracle -> evidence/checked.json
npm run oracle            # optional: ffmpeg ebur128=peak=true cross-check
```

`npm run build` performs two independent isolated-`HOME` builds and requires byte-identical images, export reports and pins before writing evidence. `npm run verify` runs the same double build as part of the full acceptance run (the underlying script is `node scripts/build.mjs --twice`).

## Offline demo page

[`docs/index.html`](docs/index.html) is an optional single-file offline demo: pick a fixture and a target and see the recorded verdict, gated loudness, 4× true peak, sample peak, ffmpeg oracle values and per-check margins. It is a **static replay** of results computed by the real Node meter for every fixture × target (`npm run docs` regenerates it), has no external resources and makes no network requests. The Node CLI (`npm run demo -- --fixture tp-burst --target podcast`) is the live meter.

## The two traps this pack is built around

| Trap | Fixture | Naive shortcut | Correct measurement | Verdict |
| --- | --- | --- | --- | --- |
| **Gated vs naive mean** | `gated-intro` (5 s quiet + 5 s at −16 LUFS) | whole-file RMS-equivalent **−19.71 LUFS** → would reject | gated integrated **−16.13 LUFS** (ffmpeg −16.1) → PASS | `PASS` (podcast) |
| **Sample peak vs true peak** | `tp-burst` (1 kHz bed + 10 ms 12 kHz, 0.9 amplitude, 45° phase) | sample peak **−3.93 dBFS** → would pass −1 dBTP | 4× true peak **−0.82 dBTP** (ffmpeg −0.8), loudness −15.70 LUFS | `REJECT` (true peak only) |
| **Mono vs dual-mono** | `mono-tone` / `dual-mono-tone` (same 0.5 amplitude 1 kHz samples) | “the samples are the same” | −9.02 vs −6.01 LUFS = **+3.01 LU**; channel count is part of the measurement | both `REJECT` for the −16 target |

The gated reading is computed from 400 ms blocks with a 100 ms hop, a −70 LUFS absolute gate and a −10 LU relative gate, and averages **block powers**, not dB values. The true-peak reading oversamples every channel 4× with a 49-tap Kaiser-windowed sinc polyphase interpolator and takes the maximum of original and interpolated samples. `samplePeakDbfs` and the diagnostic `naiveUngatedRmsLufs` are reported for contrast and are **never** used for a target comparison.

## The five rule cards

Each card is a standalone `SKILL.md` with a stable rule id, a source path, and its own SHA-256 in `evidence/skills-index.json`. Every chunk is under the 1,600-byte search-excerpt limit. Each card is retrieved with exactly one distinct synthetic query.

| Rule | Skill / card | Retrieval query | SHA-256 (16-char prefix) |
| --- | --- | --- | --- |
| R1 | `skills/delivery-targets/SKILL.md` | `EBU delivery target tolerance` | `2a56376d85174902` |
| R2 | `skills/integrated-loudness/SKILL.md` | `gated integrated loudness relative gate blocks` | `df152844457601a8` |
| R3 | `skills/true-peak/SKILL.md` | `true peak sample peak oversampling` | `0bd157551c8c8c57` |
| R4 | `skills/format-and-channels/SKILL.md` | `PCM WAV channels sample rate bit depth` | `bee107ed3165ded7` |
| R5 | `skills/delivery-decision/SKILL.md` | `PASS REJECT HOLD guard band decision` | `9e27ec9d9dc3775f` |

The table shows a 16-char prefix; the authoritative full SHA-256 and byte length of each card are in [`evidence/skills-index.json`](evidence/skills-index.json), which is generated by `npm run build` from the card files.

What each card says, in one line:

- **R1 `delivery-targets`** — pick the target before measuring: target LUFS, tolerance and true-peak ceiling come from the delivery spec; there is no universal number. Reference points: EBU R 128 `−23 LUFS ±0.5 LU / −1 dBTP`; ATSC A/85 `−24 LKFS ±2 LU / −2 dBTP`; a common podcast/web convention `−16 LUFS ±1 LU / −1 dBTP`. LUFS and LKFS are the same unit. Missing spec → `HOLD`.
- **R2 `integrated-loudness`** — BS.1770-4 gated mean: K-weighting, 400 ms/100 ms blocks, −70 LUFS absolute gate, −10 LU relative gate, channel weights, LFE excluded; average powers. Silent or all-gated material is `HOLD`.
- **R3 `true-peak`** — true peak is not sample peak; use at least 4× oversampling and report dBTP. A passing sample peak never satisfies a dBTP ceiling. True peak is implementation-sensitive; the guard band exists for that.
- **R4 `format-and-channels`** — PCM WAV only, 44.1 or 48 kHz, 16 or 24-bit, mono or stereo, ≥400 ms; named `HOLD` reasons for everything else; channel count matters.
- **R5 `delivery-decision`** — order: format gate → measure → compare with the selected target → `REJECT` on a clear breach, `HOLD` on anything not measurable or inside the guard band, `PASS` only when every check has margin. Retrieval is not a measurement.

The full text lives under [`skills/`](skills/); the same text is what the Knowledge Image indexes.

## Targets and decision rule

| id | standard | target | tolerance | true-peak ceiling |
| --- | --- | --- | --- | --- |
| `ebu` | EBU R 128 (broadcast) | −23 LUFS | ±0.5 LU | −1 dBTP |
| `atsc` | ATSC A/85 (broadcast) | −24 LKFS | ±2 LU | −2 dBTP |
| `podcast` | common podcast/web convention — **not a formal standard** | −16 LUFS | ±1 LU | −1 dBTP |

A real delivery contract overrides these named examples. The `podcast` profile is only a demo convenience; do not cite it as a standard.

**Guard band (local policy of this pack, not BS.1770 / EBU R 128):** 0.1 LU for loudness and 0.1 dB for true peak.

- loudness: `delta = integrated − target`; `margin = tolerance − |delta|`; pass when `margin > 0.1`, fail when `margin < −0.1`, otherwise `HOLD` (`LOUDNESS_NEAR_LIMIT`).
- true peak: `headroom = ceiling − truePeak`; pass when `headroom > 0.1`, fail when `headroom < −0.1`, otherwise `HOLD` (`TRUE_PEAK_NEAR_CEILING`).
- any clear fail → `REJECT`; else any near-boundary check → `HOLD`; else `PASS`.
- format / too short / silent / malformed input and a missing or unknown target are always `HOLD`, never a guess. The fixture `guard-band` (−23.45 LUFS on the EBU target) is inside tolerance but inside the guard → `HOLD`.

`measurements` are rounded to 3 decimals in JSON; decisions use those values. The complete verdict object includes `decision`, `reasonCodes`, `target`, `guard`, `format`, `measurement` and per-check `checks`, and is JSON-safe (no `NaN` / `Infinity`).

## Fixtures and the independent ffmpeg oracle

All fixtures are **synthetic** sine signals generated from the formulas recorded in `fixtures/manifest.json` and [`scripts/make-fixtures.mjs`](scripts/make-fixtures.mjs). No recorded or third-party audio is used. `fixtures/manifest.json` stores the SHA-256 and byte length of every file, the meter reading, the decision, and reference values from `ffmpeg 9.0.1 -filter_complex ebur128=peak=true` (filter option `peak=true`). Tests compare the meter against the **committed** oracle values with tolerance `|ΔI| ≤ 0.25 LU`, `|ΔTP| ≤ 0.5 dB` — **ffmpeg is not required by `npm test`**. `npm run oracle` re-derives the values when ffmpeg is installed.

| fixture | target | meter I (LUFS) | meter TP (dBTP) | sample peak (dBFS) | ffmpeg I | ffmpeg TP | expected |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `gated-intro` | podcast | −16.133 | −16.007 | −16.007 | −16.1 | −16.0 | PASS |
| `tp-burst` | podcast | −15.703 | −0.817 | −3.926 | −15.7 | −0.8 | REJECT |
| `mono-tone` | podcast | −9.024 | −6.021 | −6.021 | −9.0 | −6.0 | REJECT |
| `dual-mono-tone` | podcast | −6.014 | −6.021 | −6.021 | −6.0 | −6.0 | REJECT |
| `pass-ebu` | ebu | −23.001 | −23.007 | −23.007 | −23.0 | −23.0 | PASS |
| `pass-atsc` | atsc | −24.000 | −24.006 | −24.006 | −24.0 | −24.0 | PASS |
| `pass-24bit` | ebu | −23.000 | −23.007 | −23.007 | −23.0 | −23.0 | PASS |
| `pass-44k` | ebu | −22.997 | −23.006 | −23.007 | −23.0 | −23.0 | PASS |
| `guard-band` | ebu | −23.451 | −23.457 | −23.457 | −23.5 | −23.5 | HOLD |
| `short-200ms` | podcast | — | — | — | — | — | HOLD `PROGRAM_TOO_SHORT` |
| `silence` | podcast | — | — | — | — | — | HOLD `SILENT_PROGRAMME` |
| `unsupported-float32` | ebu | — | — | — | — | — | HOLD `UNSUPPORTED_FORMAT` |
| `unsupported-96k` | ebu | — | — | — | — | — | HOLD `UNSUPPORTED_SAMPLE_RATE` |
| `unsupported-8bit` | ebu | — | — | — | — | — | HOLD `UNSUPPORTED_BIT_DEPTH` |
| `unsupported-6ch` | ebu | — | — | — | — | — | HOLD `UNSUPPORTED_CHANNEL_COUNT` |

`gated-intro` is the gating trap (naive ungated RMS-equivalent −19.71 LUFS vs gated −16.13, so a naive shortcut would reject a valid podcast master). `tp-burst` is the true-peak trap (sample peak −3.93 dBFS would pass a −1 dBTP ceiling; 4× true peak −0.82 dBTP does not). `mono-tone` / `dual-mono-tone` are the same samples in one and two channels (−9.02 vs −6.01 LUFS). `pass-24bit` and `pass-44k` cover the other accepted PCM modes.

The full oracle table, exact formulas, amplitudes and SHAs are in [`fixtures/manifest.json`](fixtures/manifest.json). `npm run oracle` prints a per-fixture `meter − ffmpeg` delta table; `npm run fixtures` regenerates the WAVs and re-records the oracle when ffmpeg is available.

## Receipts, the real MCP path, and the host gate

`npm run evidence` (or `scripts/collect.mjs`) performs the real local path with **no network**:

1. `knolo mount add sha256:<pin> --path evidence/skills.v5 --policy evidence/policy.json --config <temp>/knolo-mcp.json --id skills --agent receiver --audit-dir <temp>/audit`
2. Spawn the published `@knolo/mcp 0.2.5` server over stdio and `initialize` with `protocolVersion: "2025-11-25"`; `tools/list` → `knolo_search`, `knolo_get`, `knolo_verify`, `knolo_status`.
3. For each rule: one distinct `knolo_search` with `imageIds: ["skills"]`; then `knolo_get` on **every** hit; then `knolo_verify`.
4. `knolo receipt export <qr_id> --config … --redact --out evidence/receipts/<skill>.receipt.json` for each of the five search receipts.

The five redacted bundles are caller-redacted (`--redact` removes the caller and record digest; query text stays because it is part of the record). Only the synthetic query strings above are used — no private data. `evidence/mcp-collect.json` records the negotiated protocol, server version, tool list, every query, hit sources, receipt ids, get spans and the `knolo_verify` result. `evidence/query-map.json` binds each rule to its expected query and receipt bundle.

### Sample recorded output — R3 `true-peak`

```console
$ node node_modules/@knolo/cli/bin/knolo.mjs receipt verify evidence/receipts/true-peak.receipt.json --pack evidence/skills.v5
{
  "ok": true,
  "version": "knolo-receipt-bundle-v1",
  "type": "openclaw-knolo-query-v1",
  "receiptId": "qr_4a442ec6eba745cdb49d3e82",
  "byteSha256": "492eea2c94bad2f645a4ee59dd6cdd512ace7054afe7949f4073fd6fa044b34d",
  "stateRoot": "sha256-80e003d165e67db27730436cbbb5f64745b57aed4303b26ecdc82930aafe6c79",
  "principal": "box:reader",
  "redactedCaller": true,
  "integrity": "record-and-replay",
  "decision": "allow"
}

$ node node_modules/@knolo/cli/bin/knolo.mjs receipt cite evidence/receipts/true-peak.receipt.json --pack evidence/skills.v5
{
  "version": "knolo-verified-answer-v1",
  "bundleSha256": "sha256-2f61a78b6d5a47a9ab00b0e37427e2f966ed653d3e27953dd3bdac49df597cf6",
  "pack": {
    "byteSha256": "492eea2c94bad2f645a4ee59dd6cdd512ace7054afe7949f4073fd6fa044b34d",
    "stateRoot": "sha256-80e003d165e67db27730436cbbb5f64745b57aed4303b26ecdc82930aafe6c79"
  }
}
```

All five verify/cite pairs and six negative controls are recorded in [`evidence/receipt-check.json`](evidence/receipt-check.json) and repeated in [`evidence/checked.json`](evidence/checked.json). Every `cite.bundleSha256` is `sha256-` plus the SHA-256 of the bundle file bytes. The receipt ids and bundle hash above are from the committed collection; a fresh `npm run evidence` creates new ids/timestamps (and therefore new bundle hashes) by design.

### Negative controls (executable, not prose)

`npm run receipts` runs and asserts these against copies in a temp directory; `npm test` also executes the host gate and tamper cases:

| negative | expected |
| --- | --- |
| bundle query text changed to an unrelated question | `receipt verify` exits non-zero |
| `queryResult.hits[0].objectId` changed | `receipt verify` exits non-zero |
| `hitCount` incremented | `receipt verify` exits non-zero |
| policy changed | `receipt verify` exits non-zero |
| principal changed | `receipt verify` exits non-zero |
| one byte of the image pack changed | `receipt verify` exits non-zero (`pack byte digest mismatch`) |

`scripts/host-check.mjs` is a small **example host gate** that also checks things a receipt alone cannot: the submitted verdict must equal re-measuring the requested fixture against the requested target, all five rule cards must be cited with valid bundles, and the target-scoped `delivery-targets` receipt must have been collected for the requested target. `npm run host-check` records eight cases in [`evidence/host-check.json`](evidence/host-check.json):

| case | outcome |
| --- | --- |
| complete five-rule set + correct meter verdict for `pass-ebu` / `ebu` | **accept** |
| same valid receipt set presented for an `atsc` request | refused — `TARGET_MISMATCH` |
| a valid `true-peak` receipt cited where `integrated-loudness` is required | refused — `RULE_MISMATCH` |
| only the gating receipt supplied | refused — `EVIDENCE_INCOMPLETE` |
| no target supplied | refused — `TARGET_REQUIRED` |
| the valid `pass-ebu` PASS verdict presented for `tp-burst` | refused — `DECISION_MISMATCH` |
| a silent file claimed as PASS | refused — `DECISION_MISMATCH` |
| a query-tampered delivery-targets bundle | refused — `BUNDLE_INVALID` |

The host policy is an example, not a security boundary: the receipts are rule-level retrieval evidence, not per-fixture attestations. The host's re-measurement check is what binds a receipt set to a specific file and target.

## Evidence map

| path | what it is |
| --- | --- |
| `evidence/skills.v5` | committed V5 Knowledge Image (28,039 bytes, 24 chunks) built from `skills/` |
| `evidence/pins.json`, `evidence/policy.json` | box pins (`sha256`, `stateRoot`, `sourceDigest`, `builtAt`) and the default-deny query/read policy (principal `box:reader`) |
| `evidence/export-report.json` | `knolo-box export` report: license, image pin, chunks; empty findings / overrides / confirmations; `path` normalised to `evidence/skills.v5` |
| `evidence/build.json` | package versions, box verify result, `knolo verify` result, repeated-build determinism record |
| `evidence/skills-index.json` | rule id → skill path → byte length / SHA-256 |
| `evidence/mcp-collect.json` | MCP handshake, tools, per-rule search/get receipt and hit evidence, `knolo_verify` |
| `evidence/query-map.json` | rule id → expected query → receipt bundle → target scope |
| `evidence/receipts/*.receipt.json` | five caller-redacted portable receipt bundles |
| `evidence/receipt-check.json` | all five `receipt verify` + `receipt cite` outputs and six negative controls |
| `evidence/host-check.json` | eight host-gate cases, expected vs actual |
| `evidence/checked.json` | full acceptance summary: exact outputs, results, pin, limits |
| `fixtures/manifest.json` | synthetic fixture formulas, hashes, targets, meter readings, ffmpeg oracle values, tolerances |

### Rebuilding and determinism

`npm run build` uses a **fresh temporary `HOME`** for every step (`knolo-box init/build/verify --strict/export`, then `knolo verify`); the real `~/.knolo` / `~/.grok` are never touched. Repeated builds in separate isolated homes produced the same image bytes, sha256, stateRoot, sourceDigest, export report and policy (recorded in `evidence/build.json.repeatedBuild`). `builtAt` is the only non-deterministic field in the pin; on a matching rebuild `npm run build` keeps the committed `pins.json` (and its original `builtAt`) so `skills.v5`, `pins.json`, `policy.json` and `export-report.json` stay byte-stable. `build.json` records the fresh `repeatedBuild` timestamps of the run that just happened. Any change to `sha256`, `stateRoot`, `sourceDigest` or the image bytes is a hard failure before evidence is written. `evidence/export-report.json.images[0].path` is normalised from the temp export directory to `evidence/skills.v5`.

`npm run verify` runs: build twice → receipt verify/cite + negatives → host gate → optional ffmpeg oracle → the whole `node --test` suite, and writes `evidence/checked.json`. `npm run evidence` is deliberately separate because a fresh MCP collection creates new receipt ids/timestamps and refreshes `evidence/receipts/`, `query-map.json` and `mcp-collect.json`; run `npm run evidence` and then `npm run verify` to refresh `receipt-check.json`, `host-check.json` and `checked.json` against those new receipts in one pass.

## How it is laid out

```text
src/wav.mjs         strict PCM WAV reader/writer (RIFF/WAVE, PCM, 44.1/48 kHz, 16/24-bit, mono/stereo)
src/loudness.mjs    K-weighting coefficients per rate, 400 ms/100 ms blocks, -70 LUFS abs + -10 LU rel gate
src/true-peak.mjs   4x polyphase Kaiser-windowed sinc true-peak estimate + sample peak
src/decision.mjs    target profiles, 0.1 LU / 0.1 dB guard band, PASS / REJECT / HOLD
src/analyze.mjs     WAV bytes -> JSON-safe analysis; named non-measurable reasons
src/queries.mjs     five rule cards, one distinct retrieval query each, target scope
scripts/            fixture generator, oracle, isolated build, MCP collector, receipts, host gate, verify, demo
test/               meter, gating, true peak, WAV, decisions, oracle, evidence/host/tamper controls
fixtures/           deterministic synthetic WAVs + manifest with ffmpeg oracle values
skills/             five retrievable SKILL.md rule cards
evidence/           committed pin, image, receipts, recorded verify/cite and acceptance summary
```

## Limits and non-goals

- **No LRA, no max-momentary, no short-form / loudness-range measurement.** Only gated integrated loudness and 4× true peak.
- **PCM WAV only** — RIFF/WAVE, linear PCM tag 1, mono or stereo, 44.1 or 48 kHz, 16 or 24-bit, ≥400 ms. No MP3/AAC/FLAC decoding, no float WAV, no 5.1 / other layouts, no resampling, no LFE weighting. Anything else is a named `HOLD`, never a pass.
- **True peak is a 4× windowed-sinc estimate** (49 taps per phase, Kaiser β 8.6), not a vendor acceptance meter. Other oversamplers move readings by fractions of a dB; the guard band exists for that. Do not claim exact broadcaster-meter conformance.
- **The guard band (0.1 LU / 0.1 dB) is local policy**, not part of BS.1770-4 or EBU R 128. Changing it changes `HOLD` vs `PASS` near a limit.
- **`podcast` is a common convention** (−16 LUFS ±1, −1 dBTP), not a formal standard. Streaming/podcast clients vary; a real delivery contract overrides it. EBU R 128 and ATSC A/85 numbers are reference points, not legal advice.
- **A receipt is not a measurement.** `knolo receipt verify` checks bundle integrity and pins (`record-and-replay`); `cite` names the bundle hash and pin. It does not prove the audio, the target choice or a PASS. The host gate re-measures; it too is example policy, not a trust boundary.
- **Scope of implementation:** this is an original from-scratch implementation of the BS.1770-4 gating algorithm and a 4× true-peak estimator; it is not certified by ITU/EBU/ATSC, and the `ffmpeg` comparison is a sanity oracle with stated tolerances, not a conformance certificate.
- The fixture suite uses synthetic sine signals only; it does not cover real programme dynamics, codec round-trips, interleaved multichannel layouts or unusual WAV chunks.
- Node-only local tooling. No hosted vector DB, no query proxy, no network calls during tests; the MCP server used is the published read-only `@knolo/mcp 0.2.5` as shipped.

## AI disclosure and originality

**AI disclosure:** an AI agent produced and tested this pack — code, synthetic fixtures, tests, rule-card prose, evidence and this README — on behalf of the repository owner. The human entrant stands behind the submission and confirms the right to contribute it under Apache-2.0. The AI agent cannot hold a prize place.

Everything here was written from scratch for this pack: the WAV reader, K-weighting/gating implementation, 4× true-peak estimator, decision layer, fixtures, harness and rule text. Standards referenced: ITU-R BS.1770-4 (loudness and true-peak algorithm), EBU R 128, EBU Tech 3341 (meter tolerance background), ATSC A/85. No third-party code, text, recordings or other entrants' material was copied; the only external dependencies are the pinned Knolo packages. No private data, secrets, memory or transcripts are included; all query strings and audio are synthetic.

## License

Apache-2.0 — see [`LICENSE`](LICENSE). Copyright 2026 the knolo-delivery-meter contributors.
