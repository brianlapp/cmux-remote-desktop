const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

test("launcher prefers BrowserOS before other Chromium browsers", () => {
  const launchScript = fs.readFileSync("launch.sh", "utf8");
  const browserOsIndex = launchScript.indexOf('"/Applications/BrowserOS.app"');
  const chromeIndex = launchScript.indexOf('"/Applications/Google Chrome.app"');
  const chromiumIndex = launchScript.indexOf('"/Applications/Chromium.app"');
  const braveIndex = launchScript.indexOf('"/Applications/Brave Browser.app"');
  const edgeIndex = launchScript.indexOf('"/Applications/Microsoft Edge.app"');

  assert.notEqual(browserOsIndex, -1, "BrowserOS must be listed as a launcher target");
  assert.ok(browserOsIndex < chromeIndex, "BrowserOS should be preferred before Chrome");
  assert.ok(browserOsIndex < chromiumIndex, "BrowserOS should be preferred before Chromium");
  assert.ok(browserOsIndex < braveIndex, "BrowserOS should be preferred before Brave");
  assert.ok(browserOsIndex < edgeIndex, "BrowserOS should be preferred before Edge");
});

