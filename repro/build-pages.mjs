#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const DIST_ROOT = process.env.DIST_ROOT || path.resolve("repro-dists");
const SITE_DIR = process.env.SITE_DIR || path.resolve("_site");
const REPO = process.env.GITHUB_REPOSITORY || "dqtz5vpvj9-create/verre";
const OWNER = REPO.split("/")[0];
const NAME = REPO.split("/")[1];
const PAGES_ORIGIN = `https://${OWNER}.github.io/${NAME}`;
const RUN_ID = process.env.GITHUB_RUN_ID || "";
const RESULTS_PATH = path.join(SITE_DIR, "ci-results.json");
const data = fs.existsSync(RESULTS_PATH)
  ? JSON.parse(fs.readFileSync(RESULTS_PATH, "utf8"))
  : { baseSha: "f1978c8", results: {} };

const PR_META = [
  {
    id: "pr1", num: 1, title: "Bound line diff DP matrix and trim common affixes",
    repro: 'Click "Large Diff Thread" on both sides (or the HUD button) to compare opening 4 × 1,500-line file diffs.',
    summary: (r) => r ? `Open: ${r.before.openToPaintMs}ms → ${r.after.openToPaintMs}ms · Max frame: ${r.before.maxLongFrameMs}ms → ${r.after.maxLongFrameMs}ms · Block: ${r.before.blockingMs}ms → ${r.after.blockingMs}ms` : "",
  },
  {
    id: "pr2", num: 2, title: "Bound history page size and split bootstrap list frame",
    repro: 'Watch boot Max frame with 150 projects & 500 threads, then click "Thread 0" to inspect openLimit / pageLimit.',
    summary: (r) => r ? `openLimit: ${r.before.openLimit} → ${r.after.openLimit} · pageLimit: ${r.before.historyPageLimit} → ${r.after.historyPageLimit} · Boot frame: ${r.before.bootMaxLoafMs}ms → ${r.after.bootMaxLoafMs}ms` : "",
  },
  {
    id: "pr3", num: 3, title: "Replace linear DOM rect and turn scans on scroll with binary search",
    repro: 'Click "Scroll Benchmark Thread", then click "▶ Run 40-Step Scroll" in each HUD to compare layout rect reads.',
    summary: (r) => r ? `getBoundingClientRect() (40 scrolls): ${r.before.bcrCallsAcross40Scrolls} → ${r.after.bcrCallsAcross40Scrolls}` : "",
  },
  {
    id: "pr4", num: 4, title: "Incrementally rescan live tail in thread find during streaming",
    repro: 'Open "Find Stream Thread", press Ctrl+F and search "refactor", then click "▶ Stream 40 Deltas" in each HUD.',
    summary: (r) => r ? `Extra RPCs during stream: ${r.before.extraFindRpcsDuringStream} → ${r.after.extraFindRpcsDuringStream} · Match badge: ${r.before.finalMatchLabel} → ${r.after.finalMatchLabel}` : "",
  },
  {
    id: "pr5", num: 5, title: "Bound RawLogPanel initial DOM rows and truncate oversized JSON lines",
    repro: 'Open "Raw Log Thread", then click "▶ Open Raw Log" in each HUD to load 120 × 32 KB JSON entries.',
    summary: (r) => r ? `Open: ${r.before.openToPaintMs}ms → ${r.after.openToPaintMs}ms · Max frame: ${r.before.maxLongFrameMs}ms → ${r.after.maxLongFrameMs}ms · Text: ${r.before.renderedCharsKB}KB → ${r.after.renderedCharsKB}KB` : "",
  },
  {
    id: "pr6", num: 6, title: "Prevent workspace sidebar row and folder jumps on thread click",
    repro: 'Expand "Older", expand "proj-001", and click "Older-0" on both sides; notice proj-000 stays open on the right.',
    summary: (r) => r ? `Header offset delta: ${r.before.offsetDeltaPx}px → ${r.after.offsetDeltaPx}px · Prev folder collapsed: ${r.before.previousFolderCollapsed} → ${r.after.previousFolderCollapsed}` : "",
  },
];

function injectScript(htmlPath, scriptSrc, variant, label) {
  let html = fs.readFileSync(htmlPath, "utf8");
  const tag = `<script src="${scriptSrc}" data-variant="${variant}" data-label="${label}"></script>`;
  html = html.replace(/<head>/i, `<head>\n    ${tag}`);
  fs.writeFileSync(htmlPath, html);
}

function copyDir(src, dst) {
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
}

fs.mkdirSync(SITE_DIR, { recursive: true });
fs.writeFileSync(path.join(SITE_DIR, ".nojekyll"), "");
fs.copyFileSync(path.resolve("repro/repro-ws.js"), path.join(SITE_DIR, "repro-ws.js"));

const baseSrc = path.join(DIST_ROOT, "dist-baseline");
const baseDst = path.join(SITE_DIR, "baseline");
copyDir(baseSrc, baseDst);
injectScript(path.join(baseDst, "index.html"), "../repro-ws.js", "before", `BEFORE · main@${data.baseSha}`);

for (const meta of PR_META) {
  const afterSrc = path.join(DIST_ROOT, `dist-${meta.num}`);
  if (!fs.existsSync(afterSrc)) continue;
  const prDir = path.join(SITE_DIR, `pr-${meta.num}`);
  const afterDst = path.join(prDir, "after");
  copyDir(afterSrc, afterDst);
  injectScript(path.join(afterDst, "index.html"), "../../repro-ws.js", "after", `AFTER · PR #${meta.num}`);

  const r = data.results[meta.id];
  const beforeTrace = `https://trace.playwright.dev/?trace=${encodeURIComponent(`${PAGES_ORIGIN}/traces/${meta.id}-before.zip`)}`;
  const afterTrace = `https://trace.playwright.dev/?trace=${encodeURIComponent(`${PAGES_ORIGIN}/traces/${meta.id}-after.zip`)}`;
  const prUrl = `https://github.com/${REPO}/pull/${meta.num}`;
  const runUrl = RUN_ID ? `https://github.com/${REPO}/actions/runs/${RUN_ID}` : `https://github.com/${REPO}/actions`;

  const compareHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>PR #${meta.num} Live A/B Repro — ${meta.title}</title>
  <style>
    *{box-sizing:border-box}html,body{margin:0;height:100%;background:#09090b;color:#f4f4f5;font:13px/1.4 system-ui,-apple-system,sans-serif}
    .bar{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid #27272a;background:#111114}
    .bar a{color:#93c5fd;text-decoration:none;font-weight:500}.bar a:hover{text-decoration:underline}
    .pill{background:#18181b;border:1px solid #3f3f46;border-radius:999px;padding:2px 9px;font:12px/1.5 ui-monospace,monospace}
    .tip{color:#a1a1aa;font-size:12px;width:100%}
    .grid{display:grid;grid-template-columns:1fr;grid-template-rows:1fr 1fr;gap:2px;background:#27272a;height:calc(100vh - 76px)}
    .grid.side{grid-template-columns:1fr 1fr;grid-template-rows:1fr}
    .layout-btn{background:#18181b;border:1px solid #3f3f46;color:#e4e4e7;border-radius:6px;padding:2px 8px;cursor:pointer;font:500 12px/1.4 system-ui,sans-serif}
    .layout-btn:hover{background:#27272a}
    .pane{display:flex;flex-direction:column;background:#09090b;min-height:0}
    .pane-h{padding:4px 10px;font:600 12px/1.4 ui-monospace,monospace;display:flex;justify-content:space-between;align-items:center}
    .before{color:#f87171;background:rgba(220,38,38,0.12);border-bottom:1px solid rgba(220,38,38,0.4)}
    .after{color:#4ade80;background:rgba(22,163,74,0.12);border-bottom:1px solid rgba(22,163,74,0.4)}
    iframe{border:0;width:100%;flex:1;min-height:0;background:#09090b}
    @media(max-width:900px){.grid.side{grid-template-columns:1fr;grid-template-rows:1fr 1fr}}
  </style>
</head>
<body>
  <div class="bar">
    <a href="../index.html">← All 6 PRs</a>
    <strong>PR #${meta.num}: ${meta.title}</strong>
    ${meta.summary(r) ? `<span class="pill">${meta.summary(r)}</span>` : ""}
    <button type="button" class="layout-btn" id="toggle-layout">Side-by-Side</button>
    <a href="${beforeTrace}" target="_blank" rel="noopener">▶ Before Trace</a>
    <a href="${afterTrace}" target="_blank" rel="noopener">▶ After Trace</a>
    <a href="${prUrl}" target="_blank" rel="noopener">View PR #${meta.num}</a>
    <a href="${runUrl}" target="_blank" rel="noopener">CI Run</a>
    <div class="tip">How to reproduce: ${meta.repro}</div>
  </div>
  <div class="grid" id="compare-grid">
    <div class="pane">
      <div class="pane-h before"><span>BEFORE · main@${data.baseSha}</span><a href="../baseline/?repro=${meta.id}" target="_blank">Fullscreen ↗</a></div>
      <iframe src="../baseline/?repro=${meta.id}" title="Before"></iframe>
    </div>
    <div class="pane">
      <div class="pane-h after"><span>AFTER · PR #${meta.num}</span><a href="./after/?repro=${meta.id}" target="_blank">Fullscreen ↗</a></div>
      <iframe src="./after/?repro=${meta.id}" title="After"></iframe>
    </div>
  </div>
  <script>
    const grid = document.getElementById("compare-grid");
    const btn = document.getElementById("toggle-layout");
    btn.addEventListener("click", () => {
      const side = grid.classList.toggle("side");
      btn.textContent = side ? "Stacked (Desktop Width)" : "Side-by-Side";
    });
  </script>
</body>
</html>`;
  fs.writeFileSync(path.join(prDir, "compare.html"), compareHtml);
}

const runUrl = RUN_ID ? `https://github.com/${REPO}/actions/runs/${RUN_ID}` : `https://github.com/${REPO}/actions`;
const cards = PR_META.filter((m) => fs.existsSync(path.join(SITE_DIR, `pr-${m.num}`, "compare.html"))).map((m) => {
  const r = data.results[m.id];
  const bt = `https://trace.playwright.dev/?trace=${encodeURIComponent(`${PAGES_ORIGIN}/traces/${m.id}-before.zip`)}`;
  const at = `https://trace.playwright.dev/?trace=${encodeURIComponent(`${PAGES_ORIGIN}/traces/${m.id}-after.zip`)}`;
  return `<article class="card">
    <div class="top"><span class="badge">PR #${m.num}</span><h2>${m.title}</h2></div>
    <p class="metrics">${m.summary(r)}</p>
    <p class="desc">${m.repro}</p>
    <div class="links">
      <a class="primary" href="./pr-${m.num}/compare.html">Live Split-Screen Repro</a>
      <a href="${bt}" target="_blank" rel="noopener">Before Trace</a>
      <a href="${at}" target="_blank" rel="noopener">After Trace</a>
      <a href="https://github.com/${REPO}/pull/${m.num}" target="_blank" rel="noopener">PR #${m.num}</a>
    </div>
  </article>`;
}).join("\n");

const indexHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Verre A/B Live Reproducer Portal (Fork Review)</title>
  <style>
    *{box-sizing:border-box}body{margin:0;background:#09090b;color:#f4f4f5;font:14px/1.5 system-ui,-apple-system,sans-serif;padding:32px 20px}
    main{max-width:980px;margin:0 auto}h1{margin:0 0 8px;font-size:24px}
    .sub{color:#a1a1aa;margin:0 0 24px}.sub a{color:#93c5fd}
    .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(290px,1fr));gap:14px}
    .card{background:#111114;border:1px solid #27272a;border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:8px}
    .top{display:flex;align-items:center;gap:8px}.badge{background:#1d4ed8;color:#fff;padding:2px 7px;border-radius:6px;font:700 11px/1.4 ui-monospace,monospace}
    h2{margin:0;font-size:15px}.metrics{margin:0;font:12px/1.45 ui-monospace,monospace;color:#4ade80}.desc{margin:0;color:#a1a1aa;font-size:13px;flex:1}
    .links{display:flex;flex-wrap:wrap;gap:8px;margin-top:6px}
    .links a{font-size:12px;padding:5px 9px;border-radius:7px;border:1px solid #3f3f46;color:#e4e4e7;text-decoration:none}
    .links a.primary{background:#2563eb;border-color:#2563eb;color:#fff;font-weight:600}
    .links a:hover{filter:brightness(1.12)}
  </style>
</head>
<body>
  <main>
    <h1>Verre A/B Live Reproducer Portal</h1>
    <p class="sub">Fork-only reproducible environments comparing <code>main@${data.baseSha}</code> vs PR #1–#6 (no backend required; deterministic WebSocket fixtures inside the browser). · <a href="${runUrl}" target="_blank" rel="noopener">GitHub Actions CI Run</a></p>
    <section class="grid">${cards}</section>
  </main>
</body>
</html>`;
fs.writeFileSync(path.join(SITE_DIR, "index.html"), indexHtml);
console.log(`Built _site/ at ${SITE_DIR} for ${REPO} (base ${data.baseSha})`);
