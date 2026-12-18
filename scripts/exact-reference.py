#!/usr/bin/env python3
"""Independent exact true-peak reference for the Delivery Meter fixtures.

Computes, with numpy float64 FFTs, the maximum absolute value of the
zero-extended band-limited interpolation of every measurable fixture on an 8x
grid. This is the same mathematical definition the JS meter implements
(src/true-peak.mjs); it is a separate implementation and language so the
committed oracle values are not produced by the code under test.

    python3 scripts/exact-reference.py            # print the table
    python3 scripts/exact-reference.py --write    # update fixtures/manifest.json

Requires numpy. Neither the npm test suite nor `npm run oracle` needs numpy;
the committed manifest already carries the recorded values.
"""

import json
import math
import sys
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "fixtures" / "manifest.json"
OVERSAMPLING = 8
TAIL_PAD = 8192  # same zero-padding rule as src/true-peak.mjs


def read_wav(path):
    w = wave.open(str(path), "rb")
    sr = w.getframerate()
    nch = w.getnchannels()
    sw = w.getsampwidth()
    n = w.getnframes()
    raw = w.readframes(n)
    w.close()
    a = np.frombuffer(raw, dtype=np.uint8).reshape(-1, nch, sw)
    chans = []
    for c in range(nch):
        if sw == 2:
            v = a[:, c, 0].astype(np.int16) | (a[:, c, 1].astype(np.int16) << 8)
            chans.append(v.astype(np.float64) / 32768.0)
        elif sw == 3:
            v = (
                a[:, c, 0].astype(np.int32)
                | (a[:, c, 1].astype(np.int32) << 8)
                | (a[:, c, 2].astype(np.int32) << 16)
            )
            v = np.where(v >= 0x800000, v - 0x1000000, v)
            chans.append(v.astype(np.float64) / 8388608.0)
        else:
            raise SystemExit(f"unsupported sample width {sw} in {path}")
    return sr, chans


def exact_true_peak(chans):
    """max |zero-extended band-limited 8x interpolation| over original duration."""
    peak = 0.0
    for x in chans:
        n = len(x)
        m = 1
        while m < n + TAIL_PAD:
            m <<= 1
        xp = np.zeros(m, dtype=np.float64)
        xp[:n] = x
        spec = np.fft.rfft(xp)
        out = np.zeros(m * OVERSAMPLING // 2 + 1, dtype=np.complex128)
        out[: len(spec)] = spec
        y = np.fft.irfft(out, m * OVERSAMPLING) * OVERSAMPLING
        # Evaluate [0, n): every 8x grid point inside the original duration.
        y = y[: n * OVERSAMPLING]
        p = float(np.max(np.abs(y)))
        if p > peak:
            peak = p
    return peak


def main():
    write = "--write" in sys.argv
    manifest = json.loads(MANIFEST.read_text())
    rows = []
    for f in manifest["fixtures"]:
        if not f.get("measurable"):
            if write:
                f["exact"] = None
            continue
        sr, chans = read_wav(ROOT / f["file"])
        pk = exact_true_peak(chans)
        db = round(20.0 * math.log10(pk), 3) if pk > 0 else None
        rows.append((f["id"], db, f.get("meter", {}).get("truePeakDbtp")))
        if write:
            f["exact"] = {
                "truePeakDbtp": db,
                "oversampling": OVERSAMPLING,
                "boundary": "zero-extension",
                "method": "zero-extended band-limited 8x FFT (numpy float64)",
                "script": "scripts/exact-reference.py",
            }

    print("id                        exact TP   committed meter TP")
    for fid, db, mtp in rows:
        print(f"{fid:24} {db:8}   {mtp}")
    if write:
        manifest["exactReference"] = {
            "name": "zero-extended band-limited 8x FFT",
            "implementation": "numpy float64 FFT (scripts/exact-reference.py)",
            "oversampling": OVERSAMPLING,
            "boundary": "zero-extension",
            "note": "Recorded by `python3 scripts/exact-reference.py --write`; the arithmetic definition is the same as src/true-peak.mjs but this is a separate implementation.",
        }
        MANIFEST.write_text(json.dumps(manifest, indent=2) + "\n")
        print(f"\nWrote exact reference values for {len(rows)} measurable fixtures to {MANIFEST.relative_to(ROOT)}")
    else:
        missing = [f["id"] for f in manifest["fixtures"] if f.get("measurable") and not f.get("exact")]
        if missing:
            print(f"\nMissing exact values for: {', '.join(missing)} (run with --write)")
            sys.exit(1)


if __name__ == "__main__":
    main()
