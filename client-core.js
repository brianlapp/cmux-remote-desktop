(function init(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.CmuxViewerCore = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : undefined, function createCore() {
  const SIGNAL_PATTERNS = [
    { kind: "danger", label: "permission denied", pattern: /permission denied/i },
    { kind: "danger", label: "error", pattern: /\berror[:\s]/i },
    { kind: "danger", label: "timeout", pattern: /\btimeout|timed out\b/i },
    { kind: "danger", label: "conflict", pattern: /\bconflict(?:ed|s)?\b/i },
    { kind: "danger", label: "failed", pattern: /\bfailed\b/i },
    { kind: "needs-input", label: "needs decision", pattern: /needs your decision/i },
    { kind: "needs-input", label: "approval", pattern: /\bapproval\b/i },
    { kind: "needs-input", label: "confirm", pattern: /\bconfirm\b/i },
    { kind: "needs-input", label: "choose", pattern: /\bchoose\b/i },
    { kind: "needs-input", label: "blocked", pattern: /\bblocked\b/i },
    { kind: "needs-input", label: "prompt", pattern: /\[(?:y\/n|Y\/n|y\/N)\]|\((?:y\/n|Y\/n|y\/N)\)|\?\s*$/m },
    { kind: "success", label: "tests passed", pattern: /tests? passed/i },
    { kind: "success", label: "0 failures", pattern: /\b0 failures\b/i },
    { kind: "success", label: "PR ready", pattern: /\bPR ready\b/i },
    { kind: "success", label: "deployed", pattern: /\bdeployed\b/i },
    { kind: "success", label: "merged", pattern: /\bmerged\b/i },
    { kind: "success", label: "done", pattern: /\bdone\b/i },
  ];

  const KIND_ORDER = { danger: 0, "needs-input": 1, success: 2 };

  function makeSurfaceKey(workspaceId, surfaceId) {
    return `${workspaceId || ""}::${surfaceId || ""}`;
  }

  function shortTitle(item) {
    if (!item) return "(untitled)";
    const value = item.title || item.name;
    if (value) return String(value).trim().slice(0, 48);
    if (item.id) return String(item.id).trim().slice(0, 8);
    return "(untitled)";
  }

  function isTerminalSurface(surface) {
    return Boolean(surface && surface.type === "terminal");
  }

  function snippetFor(text, pattern) {
    const lines = String(text || "").split(/\r?\n/);
    return lines.find((line) => pattern.test(line)) || lines.find(Boolean) || "";
  }

  function detectSignals(text) {
    const source = String(text || "");
    const signals = [];
    const seenKinds = new Set();
    for (const entry of SIGNAL_PATTERNS) {
      entry.pattern.lastIndex = 0;
      if (!seenKinds.has(entry.kind) && entry.pattern.test(source)) {
        seenKinds.add(entry.kind);
        signals.push({
          kind: entry.kind,
          label: entry.label,
          snippet: snippetFor(source, entry.pattern).trim().slice(0, 160),
        });
      }
    }
    return signals.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  }

  function classifySurface(text) {
    const source = String(text || "");
    if (!source.trim()) return { state: "quiet", signals: [] };
    const signals = detectSignals(source);
    if (signals.some((signal) => signal.kind === "danger")) return { state: "danger", signals };
    if (signals.some((signal) => signal.kind === "needs-input")) return { state: "waiting", signals };
    if (signals.some((signal) => signal.kind === "success")) return { state: "success", signals };
    return { state: "active", signals };
  }

  function trimBlockText(text) {
    return String(text || "").replace(/^\n+|\s+$/g, "");
  }

  function stripCommandEcho(text, sentText) {
    const lines = String(text || "").split(/\r?\n/);
    const sent = String(sentText || "").trim();
    while (lines.length && !lines[0].trim()) lines.shift();
    if (sent && lines.length) {
      const first = lines[0].trim();
      if (first === sent || first.endsWith(`$ ${sent}`) || first.endsWith(`> ${sent}`)) {
        lines.shift();
      }
    }
    return trimBlockText(lines.join("\n"));
  }

  function isCmuxPromptLine(line) {
    return /^\s*(?:>|\u203a)\s+/.test(String(line || ""));
  }

  function stripCmuxPrompt(line) {
    return String(line || "").replace(/^\s*(?:>|\u203a)\s*/, "");
  }

  function pushBlock(blocks, type, label, lines) {
    const text = trimBlockText((lines || []).join("\n"));
    if (text) blocks.push({ type, label, text });
  }

  function buildPromptTranscript(rawText) {
    const raw = String(rawText || "");
    const lines = raw.split(/\r?\n/);
    if (!lines.some(isCmuxPromptLine)) return [];

    const blocks = [];
    const history = [];
    let current = null;

    function flushCurrent() {
      if (!current) return;
      pushBlock(blocks, current.type, current.label, current.lines);
      current = null;
    }

    for (const line of lines) {
      if (isCmuxPromptLine(line)) {
        flushCurrent();
        current = { type: "user", label: "You", lines: [stripCmuxPrompt(line)] };
        continue;
      }

      if (!current) {
        history.push(line);
        continue;
      }

      if (current.type === "user" && !line.trim()) {
        flushCurrent();
        current = { type: "agent", label: "Agent", lines: [] };
        continue;
      }

      current.lines.push(line);
    }

    const historyText = trimBlockText(history.join("\n"));
    if (historyText) {
      blocks.unshift({ type: "history", label: "Terminal history", text: historyText });
    }
    flushCurrent();
    return blocks;
  }

  function buildChatBlocks(rawText, sentMessages) {
    const raw = String(rawText || "");
    const messages = (sentMessages || [])
      .filter((message) => message && typeof message.rawBefore === "string" && raw.startsWith(message.rawBefore))
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

    if (!messages.length) {
      const transcript = buildPromptTranscript(raw);
      if (transcript.length) return transcript;
      return raw ? [{ type: "history", label: "Terminal history", text: raw }] : [];
    }

    const blocks = [];
    const firstHistory = messages[0].rawBefore;
    if (firstHistory) {
      blocks.push({ type: "history", label: "Terminal history", text: firstHistory });
    }

    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index];
      blocks.push({ type: "user", label: "You", text: String(message.text || "") });

      const next = messages[index + 1];
      const output = next
        ? next.rawBefore.slice(message.rawBefore.length)
        : raw.slice(message.rawBefore.length);
      const cleaned = stripCommandEcho(output, message.text);
      if (cleaned) {
        blocks.push({ type: "agent", label: "Agent", text: cleaned });
      }
    }

    return blocks;
  }

  return {
    buildChatBlocks,
    classifySurface,
    detectSignals,
    isTerminalSurface,
    makeSurfaceKey,
    shortTitle,
  };
});
