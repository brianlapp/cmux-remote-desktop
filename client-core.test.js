const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildChatBlocks,
  classifySurface,
  detectSignals,
  isTerminalSurface,
  makeSurfaceKey,
  shortTitle,
} = require("./client-core");

test("makeSurfaceKey joins workspace and surface ids", () => {
  assert.equal(makeSurfaceKey("workspace-1", "surface-2"), "workspace-1::surface-2");
});

test("shortTitle prefers title then name then fallback", () => {
  assert.equal(shortTitle({ title: "Claude Code Agent" }), "Claude Code Agent");
  assert.equal(shortTitle({ name: "worker-a" }), "worker-a");
  assert.equal(shortTitle({ id: "1234567890abcdef" }), "12345678");
});

test("isTerminalSurface treats non-terminal surfaces as unreadable terminal text", () => {
  assert.equal(isTerminalSurface({ type: "terminal" }), true);
  assert.equal(isTerminalSurface({ type: "browser" }), false);
  assert.equal(isTerminalSurface({}), false);
});

test("detectSignals finds needs-input, success, and danger events", () => {
  const signals = detectSignals("Apply migration? [Y/n]\n142 tests passed\nerror: timeout");
  assert.deepEqual(signals.map((signal) => signal.kind), ["danger", "needs-input", "success"]);
  assert.equal(signals[0].label, "error");
});

test("classifySurface prioritizes danger over waiting and success", () => {
  assert.equal(classifySurface("tests passed\npermission denied").state, "danger");
  assert.equal(classifySurface("Continue? [Y/n]").state, "waiting");
  assert.equal(classifySurface("0 failures, done").state, "success");
  assert.equal(classifySurface("").state, "quiet");
});

test("buildChatBlocks returns terminal history when no viewer messages exist", () => {
  assert.deepEqual(buildChatBlocks("hello\nworld", []), [
    { type: "history", label: "Terminal history", text: "hello\nworld" },
  ]);
});

test("buildChatBlocks separates cmux prompt transcript without viewer messages", () => {
  const rawText = [
    "Previous answer",
    "",
    "\u203a review the diff",
    "  and tell me what changed",
    "",
    "I will inspect the files first.",
    "",
    "\u203a ship it",
    "",
    "Done.",
    "",
  ].join("\n");

  const blocks = buildChatBlocks(rawText, []);

  assert.deepEqual(blocks, [
    { type: "history", label: "Terminal history", text: "Previous answer" },
    { type: "user", label: "You", text: "review the diff\n  and tell me what changed" },
    { type: "agent", label: "Agent", text: "I will inspect the files first." },
    { type: "user", label: "You", text: "ship it" },
    { type: "agent", label: "Agent", text: "Done." },
  ]);
});

test("buildChatBlocks separates viewer prompt from subsequent agent output", () => {
  const rawBefore = "ready\n$ ";
  const rawText = `${rawBefore}status?\nAll clear\n`;
  const blocks = buildChatBlocks(rawText, [
    { text: "status?", rawBefore, createdAt: 1 },
  ]);

  assert.deepEqual(blocks, [
    { type: "history", label: "Terminal history", text: rawBefore },
    { type: "user", label: "You", text: "status?" },
    { type: "agent", label: "Agent", text: "All clear" },
  ]);
});
