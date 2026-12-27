import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workflowText = readFileSync(
  join(repoRoot, ".github/workflows/reusable-standards-guard.yml"),
  "utf8",
);

function extractTagFormatScript() {
  const marker = "- name: Validate pushed tag format";
  const start = workflowText.indexOf(marker);
  assert.notEqual(start, -1, "tag-format step must exist");
  const pyStart = workflowText.indexOf("python3 - <<'PY'\n", start);
  assert.notEqual(pyStart, -1, "python heredoc start must exist");
  const codeStart = pyStart + "python3 - <<'PY'\n".length;
  const pyEnd = workflowText.indexOf("\n          PY", codeStart);
  assert.notEqual(pyEnd, -1, "python heredoc end must exist");
  const lines = workflowText.slice(codeStart, pyEnd).split("\n");
  return lines.map((line) => (line.startsWith("          ") ? line.slice(10) : line)).join("\n");
}

const tagScript = extractTagFormatScript();

function runTagCheck(tag, { allowMonorepo = "true", scheme = "auto" } = {}) {
  return spawnSync("python3", ["-c", tagScript], {
    env: {
      PATH: process.env.PATH,
      TAG_NAME: tag,
      ALLOW_MONOREPO: allowMonorepo,
      VERSION_SCHEME: scheme,
    },
    encoding: "utf8",
  });
}

test("reusable-standards-guard declares version_scheme input defaulting to auto", () => {
  assert.match(workflowText, /version_scheme:/);
  assert.match(workflowText, /VERSION_SCHEME:\s*\$\{\{\s*inputs\.version_scheme\s*\}\}/);
});

test("tag-format auto mode accepts CalVer YYYY.M.N, SemVer, legacy YYYY.MM.DD, and monorepo tags", () => {
  for (const tag of [
    "v2026.12.1",
    "v2027.1.1",
    "v2026.12.20",
    "v2026.12.10.2",
    "v0.1.0",
    "v1.2.3-rc.1",
    "ticket-helper-v2026.12.1",
    "l10n-cli-v0.12.0",
    "@langlink-tech/antd-kit@3.1.0",
  ]) {
    const res = runTagCheck(tag);
    assert.equal(res.status, 0, `expected valid tag ${tag}: ${res.stderr}`);
  }
});

test("tag-format rejects leading-zero months, invalid calendar dates, and malformed tags", () => {
  for (const tag of [
    "v2027.01.1",
    "v2026.02.30",
    "v2026.12.01.0",
    "2026.12.1",
    "v9",
    "latest",
    "api--v2026.12.1",
  ]) {
    const res = runTagCheck(tag);
    assert.notEqual(res.status, 0, `expected invalid tag ${tag}`);
  }
});

test("tag-format calver mode enforces strict YYYY.M.N (unpadded month, seq >= 1)", () => {
  for (const tag of ["v2026.12.1", "v2027.1.15", "ticket-helper-v2026.12.1"]) {
    const res = runTagCheck(tag, { scheme: "calver" });
    assert.equal(res.status, 0, `expected valid calver tag ${tag}: ${res.stderr}`);
  }
  for (const tag of [
    "v0.1.46",
    "v1.0.62",
    "v2027.01.1",
    "v2026.12.0",
    "v2026.13.1",
    "v2026.12.1-beta.1",
    "v2026.12.10.1",
    "@langlink-tech/antd-kit@3.1.0",
  ]) {
    const res = runTagCheck(tag, { scheme: "calver" });
    assert.notEqual(res.status, 0, `expected calver rejection for ${tag}`);
  }
});

test("tag-format semver mode and invalid scheme fail closed", () => {
  assert.equal(runTagCheck("v1.2.3-beta.2", { scheme: "semver" }).status, 0);
  assert.notEqual(runTagCheck("v2026.12.20.1", { scheme: "semver" }).status, 0);
  assert.notEqual(runTagCheck("ticket-helper-v2026.12.1", { allowMonorepo: "false" }).status, 0);
  assert.notEqual(runTagCheck("v2026.12.1", { scheme: "unknown" }).status, 0);
});
