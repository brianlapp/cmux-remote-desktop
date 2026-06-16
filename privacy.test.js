const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

const EXCLUDED_FILES = new Set([
  "package-lock.json",
  "privacy.test.js",
]);

const DISALLOWED_PATTERNS = [
  { label: "personal name", pattern: /brian/i },
  { label: "old mini host", pattern: /mac-mini|mini2/i },
  { label: "old tailnet suffix", pattern: /tailcfe2d4/i },
  { label: "absolute user path", pattern: /\/Users\// },
];

test("tracked files do not contain personal environment identifiers", () => {
  const trackedFiles = execFileSync("git", ["ls-files"], { encoding: "utf8" })
    .trim()
    .split("\n")
    .filter(Boolean)
    .filter((file) => !EXCLUDED_FILES.has(file));

  const violations = [];
  for (const file of trackedFiles) {
    const content = fs.readFileSync(file, "utf8");
    for (const { label, pattern } of DISALLOWED_PATTERNS) {
      if (pattern.test(content)) {
        violations.push(`${file}: ${label}`);
      }
    }
  }

  assert.deepEqual(violations, []);
});

