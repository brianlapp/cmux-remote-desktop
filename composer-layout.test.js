const { chromium } = require("playwright");

const VIEWER_URL = process.env.CMUX_VIEWER_URL || "http://127.0.0.1:43991";

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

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
      body: JSON.stringify({ text: "ready\n" }),
    });
  });

  async function assertLayout(viewport, minTextareaWidth) {
    await page.setViewportSize(viewport);
    await page.goto(VIEWER_URL);
    await page.waitForSelector("#input");

    const layout = await page.evaluate(() => {
      const textarea = document.querySelector("#input").getBoundingClientRect();
      const send = document.querySelector("#send").getBoundingClientRect();
      const app = document.querySelector(".app").getBoundingClientRect();
      const main = document.querySelector("main").getBoundingClientRect();
      const composer = document.querySelector(".composer").getBoundingClientRect();
      const pause = document.querySelector("#pause").getBoundingClientRect();
      const keyButtons = Array.from(document.querySelectorAll("[data-key]"));
      return {
        appRight: app.right,
        mainRight: main.right,
        composerRight: composer.right,
        pauseRight: pause.right,
        viewportWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        textareaWidth: textarea.width,
        textareaHeight: textarea.height,
        sendRight: send.right,
        visibleKeyButtons: keyButtons.filter((button) => getComputedStyle(button).display !== "none").length,
      };
    });

    if (layout.scrollWidth > layout.viewportWidth + 1) {
      throw new Error(`Expected no horizontal overflow at ${viewport.width}px, got scrollWidth=${layout.scrollWidth}`);
    }
    if (layout.appRight > layout.viewportWidth + 1) {
      throw new Error(`Expected app to fit viewport at ${viewport.width}px, got appRight=${layout.appRight}`);
    }
    if (layout.composerRight > layout.mainRight + 1) {
      throw new Error(`Expected composer to stay inside main at ${viewport.width}px, got composerRight=${layout.composerRight} mainRight=${layout.mainRight}`);
    }
    if (layout.pauseRight > layout.mainRight + 1) {
      throw new Error(`Expected topbar controls to stay inside main at ${viewport.width}px, got pauseRight=${layout.pauseRight} mainRight=${layout.mainRight}`);
    }
    if (layout.sendRight > layout.viewportWidth + 1) {
      throw new Error(`Expected Send button inside viewport at ${viewport.width}px, got sendRight=${layout.sendRight}`);
    }
    if (layout.textareaWidth < minTextareaWidth) {
      throw new Error(`Expected textarea width >= ${minTextareaWidth} at ${viewport.width}px, got ${layout.textareaWidth}`);
    }
    if (layout.textareaHeight < 68) {
      throw new Error(`Expected desktop textarea height >= 68, got ${layout.textareaHeight}`);
    }
    if (layout.visibleKeyButtons !== 0) {
      throw new Error(`Expected desktop shortcut key buttons to be hidden, got ${layout.visibleKeyButtons}`);
    }
  }

  await assertLayout({ width: 1440, height: 900 }, 520);
  await assertLayout({ width: 1000, height: 650 }, 240);
  await browser.close();
})().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
