const { chromium } = require("playwright");

const VIEWER_URL = process.env.CMUX_VIEWER_URL || "http://127.0.0.1:43991";

function terminalText() {
  return Array.from({ length: 80 }, (_, index) => {
    const prompt = index % 8 === 0
      ? `\n\u203a check agent ${String(index + 1).padStart(2, "0")}\n`
      : "";
    return `${prompt}line ${String(index + 1).padStart(3, "0")} ${"terminal output ".repeat(8)}`;
  }).join("\n");
}

async function assertScrollable(page, selector) {
  const dimensions = await page.locator(selector).evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));

  if (dimensions.scrollHeight <= dimensions.clientHeight + 200) {
    throw new Error(
      `Expected ${selector} to be scrollable, got scrollHeight=${dimensions.scrollHeight} clientHeight=${dimensions.clientHeight}`,
    );
  }
}

async function assertScrollRetention(page, selector) {
  await page.waitForTimeout(350);
  await page.locator(selector).evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll", { bubbles: true }));
  });

  await page.waitForTimeout(1800);

  const scrollTop = await page.locator(selector).evaluate((element) => element.scrollTop);
  if (scrollTop !== 0) {
    throw new Error(`Expected ${selector} manual scroll position to remain at top, got scrollTop=${scrollTop}`);
  }
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });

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
      body: JSON.stringify({ text: terminalText() }),
    });
  });

  await page.goto(VIEWER_URL);
  await page.waitForSelector("#chatView", { state: "visible" });
  await page.waitForFunction(() => document.querySelectorAll(".message.user").length > 0);
  await assertScrollable(page, "#chatView");
  await assertScrollRetention(page, "#chatView");

  await page.waitForSelector("#modeRaw");
  await page.click("#modeRaw");
  await page.waitForSelector("#terminal", { state: "visible" });
  await page.waitForFunction(() => {
    const terminal = document.querySelector("#terminal");
    return terminal && terminal.textContent.length > 1000;
  });

  await assertScrollable(page, "#terminal");
  await assertScrollRetention(page, "#terminal");
  await browser.close();
})().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
