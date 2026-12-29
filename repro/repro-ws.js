(() => {
  "use strict";

  const params = new URLSearchParams(location.search);
  const REPRO_ID = params.get("repro") || "pr1";
  const SCRIPT_EL = document.currentScript;
  const VARIANT = (SCRIPT_EL && SCRIPT_EL.getAttribute("data-variant")) || "before";
  const LABEL = (SCRIPT_EL && SCRIPT_EL.getAttribute("data-label")) || (VARIANT === "after" ? "AFTER" : "BEFORE");
  const BASE_PATH = location.pathname.replace(/\/index\.html$/, "").replace(/\/+$/, "") || "/";

  function keepBaseUrl(rawUrl) {
    if (rawUrl == null) return rawUrl;
    const base = BASE_PATH === "/" ? "/" : BASE_PATH + "/";
    return `${base}?repro=${encodeURIComponent(REPRO_ID)}`;
  }

  // Keep location.pathname pinned to the static Pages subdirectory so reloads never 404.
  const origPush = history.pushState.bind(history);
  const origReplace = history.replaceState.bind(history);
  history.pushState = (state, title, url) => origPush(state, title, url == null ? url : keepBaseUrl(url));
  history.replaceState = (state, title, url) => origReplace(state, title, url == null ? url : keepBaseUrl(url));

  // Track live browser performance metrics for the floating repro HUD.
  const metrics = {
    maxFrameMs: 0,
    blockingMs: 0,
    bcrCalls: 0,
    findRpcs: 0,
    rawCalls: 0,
    openLimit: null,
    pageLimit: null,
    itemsDelivered: 0,
    streamSeq: 2,
    streaming: false,
    lastOlderOffsetDelta: null,
    olderInitialOffset: null,
  };
  window.__verreRepro = { reproId: REPRO_ID, variant: VARIANT, metrics };

  const origBcr = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (...args) {
    metrics.bcrCalls++;
    return origBcr.apply(this, args);
  };

  function recordFrame(dur, blocking = 0) {
    if (dur > metrics.maxFrameMs) metrics.maxFrameMs = Math.round(dur * 10) / 10;
    if (blocking > 0) metrics.blockingMs = Math.round((metrics.blockingMs + blocking) * 10) / 10;
    scheduleHud();
  }

  if (typeof PerformanceObserver !== "undefined") {
    const supported = PerformanceObserver.supportedEntryTypes || [];
    if (supported.includes("long-animation-frame")) {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) recordFrame(e.duration, e.blockingDuration || 0);
      }).observe({ type: "long-animation-frame", buffered: true });
    }
    if (supported.includes("longtask")) {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) recordFrame(e.duration, 0);
      }).observe({ type: "longtask", buffered: true });
    }
  }

  // Deterministic fixtures matching Verre's Rust-generated TypeScript bindings.
  const now = Date.now();
  function makeAgent() {
    return {
      id: "codex",
      name: "Codex",
      kind: "codex",
      installed: true,
      path: "/usr/bin/codex",
      version: "0.98.0",
      auth: { state: "ok", methods: [], account: "Repro" },
      capabilities: {
        autoDeny: true,
        imageInput: true,
        midTurnInput: true,
        resume: true,
        listSessions: true,
        fork: { whole: true, atTurn: true },
        historyEdit: { rollbackConversation: true, rewindFiles: false, previewRewindFiles: false },
        sideQuestion: true,
        sideQuestionHistory: false,
        mentionTargets: true,
        sessionManagement: {
          rename: true, delete: true, archive: true, autoTitle: true,
          resumeCommand: ["codex", "resume", "{id}"],
        },
      },
      error: null,
      rateLimits: [],
    };
  }
  function makeSettings() {
    return {
      agents: { codex: { enabled: true, binaryPath: null, extraArgs: [], env: {} } },
      customAcpAgents: [],
      idleReleaseMinutes: 15,
      closeToTray: false,
      remoteResume: false,
      port: 47600,
      externalEditor: null,
      autoTitle: false,
      autoUpdate: false,
      betaUpdates: false,
      notificationsEnabled: false,
      notifications: {
        mode: "notifications", sound: "none", onComplete: false, onInput: false,
        onError: false, backgroundOnly: true, badgeEnabled: false,
      },
      voice: {
        enabled: false, modelId: "qwen3-asr", language: "auto", cleanup: false,
        cleanupModelId: "cleanup-qwen3-4b", vocabulary: "",
      },
    };
  }
  function makeProject(idx, { lastOffsetMs = idx * 60_000, threadCount = 20 } = {}) {
    return {
      path: `/home/repro/work/proj-${String(idx).padStart(3, "0")}`,
      name: `proj-${String(idx).padStart(3, "0")}`,
      exists: true, pinned: false, hidden: false, added: false,
      threadCount, rootThreadCount: threadCount,
      lastActivityAt: now - lastOffsetMs,
      lastRootActivityAt: now - lastOffsetMs,
    };
  }
  function makeThread(id, cwd, title, updatedAt, extras = {}) {
    return {
      id: `codex:${id}`, nativeId: id, agentId: "codex", source: "codex",
      title, preview: title, cwd, createdAt: updatedAt - 10_000, updatedAt,
      origin: null, status: "idle", live: true, resumable: true,
      parent: null, childCount: 0, model: null, archived: false, pinned: false,
      internal: false, unseenFailureId: null, openQuestion: false, autoDeny: false,
      ...extras,
    };
  }
  function makeLargeDiff(linesCount, seed) {
    const oldLines = [];
    const newLines = [];
    for (let i = 0; i < linesCount; i++) {
      oldLines.push(`export function item_${seed}_${i}(x: number) { return x + ${i}; }`);
      if (i % 7 === 0) {
        newLines.push(`export function item_${seed}_${i}(x: number) { return x * 2 + ${i + 1}; }`);
        newLines.push(`// extra line ${seed}-${i}`);
      } else {
        newLines.push(`export function item_${seed}_${i}(x: number) { return x + ${i}; }`);
      }
    }
    return { type: "diff", path: `src/module_${seed}.ts`, oldText: oldLines.join("\n"), newText: newLines.join("\n"), unified: null };
  }
  function makeItems(count, { withRefactorEvery = 0, textPad = "" } = {}) {
    const items = [];
    for (let i = 0; i < count; i++) {
      const ts = 1700000000000 + i * 1000;
      const turnId = `turn-${Math.floor(i / 2)}`;
      if (i % 2 === 0) {
        const marker = withRefactorEvery && ((i / 2) % withRefactorEvery === 0) ? " refactor" : "";
        items.push({
          type: "user_message", id: `u-${i}`, ordinal: i, ts, turnId,
          content: [{ type: "text", text: `Turn ${i / 2}: inspect layout and scheduling details${marker}.${textPad}` }],
        });
      } else {
        const marker = withRefactorEvery && (((i - 1) / 2) % withRefactorEvery === 0) ? " refactor" : "";
        items.push({
          type: "agent_message", id: `a-${i}`, ordinal: i, ts, turnId, streaming: false,
          text: `Response for turn ${(i - 1) / 2}: analyzed the component tree, verified scrolling invariants, and checked rendering cost${marker}.${textPad}`,
        });
      }
    }
    return items;
  }

  function buildScenario(id) {
    if (id === "pr2") {
      const projects = Array.from({ length: 150 }, (_, i) => makeProject(i, { lastOffsetMs: i * 120_000 }));
      const threads = Array.from({ length: 500 }, (_, i) => makeThread(`t-${i}`, projects[i % 150].path, `Thread ${i}`, now - i * 10_000));
      const fullItems = makeItems(1000);
      return { projects, threads, itemsById: { "codex:t-0": fullItems }, paged: true };
    }
    if (id === "pr3") {
      const projects = [makeProject(0)];
      const threads = [makeThread("t-scroll", projects[0].path, "Scroll Benchmark Thread", now)];
      const items = makeItems(440);
      const turns = items.filter((x) => x.type === "user_message").map((x) => ({
        itemId: x.id, ordinal: x.ordinal, prompt: `Turn prompt ${x.ordinal}`, reply: "Reply summary.",
      }));
      return { projects, threads, itemsById: { "codex:t-scroll": items }, turnsById: { "codex:t-scroll": turns } };
    }
    if (id === "pr4") {
      const projects = [makeProject(0)];
      const threads = [makeThread("t-find", projects[0].path, "Find Stream Thread", now, { status: "running", live: true })];
      const items = makeItems(160, { withRefactorEvery: 10 });
      items.push({ type: "agent_message", id: "a-live-161", ordinal: 160, ts: now, turnId: "turn-live", streaming: true, text: "Streaming start:" });
      return { projects, threads, itemsById: { "codex:t-find": items }, hasMore: true, liveStream: true };
    }
    if (id === "pr5") {
      const projects = [makeProject(0)];
      const threads = [makeThread("t-raw", projects[0].path, "Raw Log Thread", now)];
      const big = JSON.stringify({ method: "assistant.delta", data: "x".repeat(32000), meta: { ok: true, seq: 1 } });
      const rawEntries = Array.from({ length: 120 }, (_, i) => ({
        ts: now - (120 - i) * 1000,
        direction: i === 0 ? "spawn" : i % 2 === 0 ? "sent" : "received",
        text: big,
      }));
      return { projects, threads, itemsById: { "codex:t-raw": makeItems(10) }, rawEntries };
    }
    if (id === "pr6") {
      const recentProj = makeProject(0, { lastOffsetMs: 60_000, threadCount: 15 });
      const olderProj = makeProject(1, { lastOffsetMs: 30 * 86_400_000, threadCount: 8 });
      const projects = [
        recentProj, olderProj,
        ...Array.from({ length: 18 }, (_, i) => makeProject(i + 2, { lastOffsetMs: (i + 1) * 3600_000, threadCount: 10 })),
      ];
      const threads = [
        ...Array.from({ length: 12 }, (_, i) => makeThread(`r-${i}`, recentProj.path, `Recent-${i}`, now - 60_000 - i * 1000)),
        ...Array.from({ length: 6 }, (_, i) => makeThread(`o-${i}`, olderProj.path, `Older-${i}`, now - 30 * 86_400_000 - i * 1000)),
        ...Array.from({ length: 200 }, (_, i) => makeThread(`x-${i}`, projects[(i % 18) + 2].path, `Filler-${i}`, now - 3600_000 - i * 60_000)),
      ];
      return { projects, threads, itemsById: {} };
    }
    // Default: pr1 (Large Diffs)
    const projects = [makeProject(0)];
    const threads = [makeThread("t-diff", projects[0].path, "Large Diff Thread", now)];
    const items = [
      { type: "user_message", id: "u-0", ordinal: 0, ts: now - 5000, turnId: "turn-0", content: [{ type: "text", text: "Update 4 large files" }] },
      ...[0, 1, 2, 3].map((k) => ({
        type: "tool_call", id: `tc-${k}`, ordinal: k + 1, ts: now - 4000 + k * 100, turnId: "turn-0",
        callId: `call-${k}`, name: "Edit", title: `Edit src/module_${k}.ts`, kind: "edit",
        status: "completed", input: null, output: null, content: [makeLargeDiff(1500, k)],
        locations: [], childThreadIds: [],
      })),
      { type: "agent_message", id: "a-5", ordinal: 5, ts: now - 1000, turnId: "turn-0", streaming: false, text: "Done updating 4 files." },
    ];
    return { projects, threads, itemsById: { "codex:t-diff": items } };
  }

  const scenario = buildScenario(REPRO_ID);
  const activeSockets = new Set();

  function broadcast(event, data) {
    const payload = JSON.stringify({ event, data });
    for (const sock of activeSockets) sock._deliver(payload);
  }

  function startPr4Stream() {
    if (metrics.streaming || !scenario.liveStream) return;
    metrics.streaming = true;
    scheduleHud();
    let i = 0;
    const timer = setInterval(() => {
      if (i >= 40) {
        clearInterval(timer);
        metrics.streaming = false;
        scheduleHud();
        return;
      }
      const delta = i === 10 || i === 30 ? " refactor word " : ` chunk${i} `;
      broadcast("thread.event", {
        threadId: "codex:t-find",
        seq: metrics.streamSeq++,
        event: { type: "text_delta", itemId: "a-live-161", delta },
      });
      i++;
    }, 62);
  }

  function handleRpc(method, params) {
    const p = params || {};
    switch (method) {
      case "app.hello":
        return {
          version: "0.8.10", protocolVersion: 1, hostname: "repro-sandbox", platform: "linux",
          remoteClient: false, homeDir: "/home/repro", dataDir: "/home/repro/.verre",
          manageHost: true, selfUpdate: false, quickChatDirs: [], builtinAgentIds: ["codex"],
        };
      case "app.ping": case "app.presence": case "app.setBadge": case "prefs.set":
      case "threads.markRead": case "threads.close":
        return {};
      case "agents.list": return { agents: [makeAgent()] };
      case "agents.options": return { options: [], commands: [], needsSession: false };
      case "projects.list": return { projects: scenario.projects };
      case "settings.get": return makeSettings();
      case "prefs.get":
        return {
          prefs: {
            language: "en", theme: "dark", sidebarLayout: "projects",
            sidebarActivityDays: 14, sidebarScope: "all",
            sidebarGroupsOpen: { older: false, missing: false, archived: false },
          },
        };
      case "voice.status":
        return { available: false, installed: [], downloading: null, active: null, cleanupActive: null, error: null };
      case "push.status":
        return { available: false, publicKey: null, subscribed: false };
      case "remote.status":
        return {
          enabled: false, restoring: false, port: 0,
          tailscale: { installed: false, running: false, dnsName: null, httpsReady: false, serveUrl: null },
          externalUrl: null, lanUrl: null, lanInterfaces: [], resumeError: null, pairingExpiresAt: null, devices: [],
        };
      case "hosts.list": return { hosts: [] };
      case "threads.active": return { threads: [], nextCursor: null, partial: false };
      case "threads.list": {
        const start = Number(p.cursor || 0);
        const limit = p.limit || scenario.threads.length;
        const slice = scenario.threads.slice(start, start + limit);
        return { threads: slice, nextCursor: start + limit < scenario.threads.length ? String(start + limit) : null, partial: false };
      }
      case "threads.open": {
        const th = scenario.threads.find((t) => t.id === p.threadId) || scenario.threads[0];
        const all = scenario.itemsById[th.id] || makeItems(4);
        const limit = p.limit || 200;
        const slice = scenario.paged ? all.slice(-limit) : all;
        metrics.openLimit = limit;
        metrics.itemsDelivered = slice.length;
        scheduleHud();
        return {
          thread: th, items: slice,
          hasMore: Boolean(scenario.hasMore || slice.length < all.length),
          seq: 1, options: [], commands: [],
          usage: { lastTurn: null, total: null, rateLimits: [] }, queue: [], sideAnswers: [],
        };
      }
      case "threads.items": {
        const all = scenario.itemsById[p.threadId] || [];
        const before = p.before != null ? p.before : all.length;
        const limit = p.limit || 500;
        const start = Math.max(0, before - limit);
        metrics.pageLimit = limit;
        scheduleHud();
        return { items: all.slice(start, before), hasMore: start > 0 };
      }
      case "threads.turns":
        return { turns: (scenario.turnsById && scenario.turnsById[p.threadId]) || [] };
      case "threads.find": {
        metrics.findRpcs++;
        scheduleHud();
        const items = scenario.itemsById[p.threadId] || [];
        const q = String(p.query || "").toLowerCase();
        const matches = items.map((item) => {
          const txt = item.type === "agent_message"
            ? item.text
            : (item.content || []).map((c) => c.text || "").join("\n");
          const count = q ? txt.toLowerCase().split(q).length - 1 : 0;
          return count > 0 ? { itemId: item.id, ordinal: item.ordinal, count } : null;
        }).filter(Boolean);
        return { matches };
      }
      case "threads.raw": {
        metrics.rawCalls++;
        scheduleHud();
        const entries = scenario.rawEntries || [];
        return { entries: entries.slice(-(p.limit || 2000)) };
      }
      case "workspace.worktrees": return { isRepo: false, mainRoot: null, worktrees: [] };
      case "workspace.gitStatus": return { isRepo: false, branch: null, root: null, files: [], ahead: 0, behind: 0 };
      default: return {};
    }
  }

  // Intercept /api/* fetch requests so the static build runs 100% offline.
  const origFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (/\/api\/auth\/session(?:\?|$)/.test(urlStr)) {
      return Promise.resolve(new Response(JSON.stringify({
        authenticated: true, remoteClient: false, manageHost: true,
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    }
    if (/\/api\//.test(urlStr)) {
      return Promise.resolve(new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }));
    }
    return origFetch(input, init);
  };

  // Fake WebSocket backed by handleRpc().
  const NativeWebSocket = window.WebSocket;
  class FakeReproWebSocket extends EventTarget {
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0;
      this.binaryType = "arraybuffer";
      this._handlers = {};
      for (const name of ["open", "message", "close", "error"]) {
        Object.defineProperty(this, "on" + name, {
          get: () => this._handlers[name] || null,
          set: (fn) => {
            if (this._handlers[name]) this.removeEventListener(name, this._handlers[name]);
            this._handlers[name] = fn || null;
            if (fn) this.addEventListener(name, fn);
          },
        });
      }
      activeSockets.add(this);
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.dispatchEvent(new Event("open"));
      }, 0);
    }
    _deliver(payload) {
      if (this.readyState !== 1) return;
      this.dispatchEvent(new MessageEvent("message", { data: payload }));
    }
    send(raw) {
      if (this.readyState !== 1) return;
      let msg;
      try { msg = JSON.parse(String(raw)); } catch { return; }
      const result = handleRpc(msg.method, msg.params);
      setTimeout(() => this._deliver(JSON.stringify({ id: msg.id, result })), 0);
    }
    close() {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      activeSockets.delete(this);
      this.dispatchEvent(new CloseEvent("close", { code: 1000, wasClean: true }));
    }
  }
  FakeReproWebSocket.CONNECTING = 0;
  FakeReproWebSocket.OPEN = 1;
  FakeReproWebSocket.CLOSING = 2;
  FakeReproWebSocket.CLOSED = 3;

  window.WebSocket = new Proxy(NativeWebSocket, {
    construct(target, args) {
      const url = String(args[0] || "");
      if (/\/api\/ws(?:\?|$)/.test(url)) return new FakeReproWebSocket(url);
      return new target(...args);
    },
  });

  // Floating collapsible HUD badge showing live metrics & 1-click repro action.
  let hudScheduled = false;
  let hudEl = null;
  let hudBody = null;
  let actionBtn = null;

  function runAction() {
    if (REPRO_ID === "pr3") {
      const rows = document.querySelectorAll("[data-row-id]");
      const scroller = rows[0] && rows[0].closest(".overflow-y-auto");
      if (!scroller) return;
      metrics.bcrCalls = 0;
      const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      let step = 0;
      const tick = () => {
        if (step >= 40) { scheduleHud(); return; }
        scroller.scrollTop = Math.round((maxTop * (step % 20)) / 19);
        scroller.dispatchEvent(new Event("scroll"));
        step++;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      return;
    }
    if (REPRO_ID === "pr4") {
      startPr4Stream();
      return;
    }
    if (REPRO_ID === "pr5") {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
      setTimeout(() => {
        const input = document.querySelector('[role="dialog"] input');
        if (input) {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
          setter.call(input, ">Raw log");
          input.dispatchEvent(new Event("input", { bubbles: true }));
          setTimeout(() => {
            const match = [...document.querySelectorAll('[role="dialog"] button, [role="dialog"] [role="option"]')]
              .find((el) => /raw log/i.test(el.textContent || ""));
            if (match) match.click();
          }, 80);
        }
      }, 120);
      return;
    }
    if (REPRO_ID === "pr1" || REPRO_ID === "pr2" || REPRO_ID === "pr6") {
      const text = REPRO_ID === "pr1" ? "Large Diff Thread" : REPRO_ID === "pr2" ? "Thread 0" : "Older";
      const target = [...document.querySelectorAll("button, [role='button'], div, span")]
        .find((el) => el.childNodes.length && el.textContent.trim().startsWith(text) && el.offsetParent !== null);
      if (target) target.click();
    }
  }

  function updateHud() {
    hudScheduled = false;
    if (!hudBody) return;
    const lines = [
      `Max frame: <b style="color:${metrics.maxFrameMs >= 200 ? "#f87171" : "#4ade80"}">${metrics.maxFrameMs} ms</b> · Block: ${metrics.blockingMs} ms`,
    ];
    if (REPRO_ID === "pr2") {
      lines.push(`openLimit: <b>${metrics.openLimit ?? "—"}</b> · pageLimit: <b>${metrics.pageLimit ?? "—"}</b> · DOM: ${document.getElementsByTagName("*").length}`);
    } else if (REPRO_ID === "pr3") {
      lines.push(`getBoundingClientRect(): <b>${metrics.bcrCalls}</b>`);
    } else if (REPRO_ID === "pr4") {
      lines.push(`threads.find RPCs: <b>${metrics.findRpcs}</b>${metrics.streaming ? " (streaming…)" : ""}`);
    } else if (REPRO_ID === "pr5") {
      const pres = document.querySelectorAll("aside pre, [data-right-drawer='raw'] pre");
      const kb = Math.round([...pres].reduce((s, el) => s + (el.textContent ? el.textContent.length : 0), 0) / 102.4) / 10;
      lines.push(`&lt;pre&gt; rows: <b>${pres.length}</b> · ${kb} KB`);
    } else if (REPRO_ID === "pr6") {
      lines.push(`Click Older → proj-001 → Older-0`);
    }
    hudBody.innerHTML = lines.join("<br>");
  }

  function scheduleHud() {
    if (hudScheduled) return;
    hudScheduled = true;
    requestAnimationFrame(updateHud);
  }

  function mountHud() {
    if (hudEl || !document.body) return;
    hudEl = document.createElement("div");
    hudEl.id = "verre-repro-hud";
    const accent = VARIANT === "after" ? "#16a34a" : "#dc2626";
    hudEl.style.cssText = [
      "position:fixed", "right:12px", "bottom:12px", "z-index:2147483647",
      "background:rgba(15,23,42,0.92)", "color:#f1f5f9",
      `border:1px solid ${accent}`, "border-radius:10px",
      "padding:8px 10px", "font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace",
      "box-shadow:0 8px 24px rgba(0,0,0,0.45)", "backdrop-filter:blur(8px)",
      "max-width:290px",
    ].join(";");
    const header = document.createElement("div");
    header.style.cssText = "display:flex;align-items:center;gap:6px;margin-bottom:4px;font-weight:700;";
    const dot = document.createElement("span");
    dot.style.cssText = `width:8px;height:8px;border-radius:999px;background:${accent};display:inline-block;`;
    const title = document.createElement("span");
    title.textContent = `${LABEL} (${REPRO_ID.toUpperCase()})`;
    header.append(dot, title);
    hudBody = document.createElement("div");
    hudEl.append(header, hudBody);

    const actionLabels = {
      pr1: "▶ Open Large Diff Thread",
      pr2: "▶ Open Thread 0",
      pr3: "▶ Run 40-Step Scroll",
      pr4: "▶ Stream 40 Deltas",
      pr5: "▶ Open Raw Log",
      pr6: "▶ Expand Older Section",
    };
    actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.textContent = actionLabels[REPRO_ID] || "▶ Trigger Repro";
    actionBtn.style.cssText = [
      "margin-top:6px", "width:100%", "padding:4px 8px", "border-radius:6px",
      `border:1px solid ${accent}`, "background:rgba(255,255,255,0.08)",
      "color:#fff", "cursor:pointer", "font:600 11px/1.3 system-ui,sans-serif",
    ].join(";");
    actionBtn.addEventListener("click", runAction);
    hudEl.append(actionBtn);
    document.body.append(hudEl);
    scheduleHud();
    setInterval(scheduleHud, 500);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mountHud);
  else mountHud();
})();
