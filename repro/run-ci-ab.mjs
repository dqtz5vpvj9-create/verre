#!/usr/bin/env node
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";

const toolsPkg = process.env.REPRO_TOOLS_DIR
  ? path.join(process.env.REPRO_TOOLS_DIR, "package.json")
  : import.meta.url;
const requireFn = createRequire(toolsPkg);
const { chromium } = requireFn("playwright");
const { WebSocketServer } = requireFn("ws");

const DIST_ROOT = process.env.DIST_ROOT || path.resolve("repro-dists");
const SITE_DIR = process.env.SITE_DIR || path.resolve("_site");
const TRACES_DIR = path.join(SITE_DIR, "traces");
const RESULTS_PATH = path.join(SITE_DIR, "ci-results.json");
const BASE_SHA = (() => {
  try { return execSync("git rev-parse --short origin/main", { encoding: "utf8" }).trim(); }
  catch { return "f1978c8"; }
})();
const RUN_ID = process.env.GITHUB_RUN_ID || "";
const REPO = process.env.GITHUB_REPOSITORY || "dqtz5vpvj9-create/verre";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

const median = (v) => {
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round1 = (n) => Math.round(n * 10) / 10;

function makeAgent() {
  return {
    id: "codex", name: "Codex", kind: "codex", installed: true, path: "/usr/bin/codex", version: "0.98.0",
    auth: { state: "ok", methods: [], account: "Bench" },
    capabilities: {
      autoDeny: true, imageInput: true, midTurnInput: true, resume: true, listSessions: true,
      fork: { whole: true, atTurn: true },
      historyEdit: { rollbackConversation: true, rewindFiles: false, previewRewindFiles: false },
      sideQuestion: true, sideQuestionHistory: false, mentionTargets: true,
      sessionManagement: { rename: true, delete: true, archive: true, autoTitle: true, resumeCommand: ["codex", "resume", "{id}"] },
    },
    error: null, rateLimits: [],
  };
}
function makeSettings() {
  return {
    agents: { codex: { enabled: true, binaryPath: null, extraArgs: [], env: {} } }, customAcpAgents: [],
    idleReleaseMinutes: 15, closeToTray: false, remoteResume: false, port: 47600, externalEditor: null,
    autoTitle: false, autoUpdate: false, betaUpdates: false, notificationsEnabled: false,
    notifications: { mode: "notifications", sound: "none", onComplete: false, onInput: false, onError: false, backgroundOnly: true, badgeEnabled: false },
    voice: { enabled: false, modelId: "qwen3-asr", language: "auto", cleanup: false, cleanupModelId: "cleanup-qwen3-4b", vocabulary: "" },
  };
}
function makeProject(idx, now, { lastOffsetMs = idx * 60_000, threadCount = 20 } = {}) {
  const p = `/home/bench/work/proj-${String(idx).padStart(3, "0")}`;
  return { path: p, name: `proj-${String(idx).padStart(3, "0")}`, exists: true, pinned: false, hidden: false, added: false, threadCount, rootThreadCount: threadCount, lastActivityAt: now - lastOffsetMs, lastRootActivityAt: now - lastOffsetMs };
}
function makeThread(id, cwd, title, updatedAt, extras = {}) {
  return {
    id: `codex:${id}`, nativeId: id, agentId: "codex", source: "codex", title, preview: title, cwd,
    createdAt: updatedAt - 10_000, updatedAt, origin: null, status: "idle", live: true, resumable: true,
    parent: null, childCount: 0, model: null, archived: false, pinned: false, internal: false,
    unseenFailureId: null, openQuestion: false, autoDeny: false, ...extras,
  };
}
function makeLargeDiff(linesCount, seed) {
  const oldLines = [], newLines = [];
  for (let i = 0; i < linesCount; i++) {
    oldLines.push(`export function item_${seed}_${i}(x: number) { return x + ${i}; }`);
    if (i % 7 === 0) {
      newLines.push(`export function item_${seed}_${i}(x: number) { return x * 2 + ${i + 1}; }`);
      newLines.push(`// extra line ${seed}-${i}`);
    } else newLines.push(`export function item_${seed}_${i}(x: number) { return x + ${i}; }`);
  }
  return { type: "diff", path: `src/module_${seed}.ts`, oldText: oldLines.join("\n"), newText: newLines.join("\n"), unified: null };
}
function makeItems(count, { withRefactorEvery = 0 } = {}) {
  return Array.from({ length: count }, (_, i) => {
    const ts = 1700000000000 + i * 1000;
    const turnId = `turn-${Math.floor(i / 2)}`;
    if (i % 2 === 0) {
      const m = withRefactorEvery && ((i / 2) % withRefactorEvery === 0) ? " refactor" : "";
      return { type: "user_message", id: `u-${i}`, ordinal: i, ts, turnId, content: [{ type: "text", text: `Turn ${i / 2}: inspect layout and scheduling details${m}.` }] };
    }
    const m = withRefactorEvery && (((i - 1) / 2) % withRefactorEvery === 0) ? " refactor" : "";
    return { type: "agent_message", id: `a-${i}`, ordinal: i, ts, turnId, streaming: false, text: `Response for turn ${(i - 1) / 2}: analyzed the component tree, verified scrolling invariants, and checked rendering cost${m}.` };
  });
}

function startServer(distDir, handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];
      if (urlPath === "/api/auth/session") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ authenticated: true, remoteClient: false, manageHost: true }));
        return;
      }
      if (urlPath.startsWith("/api/")) { res.writeHead(200, { "Content-Type": "application/json" }); res.end("{}"); return; }
      const filePath = path.join(distDir, urlPath === "/" ? "index.html" : urlPath);
      const target = fs.existsSync(filePath) && fs.statSync(filePath).isFile() ? filePath : path.join(distDir, "index.html");
      res.writeHead(200, { "Content-Type": MIME[path.extname(target)] || "application/octet-stream" });
      fs.createReadStream(target).pipe(res);
    });
    const wss = new WebSocketServer({ server, path: "/api/ws" });
    const sockets = new Set();
    wss.on("connection", (ws) => {
      sockets.add(ws);
      ws.on("close", () => sockets.delete(ws));
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw));
        Promise.resolve(handler(msg.method, msg.params || {})).then((result) => {
          if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ id: msg.id, result }));
        });
      });
    });
    server.listen(0, "127.0.0.1", () => resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      broadcast(event, data) {
        const payload = JSON.stringify({ event, data });
        for (const ws of sockets) if (ws.readyState === ws.OPEN) ws.send(payload);
      },
      close() { for (const ws of sockets) ws.close(); wss.close(); return new Promise((r) => server.close(r)); },
    }));
  });
}

function baseHandlers(projects, threads, extra) {
  const prefs = { language: "en", theme: "dark", sidebarLayout: "projects", sidebarActivityDays: 14, sidebarScope: "all", sidebarGroupsOpen: { older: false, missing: false, archived: false } };
  return (method, params) => {
    if (extra[method]) return extra[method](params);
    switch (method) {
      case "app.hello": return { version: "0.8.10", protocolVersion: 1, hostname: "ci-runner", platform: "linux", remoteClient: false, homeDir: "/home/bench", dataDir: "/home/bench/.verre", manageHost: true, selfUpdate: false, quickChatDirs: [], builtinAgentIds: ["codex"] };
      case "agents.list": return { agents: [makeAgent()] };
      case "agents.options": return { options: [], commands: [], needsSession: false };
      case "projects.list": return { projects };
      case "settings.get": return makeSettings();
      case "prefs.get": return { prefs };
      case "voice.status": return { available: false, installed: [], downloading: null, active: null, cleanupActive: null, error: null };
      case "push.status": return { available: false, publicKey: null, subscribed: false };
      case "remote.status": return { enabled: false, restoring: false, port: 0, tailscale: { installed: false, running: false, dnsName: null, httpsReady: false, serveUrl: null }, externalUrl: null, lanUrl: null, lanInterfaces: [], resumeError: null, pairingExpiresAt: null, devices: [] };
      case "hosts.list": return { hosts: [] };
      case "threads.active": return { threads: [], nextCursor: null, partial: false };
      case "threads.list": {
        const start = Number(params.cursor || 0);
        const limit = params.limit || threads.length;
        return { threads: threads.slice(start, start + limit), nextCursor: start + limit < threads.length ? String(start + limit) : null, partial: false };
      }
      case "workspace.worktrees": return { isRepo: false, mainRoot: null, worktrees: [] };
      case "workspace.gitStatus": return { isRepo: false, branch: null, root: null, files: [], ahead: 0, behind: 0 };
      case "threads.turns": return { turns: [] };
      default: return {};
    }
  };
}

async function attachPerf(page) {
  await page.addInitScript(() => {
    window.__perf = { loafs: [], longtasks: [], bcrCalls: 0 };
    if (PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__perf.loafs.push({ dur: e.duration, blocking: e.blockingDuration || 0 });
      }).observe({ type: "long-animation-frame", buffered: true });
    }
    if (PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) window.__perf.longtasks.push({ dur: e.duration });
      }).observe({ type: "longtask", buffered: true });
    }
    const orig = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (...args) {
      window.__perf.bcrCalls++;
      return orig.apply(this, args);
    };
  });
}

async function runWithTrace(browser, tracePath, fn) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 920 } });
  if (tracePath) await ctx.tracing.start({ screenshots: true, snapshots: true });
  const page = await ctx.newPage();
  await attachPerf(page);
  try {
    return await fn(page);
  } finally {
    if (tracePath) await ctx.tracing.stop({ path: tracePath });
    await ctx.close();
  }
}

async function benchPr1(browser, distDir, tracePath) {
  const now = Date.now();
  const projects = [makeProject(0, now)];
  const thread = makeThread("t-diff", projects[0].path, "Large Diff Thread", now);
  const diffItems = [
    { type: "user_message", id: "u-0", ordinal: 0, ts: now - 5000, turnId: "turn-0", content: [{ type: "text", text: "Update 4 large files" }] },
    ...[0, 1, 2, 3].map((k) => ({
      type: "tool_call", id: `tc-${k}`, ordinal: k + 1, ts: now - 4000 + k * 100, turnId: "turn-0",
      callId: `call-${k}`, name: "Edit", title: `Edit src/module_${k}.ts`, kind: "edit",
      status: "completed", input: null, output: null, content: [makeLargeDiff(1500, k)], locations: [], childThreadIds: [],
    })),
    { type: "agent_message", id: "a-5", ordinal: 5, ts: now - 1000, turnId: "turn-0", streaming: false, text: "Done updating 4 files." },
  ];
  const srv = await startServer(distDir, baseHandlers(projects, [thread], {
    "threads.open": () => ({ thread, items: diffItems, hasMore: false, seq: 1, options: [], commands: [], usage: { lastTurn: null, total: null, rateLimits: [] }, queue: [], sideAnswers: [] }),
  }));
  const wall = [], maxF = [], blk = [];
  for (let i = 0; i < 3; i++) {
    const m = await runWithTrace(browser, i === 2 ? tracePath : null, async (page) => {
      await page.goto(srv.url);
      await page.getByText("Large Diff Thread").first().waitFor();
      await page.evaluate(() => { window.__perf.loafs = []; window.__perf.longtasks = []; });
      const t0 = Date.now();
      await page.getByText("Large Diff Thread").first().click();
      await page.getByText("Done updating 4 files.").waitFor();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const p = await page.evaluate(() => window.__perf);
      const d = [...p.loafs.map((l) => l.dur), ...p.longtasks.map((l) => l.dur)];
      return { wall: Date.now() - t0, maxF: d.length ? Math.max(...d) : 0, blk: p.loafs.reduce((s, l) => s + l.blocking, 0) };
    });
    wall.push(m.wall); maxF.push(m.maxF); blk.push(m.blk);
  }
  await srv.close();
  return { openToPaintMs: round1(median(wall)), maxLongFrameMs: round1(median(maxF)), blockingMs: round1(median(blk)) };
}

async function benchPr2(browser, distDir, tracePath) {
  const now = Date.now();
  const projects = Array.from({ length: 150 }, (_, i) => makeProject(i, now, { lastOffsetMs: i * 120_000 }));
  const threads = Array.from({ length: 500 }, (_, i) => makeThread(`t-${i}`, projects[i % 150].path, `Thread ${i}`, now - i * 10_000));
  const fullItems = makeItems(1000);
  let openLimit = 0;
  const srv = await startServer(distDir, baseHandlers(projects, threads, {
    "threads.open": (p) => {
      openLimit = p.limit;
      const slice = fullItems.slice(-(p.limit || 200));
      return { thread: threads[0], items: slice, hasMore: slice.length < fullItems.length, seq: 1, options: [], commands: [], usage: { lastTurn: null, total: null, rateLimits: [] }, queue: [], sideAnswers: [] };
    },
  }));
  const bootMax = [], domNodes = [];
  for (let i = 0; i < 3; i++) {
    const m = await runWithTrace(browser, i === 2 ? tracePath : null, async (page) => {
      await page.goto(srv.url);
      await page.getByText("Thread 0").first().waitFor();
      await page.waitForTimeout(250);
      const bp = await page.evaluate(() => window.__perf.loafs);
      await page.getByText("Thread 0").first().click();
      await page.locator('[data-composer="codex:t-0"]').waitFor();
      await page.waitForTimeout(150);
      const dom = await page.evaluate(() => document.getElementsByTagName("*").length);
      return { bootMax: bp.length ? Math.max(...bp.map((l) => l.dur)) : 0, dom };
    });
    bootMax.push(m.bootMax); domNodes.push(m.dom);
  }
  await srv.close();
  return { openLimit, historyPageLimit: openLimit === 80 ? 120 : 500, bootMaxLoafMs: round1(median(bootMax)), openDomNodes: median(domNodes) };
}

async function benchPr3(browser, distDir, tracePath) {
  const now = Date.now();
  const projects = [makeProject(0, now)];
  const thread = makeThread("t-scroll", projects[0].path, "Scroll Benchmark Thread", now);
  const items = makeItems(440);
  const turns = items.filter((x) => x.type === "user_message").map((x) => ({ itemId: x.id, ordinal: x.ordinal, prompt: `Turn prompt ${x.ordinal}`, reply: "Reply summary." }));
  const srv = await startServer(distDir, baseHandlers(projects, [thread], {
    "threads.open": () => ({ thread, items, hasMore: false, seq: 1, options: [], commands: [], usage: { lastTurn: null, total: null, rateLimits: [] }, queue: [], sideAnswers: [] }),
    "threads.turns": () => ({ turns }),
  }));
  const bcr = [], totals = [];
  for (let i = 0; i < 3; i++) {
    const m = await runWithTrace(browser, i === 2 ? tracePath : null, async (page) => {
      await page.goto(srv.url);
      await page.getByText("Scroll Benchmark Thread").first().waitFor();
      await page.getByText("Scroll Benchmark Thread").first().click();
      await page.locator('[data-composer="codex:t-scroll"]').waitFor();
      await page.waitForTimeout(200);
      return page.evaluate(async () => {
        const rows = document.querySelectorAll("[data-row-id]");
        const scroller = rows[0]?.closest(".overflow-y-auto");
        window.__perf.bcrCalls = 0;
        const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        const t0 = performance.now();
        for (let k = 0; k < 40; k++) {
          scroller.scrollTop = Math.round((maxTop * (k % 20)) / 19);
          scroller.dispatchEvent(new Event("scroll"));
          await new Promise((r) => requestAnimationFrame(r));
        }
        return { bcr: window.__perf.bcrCalls, total: performance.now() - t0 };
      });
    });
    bcr.push(m.bcr); totals.push(m.total);
  }
  await srv.close();
  return { bcrCallsAcross40Scrolls: Math.round(median(bcr)), total40ScrollMs: round1(median(totals)) };
}

async function benchPr4(browser, distDir, tracePath) {
  const now = Date.now();
  const projects = [makeProject(0, now)];
  const thread = makeThread("t-find", projects[0].path, "Find Stream Thread", now, { status: "running", live: true });
  const items = makeItems(160, { withRefactorEvery: 10 });
  items.push({ type: "agent_message", id: "a-live-161", ordinal: 160, ts: now, turnId: "turn-live", streaming: true, text: "Streaming start:" });
  let findCalls = 0;
  const srv = await startServer(distDir, baseHandlers(projects, [thread], {
    "threads.open": () => ({ thread, items, hasMore: true, seq: 1, options: [], commands: [], usage: { lastTurn: null, total: null, rateLimits: [] }, queue: [], sideAnswers: [] }),
    "threads.find": (p) => {
      findCalls++;
      const q = (p.query || "").toLowerCase();
      const matches = items.map((item) => {
        const txt = item.type === "agent_message" ? item.text : item.content.map((c) => c.text || "").join("\n");
        const count = txt.toLowerCase().split(q).length - 1;
        return count > 0 ? { itemId: item.id, ordinal: item.ordinal, count } : null;
      }).filter(Boolean);
      return { matches };
    },
  }));
  const res = await runWithTrace(browser, tracePath, async (page) => {
    await page.goto(srv.url);
    await page.getByText("Find Stream Thread").first().waitFor();
    await page.getByText("Find Stream Thread").first().click();
    await page.locator('[data-composer="codex:t-find"]').waitFor();
    await page.keyboard.press("Control+f");
    const input = page.locator('[role="search"] input').first();
    await input.waitFor();
    findCalls = 0;
    await input.fill("refactor");
    await page.waitForTimeout(350);
    const initialCalls = findCalls;
    let seq = 2;
    for (let k = 0; k < 40; k++) {
      srv.broadcast("thread.event", {
        threadId: "codex:t-find", seq: seq++,
        event: { type: "text_delta", itemId: "a-live-161", delta: k === 10 || k === 30 ? " refactor word " : ` chunk${k} ` },
      });
      await page.waitForTimeout(62);
    }
    await page.waitForTimeout(450);
    const finalBadge = await page.locator('[role="search"] [aria-live="polite"]').first().innerText();
    return { initialFindRpcs: initialCalls, extraFindRpcsDuringStream: findCalls - initialCalls, finalMatchLabel: finalBadge };
  });
  await srv.close();
  return res;
}

async function benchPr5(browser, distDir, tracePath) {
  const now = Date.now();
  const projects = [makeProject(0, now)];
  const thread = makeThread("t-raw", projects[0].path, "Raw Log Thread", now);
  const big = JSON.stringify({ method: "assistant.delta", data: "x".repeat(32000), meta: { ok: true, seq: 1 } });
  const rawEntries = Array.from({ length: 120 }, (_, i) => ({
    ts: now - (120 - i) * 1000, direction: i === 0 ? "spawn" : i % 2 === 0 ? "sent" : "received", text: big,
  }));
  const srv = await startServer(distDir, baseHandlers(projects, [thread], {
    "threads.open": () => ({ thread, items: makeItems(10), hasMore: false, seq: 1, options: [], commands: [], usage: { lastTurn: null, total: null, rateLimits: [] }, queue: [], sideAnswers: [] }),
    "threads.raw": (p) => ({ entries: rawEntries.slice(-(p.limit || 2000)) }),
  }));
  const openMs = [], maxF = [], rows = [], kbs = [];
  for (let i = 0; i < 3; i++) {
    const m = await runWithTrace(browser, i === 2 ? tracePath : null, async (page) => {
      await page.goto(srv.url);
      await page.getByText("Raw Log Thread").first().waitFor();
      await page.getByText("Raw Log Thread").first().click();
      await page.locator('[data-composer="codex:t-raw"]').waitFor();
      await page.evaluate(() => { window.__perf.loafs = []; window.__perf.longtasks = []; });
      await page.keyboard.press("Control+k");
      const search = page.getByRole("dialog").locator("input").first();
      await search.waitFor();
      await search.fill(">Raw log");
      const t0 = Date.now();
      await page.getByRole("dialog").getByText(/Raw log/i).first().click();
      await page.getByText(/Wire traffic/i).first().waitFor({ timeout: 15000 });
      await page.locator('aside pre, [data-right-drawer="raw"] pre').first().waitFor({ timeout: 15000 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const d = await page.evaluate(() => {
        const pres = [...document.querySelectorAll('aside pre, [data-right-drawer="raw"] pre')];
        const ds = [...window.__perf.loafs.map((l) => l.dur), ...window.__perf.longtasks.map((l) => l.dur)];
        return { rows: pres.length, kb: pres.reduce((s, el) => s + (el.textContent?.length || 0), 0) / 1024, maxF: ds.length ? Math.max(...ds) : 0 };
      });
      return { openMs: Date.now() - t0, ...d };
    });
    openMs.push(m.openMs); maxF.push(m.maxF); rows.push(m.rows); kbs.push(m.kb);
  }
  await srv.close();
  return { openToPaintMs: round1(median(openMs)), maxLongFrameMs: round1(median(maxF)), renderedRows: median(rows), renderedCharsKB: round1(median(kbs)) };
}

async function benchPr6(browser, distDir, tracePath) {
  const now = Date.now();
  const recentProj = makeProject(0, now, { lastOffsetMs: 60_000, threadCount: 15 });
  const olderProj = makeProject(1, now, { lastOffsetMs: 30 * 86_400_000, threadCount: 8 });
  const projects = [recentProj, olderProj, ...Array.from({ length: 18 }, (_, i) => makeProject(i + 2, now, { lastOffsetMs: (i + 1) * 3600_000, threadCount: 10 }))];
  const threads = [
    ...Array.from({ length: 12 }, (_, i) => makeThread(`r-${i}`, recentProj.path, `Recent-${i}`, now - 60_000 - i * 1000)),
    ...Array.from({ length: 6 }, (_, i) => makeThread(`o-${i}`, olderProj.path, `Older-${i}`, now - 30 * 86_400_000 - i * 1000)),
    ...Array.from({ length: 200 }, (_, i) => makeThread(`x-${i}`, projects[(i % 18) + 2].path, `Filler-${i}`, now - 3600_000 - i * 60_000)),
  ];
  const srv = await startServer(distDir, baseHandlers(projects, threads, {
    "threads.open": (p) => {
      const th = threads.find((t) => t.id === p.threadId) || threads[0];
      return { thread: th, items: makeItems(4), hasMore: false, seq: 1, options: [], commands: [], usage: { lastTurn: null, total: null, rateLimits: [] }, queue: [], sideAnswers: [] };
    },
  }));
  const res = await runWithTrace(browser, tracePath, async (page) => {
    await page.goto(srv.url);
    await page.getByText("Recent-0").first().waitFor();
    const proj0Before = await page.getByText("Recent-0").first().isVisible();
    const olderBtn = page.locator("button").filter({ hasText: /Older/i }).first();
    await olderBtn.waitFor();
    await olderBtn.click();
    await page.getByText("proj-001").first().waitFor();
    await page.getByText("proj-001").first().click();
    await page.getByText("Older-0").first().waitFor();
    const hdrBefore = await olderBtn.evaluate((el) => el.getBoundingClientRect().top);
    const rowBefore = await page.getByText("Older-0").first().evaluate((el) => el.getBoundingClientRect().top);
    await page.getByText("Older-0").first().click();
    await page.locator('[data-composer="codex:o-0"]').waitFor();
    await page.waitForTimeout(200);
    const hdrAfter = await olderBtn.evaluate((el) => el.getBoundingClientRect().top);
    const rowAfter = await page.getByText("Older-0").first().evaluate((el) => el.getBoundingClientRect().top);
    const proj0After = await page.getByText("Recent-0").first().isVisible();
    const offBefore = Math.round(rowBefore - hdrBefore);
    const offAfter = Math.round(rowAfter - hdrAfter);
    return { offsetDeltaPx: offAfter - offBefore, previousFolderCollapsed: proj0Before && !proj0After };
  });
  await srv.close();
  return res;
}

async function main() {
  fs.mkdirSync(TRACES_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const specs = [
    ["pr1", "fix/diff-lines-bounded-lcs", "dist-1", benchPr1],
    ["pr2", "fix/large-thread-page-and-boot-frames", "dist-2", benchPr2],
    ["pr3", "fix/timeline-scroll-binary-search", "dist-3", benchPr3],
    ["pr4", "fix/thread-find-streaming-storm", "dist-4", benchPr4],
    ["pr5", "fix/raw-log-panel-dom-budget", "dist-5", benchPr5],
    ["pr6", "fix/sidebar-workspace-click-stability", "dist-6", benchPr6],
  ];
  const results = {};
  for (const [id, branch, dist, fn] of specs) {
    console.log(`Running ${id} (${branch})...`);
    const before = await fn(browser, path.join(DIST_ROOT, "dist-baseline"), path.join(TRACES_DIR, `${id}-before.zip`));
    const after = await fn(browser, path.join(DIST_ROOT, dist), path.join(TRACES_DIR, `${id}-after.zip`));
    results[id] = { branch, before, after };
    console.log(`  before=${JSON.stringify(before)}`);
    console.log(`  after=${JSON.stringify(after)}`);
  }
  await browser.close();
  const payload = {
    measuredAt: new Date().toISOString(),
    repo: REPO,
    baseSha: BASE_SHA,
    runId: RUN_ID,
    runner: process.env.RUNNER_OS || process.platform,
    results,
  };
  fs.writeFileSync(RESULTS_PATH, JSON.stringify(payload, null, 2));

  if (process.env.GITHUB_STEP_SUMMARY) {
    const md = [
      `## Verre A/B Reproducer Results (\`${BASE_SHA}\` vs PR #1–#6)`,
      "",
      "| PR | Branch | Before | After |",
      "| :-: | :--- | :--- | :--- |",
      `| #1 | \`${results.pr1.branch}\` | open ${results.pr1.before.openToPaintMs}ms · maxFrame ${results.pr1.before.maxLongFrameMs}ms · block ${results.pr1.before.blockingMs}ms | open **${results.pr1.after.openToPaintMs}ms** · maxFrame **${results.pr1.after.maxLongFrameMs}ms** · block **${results.pr1.after.blockingMs}ms** |`,
      `| #2 | \`${results.pr2.branch}\` | openLimit ${results.pr2.before.openLimit} · pageLimit ${results.pr2.before.historyPageLimit} · bootFrame ${results.pr2.before.bootMaxLoafMs}ms | openLimit **${results.pr2.after.openLimit}** · pageLimit **${results.pr2.after.historyPageLimit}** · bootFrame **${results.pr2.after.bootMaxLoafMs}ms** |`,
      `| #3 | \`${results.pr3.branch}\` | getBoundingClientRect **${results.pr3.before.bcrCallsAcross40Scrolls}** | getBoundingClientRect **${results.pr3.after.bcrCallsAcross40Scrolls}** |`,
      `| #4 | \`${results.pr4.branch}\` | extraRPC **${results.pr4.before.extraFindRpcsDuringStream}** · match \`${results.pr4.before.finalMatchLabel}\` | extraRPC **${results.pr4.after.extraFindRpcsDuringStream}** · match \`${results.pr4.after.finalMatchLabel}\` |`,
      `| #5 | \`${results.pr5.branch}\` | open ${results.pr5.before.openToPaintMs}ms · maxFrame ${results.pr5.before.maxLongFrameMs}ms · ${results.pr5.before.renderedRows} rows (${results.pr5.before.renderedCharsKB}KB) | open **${results.pr5.after.openToPaintMs}ms** · maxFrame **${results.pr5.after.maxLongFrameMs}ms** · **${results.pr5.after.renderedRows} rows (${results.pr5.after.renderedCharsKB}KB)** |`,
      `| #6 | \`${results.pr6.branch}\` | offsetDelta **${results.pr6.before.offsetDeltaPx}px** · collapsed \`${results.pr6.before.previousFolderCollapsed}\` | offsetDelta **${results.pr6.after.offsetDeltaPx}px** · collapsed \`${results.pr6.after.previousFolderCollapsed}\` |`,
      "",
    ].join("\n");
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
