// Run with: node --test tests/reusable-secret-scan.test.mjs
// Contract tests for reusable-secret-scan.yml.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const secretScanWf = readFileSync(
  fileURLToPath(new URL("../.github/workflows/reusable-secret-scan.yml", import.meta.url)),
  "utf8",
);

function inputBlock(yaml, name) {
  const m = yaml.match(new RegExp(`\\n      ${name}:\\n((?:        .*\\n)+)`));
  assert.ok(m, `input ${name} not found`);
  return m[1];
}

test("reusable-secret-scan declares least privilege, pinned checkout, and artifact retention", () => {
  assert.match(secretScanWf, /^permissions:\n  contents: read$/m);
  assert.match(
    secretScanWf,
    /- uses: actions\/checkout@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+fetch-depth: 0\n\s+persist-credentials: false/,
  );
  assert.match(
    secretScanWf,
    /uses: actions\/upload-artifact@[0-9a-f]{40}[^\n]*[\s\S]*?retention-days: 7/,
  );
});

test("reusable-secret-scan defaults to full mode, requires explicit pr-diff opt-in, and fails closed", () => {
  const scanMode = inputBlock(secretScanWf, "scan-mode");
  assert.match(scanMode, /type: string/);
  assert.match(scanMode, /default: "full"/);
  assert.match(secretScanWf, /SCAN_MODE: \$\{\{ inputs\.scan-mode \}\}/);
  assert.match(secretScanWf, /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(secretScanWf, /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(secretScanWf, /--log-opts "\$\{BASE_SHA\}\.\.\$\{HEAD_SHA\}"/);
  assert.match(secretScanWf, /pr-diff mode requires valid, locally reachable pull_request base\/head SHAs/);
  assert.doesNotMatch(secretScanWf, /--no-git/);
  assert.match(secretScanWf, /Unsupported scan-mode/);
});
