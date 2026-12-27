// Run with: node --test tests/reusable-repo-conformance.test.mjs
// Contract tests for reusable-repo-conformance.yml and workflow-bot-safety in reusable-standards-guard.yml.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const conformanceWf = readFileSync(
  fileURLToPath(new URL("../.github/workflows/reusable-repo-conformance.yml", import.meta.url)),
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

function runPy(code, cwd, env = {}) {
  return spawnSync("python3", ["-c", code], {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
}

function inputBlock(yaml, name) {
  const m = yaml.match(new RegExp(`\\n      ${name}:\\n((?:        .*\\n)+)`));
  assert.ok(m, `input ${name} not found`);
  return m[1];
}

function makeTempDir() {
  return mkdtempSync(path.join(tmpdir(), "reusable-conformance-"));
}

test("reusable-repo-conformance declares least privilege, pinned checkout, and expected defaults", () => {
  assert.match(conformanceWf, /^permissions:\n  contents: read$/m);
  assert.match(
    conformanceWf,
    /- uses: actions\/checkout@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+persist-credentials: false/,
  );
  assert.match(inputBlock(conformanceWf, "max_agents_lines"), /default: 100/);
  assert.match(inputBlock(conformanceWf, "require_mise"), /default: true/);
  assert.match(inputBlock(conformanceWf, "require_fullstack_json"), /default: true/);
  assert.match(inputBlock(conformanceWf, "require_env_example"), /default: false/);
  assert.match(inputBlock(conformanceWf, "allow_template_override"), /default: false/);
});

test("reusable-standards-guard adds check_workflow_bot_safety with pinned checkout", () => {
  assert.match(inputBlock(standardsWf, "check_workflow_bot_safety"), /type: boolean/);
  assert.match(inputBlock(standardsWf, "check_workflow_bot_safety"), /default: true/);
  assert.match(standardsWf, /\n  workflow-bot-safety:\n/);
  const section = standardsWf.slice(standardsWf.indexOf("  workflow-bot-safety:"));
  assert.match(
    section,
    /- uses: actions\/checkout@[0-9a-f]{40}[^\n]*\n\s+with:\n\s+persist-credentials: false/,
  );
});

test("conformance python passes on a compliant fixture repo", () => {
  const dir = makeTempDir();
  try {
    mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(path.join(dir, ".github/CODEOWNERS"), "* @langlink-tech/maintainers\n");
    writeFileSync(path.join(dir, "AGENTS.md"), "# repo\nShort index.\n");
    writeFileSync(path.join(dir, ".mise.toml"), "[tools]\nnode = \"22\"\n");
    writeFileSync(path.join(dir, ".fullstack.json"), "{}\n");
    writeFileSync(path.join(dir, ".env.example"), "API_KEY=your-key-here\n");
    writeFileSync(
      path.join(dir, ".github/workflows/ci.yml"),
      "jobs:\n  test:\n    steps:\n      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n",
    );
    const py = extractPythonFromStep(conformanceWf, "Check repository conformance baseline");
    const res = runPy(py, dir);
    assert.equal(res.status, 0, res.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("conformance python rejects missing files, long AGENTS.md, template override, unpinned action, and real token", () => {
  const dir = makeTempDir();
  try {
    mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    mkdirSync(path.join(dir, ".github/ISSUE_TEMPLATE"), { recursive: true });
    writeFileSync(path.join(dir, ".github/pull_request_template.md"), "# local override\n");
    writeFileSync(path.join(dir, "AGENTS.md"), Array(105).fill("line").join("\n") + "\n");
    const fakeGh = "ghp_" + "A".repeat(24);
    writeFileSync(path.join(dir, ".env.example"), `GITHUB_TOKEN=${fakeGh}\n`);
    writeFileSync(
      path.join(dir, ".github/workflows/ci.yml"),
      "jobs:\n  test:\n    steps:\n      - uses: actions/checkout@v4\n",
    );
    const py = extractPythonFromStep(conformanceWf, "Check repository conformance baseline");
    const res = runPy(py, dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /missing-required-file: \.github\/CODEOWNERS/);
    assert.match(res.stderr, /missing-required-file: \.mise\.toml/);
    assert.match(res.stderr, /missing-required-file: \.fullstack\.json/);
    assert.match(res.stderr, /agents-too-long/);
    assert.match(res.stderr, /template-override: remove \.github\/pull_request_template\.md/);
    assert.match(res.stderr, /template-override: remove \.github\/ISSUE_TEMPLATE\//);
    assert.match(res.stderr, /unpinned-action:/);
    assert.match(res.stderr, /env-example-secret:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow-bot-safety python rejects missing workflow_dispatch on deploy workflow", () => {
  const dir = makeTempDir();
  try {
    mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(
      path.join(dir, ".github/workflows/deploy-prod.yml"),
      "name: Deploy\non:\n  push:\n    branches: [main]\njobs: {}\n",
    );
    const py = extractPythonFromStep(
      standardsWf,
      "Verify workflows tolerate [bot] actors and support deploy recovery",
    );
    const res = runPy(py, dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /missing workflow_dispatch/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reusable-standards-guard adds check_workflow_cost_hygiene inside existing workflow-bot-safety job", () => {
  assert.match(inputBlock(standardsWf, "check_workflow_cost_hygiene"), /type: boolean/);
  assert.match(inputBlock(standardsWf, "check_workflow_cost_hygiene"), /default: true/);
  const section = standardsWf.slice(standardsWf.indexOf("  workflow-bot-safety:"));
  assert.match(section, /Verify workflow cost, runner, timeout, and artifact retention hygiene/);
  assert.equal((standardsWf.match(/^  [a-z-]+:\n/gm) || []).length, 4);
});

test("workflow cost hygiene passes compliant CI and tag-only release workflows", () => {
  const dir = makeTempDir();
  try {
    mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(
      path.join(dir, ".github/workflows/ci.yml"),
      [
        "name: CI",
        "on:",
        "  push:",
        "    branches: [main]",
        "  pull_request:",
        "concurrency:",
        "  group: ci-${{ github.ref }}",
        "  cancel-in-progress: true",
        "jobs:",
        "  test:",
        "    runs-on: ubuntu-latest",
        "    timeout-minutes: 10",
        "    steps:",
        "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
        "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
        "        with:",
        "          name: dist",
        "          retention-days: 3",
        "          path: dist/",
        "  build-macos:",
        "    if: ${{ github.event_name == 'pull_request' }}",
        "    runs-on: macos-latest",
        "    timeout-minutes: 10",
        "    steps:",
        "      - run: echo ok",
        "",
      ].join("\n"),
    );
    writeFileSync(
      path.join(dir, ".github/workflows/release.yml"),
      [
        "name: Release",
        "on:",
        "  push:",
        "    tags: ['v*']",
        "concurrency:",
        "  group: release-${{ github.ref }}",
        "  cancel-in-progress: false",
        "jobs:",
        "  build-macos:",
        "    runs-on: macos-latest",
        "    timeout-minutes: 20",
        "    steps:",
        "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
        "        with:",
        "          name: release-macos",
        "          retention-days: 3",
        "          path: dist/",
        "",
      ].join("\n"),
    );
    const py = extractPythonFromStep(
      standardsWf,
      "Verify workflow cost, runner, timeout, and artifact retention hygiene",
    );
    const res = runPy(py, dir);
    assert.equal(res.status, 0, res.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow cost hygiene rejects missing concurrency, timeout, retention-days, and unguarded premium push runner", () => {
  const dir = makeTempDir();
  try {
    mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(
      path.join(dir, ".github/workflows/ci.yml"),
      [
        "name: CI",
        "on:",
        "  push:",
        "    branches: [main]",
        "  pull_request:",
        "jobs:",
        "  build-macos:",
        "    runs-on: macos-latest",
        "    steps:",
        "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
        "        with:",
        "          name: app",
        "          path: dist/",
        "",
      ].join("\n"),
    );
    const py = extractPythonFromStep(
      standardsWf,
      "Verify workflow cost, runner, timeout, and artifact retention hygiene",
    );
    const res = runPy(py, dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /ci-missing-concurrency:/);
    assert.match(res.stderr, /job-missing-timeout:/);
    assert.match(res.stderr, /artifact-missing-retention:/);
    assert.match(res.stderr, /premium-runner-on-push:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow cost hygiene honors explicit cost-guard waiver comment", () => {
  const dir = makeTempDir();
  try {
    mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(
      path.join(dir, ".github/workflows/ci.yml"),
      [
        "name: CI",
        "on:",
        "  push:",
        "    branches: [main]",
        "jobs:",
        "  # cost-guard: allow-premium-on-push",
        "  build-windows:",
        "    runs-on: windows-latest",
        "    timeout-minutes: 15",
        "    steps:",
        "      - run: echo ok",
        "",
      ].join("\n"),
    );
    const py = extractPythonFromStep(
      standardsWf,
      "Verify workflow cost, runner, timeout, and artifact retention hygiene",
    );
    const res = runPy(py, dir);
    assert.equal(res.status, 0, res.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow cost hygiene handles trailing inline comments on structural keys", () => {
  const dir = makeTempDir();
  try {
    mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(
      path.join(dir, ".github/workflows/ci.yml"),
      [
        "name: CI",
        "on: # trigger events",
        "  push:",
        "    branches: [main]",
        "  pull_request:",
        "jobs: # workflow jobs",
        "  build: # desktop check",
        "    runs-on: macos-latest",
        "    steps: # job steps",
        "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
        "        with:",
        "          name: app",
        "          path: dist/",
        "",
      ].join("\n"),
    );
    const py = extractPythonFromStep(
      standardsWf,
      "Verify workflow cost, runner, timeout, and artifact retention hygiene",
    );
    const res = runPy(py, dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /ci-missing-concurrency:/);
    assert.match(res.stderr, /job-missing-timeout:/);
    assert.match(res.stderr, /artifact-missing-retention:/);
    assert.match(res.stderr, /premium-runner-on-push:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow cost hygiene does not leak job header waiver comments to preceding job", () => {
  const dir = makeTempDir();
  try {
    mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(
      path.join(dir, ".github/workflows/ci.yml"),
      [
        "name: CI",
        "on:",
        "  push:",
        "    branches: [main]",
        "jobs:",
        "  build-macos:",
        "    runs-on: macos-latest",
        "    timeout-minutes: 15",
        "    steps:",
        "      - run: echo mac",
        "  # cost-guard: allow-premium-on-push",
        "  build-windows:",
        "    runs-on: windows-latest",
        "    timeout-minutes: 15",
        "    steps:",
        "      - run: echo win",
        "",
      ].join("\n"),
    );
    const py = extractPythonFromStep(
      standardsWf,
      "Verify workflow cost, runner, timeout, and artifact retention hygiene",
    );
    const res = runPy(py, dir);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /premium-runner-on-push:.*build-macos/);
    assert.doesNotMatch(res.stderr, /build-windows/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("workflow cost hygiene detects premium OS entries inside strategy matrix", () => {
  const badDir = makeTempDir();
  const okDir = makeTempDir();
  try {
    const py = extractPythonFromStep(
      standardsWf,
      "Verify workflow cost, runner, timeout, and artifact retention hygiene",
    );
    mkdirSync(path.join(badDir, ".github/workflows"), { recursive: true });
    writeFileSync(
      path.join(badDir, ".github/workflows/ci.yml"),
      [
        "name: CI",
        "on:",
        "  push:",
        "    branches: [main]",
        "jobs:",
        "  matrix-build:",
        "    strategy:",
        "      matrix:",
        "        os: [ubuntu-latest, macos-latest]",
        "    runs-on: ${{ matrix.os }}",
        "    timeout-minutes: 15",
        "    steps:",
        "      - run: echo ok",
        "",
      ].join("\n"),
    );
    const badRes = runPy(py, badDir);
    assert.notEqual(badRes.status, 0);
    assert.match(badRes.stderr, /premium-runner-on-push:.*matrix-build/);

    mkdirSync(path.join(okDir, ".github/workflows"), { recursive: true });
    writeFileSync(
      path.join(okDir, ".github/workflows/ci.yml"),
      [
        "name: CI",
        "on:",
        "  push:",
        "    branches: [main]",
        "jobs:",
        "  matrix-build:",
        "    strategy:",
        "      matrix:",
        "        os: [ubuntu-latest, ubuntu-24.04]",
        "    runs-on: ${{ matrix.os }}",
        "    timeout-minutes: 10",
        "    steps:",
        "      - run: echo ok",
        "",
      ].join("\n"),
    );
    const okRes = runPy(py, okDir);
    assert.equal(okRes.status, 0, okRes.stderr);
  } finally {
    rmSync(badDir, { recursive: true, force: true });
    rmSync(okDir, { recursive: true, force: true });
  }
});

test("workflow cost hygiene detects multiline and mapping runs-on matrix expressions", () => {
  const listBadDir = makeTempDir();
  const mapBadDir = makeTempDir();
  const listOkDir = makeTempDir();
  try {
    const py = extractPythonFromStep(
      standardsWf,
      "Verify workflow cost, runner, timeout, and artifact retention hygiene",
    );
    mkdirSync(path.join(listBadDir, ".github/workflows"), { recursive: true });
    writeFileSync(
      path.join(listBadDir, ".github/workflows/ci.yml"),
      [
        "name: CI",
        "on:",
        "  push:",
        "    branches: [main]",
        "jobs:",
        "  list-matrix:",
        "    strategy:",
        "      matrix:",
        "        os: [ubuntu-latest, macos-latest]",
        "    runs-on:",
        "      - ${{ matrix.os }}",
        "    timeout-minutes: 15",
        "    steps:",
        "      - run: echo ok",
        "",
      ].join("\n"),
    );
    const listBadRes = runPy(py, listBadDir);
    assert.notEqual(listBadRes.status, 0);
    assert.match(listBadRes.stderr, /premium-runner-on-push:.*list-matrix/);

    mkdirSync(path.join(mapBadDir, ".github/workflows"), { recursive: true });
    writeFileSync(
      path.join(mapBadDir, ".github/workflows/ci.yml"),
      [
        "name: CI",
        "on:",
        "  push:",
        "    branches: [main]",
        "jobs:",
        "  map-matrix:",
        "    strategy:",
        "      matrix:",
        "        os: [ubuntu-latest, windows-latest]",
        "    runs-on:",
        "      labels: ${{ matrix.os }}",
        "    timeout-minutes: 15",
        "    steps:",
        "      - run: echo ok",
        "",
      ].join("\n"),
    );
    const mapBadRes = runPy(py, mapBadDir);
    assert.notEqual(mapBadRes.status, 0);
    assert.match(mapBadRes.stderr, /premium-runner-on-push:.*map-matrix/);

    mkdirSync(path.join(listOkDir, ".github/workflows"), { recursive: true });
    writeFileSync(
      path.join(listOkDir, ".github/workflows/ci.yml"),
      [
        "name: CI",
        "on:",
        "  push:",
        "    branches: [main]",
        "jobs:",
        "  list-linux:",
        "    strategy:",
        "      matrix:",
        "        os: [ubuntu-latest, ubuntu-24.04]",
        "    runs-on:",
        "      - ${{ matrix.os }}",
        "    timeout-minutes: 10",
        "    steps:",
        "      - run: echo ok",
        "",
      ].join("\n"),
    );
    const listOkRes = runPy(py, listOkDir);
    assert.equal(listOkRes.status, 0, listOkRes.stderr);
  } finally {
    rmSync(listBadDir, { recursive: true, force: true });
    rmSync(mapBadDir, { recursive: true, force: true });
    rmSync(listOkDir, { recursive: true, force: true });
  }
});

test("reusable-standards-guard and reusable-repo-conformance default to ubuntu-slim with CI_GUARD_RUNNER_PROVIDER override", () => {
  const expectedExpr =
    "runs-on: ${{ inputs.runs_on != '' && inputs.runs_on || (vars.CI_GUARD_RUNNER_PROVIDER == 'ubuntu-latest' && 'ubuntu-latest' || (vars.CI_GUARD_RUNNER_PROVIDER == 'gcp' && github.event.repository.private == true && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) && 'gcp-linux-std' || (vars.CI_GUARD_RUNNER_PROVIDER == 'blacksmith' && github.event.repository.private == true && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) && 'blacksmith-2vcpu-ubuntu-2404' || 'ubuntu-slim'))) }}";
  assert.equal(
    standardsWf.split(expectedExpr).length - 1,
    4,
    "all 4 jobs in reusable-standards-guard.yml should default to ubuntu-slim",
  );
  assert.equal(
    conformanceWf.split(expectedExpr).length - 1,
    1,
    "conformance job in reusable-repo-conformance.yml should default to ubuntu-slim",
  );
  assert.doesNotMatch(standardsWf, /vars\.CI_RUNNER_PROVIDER/);
  assert.doesNotMatch(conformanceWf, /vars\.CI_RUNNER_PROVIDER/);
});
