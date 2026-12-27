// Run with: node --test .github/actions/gcs-cache/gcs-cache.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const actionYml = readFileSync(path.join(root, ".github/actions/gcs-cache/action.yml"), "utf8");
const setupNodeYml = readFileSync(path.join(root, ".github/actions/setup-node-pnpm/action.yml"), "utf8");
const setupPythonYml = readFileSync(path.join(root, ".github/actions/setup-python-tooling/action.yml"), "utf8");

function extractStepRun(yaml, stepName) {
  const idx = yaml.indexOf(`- name: ${stepName}`);
  assert.ok(idx !== -1, `step '${stepName}' not found`);
  const rest = yaml.slice(idx);
  const m = rest.match(/run: \|\n([\s\S]*?)(?:\n    - |\n$)/);
  assert.ok(m, `run block not found for '${stepName}'`);
  return m[1]
    .split("\n")
    .map((l) => (l.startsWith("        ") ? l.slice(8) : l))
    .join("\n");
}

test("setup-node-pnpm and setup-python-tooling enforce push-only main GCS cache writes and avoid falsy empty-string ternary", () => {
  assert.match(setupNodeYml, /GITHUB_EVENT_NAME:-.*== "push".*GITHUB_REF:-.*== "refs\/heads\/main".*GITHUB_HEAD_REF:-.*GCS_HIT.*-eq 0/);
  assert.doesNotMatch(setupNodeYml, /use-gcs-cache == 'true' && '' \|\|/);
  assert.match(setupPythonYml, /use-gcs-cache:/);
  assert.match(setupPythonYml, /GITHUB_EVENT_NAME:-.*== "push".*GITHUB_REF:-.*== "refs\/heads\/main".*GITHUB_HEAD_REF:-.*GCS_HIT.*-eq 0/);
  assert.doesNotMatch(setupPythonYml, /use-gcs-cache == 'true' && '' \|\|/);
  assert.match(setupPythonYml, /enable-cache: \$\{\{ inputs\.use-gcs-cache != 'true' \}\}/);
  assert.doesNotMatch(actionYml, /^\s*write-ref:/m);
  assert.match(actionYml, /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main' && github\.head_ref == ''/);
});

test("gcs-cache resolve selects gcs backend, derives lockfile key, and exports PLAYWRIGHT_BROWSERS_PATH for playwright", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gcs-cache-test-"));
  try {
    const binDir = path.join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    const fakeGcs = path.join(binDir, "langlink-gcs-cache");
    writeFileSync(fakeGcs, "#!/usr/bin/env bash\nexit 0\n");
    chmodSync(fakeGcs, 0o755);

    const ws = path.join(dir, "ws");
    mkdirSync(path.join(ws, "node_modules/@playwright/test"), { recursive: true });
    writeFileSync(path.join(ws, "node_modules/@playwright/test/package.json"), JSON.stringify({ version: "1.63.0" }));
    const ghOut = path.join(dir, "gh_out");
    const ghEnv = path.join(dir, "gh_env");
    writeFileSync(ghOut, "");
    writeFileSync(ghEnv, "");

    const script = extractStepRun(actionYml, "Resolve cache target and backend");
    const res = spawnSync("bash", ["-c", script], {
      cwd: ws,
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        HOME: dir,
        GITHUB_WORKSPACE: ws,
        GITHUB_REPOSITORY: "langlink-tech/sample-repo",
        GITHUB_OUTPUT: ghOut,
        GITHUB_ENV: ghEnv,
        INPUT_KIND: "playwright",
        INPUT_MODE: "restore",
        INPUT_KEY: "",
        INPUT_KEY_FILE: "",
        INPUT_PATH: "",
        INPUT_FALLBACK_GHA: "true",
      },
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr);
    const out = readFileSync(ghOut, "utf8");
    const envOut = readFileSync(ghEnv, "utf8");
    assert.match(out, /^backend=gcs$/m);
    assert.match(out, /^cache-key=playwright-chromium-1\.63\.0$/m);
    assert.match(out, new RegExp(`^cache-path=${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/\\.cache/ms-playwright$`, "m"));
    assert.match(envOut, new RegExp(`^PLAYWRIGHT_BROWSERS_PATH=${dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/\\.cache/ms-playwright$`, "m"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gcs-cache blocks save on pull_request refs and allows save on refs/heads/main", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gcs-cache-save-"));
  try {
    const binDir = path.join(dir, "bin");
    const cacheDir = path.join(dir, "cache");
    const callLog = path.join(dir, "calls.log");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(path.join(cacheDir, "dummy"), "ok");
    const fakeGcs = path.join(binDir, "langlink-gcs-cache");
    writeFileSync(fakeGcs, `#!/usr/bin/env bash\necho "$*" >> "${callLog}"\nexit 0\n`);
    chmodSync(fakeGcs, 0o755);

    const ghOut = path.join(dir, "gh_out");
    writeFileSync(ghOut, "");
    const script = extractStepRun(actionYml, "Run GCS cache operation");

    // 1) pull_request_target with GITHUB_REF=refs/heads/main MUST NOT invoke save
    const prTargetRes = spawnSync("bash", ["-c", script], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        GITHUB_EVENT_NAME: "pull_request_target",
        GITHUB_REF: "refs/heads/main",
        GITHUB_HEAD_REF: "fork-branch",
        GITHUB_OUTPUT: ghOut,
        INPUT_MODE: "save",
        LANGLINK_CI_CACHE_BUCKET: "langlink-ci-cache-us-central1",
        CACHE_KEY: "pnpm-sample-12345678",
        CACHE_PATH: cacheDir,
      },
      encoding: "utf8",
    });
    assert.equal(prTargetRes.status, 0, prTargetRes.stderr);
    assert.match(prTargetRes.stdout, /Skipping GCS cache save/);
    assert.throws(() => readFileSync(callLog, "utf8"));

    // 2) push on refs/heads/main with cache-hit=true must skip redundant save
    const hitRes = spawnSync("bash", ["-c", script], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        GITHUB_EVENT_NAME: "push",
        GITHUB_REF: "refs/heads/main",
        GITHUB_HEAD_REF: "",
        GITHUB_OUTPUT: ghOut,
        INPUT_MODE: "save",
        INPUT_CACHE_HIT: "true",
        LANGLINK_CI_CACHE_BUCKET: "langlink-ci-cache-us-central1",
        CACHE_KEY: "pnpm-sample-12345678",
        CACHE_PATH: cacheDir,
      },
      encoding: "utf8",
    });
    assert.equal(hitRes.status, 0, hitRes.stderr);
    assert.match(hitRes.stdout, /Skipping GCS cache save after restore cache hit/);
    assert.throws(() => readFileSync(callLog, "utf8"));

    // 3) push on refs/heads/main with cache miss MUST invoke langlink-gcs-cache save
    const mainRes = spawnSync("bash", ["-c", script], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        GITHUB_EVENT_NAME: "push",
        GITHUB_REF: "refs/heads/main",
        GITHUB_HEAD_REF: "",
        GITHUB_OUTPUT: ghOut,
        INPUT_MODE: "save",
        LANGLINK_CI_CACHE_BUCKET: "langlink-ci-cache-us-central1",
        CACHE_KEY: "pnpm-sample-12345678",
        CACHE_PATH: cacheDir,
      },
      encoding: "utf8",
    });
    assert.equal(mainRes.status, 0, mainRes.stderr);
    const logged = readFileSync(callLog, "utf8");
    assert.match(logged, /^save pnpm-sample-12345678 -C .* \.$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gcs-cache rejects unsafe cache keys", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gcs-cache-badkey-"));
  try {
    const ghOut = path.join(dir, "gh_out");
    const ghEnv = path.join(dir, "gh_env");
    writeFileSync(ghOut, "");
    writeFileSync(ghEnv, "");
    const script = extractStepRun(actionYml, "Resolve cache target and backend");
    const res = spawnSync("bash", ["-c", script], {
      env: {
        ...process.env,
        HOME: dir,
        GITHUB_WORKSPACE: dir,
        GITHUB_REPOSITORY: "langlink-tech/sample-repo",
        GITHUB_OUTPUT: ghOut,
        GITHUB_ENV: ghEnv,
        INPUT_KIND: "custom",
        INPUT_MODE: "restore",
        INPUT_KEY: "../escape",
        INPUT_KEY_FILE: "",
        INPUT_PATH: dir,
        INPUT_FALLBACK_GHA: "true",
      },
      encoding: "utf8",
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /Invalid cache key/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
