#!/usr/bin/env node
/**
 * Build the optional offline demo page (docs/index.html).
 *
 * The page is a static replay of results computed here by the real meter for
 * every fixture x target combination. It has no external resources and makes
 * no network requests. Regenerate with `npm run docs`.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, readJson } from './lib.mjs';
import { analyzeWavBuffer } from '../src/analyze.mjs';
import { decideDelivery, TARGETS } from '../src/decision.mjs';

const manifest = readJson(path.join(ROOT, 'fixtures', 'manifest.json'));
const pin = readJson(path.join(ROOT, 'evidence', 'pins.json')).scopes.skills;
const exportReport = readJson(path.join(ROOT, 'evidence', 'export-report.json'));
const exportedImage = exportReport.images.find((i) => i.scope === 'skills');

function compactVerdict(v) {
  return {
    decision: v.decision,
    reasonCodes: v.reasonCodes,
    summary: v.summary,
    target: v.target ? { id: v.target.id, label: v.target.label, standard: v.target.standard } : null,
    guard: v.guard ?? null,
    checks: v.checks
      ? {
          format: v.checks.format,
          loudness: v.checks.loudness,
          truePeak: v.checks.truePeak,
        }
      : null,
  };
}

const fixtures = manifest.fixtures.map((f) => {
  const bytes = readFileSync(path.join(ROOT, f.file));
  const analysis = analyzeWavBuffer(bytes);
  const matrix = {};
  for (const id of Object.keys(TARGETS)) {
    matrix[id] = compactVerdict(decideDelivery(analysis, id));
  }
  return {
    id: f.id,
    file: f.file,
    description: f.description,
    durationSec: f.durationSec,
    channels: f.channels,
    sampleRate: f.sampleRate,
    bitsPerSample: f.bitsPerSample,
    defaultTarget: f.target,
    expectedDecision: f.expectedDecision,
    formula: f.formula,
    meter: f.meter,
    exact: f.exact,
    oracle: f.oracle,
    matrix,
  };
});

const data = {
  generatedAt: new Date().toISOString(),
  source: 'Computed by src/analyze.mjs + src/decision.mjs for every fixture x target. Static replay; the real meter is Node.',
  pin: { sha256: pin.sha256, stateRoot: pin.stateRoot, sourceDigest: pin.sourceDigest, bytes: exportedImage.bytes, chunks: exportedImage.chunks },
  targets: TARGETS,
  fixtures,
};

const safeJson = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Delivery Meter — offline demo</title>
<style>
  :root { color-scheme: light dark; --bg:#0d1117; --panel:#161b22; --border:#30363d; --text:#e6edf3; --muted:#9da7b3; --accent:#58a6ff; --pass:#3fb950; --reject:#f85149; --hold:#d29922; }
  * { box-sizing: border-box; }
  body { margin:0; font:16px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; background:var(--bg); color:var(--text); }
  main { max-width: 1040px; margin: 0 auto; padding: 28px 20px 56px; }
  h1 { font-size: 1.9rem; margin: 0 0 .25rem; letter-spacing: -.02em; }
  h2 { font-size: 1.15rem; margin: 2rem 0 .6rem; }
  p { margin: .45rem 0; }
  .lede { color: var(--muted); max-width: 70ch; }
  .pin { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .78rem; color: var(--muted); word-break: break-all; }
  .panel { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; padding: 18px; }
  .controls { display:flex; flex-wrap:wrap; gap:14px; align-items:flex-end; margin: 18px 0; }
  label { display:block; font-size:.8rem; color:var(--muted); margin-bottom:4px; text-transform:uppercase; letter-spacing:.06em; }
  select { font: inherit; color: var(--text); background: var(--bg); border:1px solid var(--border); border-radius:8px; padding:8px 10px; min-width: 240px; }
  .badge { display:inline-block; padding: 4px 12px; border-radius: 999px; font-weight:700; font-size:.8rem; letter-spacing:.08em; }
  .PASS { background: color-mix(in srgb, var(--pass) 20%, transparent); color: var(--pass); border:1px solid var(--pass); }
  .REJECT { background: color-mix(in srgb, var(--reject) 20%, transparent); color: var(--reject); border:1px solid var(--reject); }
  .HOLD { background: color-mix(in srgb, var(--hold) 20%, transparent); color: var(--hold); border:1px solid var(--hold); }
  .verdict-top { display:flex; flex-wrap:wrap; gap:10px 16px; align-items:center; margin-bottom: 8px; }
  .verdict-top strong { font-size: 1.25rem; }
  .metrics { display:grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; margin-top: 14px; }
  .metric { border:1px solid var(--border); border-radius:10px; padding:10px 12px; background: var(--bg); }
  .metric .k { font-size:.72rem; text-transform:uppercase; letter-spacing:.07em; color:var(--muted); }
  .metric .v { font-size:1.28rem; font-variant-numeric: tabular-nums; margin-top:2px; }
  .metric .s { font-size:.75rem; color:var(--muted); }
  table { width:100%; border-collapse: collapse; font-size:.88rem; }
  th, td { text-align:left; padding:7px 8px; border-bottom:1px solid var(--border); vertical-align: top; }
  th { color: var(--muted); font-size:.72rem; text-transform:uppercase; letter-spacing:.06em; }
  tbody tr { cursor:pointer; }
  tbody tr:hover { background: #1c2430; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size:.86em; }
  .reasons { color: var(--muted); font-size:.86rem; margin-top:6px; }
  footer { margin-top: 28px; color: var(--muted); font-size:.82rem; }
  a { color: var(--accent); }
  @media (max-width:640px) { table { font-size:.8rem; } .controls select { min-width: 100%; } }
</style>
</head>
<body>
<main>
  <h1>Delivery Meter — offline demo</h1>
  <p class="lede">Gated ITU-R BS.1770 programme loudness and exact zero-extended 8× true-peak preflight against a delivery target. Pick a synthetic fixture and a target. This page is a <strong>static replay</strong> of results computed by the real Node meter for every fixture × target; it is not a live in-browser meter and makes no network requests.</p>
  <p class="pin">pin sha256 <span id="pin-sha"></span> · stateRoot <span id="pin-root"></span></p>

  <div class="controls">
    <div><label for="fixture">Fixture</label><select id="fixture"></select></div>
    <div><label for="target">Delivery target</label><select id="target"></select></div>
  </div>

  <section id="result" class="panel" aria-live="polite">
    <div class="verdict-top"><span id="badge" class="badge">…</span><strong id="fixture-title"></strong></div>
    <div id="summary"></div>
    <div id="reasons" class="reasons"></div>
    <div id="metrics" class="metrics"></div>
    <p id="checks" class="reasons"></p>
    <p id="formula" class="reasons"></p>
  </section>

  <h2>All fixtures (default target)</h2>
  <div class="panel" style="overflow-x:auto">
    <table>
      <thead><tr><th>fixture</th><th>target</th><th>verdict</th><th>I LUFS</th><th>TP dBTP</th><th>sample peak</th><th>exact 8× TP</th><th>ffmpeg I / TP</th></tr></thead>
      <tbody id="rows"></tbody>
    </table>
  </div>
  <p class="lede">Synthetic fixtures only. True-peak oracle values are exact zero-extended band-limited 8× FFT readings (independent numpy reference); ffmpeg <code>ebur128=peak=true</code> is the loudness oracle and the TP oracle only where marked comparable. Tests do not require ffmpeg.</p>

  <footer>
    <p>Apache-2.0 · AI agent produced and tested on behalf of the repository owner · <a href="../README.md">README</a> · <a href="../evidence/checked.json">evidence/checked.json</a> · <a href="../fixtures/manifest.json">fixture manifest</a>.</p>
    <p>Guard band 0.1 LU / 0.1 dB is local policy, not BS.1770 or EBU R 128. The <code>podcast</code> target is a common convention, not a formal standard. A receipt is not a measurement.</p>
  </footer>
</main>
<script id="dm-data" type="application/json">${safeJson}</script>
<script>
(function () {
  var data = JSON.parse(document.getElementById('dm-data').textContent);
  var fixtures = data.fixtures;
  var targets = data.targets;
  var fixtureSel = document.getElementById('fixture');
  var targetSel = document.getElementById('target');
  document.getElementById('pin-sha').textContent = data.pin.sha256;
  document.getElementById('pin-root').textContent = data.pin.stateRoot;

  fixtures.forEach(function (f) { var o = document.createElement('option'); o.value = f.id; o.textContent = f.id; fixtureSel.appendChild(o); });
  Object.keys(targets).forEach(function (id) { var o = document.createElement('option'); o.value = id; o.textContent = targets[id].standard + ' (' + targets[id].targetLufs + ' ' + (id === 'atsc' ? 'LKFS' : 'LUFS') + ')'; targetSel.appendChild(o); });

  function fmt(n, d) { return (n === null || n === undefined) ? '—' : Number(n).toFixed(d === undefined ? 2 : d); }
  function esc(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

  function render() {
    var f = fixtures.find(function (x) { return x.id === fixtureSel.value; }) || fixtures[0];
    var t = targetSel.value || f.defaultTarget;
    var v = f.matrix[t];
    var m = f.meter || {};
    var badge = document.getElementById('badge');
    badge.textContent = v.decision; badge.className = 'badge ' + v.decision;
    document.getElementById('fixture-title').textContent = f.id + ' → ' + t;
    document.getElementById('summary').textContent = v.summary || '';
    document.getElementById('reasons').textContent = 'reasons: ' + (v.reasonCodes || []).join(', ') + (v.target ? ' · target: ' + v.target.label : '');
    var cards = [
      ['Integrated loudness', fmt(m.integratedLufs) + ' LUFS', 'gated BS.1770-4' + (m.naiveUngatedRmsLufs !== undefined && m.naiveUngatedRmsLufs !== null ? ' · naive RMS ' + fmt(m.naiveUngatedRmsLufs) : '')],
      ['True peak (4×)', fmt(m.truePeakDbtp) + ' dBTP', 'ceiling ' + (v.checks && v.checks.truePeak && v.checks.truePeak.ceilingDbtp !== undefined ? v.checks.truePeak.ceilingDbtp : '—') + ' dBTP'],
      ['Sample peak', fmt(m.samplePeakDbfs) + ' dBFS', 'not the ceiling measure'],
      ['ffmpeg ebur128', f.oracle ? fmt(f.oracle.integratedLufs, 1) + ' / ' + fmt(f.oracle.ffmpegTruePeakDbtp, 1) : '—', 'ffmpeg I LUFS / TP dBTP' + (f.oracle && f.oracle.ffmpegTruePeakComparable === false ? ' (TP not used as oracle)' : '')],
      ['exact 8× FFT', f.exact ? fmt(f.exact.truePeakDbtp, 2) : '—', 'zero-extension; primary TP oracle'],
      ['Duration / format', fmt(f.durationSec, 2) + ' s', f.channels + (f.channels === 1 ? ' ch' : ' ch') + ' · ' + f.sampleRate + ' Hz · ' + f.bitsPerSample + '-bit PCM']
    ];
    document.getElementById('metrics').innerHTML = cards.map(function (c) { return '<div class="metric"><div class="k">' + esc(c[0]) + '</div><div class="v">' + esc(c[1]) + '</div><div class="s">' + esc(c[2]) + '</div></div>'; }).join('');
    var parts = [];
    if (v.checks && v.checks.loudness && v.checks.loudness.status && v.checks.loudness.status !== 'not_evaluated') {
      parts.push('loudness: ' + v.checks.loudness.status + ' (delta ' + fmt(v.checks.loudness.deltaLu) + ' LU, margin ' + fmt(v.checks.loudness.marginLu) + ' LU, guard ' + fmt(v.checks.loudness.guardLu, 1) + ' LU)');
    }
    if (v.checks && v.checks.truePeak && v.checks.truePeak.status && v.checks.truePeak.status !== 'not_evaluated') {
      parts.push('true peak: ' + v.checks.truePeak.status + ' (headroom ' + fmt(v.checks.truePeak.headroomDb) + ' dB, guard ' + fmt(v.checks.truePeak.guardDb, 1) + ' dB)');
    }
    document.getElementById('checks').textContent = parts.join(' · ');
    document.getElementById('formula').textContent = 'formula: ' + f.formula;
  }

  fixtures.forEach(function (f) {
    var tr = document.createElement('tr');
    var m = f.meter || {};
    tr.innerHTML = '<td><code>' + esc(f.id) + '</code></td><td>' + esc(f.defaultTarget) + '</td><td><span class="badge ' + f.expectedDecision + '">' + f.expectedDecision + '</span></td><td>' + fmt(m.integratedLufs) + '</td><td>' + fmt(m.truePeakDbtp) + '</td><td>' + fmt(m.samplePeakDbfs) + '</td><td>' + (f.exact ? fmt(f.exact.truePeakDbtp) : '—') + '</td><td>' + (f.oracle ? esc(fmt(f.oracle.integratedLufs, 1) + ' / ' + fmt(f.oracle.ffmpegTruePeakDbtp, 1)) : '—') + '</td>';
    tr.addEventListener('click', function () { fixtureSel.value = f.id; targetSel.value = f.defaultTarget; render(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
    document.getElementById('rows').appendChild(tr);
  });

  fixtureSel.value = 'tp-burst'; targetSel.value = 'podcast';
  fixtureSel.addEventListener('change', function () { targetSel.value = (fixtures.find(function (x) { return x.id === fixtureSel.value; }) || { defaultTarget: 'podcast' }).defaultTarget; render(); });
  targetSel.addEventListener('change', render);
  render();
})();
</script>
</body>
</html>
`;

const outDir = path.join(ROOT, 'docs');
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, 'index.html'), html);
console.log(`Wrote docs/index.html (${html.length} bytes; ${fixtures.length} fixtures x ${Object.keys(TARGETS).length} targets).`);
