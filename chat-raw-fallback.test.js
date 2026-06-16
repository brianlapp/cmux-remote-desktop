const { chromium } = require("playwright");

const VIEWER_URL = process.env.CMUX_VIEWER_URL || "http://127.0.0.1:43991";

function plainTerminalText() {
  return Array.from({ length: 180 }, (_, index) => {
    return `${String(index + 1).padStart(3, " ")}  ${"plain terminal output ".repeat(5)}`;
  }).join("\n");
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1000, height: 650 } });

  await page.route("**/api/workspaces", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        workspaces: [{ id: "workspace-1", title: "Agent", index: 0 }],
      }),
    });
  });

  await page.route(/\/api\/surfaces\?/, async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        surfaces: [{ id: "surface-1", title: "Reply", type: "terminal", index: 0 }],
      }),
    });
  });

  await page.route(/\/api\/read\?/, async (route) => {
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ text: plainTerminalText() }),
    });
  });

  await page.goto(VIEWER_URL);
  await page.waitForSelector("#chatView", { state: "visible" });
  await page.waitForFunction(() => document.querySelector("#chatView").textContent.length > 1000);

  const layout = await page.evaluate(() => {
    const fallback = document.querySelector(".chat-raw-fallback");
    const chat = document.querySelector("#chatView");
    return {
      hasFallback: Boolean(fallback),
      historyCount: document.querySelectorAll(".message.history").length,
      userCount: document.querySelectorAll(".message.user").length,
      fallbackHeight: fallback ? fallback.getBoundingClientRect().height : 0,
      chatClientHeight: chat.clientHeight,
      chatScrollHeight: chat.scrollHeight,
    };
  });

  await browser.close();

  if (!layout.hasFallback) {
    throw new Error("Expected unparsed chat mode to render full raw fallback");
  }
  if (layout.historyCount !== 0 || layout.userCount !== 0) {
    throw new Error(`Expected no chat blocks for unparsed output, got history=${layout.historyCount} user=${layout.userCount}`);
  }
  if (layout.fallbackHeight <= 500) {
    throw new Error(`Expected fallback to exceed old capped history height, got fallback=${layout.fallbackHeight}`);
  }
  if (layout.chatScrollHeight <= layout.chatClientHeight) {
    throw new Error(`Expected chat view to scroll full raw fallback, got scrollHeight=${layout.chatScrollHeight}`);
  }
})().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
