#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { URL } = require("node:url");
const WebSocket = require("ws");

const RELAY_HOST = process.env.CMUX_RELAY_HOST || "your-cmux-host.tailnet.ts.net";
const RELAY_PORT = Number(process.env.CMUX_RELAY_PORT || 4399);
const LOCAL_HOST = process.env.CMUX_VIEWER_HOST || "127.0.0.1";
const LOCAL_PORT = Number(process.env.CMUX_VIEWER_PORT || 43991);
const BASE_URL = `http://${RELAY_HOST}:${RELAY_PORT}`;
const WS_URL = `ws://${RELAY_HOST}:${RELAY_PORT}/v1/ws`;

let clientPromise;

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
    "cache-control": "no-store",
  });
  res.end(data);
}

function html(res, body) {
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) {
        reject(new Error("request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

async function registerDevice() {
  const response = await fetch(`${BASE_URL}/v1/devices/me/register`, { method: "POST" });
  if (!response.ok) {
    throw new Error(`relay register failed: HTTP ${response.status} ${await response.text()}`);
  }
  return response.json();
}

async function createClient() {
  const registration = await registerDevice();
  const token = registration.token;
  const deviceId = registration.device_id;
  const ws = new WebSocket(WS_URL, ["cmuxremote.v1", `bearer.${token}`], {
    headers: { Authorization: `Bearer ${token}` },
  });

  let nextId = 1;
  const pending = new Map();
  let closed = false;

  ws.on("message", (data) => {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (message.id && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entry.timer);
      entry.resolve(message);
    }
  });

  ws.on("close", () => {
    closed = true;
    for (const [id, entry] of pending) {
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new Error("relay websocket closed"));
    }
    clientPromise = undefined;
  });

  ws.on("error", (error) => {
    for (const [id, entry] of pending) {
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("relay websocket open timed out")), 5000);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

  ws.send(JSON.stringify({
    deviceId,
    appVersion: "cmux-remote-desktop",
    protocolVersion: 1,
  }));

  async function call(method, params = {}) {
    if (closed || ws.readyState !== WebSocket.OPEN) {
      clientPromise = undefined;
      return getClient().then((client) => client.call(method, params));
    }

    const id = String(nextId++);
    const response = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, 8000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }), (error) => {
        if (!error) return;
        pending.delete(id);
        clearTimeout(timer);
        reject(error);
      });
    });

    if (response.error) {
      throw new Error(`${method}: ${response.error.message || JSON.stringify(response.error)}`);
    }
    return response.result || {};
  }

  return { call };
}

function getClient() {
  if (!clientPromise) {
    clientPromise = createClient().catch((error) => {
      clientPromise = undefined;
      throw error;
    });
  }
  return clientPromise;
}

async function rpc(method, params = {}) {
  const client = await getClient();
  return client.call(method, params);
}

async function routeApi(req, res, pathname, searchParams) {
  if (req.method === "GET" && pathname === "/api/workspaces") {
    const result = await rpc("workspace.list");
    return json(res, 200, result);
  }

  if (req.method === "GET" && pathname === "/api/surfaces") {
    const workspaceId = searchParams.get("workspaceId");
    if (!workspaceId) return json(res, 400, { error: "workspaceId is required" });
    const result = await rpc("surface.list", { workspace_id: workspaceId });
    return json(res, 200, result);
  }

  if (req.method === "GET" && pathname === "/api/read") {
    const workspaceId = searchParams.get("workspaceId");
    const surfaceId = searchParams.get("surfaceId");
    const lines = Number(searchParams.get("lines") || 120);
    if (!workspaceId || !surfaceId) {
      return json(res, 400, { error: "workspaceId and surfaceId are required" });
    }
    const result = await rpc("surface.read_text", {
      workspace_id: workspaceId,
      surface_id: surfaceId,
      lines,
    });
    return json(res, 200, result);
  }

  if (req.method === "POST" && pathname === "/api/send") {
    const body = await readBody(req);
    if (!body.workspaceId || !body.surfaceId || typeof body.text !== "string") {
      return json(res, 400, { error: "workspaceId, surfaceId, and text are required" });
    }
    await rpc("surface.focus", {
      workspace_id: body.workspaceId,
      surface_id: body.surfaceId,
    }).catch(() => {});
    await rpc("surface.send_text", {
      workspace_id: body.workspaceId,
      surface_id: body.surfaceId,
      text: body.text,
    });
    return json(res, 200, { ok: true });
  }

  if (req.method === "POST" && pathname === "/api/key") {
    const body = await readBody(req);
    if (!body.workspaceId || !body.surfaceId || typeof body.key !== "string") {
      return json(res, 400, { error: "workspaceId, surfaceId, and key are required" });
    }
    await rpc("surface.focus", {
      workspace_id: body.workspaceId,
      surface_id: body.surfaceId,
    }).catch(() => {});
    await rpc("surface.send_key", {
      workspace_id: body.workspaceId,
      surface_id: body.surfaceId,
      key: body.key,
    });
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { error: "not found" });
}

const page = String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>cmux remote desktop</title>
  <style>
    :root {
      --bg: #111421;
      --panel: #171c2d;
      --panel-2: #20263a;
      --panel-3: #252c43;
      --terminal: #090c14;
      --text: #eef3ff;
      --muted: #909bb5;
      --line: #333d5a;
      --accent: #a6cf6a;
      --accent-soft: #283b28;
      --warning: #d6a85d;
      --danger: #e06c75;
      --success: #86c971;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      height: 100vh;
      min-height: 100vh;
      overflow: hidden;
      background: radial-gradient(circle at 20% 0, #1c2338 0, var(--bg) 32%);
      color: var(--text);
      font: 14px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      letter-spacing: 0;
    }
    button, input, select, textarea {
      font: inherit;
    }
    .app {
      display: grid;
      grid-template-columns: clamp(190px, 23vw, 280px) minmax(0, 1fr) clamp(220px, 24vw, 300px);
      height: 100vh;
      min-height: 0;
      overflow: hidden;
    }
    .rail, .inbox-rail {
      background: var(--panel);
      min-width: 0;
      display: flex;
      flex-direction: column;
    }
    .rail {
      border-right: 1px solid var(--line);
    }
    .inbox-rail {
      border-left: 1px solid var(--line);
    }
    header, .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      min-height: 52px;
      padding: 9px 12px;
      border-bottom: 1px solid var(--line);
      background: #151a2b;
      flex: 0 0 auto;
    }
    h1, h2 {
      margin: 0;
      font-size: 12px;
      font-weight: 650;
      color: var(--text);
      text-transform: uppercase;
      letter-spacing: 0.08em;
    }
    .subhead {
      color: var(--muted);
      font: 11px/1.2 "SFMono-Regular", Menlo, Consolas, monospace;
      margin-top: 3px;
    }
    .status {
      font-size: 12px;
      color: var(--muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .list {
      overflow: auto;
      padding: 8px;
    }
    .workspace-card, .event-card {
      width: 100%;
      display: block;
      text-align: left;
      border: 1px solid var(--line);
      color: var(--text);
      background: #20263a;
      padding: 9px;
      margin: 0 0 7px;
      border-radius: 7px;
      cursor: pointer;
      min-height: 54px;
    }
    .workspace-card:hover, .event-card:hover {
      border-color: #566383;
    }
    .workspace-card.active {
      background: #252d43;
      border-color: var(--accent);
    }
    .row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .item-title, .event-title {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 550;
    }
    .item-meta, .event-meta {
      margin-top: 4px;
      color: var(--muted);
      font: 11px/1.35 "SFMono-Regular", Menlo, Consolas, monospace;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .badge, .state-dot {
      flex: 0 0 auto;
      border-radius: 999px;
    }
    .badge {
      border: 1px solid var(--line);
      color: var(--muted);
      background: #151a2b;
      padding: 2px 7px;
      font: 11px/1.2 "SFMono-Regular", Menlo, Consolas, monospace;
    }
    .state-dot {
      width: 8px;
      height: 8px;
      background: #5f6a7d;
    }
    .state-active { background: #729ed8; }
    .state-success { background: var(--success); }
    .state-waiting { background: var(--warning); }
    .state-danger { background: var(--danger); }
    .state-quiet { background: #5f6a7d; }
    main {
      min-width: 0;
      min-height: 0;
      display: grid;
      grid-template-rows: auto 42px minmax(0, 1fr) auto;
      background: var(--terminal);
    }
    .title-wrap {
      min-width: 0;
      flex: 1;
    }
    .title {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 15px;
      font-weight: 700;
    }
    .toolbar-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex: 0 0 auto;
    }
    .tabs {
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 7px;
      overflow-x: auto;
      overflow-y: hidden;
      padding: 7px 10px;
      border-bottom: 1px solid var(--line);
      background: #111725;
    }
    .surface-tab, .chip {
      flex: 0 0 auto;
      display: inline-flex;
      align-items: center;
      gap: 7px;
      border: 1px solid var(--line);
      background: var(--panel-2);
      color: var(--text);
      border-radius: 6px;
      min-height: 28px;
      padding: 5px 8px;
      cursor: pointer;
      font: 12px/1.2 "SFMono-Regular", Menlo, Consolas, monospace;
      white-space: nowrap;
    }
    .surface-tab.active, .chip:hover {
      border-color: var(--accent);
      color: #dcf4b0;
    }
    .icon-btn, .action {
      border: 1px solid var(--line);
      background: var(--panel-2);
      color: var(--text);
      border-radius: 6px;
      padding: 6px 9px;
      min-height: 32px;
      cursor: pointer;
    }
    .icon-btn:hover, .action:hover, .mode-btn.active {
      border-color: #53616b;
    }
    .action.primary {
      color: #15200f;
      background: var(--accent);
      border-color: var(--accent);
    }
    .action.warn {
      color: #ffe3e3;
      background: #4f2424;
      border-color: #7b3434;
    }
    .mode-btn.active {
      background: var(--accent-soft);
      color: #dcf4b0;
      border-color: var(--accent);
    }
    .content {
      min-height: 0;
      position: relative;
      background: var(--terminal);
    }
    .chat-view, #terminal {
      margin: 0;
      height: 100%;
      min-height: 0;
      overflow: auto;
      padding: 14px;
      overflow-anchor: none;
    }
    .chat-view {
      display: flex;
      flex-direction: column;
      gap: 0;
      padding: 18px 22px 24px;
      background: #11131b;
    }
    #terminal {
      color: #f5f7f8;
      background: var(--terminal);
      font: 13px/1.35 "SFMono-Regular", Menlo, Consolas, monospace;
      white-space: pre-wrap;
      word-break: break-word;
      letter-spacing: 0;
    }
    .hidden {
      display: none;
    }
    .message {
      width: 100%;
      max-width: 100%;
      border: 0;
      border-top: 1px solid #31384e;
      border-radius: 0;
      background: transparent;
      padding: 14px 4px 16px;
      color: #f2f5fb;
    }
    .message:first-child {
      border-top: 0;
    }
    .message.user {
      align-self: stretch;
      margin: 8px 0 14px;
      border: 1px solid #494d59;
      border-left: 3px solid var(--accent);
      border-radius: 4px;
      background: #353741;
      padding: 13px 14px;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04);
    }
    .message.agent {
      align-self: stretch;
      background: transparent;
    }
    .message.history {
      max-width: 100%;
      align-self: stretch;
      border: 1px dashed #353d57;
      border-radius: 4px;
      background: #0d111b;
      color: #cbd3e7;
      margin-bottom: 12px;
      max-height: 220px;
      overflow: auto;
    }
    .message-label {
      margin-bottom: 7px;
      color: var(--muted);
      font: 11px/1.2 "SFMono-Regular", Menlo, Consolas, monospace;
      text-transform: uppercase;
      letter-spacing: 0.08em;
    }
    .message.user .message-label {
      color: #d9f4a5;
    }
    .message.agent .message-label {
      color: #8eb6df;
    }
    .message.history .message-label {
      color: #848fa8;
    }
    .message-text {
      margin: 0;
      font: 13px/1.48 "SFMono-Regular", Menlo, Consolas, monospace;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .message.user .message-text {
      color: #ffffff;
      font-size: 14px;
    }
    .message.agent .message-text {
      color: #f0f3fb;
    }
    .chat-raw-fallback {
      flex: 0 0 auto;
      margin: 0;
      min-height: 100%;
      color: #f5f7f8;
      font: 13px/1.4 "SFMono-Regular", Menlo, Consolas, monospace;
      white-space: pre-wrap;
      word-break: break-word;
      letter-spacing: 0;
    }
    .composer {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto auto;
      align-items: stretch;
      gap: 8px;
      padding: 10px;
      border-top: 1px solid var(--line);
      background: #151a2b;
    }
    .chips {
      grid-column: 1 / -1;
      display: flex;
      flex-wrap: wrap;
      gap: 7px;
    }
    textarea {
      min-width: 0;
      width: 100%;
      min-height: 74px;
      max-height: 180px;
      resize: vertical;
      border: 1px solid var(--line);
      background: #0d111b;
      color: var(--text);
      border-radius: 6px;
      padding: 10px 11px;
      font: 14px/1.4 "SFMono-Regular", Menlo, Consolas, monospace;
    }
    .composer [data-key] {
      display: none;
    }
    .event-card {
      cursor: pointer;
    }
    .event-card.danger { border-color: #7b3434; }
    .event-card.needs-input { border-color: #775d30; }
    .event-card.success { border-color: #436c43; }
    .empty {
      color: var(--muted);
      padding: 10px;
      font-size: 12px;
    }
    .error {
      color: #ffb2b2;
    }
    @media (max-width: 980px) {
      .app {
        grid-template-columns: 1fr;
        grid-template-rows: 150px minmax(0, 1fr) 150px;
      }
      .rail, .inbox-rail {
        border-left: 0;
        border-right: 0;
        border-bottom: 1px solid var(--line);
      }
      .composer {
        grid-template-columns: minmax(0, 1fr) auto auto;
      }
      textarea {
        grid-column: 1 / -1;
      }
    }
  </style>
</head>
<body>
  <div class="app">
    <aside class="rail">
      <header>
        <div>
          <h1>Workspaces</h1>
          <div class="subhead">cmux relay</div>
        </div>
        <button id="refreshWorkspaces" class="icon-btn" title="Refresh">Refresh</button>
      </header>
      <div id="workspaces" class="list"></div>
    </aside>
    <main>
      <div class="topbar">
        <div class="title-wrap">
          <div id="selectedTitle" class="title">cmux remote desktop</div>
          <div id="status" class="status">connecting</div>
        </div>
        <div class="toolbar-actions">
          <button id="modeChat" class="icon-btn mode-btn active" title="Chat view">Chat</button>
          <button id="modeRaw" class="icon-btn mode-btn" title="Raw terminal view">Raw</button>
          <button id="pause" class="icon-btn" title="Pause refresh">Pause</button>
        </div>
      </div>
      <div id="surfaces" class="tabs"></div>
      <div class="content">
        <div id="chatView" class="chat-view"></div>
        <pre id="terminal" class="hidden"></pre>
      </div>
      <div class="composer">
        <div class="chips">
          <button class="chip" data-chip="status?">status?</button>
          <button class="chip" data-chip="continue">continue</button>
          <button class="chip" data-chip="summarize blockers">summarize blockers</button>
          <button class="chip" data-chip="what needs my input?">what needs my input?</button>
          <button class="chip" data-chip="handoff summary">handoff summary</button>
        </div>
        <textarea id="input" spellcheck="false" placeholder="Text to send"></textarea>
        <button id="run" class="action primary" title="Send text then Enter">Run</button>
        <button id="send" class="action" title="Send text without Enter">Send</button>
        <button data-key="enter" class="action" title="Enter">Enter</button>
        <button data-key="esc" class="action" title="Escape">Esc</button>
        <button data-key="tab" class="action" title="Tab">Tab</button>
        <button data-key="up" class="action" title="Up">↑</button>
        <button data-key="down" class="action" title="Down">↓</button>
        <button data-key="left" class="action" title="Left">←</button>
        <button data-key="right" class="action" title="Right">→</button>
        <button data-key="ctrl+c" class="action warn" title="Ctrl-C">Ctrl-C</button>
      </div>
    </main>
    <aside class="inbox-rail">
      <header>
        <div>
          <h2>Inbox</h2>
          <div class="subhead">signals from recent output</div>
        </div>
        <span id="inboxCount" class="badge">0</span>
      </header>
      <div id="inbox" class="list"></div>
    </aside>
  </div>
  <script src="/client-core.js"></script>
  <script>
    const core = window.CmuxViewerCore;
    const STORAGE_KEY = "cmux-remote-desktop:v1";
    const state = {
      workspaces: [],
      surfaces: [],
      workspaceId: null,
      surfaceId: null,
      mode: "chat",
      paused: false,
      forceFollow: true,
      followChat: true,
      followRaw: true,
      timer: null,
      rawBySurface: {},
      sentBySurface: {},
      surfaceMeta: {},
    };

    const el = {
      workspaces: document.getElementById("workspaces"),
      surfaces: document.getElementById("surfaces"),
      terminal: document.getElementById("terminal"),
      chatView: document.getElementById("chatView"),
      inbox: document.getElementById("inbox"),
      inboxCount: document.getElementById("inboxCount"),
      status: document.getElementById("status"),
      selectedTitle: document.getElementById("selectedTitle"),
      input: document.getElementById("input"),
      pause: document.getElementById("pause"),
      modeChat: document.getElementById("modeChat"),
      modeRaw: document.getElementById("modeRaw"),
    };

    function loadLocalState() {
      try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
        state.workspaceId = saved.workspaceId || null;
        state.surfaceId = saved.surfaceId || null;
        state.mode = saved.mode === "raw" ? "raw" : "chat";
        state.sentBySurface = saved.sentBySurface || {};
      } catch {
        state.mode = "chat";
      }
    }

    function saveLocalState() {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        workspaceId: state.workspaceId,
        surfaceId: state.surfaceId,
        mode: state.mode,
        sentBySurface: state.sentBySurface,
      }));
    }

    function setStatus(text, error = false) {
      el.status.textContent = text;
      el.status.classList.toggle("error", error);
    }

    async function api(path, options) {
      const response = await fetch(path, options);
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || response.statusText);
      return body;
    }

    function currentSurfaceKey() {
      return core.makeSurfaceKey(state.workspaceId, state.surfaceId);
    }

    function surfaceKey(surface) {
      return core.makeSurfaceKey(state.workspaceId, surface && surface.id);
    }

    function stateDotClass(surfaceState) {
      return "state-dot state-" + (surfaceState || "quiet");
    }

    function workspaceState(workspace) {
      if (!workspace || workspace.id !== state.workspaceId) return "quiet";
      let current = "quiet";
      for (const surface of state.surfaces) {
        const status = core.classifySurface(state.rawBySurface[surfaceKey(surface)] || "").state;
        if (status === "danger") return "danger";
        if (status === "waiting") current = "waiting";
        else if (status === "success" && current === "quiet") current = "success";
        else if (status === "active" && current === "quiet") current = "active";
      }
      return current;
    }

    function renderWorkspaces() {
      if (!state.workspaces.length) {
        el.workspaces.innerHTML = '<div class="empty">No workspaces found.</div>';
        return;
      }
      el.workspaces.replaceChildren(...state.workspaces.map((item, index) => {
        const surfaceCount = item.id === state.workspaceId ? state.surfaces.length : (item.surface_count || item.surfaces_count || "");
        const status = workspaceState(item);
        const button = document.createElement("button");
        button.className = "workspace-card" + (item.id === state.workspaceId ? " active" : "");
        button.type = "button";
        button.innerHTML = '<div class="row"><span class="item-title"></span><span class="' + stateDotClass(status) + '"></span></div><div class="item-meta"></div>';
        button.querySelector(".item-title").textContent = core.shortTitle(item);
        button.querySelector(".item-meta").textContent = surfaceCount ? surfaceCount + " surfaces" : "workspace " + String(index + 1).padStart(2, "0");
        button.addEventListener("click", async () => {
          state.workspaceId = item.id;
          state.surfaceId = null;
          state.forceFollow = true;
          saveLocalState();
          await loadSurfaces();
        });
        return button;
      }));
    }

    function renderSurfaces() {
      if (!state.surfaces.length) {
        el.surfaces.innerHTML = '<div class="empty">No surfaces in this workspace.</div>';
        return;
      }
      el.surfaces.replaceChildren(...state.surfaces.map((surface) => {
        const key = surfaceKey(surface);
        const status = core.classifySurface(state.rawBySurface[key] || "").state;
        const button = document.createElement("button");
        button.className = "surface-tab" + (surface.id === state.surfaceId ? " active" : "");
        button.type = "button";
        button.innerHTML = '<span class="' + stateDotClass(status) + '"></span><span></span>';
        button.querySelector("span:last-child").textContent = core.shortTitle(surface);
        button.addEventListener("click", async () => {
          state.surfaceId = surface.id;
          state.forceFollow = true;
          saveLocalState();
          await readTerminal();
        });
        return button;
      }));
    }

    function renderModes() {
      el.modeChat.classList.toggle("active", state.mode === "chat");
      el.modeRaw.classList.toggle("active", state.mode === "raw");
      el.chatView.classList.toggle("hidden", state.mode !== "chat");
      el.terminal.classList.toggle("hidden", state.mode !== "raw");
    }

    function renderChat(raw) {
      const key = currentSurfaceKey();
      const blocks = core.buildChatBlocks(raw, state.sentBySurface[key] || []);
      if (!blocks.length) {
        el.chatView.innerHTML = '<div class="empty">No terminal output yet.</div>';
        return;
      }
      const hasConversation = blocks.some((block) => block.type === "user" || block.type === "agent");
      if (!hasConversation) {
        const fallback = document.createElement("pre");
        fallback.className = "chat-raw-fallback";
        fallback.textContent = raw || "";
        el.chatView.replaceChildren(fallback);
        return;
      }
      el.chatView.replaceChildren(...blocks.map((block) => {
        const article = document.createElement("article");
        article.className = "message " + block.type;
        const label = document.createElement("div");
        label.className = "message-label";
        label.textContent = block.label;
        const text = document.createElement("pre");
        text.className = "message-text";
        text.textContent = block.text;
        article.append(label, text);
        return article;
      }));
    }

    function activeScroller() {
      return state.mode === "raw" ? el.terminal : el.chatView;
    }

    function isNearBottom(scroller) {
      return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48;
    }

    function currentFollowState(scroller) {
      return state.mode === "raw" ? state.followRaw || isNearBottom(scroller) : state.followChat || isNearBottom(scroller);
    }

    function setCurrentFollowState(value) {
      if (state.mode === "raw") state.followRaw = value;
      else state.followChat = value;
    }

    function restoreScroll(scroller, shouldFollow, previousScrollTop) {
      const target = shouldFollow ? scroller.scrollHeight : previousScrollTop;
      scroller.scrollTop = target;
      requestAnimationFrame(() => {
        scroller.scrollTop = shouldFollow ? scroller.scrollHeight : target;
      });
    }

    function renderInbox() {
      const events = [];
      for (const surface of state.surfaces) {
        const key = surfaceKey(surface);
        const raw = state.rawBySurface[key] || "";
        const signals = core.detectSignals(raw);
        for (const signal of signals) {
          events.push({ surface, signal });
        }
      }
      el.inboxCount.textContent = String(events.length);
      if (!events.length) {
        el.inbox.innerHTML = '<div class="empty">No current signals.</div>';
        return;
      }
      el.inbox.replaceChildren(...events.slice(0, 12).map((event) => {
        const button = document.createElement("button");
        button.className = "event-card " + event.signal.kind;
        button.type = "button";
        button.innerHTML = '<div class="event-title"></div><div class="event-meta"></div>';
        button.querySelector(".event-title").textContent = event.signal.label + " · " + core.shortTitle(event.surface);
        button.querySelector(".event-meta").textContent = event.signal.snippet || event.surface.id;
        button.addEventListener("click", async () => {
          state.surfaceId = event.surface.id;
          state.forceFollow = true;
          saveLocalState();
          renderSurfaces();
          await readTerminal();
        });
        return button;
      }));
    }

    function renderFocus(raw) {
      const text = raw || "";
      renderModes();
      const scroller = activeScroller();
      const shouldFollow = state.forceFollow || currentFollowState(scroller);
      const previousScrollTop = scroller.scrollTop;
      el.terminal.textContent = text;
      renderChat(text);
      restoreScroll(scroller, shouldFollow, previousScrollTop);
      setCurrentFollowState(shouldFollow);
      state.forceFollow = false;
      renderSurfaces();
      renderInbox();
      renderWorkspaces();
    }

    async function loadWorkspaces() {
      setStatus("loading workspaces");
      const data = await api("/api/workspaces");
      state.workspaces = data.workspaces || [];
      if (!state.workspaces.some((workspace) => workspace.id === state.workspaceId)) {
        state.workspaceId = state.workspaces[0]?.id || null;
        state.surfaceId = null;
      }
      renderWorkspaces();
      saveLocalState();
      await loadSurfaces();
    }

    async function loadSurfaces() {
      if (!state.workspaceId) return;
      const workspace = state.workspaces.find((item) => item.id === state.workspaceId);
        el.selectedTitle.textContent = workspace ? core.shortTitle(workspace) : "cmux remote desktop";
      const data = await api("/api/surfaces?workspaceId=" + encodeURIComponent(state.workspaceId));
      state.surfaces = data.surfaces || [];
      if (!state.surfaceId && state.surfaces[0]) {
        state.surfaceId = state.surfaces[0].id;
        state.forceFollow = true;
      }
      if (!state.surfaces.some((surface) => surface.id === state.surfaceId)) {
        state.surfaceId = state.surfaces[0]?.id || null;
        state.forceFollow = true;
      }
      renderSurfaces();
      saveLocalState();
      await readWorkspaceSurfaces();
      await readTerminal();
    }

    async function readSurface(surface) {
      if (!state.workspaceId || !surface) return "";
      if (!core.isTerminalSurface(surface)) {
        const raw = "Browser surface: " + core.shortTitle(surface) + "\\n\\nOpen this surface in cmux or Screen Sharing for rendered browser content. Terminal read/send controls are available for terminal surfaces only.";
        state.rawBySurface[surfaceKey(surface)] = raw;
        state.surfaceMeta[surface.id] = { browserSurface: true, lastReadAt: Date.now() };
        return raw;
      }
      const params = new URLSearchParams({
        workspaceId: state.workspaceId,
        surfaceId: surface.id,
        lines: "180",
      });
      const data = await api("/api/read?" + params.toString());
      const raw = data.text || (data.rows || []).join("\\n") || "";
      state.rawBySurface[surfaceKey(surface)] = raw;
      state.surfaceMeta[surface.id] = { lastReadAt: Date.now() };
      return raw;
    }

    async function readWorkspaceSurfaces() {
      for (const surface of state.surfaces) {
        try {
          await readSurface(surface);
        } catch {
          state.surfaceMeta[surface.id] = { stale: true, lastReadAt: Date.now() };
        }
      }
      renderSurfaces();
      renderInbox();
      renderWorkspaces();
    }

    async function readTerminal() {
      if (!state.workspaceId || !state.surfaceId || state.paused) return;
      const surface = state.surfaces.find((item) => item.id === state.surfaceId);
      if (!surface) return;
      const key = currentSurfaceKey();
      try {
        const raw = await readSurface(surface);
        renderFocus(raw);
        setStatus(surface ? core.shortTitle(surface) : "ready");
      } catch (error) {
        renderFocus(state.rawBySurface[key] || "");
        setStatus(error.message || "read failed", true);
      }
    }

    async function sendText(text) {
      if (!state.workspaceId || !state.surfaceId || !text) return;
      const surface = state.surfaces.find((item) => item.id === state.surfaceId);
      if (!core.isTerminalSurface(surface)) {
        setStatus("selected surface is not a terminal", true);
        return;
      }
      const key = currentSurfaceKey();
      const rawBefore = state.rawBySurface[key] || "";
      await api("/api/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId: state.workspaceId, surfaceId: state.surfaceId, text }),
      });
      if (!state.sentBySurface[key]) state.sentBySurface[key] = [];
      state.sentBySurface[key].push({ text, rawBefore, createdAt: Date.now() });
      state.sentBySurface[key] = state.sentBySurface[key].slice(-24);
      saveLocalState();
      await readTerminal();
    }

    async function sendKey(key) {
      if (!state.workspaceId || !state.surfaceId) return;
      const surface = state.surfaces.find((item) => item.id === state.surfaceId);
      if (!core.isTerminalSurface(surface)) {
        setStatus("selected surface is not a terminal", true);
        return;
      }
      await api("/api/key", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId: state.workspaceId, surfaceId: state.surfaceId, key }),
      });
      await readTerminal();
    }

    document.getElementById("refreshWorkspaces").addEventListener("click", () => {
      loadWorkspaces().catch((error) => setStatus(error.message, true));
    });
    document.getElementById("send").addEventListener("click", () => {
      sendText(el.input.value).catch((error) => setStatus(error.message, true));
    });
    document.getElementById("run").addEventListener("click", async () => {
      try {
        await sendText(el.input.value);
        await sendKey("enter");
        el.input.value = "";
      } catch (error) {
        setStatus(error.message, true);
      }
    });
    document.querySelectorAll("[data-chip]").forEach((button) => {
      button.addEventListener("click", () => {
        el.input.value = button.dataset.chip;
        el.input.focus();
      });
    });
    document.querySelectorAll("[data-key]").forEach((button) => {
      button.addEventListener("click", () => {
        sendKey(button.dataset.key).catch((error) => setStatus(error.message, true));
      });
    });
    el.pause.addEventListener("click", () => {
      state.paused = !state.paused;
      el.pause.textContent = state.paused ? "Resume" : "Pause";
      if (!state.paused) readTerminal().catch((error) => setStatus(error.message, true));
    });
    el.modeChat.addEventListener("click", () => {
      state.mode = "chat";
      saveLocalState();
      renderFocus(state.rawBySurface[currentSurfaceKey()] || "");
    });
    el.modeRaw.addEventListener("click", () => {
      state.mode = "raw";
      saveLocalState();
      renderFocus(state.rawBySurface[currentSurfaceKey()] || "");
    });
    el.chatView.addEventListener("scroll", () => {
      state.followChat = isNearBottom(el.chatView);
    });
    el.terminal.addEventListener("scroll", () => {
      state.followRaw = isNearBottom(el.terminal);
    });
    el.input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && event.metaKey) {
        event.preventDefault();
        document.getElementById("run").click();
      }
    });

    loadLocalState();
    renderModes();
    loadWorkspaces().catch((error) => setStatus(error.message, true));
    state.timer = setInterval(() => {
      readTerminal().catch((error) => setStatus(error.message, true));
    }, 1500);
  </script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${LOCAL_HOST}:${LOCAL_PORT}`);
    if (url.pathname === "/") return html(res, page);
    if (url.pathname === "/client-core.js") {
      const filePath = path.join(__dirname, "client-core.js");
      const body = fs.readFileSync(filePath);
      res.writeHead(200, {
        "content-type": "application/javascript; charset=utf-8",
        "content-length": body.length,
        "cache-control": "no-store",
      });
      return res.end(body);
    }
    if (url.pathname.startsWith("/api/")) {
      return await routeApi(req, res, url.pathname, url.searchParams);
    }
    return json(res, 404, { error: "not found" });
  } catch (error) {
    console.error(new Date().toISOString(), error && (error.stack || error.message) || String(error));
    return json(res, 500, { error: error.message || String(error) });
  }
});

server.listen(LOCAL_PORT, LOCAL_HOST, () => {
  console.log(`cmux remote desktop: http://${LOCAL_HOST}:${LOCAL_PORT}`);
  console.log(`relay: ${RELAY_HOST}:${RELAY_PORT}`);
});
