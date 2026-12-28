// Run with: node --test .github/actions/ar-buildcache/ar-buildcache.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const actionYml = readFileSync(path.join(root, ".github/actions/ar-buildcache/action.yml"), "utf8");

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

function parseOutputs(text) {
  const out = {};
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    const heredoc = line.match(/^([^=<]+)<<(.+)$/);
    if (heredoc) {
      const [, key, delim] = heredoc;
      const body = [];
      for (i += 1; i < lines.length && lines[i] !== delim; i += 1) {
        body.push(lines[i]);
      }
      out[key] = body.join("\n");
      continue;
    }
    const eq = line.indexOf("=");
    if (eq !== -1) {
      out[line.slice(0, eq)] = line.slice(eq + 1);
    }
  }
  return out;
}

function runResolve(envOverrides = {}, { fakeLoginExit = 0, includeLogin = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "ar-buildcache-test-"));
  try {
    const binDir = path.join(dir, "bin");
    const callLog = path.join(dir, "calls.log");
    const ghOut = path.join(dir, "gh_out");
    mkdirSync(binDir, { recursive: true });
    writeFileSync(ghOut, "");
    if (includeLogin) {
      const fakeLogin = path.join(binDir, "langlink-ar-login");
      writeFileSync(
        fakeLogin,
        `#!/usr/bin/env bash\necho "$*" >> "${callLog}"\nexit ${fakeLoginExit}\n`,
      );
      chmodSync(fakeLogin, 0o755);
    }
    const script = extractStepRun(actionYml, "Resolve BuildKit cache backend and authenticate AR");
    const res = spawnSync("bash", ["-c", script], {
      env: {
        ...process.env,
        PATH: `${includeLogin ? binDir : "/usr/bin:/bin"}:${includeLogin ? process.env.PATH : ""}`,
        GITHUB_OUTPUT: ghOut,
        GITHUB_EVENT_NAME: "push",
        GITHUB_REF: "refs/heads/main",
        GITHUB_HEAD_REF: "",
        DEFAULT_BRANCH: "main",
        LANGLINK_CI_AR_CACHE_REPO: "us-central1-docker.pkg.dev/example-proj/ci-buildcache",
        INPUT_IMAGE_NAME: "sample-app",
        INPUT_CACHE_TAG: "buildcache",
        INPUT_FALLBACK_REF: "ghcr.io/langlink-tech/sample-app:buildcache",
        INPUT_ALLOW_WRITE: "true",
        INPUT_AR_REPO: "",
        ...envOverrides,
      },
      encoding: "utf8",
    });
    const outputs = parseOutputs(readFileSync(ghOut, "utf8"));
    let loginCalls = "";
    try {
      loginCalls = readFileSync(callLog, "utf8");
    } catch {
      loginCalls = "";
    }
    return { res, outputs, loginCalls };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("ar-buildcache selects gcp-ar on GCP runners with multiline fallback and default-branch write", () => {
  const { res, outputs, loginCalls } = runResolve();
  assert.equal(res.status, 0, res.stderr);
  assert.match(loginCalls, /^us-central1-docker\.pkg\.dev$/m);
  assert.equal(outputs.backend, "gcp-ar");
  assert.equal(outputs["cache-ref"], "us-central1-docker.pkg.dev/example-proj/ci-buildcache/sample-app:buildcache");
  assert.equal(
    outputs["cache-from"],
    "type=registry,ref=us-central1-docker.pkg.dev/example-proj/ci-buildcache/sample-app:buildcache\ntype=registry,ref=ghcr.io/langlink-tech/sample-app:buildcache",
  );
  assert.equal(
    outputs["cache-to"],
    "type=registry,ref=us-central1-docker.pkg.dev/example-proj/ci-buildcache/sample-app:buildcache,mode=max",
  );
});

test("ar-buildcache enforces read-only cache on pull_request and pull_request_target", () => {
  for (const eventName of ["pull_request", "pull_request_target"]) {
    const { res, outputs } = runResolve({
      GITHUB_EVENT_NAME: eventName,
      GITHUB_REF: "refs/heads/main",
      GITHUB_HEAD_REF: "feature-branch",
      INPUT_ALLOW_WRITE: "true",
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(outputs.backend, "gcp-ar");
    assert.equal(outputs["cache-to"], "");
  }
});

test("ar-buildcache supports non-main default branches such as dev", () => {
  const { res, outputs } = runResolve({
    DEFAULT_BRANCH: "dev",
    GITHUB_REF: "refs/heads/dev",
    GITHUB_EVENT_NAME: "push",
    INPUT_IMAGE_NAME: "tailscale-api",
    INPUT_FALLBACK_REF: "ghcr.io/langlink-tech/tailscale-api:buildcache",
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(outputs.backend, "gcp-ar");
  assert.equal(
    outputs["cache-to"],
    "type=registry,ref=us-central1-docker.pkg.dev/example-proj/ci-buildcache/tailscale-api:buildcache,mode=max",
  );
});

test("ar-buildcache falls back cleanly to gha and ghcr when off-GCP", () => {
  const ghaRun = runResolve(
    {
      LANGLINK_CI_AR_CACHE_REPO: "",
      INPUT_FALLBACK_REF: "gha",
    },
    { includeLogin: false },
  );
  assert.equal(ghaRun.res.status, 0, ghaRun.res.stderr);
  assert.equal(ghaRun.outputs.backend, "gha");
  assert.equal(ghaRun.outputs["cache-from"], "type=gha");
  assert.equal(ghaRun.outputs["cache-to"], "type=gha,mode=max");

  const ghcrRun = runResolve(
    {
      LANGLINK_CI_AR_CACHE_REPO: "",
      INPUT_FALLBACK_REF: "ghcr.io/langlink-tech/sample-app:buildcache",
    },
    { includeLogin: false },
  );
  assert.equal(ghcrRun.res.status, 0, ghcrRun.res.stderr);
  assert.equal(ghcrRun.outputs.backend, "ghcr");
  assert.equal(ghcrRun.outputs["cache-from"], "type=registry,ref=ghcr.io/langlink-tech/sample-app:buildcache");
  assert.equal(ghcrRun.outputs["cache-to"], "type=registry,ref=ghcr.io/langlink-tech/sample-app:buildcache,mode=max");
});

test("ar-buildcache degrades gracefully when langlink-ar-login fails", () => {
  const { res, outputs } = runResolve(
    { INPUT_FALLBACK_REF: "gha" },
    { fakeLoginExit: 1, includeLogin: true },
  );
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /::warning::langlink-ar-login failed/);
  assert.equal(outputs.backend, "gha");
  assert.equal(outputs["cache-from"], "type=gha");
  assert.equal(outputs["cache-to"], "type=gha,mode=max");
});

test("ar-buildcache rejects unsafe image-name and cache-tag values", () => {
  const badImage = runResolve({ INPUT_IMAGE_NAME: "../escape" });
  assert.notEqual(badImage.res.status, 0);
  assert.match(badImage.res.stderr, /Invalid image-name/);

  const badTag = runResolve({ INPUT_CACHE_TAG: "bad tag" });
  assert.notEqual(badTag.res.status, 0);
  assert.match(badTag.res.stderr, /Invalid cache-tag/);
});
