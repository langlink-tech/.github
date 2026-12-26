import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workflowText = readFileSync(
  join(repoRoot, ".github/workflows/reusable-standards-guard.yml"),
  "utf8",
);

function extractSecretHygieneScript() {
  const marker = "- name: Verify workflow secret hygiene (no manual-secret regression)";
  const start = workflowText.indexOf(marker);
  assert.notEqual(start, -1, "secret hygiene step must exist");
  const pyStart = workflowText.indexOf("python3 - <<'PY'\n", start);
  assert.notEqual(pyStart, -1, "python heredoc start must exist");
  const codeStart = pyStart + "python3 - <<'PY'\n".length;
  const pyEnd = workflowText.indexOf("\n          PY", codeStart);
  assert.notEqual(pyEnd, -1, "python heredoc end must exist");
  const lines = workflowText.slice(codeStart, pyEnd).split("\n");
  return lines.map((line) => (line.startsWith("          ") ? line.slice(10) : line)).join("\n");
}

function runCheckWithWorkflows(files) {
  const dir = mkdtempSync(join(tmpdir(), "secret-hygiene-test-"));
  try {
    const wfDir = join(dir, ".github/workflows");
    mkdirSync(wfDir, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(wfDir, name), content, "utf8");
    }
    const script = extractSecretHygieneScript();
    return spawnSync("python3", ["-c", script], { cwd: dir, encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("reusable-standards-guard declares check_workflow_secret_hygiene defaulting to true", () => {
  assert.match(workflowText, /check_workflow_secret_hygiene:/);
  assert.match(workflowText, /inputs\.check_workflow_secret_hygiene/);
});

test("secret hygiene check accepts modern Infisical OIDC and infisical-export workflows", () => {
  const res = runCheckWithWorkflows({
    "deploy.yml": [
      "name: Deploy",
      "on:",
      "  workflow_dispatch:",
      "jobs:",
      "  deploy:",
      "    uses: langlink-tech/.github/.github/workflows/reusable-tailscale-deploy.yml@main",
      "    with:",
      "      env_sync_mode: infisical-export",
      "    secrets:",
      "      LANGLINK_PR_AUTOMATION_APP_PRIVATE_KEY: ${{ secrets.LANGLINK_PR_AUTOMATION_APP_PRIVATE_KEY }}",
    ].join("\n"),
  });
  assert.equal(res.status, 0, res.stderr);
});

test("secret hygiene check blocks existing-file, secrets: inherit, legacy static secrets, and static key minting", () => {
  const res = runCheckWithWorkflows({
    "bad.yml": [
      "name: Bad Deploy",
      "on: [push]",
      "jobs:",
      "  call:",
      "    uses: langlink-tech/.github/.github/workflows/reusable-tailscale-deploy.yml@main",
      "    secrets: inherit",
      "  deploy:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: echo hi",
      "        env:",
      "          env_sync_mode: existing-file",
      "          HOST: ${{ secrets.SERVER_HOST }}",
      "          PAT: ${{ secrets.CONTRACT_SYNC_TOKEN }}",
      "      - run: gh secret set FOO --body bar",
      "      - run: gcloud iam service-accounts keys create key.json",
    ].join("\n"),
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /secrets: inherit/);
  assert.match(res.stderr, /env_sync_mode: existing-file/);
  assert.match(res.stderr, /secrets\.SERVER_HOST/);
  assert.match(res.stderr, /secrets\.CONTRACT_SYNC_TOKEN/);
  assert.match(res.stderr, /forbidden static secret creation command/);
});

test("secret hygiene check ignores comments after unquoted apostrophes", () => {
  const res = runCheckWithWorkflows({
    "apostrophe.yml": [
      "name: Apostrophe",
      "on: [push]",
      "jobs:",
      "  x:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: echo don't panic # legacy secrets.SERVER_HOST removed",
    ].join("\n"),
  });
  assert.equal(res.status, 0, res.stderr);
});

test("secret hygiene check skips pure workflow_call definitions only", () => {
  const res = runCheckWithWorkflows({
    "reusable.yml": [
      "name: Reusable",
      "on:",
      "  workflow_call:",
      "    inputs:",
      "      env_sync_mode:",
      "        type: string",
      "jobs:",
      "  x:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: echo ${{ secrets.SERVER_HOST }}",
    ].join("\n"),
    "reusable-inline.yml": [
      "name: Reusable Inline",
      "on: [workflow_call]",
      "jobs:",
      "  x:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: echo ${{ secrets.SERVER_HOST }}",
    ].join("\n"),
  });
  assert.equal(res.status, 0, res.stderr);
});

test("secret hygiene check cannot be bypassed by inline comments, mixed triggers, or quoted hashes", () => {
  const res = runCheckWithWorkflows({
    "mixed.yml": [
      "name: Mixed Trigger",
      "on:",
      "  workflow_call:",
      "  push:",
      "jobs:",
      "  x:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - run: echo ${{ secrets.SERVER_HOST }} # secret-hygiene: allow-legacy",
    ].join("\n"),
    "quoted-hash.yml": [
      "name: Quoted Hash",
      "on: [workflow_dispatch]",
      "jobs:",
      "  x:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      '      - run: echo "#"; gh secret set FOO --body bar',
      "      - run: echo '#'; echo ${{ secrets.TAILSCALE_AUTHKEY }}",
    ].join("\n"),
  });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /mixed\.yml:9.*secrets\.SERVER_HOST/);
  assert.match(res.stderr, /quoted-hash\.yml:7.*forbidden static secret creation command/);
  assert.match(res.stderr, /quoted-hash\.yml:8.*secrets\.TAILSCALE_AUTHKEY/);
});
