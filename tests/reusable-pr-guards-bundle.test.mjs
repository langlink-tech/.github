// Run with: node --test tests/reusable-pr-guards-bundle.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const bundleWf = readFileSync(
  fileURLToPath(new URL("../.github/workflows/reusable-pr-guards-bundle.yml", import.meta.url)),
  "utf8",
);
const standardsWf = readFileSync(
  fileURLToPath(new URL("../.github/workflows/reusable-standards-guard.yml", import.meta.url)),
  "utf8",
);

function extractPythonFromStep(yaml, stepName) {
  const marker = `name: ${stepName}`;
  const idx = yaml.indexOf(marker);
  assert.ok(idx !== -1, `step '${stepName}' not found`);
  const rest = yaml.slice(idx);
  const m = rest.match(/python3 - <<'PY'\n([\s\S]*?)\n          PY/);
  assert.ok(m, `python heredoc not found for step '${stepName}'`);
  return m[1]
    .split("\n")
    .map((line) => (line.startsWith("          ") ? line.slice(10) : line))
    .join("\n");
}

test("reusable-pr-guards-bundle consolidates all 4 PR guards into one ubuntu-slim job supporting merge_group", () => {
  assert.match(bundleWf, /^permissions:\n  contents: read$/m);
  assert.match(bundleWf, /\n  pr-guards:\n    if: \$\{\{ github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group' \}\}/);
  assert.match(bundleWf, /'ubuntu-slim'/);
  assert.match(bundleWf, /- name: Remind on contract changes without docs or ADR updates/);
  assert.match(bundleWf, /- name: Verify workflow bot safety, cost hygiene, and secret hygiene/);
  assert.match(bundleWf, /- name: Check repository conformance baseline/);
  assert.match(bundleWf, /- name: Run redacted secret scan/);
  assert.equal((bundleWf.match(/^  [a-z-]+:\n/gm) || []).length, 2, "expected only tag-format and pr-guards jobs");
  assert.match(bundleWf, /BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.merge_group\.base_sha \}\}/);
  assert.match(bundleWf, /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.event\.merge_group\.head_sha \}\}/);
  assert.match(bundleWf, /if \[\[ "\$\{EVENT_NAME\}" == "pull_request" \|\| "\$\{EVENT_NAME\}" == "merge_group" \]\]; then/);
  assert.match(bundleWf, /pr-diff mode requires valid, locally reachable pull_request\/merge_group base\/head SHAs/);
});

test("deploy-missing-concurrency enforces lock on deploy/publish/release while exempting reusable-tailscale-deploy callers", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "deploy-concurrency-"));
  try {
    mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(
      path.join(dir, ".github/workflows/deploy-via-reusable.yml"),
      [
        "name: Deploy",
        "on:",
        "  workflow_dispatch:",
        "jobs:",
        "  deploy:",
        "    uses: langlink-tech/.github/.github/workflows/reusable-tailscale-deploy.yml@7cedf7c014fcc8186305744d163382d46e6a45ad # v1.1.0",
        "",
      ].join("\n"),
    );
    const stdPy = extractPythonFromStep(
      standardsWf,
      "Verify workflow cost, runner, timeout, and artifact retention hygiene",
    );
    const bundlePy = extractPythonFromStep(
      bundleWf,
      "Verify workflow bot safety, cost hygiene, and secret hygiene",
    );

    // Caller delegating to reusable-tailscale-deploy.yml passes cleanly.
    assert.equal(spawnSync("python3", ["-c", stdPy], { cwd: dir, encoding: "utf8" }).status, 0);
    assert.equal(spawnSync("python3", ["-c", bundlePy], { cwd: dir, encoding: "utf8" }).status, 0);

    // Direct publish workflow without concurrency fails both guards.
    writeFileSync(
      path.join(dir, ".github/workflows/publish-pkg.yml"),
      [
        "name: Publish",
        "on:",
        "  workflow_dispatch:",
        "jobs:",
        "  publish:",
        "    runs-on: ubuntu-latest",
        "    timeout-minutes: 10",
        "    steps:",
        "      - run: echo publish",
        "",
      ].join("\n"),
    );
    const stdRes = spawnSync("python3", ["-c", stdPy], { cwd: dir, encoding: "utf8" });
    assert.notEqual(stdRes.status, 0);
    assert.match(stdRes.stderr, /deploy-missing-concurrency: \.github\/workflows\/publish-pkg\.yml/);

    const bundleRes = spawnSync("python3", ["-c", bundlePy], { cwd: dir, encoding: "utf8" });
    assert.notEqual(bundleRes.status, 0);
    assert.match(bundleRes.stderr, /deploy-missing-concurrency: \.github\/workflows\/publish-pkg\.yml/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
