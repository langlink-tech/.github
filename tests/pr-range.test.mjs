// Exercise the same diff and secret-scan blocks after a squash and head deletion.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

function workflow(name) {
  return readFileSync(new URL("../.github/workflows/reusable-" + name + ".yml", import.meta.url), "utf8");
}
const contract = workflow("standards-guard");
const scan = workflow("secret-scan");

function script(body, step) {
  const block = body.split("      - name: " + step + "\n")[1]?.split(/\n(?:      - |  [a-z][\w-]*:)/)[0];
  const lines = block?.split("        run: |\n")[1];
  assert.ok(lines, "missing workflow step " + step);
  return lines.split("\n").map((s) => s.replace(/^ {10}/, "")).join("\n");
}

test("only merged same-repo PR range jobs request the retained pull ref", () => {
  for (const [body, prefix, section] of [
    [contract, "", "\n  contract-change-reminder:\n"],
    [scan, "inputs.scan-mode == 'pr-diff' && ", ""],
  ]) {
    const scope = section ? body.split(section)[1] : body;
    const checkout = scope.split("uses: actions/checkout@")[1].split("\n      - ")[0];
    assert.ok(checkout.replace(/\s+/g, " ").includes("ref: >- $" + "{{ " + prefix +
      "github.event_name == 'pull_request' && github.event.pull_request.merged && " +
      "github.event.pull_request.head.repo.full_name == github.repository && " +
      "format('refs/pull/{0}/head', github.event.pull_request.number) || '' }}"));
    assert.match(checkout, /fetch-depth: 0/);
    assert.match(checkout, /persist-credentials: false/);
    assert.equal(body.match(/refs\/pull\/\{0\}\/head/g)?.length, 1);
  }
});

test("a deleted branch recovers the exact original range and never falls back to scanning main", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "pr-range-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  const runner = path.join(root, "runner");
  const bin = path.join(root, "bin");
  for (const p of [source, runner, bin]) mkdirSync(p);
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "-c", "commit.gpgSign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git(source, "init", "-b", "main");
  git(source, "commit", "--allow-empty", "-m", "base");
  const base = git(source, "rev-parse", "HEAD");
  git(source, "switch", "-c", "topic");
  writeFileSync(path.join(source, "schema.json"), "{}\n");
  git(source, "add", "schema.json");
  git(source, "commit", "-m", "contract");
  const head = git(source, "rev-parse", "HEAD");
  git(source, "update-ref", "refs/pull/42/head", head);
  git(source, "switch", "main");
  git(source, "merge", "--squash", "topic");
  git(source, "commit", "-m", "merged");
  git(source, "branch", "-D", "topic");
  const merged = git(source, "rev-parse", "HEAD");
  assert.notEqual(merged, head);
  git(runner, "init", "-b", "main");
  git(runner, "remote", "add", "origin", source);
  git(runner, "fetch", "origin", "+refs/heads/*:refs/remotes/origin/*");
  git(runner, "checkout", "--detach", merged);

  const diff = script(contract, "Remind on contract changes without docs or ADR updates");
  const scanStep = script(scan, "Run redacted secret scan");
  // The fake CLI checks arguments and returns a configurable scanner exit status.
  writeFileSync(path.join(bin, "infisical"), '#!/bin/sh\nprintf "%s\\n" "$@"\nexit "$SCANNER_RESULT"\n', { mode: 0o755 });
  const run = (command, extra = {}) => spawnSync("bash", ["-c", command], {
    cwd: runner, encoding: "utf8",
    env: { LC_ALL: "C", PATH: bin + path.delimiter + process.env.PATH, BASE_SHA: base, HEAD_SHA: head,
      SCAN_MODE: "pr-diff", SCAN_EXIT_CODE: "1", EVENT_NAME: "pull_request", SCANNER_RESULT: "0", ...extra },
  });

  assert.match(run(diff).stderr, /invalid symmetric difference|bad revision|unknown revision|ambiguous argument/i);
  const missing = run(scanStep);
  assert.equal(missing.status, 1);
  assert.match(missing.stdout + missing.stderr, /locally reachable/);
  git(runner, "fetch", "origin", "+refs/pull/42/head:refs/remotes/pull/42/head");
  git(runner, "checkout", "--detach", "refs/remotes/pull/42/head");
  assert.equal(git(runner, "rev-parse", "HEAD"), head);
  const checked = run(diff);
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /::notice::API, schema/);
  const success = run(scanStep);
  assert.equal(success.status, 0, success.stderr);
  assert.ok(success.stdout.includes("--log-opts\n" + base + ".." + head));
  assert.equal(run(scanStep, { SCANNER_RESULT: "19" }).status, 19);
  assert.equal(run(scanStep, { HEAD_SHA: "f".repeat(40) }).status, 1);
  assert.equal(run(scanStep, { BASE_SHA: "0".repeat(40) }).status, 1);
  for (const extra of [{ EVENT_NAME: "push" }, { SCAN_MODE: "full" }]) {
    const full = run(scanStep, extra);
    assert.equal(full.status, 0, full.stderr);
    assert.ok(full.stdout.includes("--redact"));
    assert.ok(!full.stdout.includes("--log-opts"));
  }
});

test("the contract diff works on a blobless checkout after a rename without fetching source blobs", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "pr-rename-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  const runner = path.join(root, "runner");
  mkdirSync(source);
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgSign=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git(source, "init", "-b", "main");
  git(source, "config", "uploadpack.allowFilter", "true");
  writeFileSync(path.join(source, "schema.json"), "unchanged\n".repeat(20));
  writeFileSync(path.join(source, "README.md"), "old guide\n");
  git(source, "add", ".");
  git(source, "commit", "-m", "base");
  const base = git(source, "rev-parse", "HEAD");
  git(source, "mv", "README.md", "old-guide.txt");
  git(source, "mv", "schema.json", "current.json");
  writeFileSync(path.join(source, "current.json"), "unchanged\n".repeat(20) + "revision\n");
  git(source, "commit", "-am", "rename");
  const head = git(source, "rev-parse", "HEAD");
  git(root, "clone", "--filter=blob:none", "--no-checkout", "file://" + source, runner);
  git(runner, "config", "diff.renames", "true");
  git(runner, "remote", "set-url", "origin", "file://" + path.join(root, "unavailable"));
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", BASE_SHA: base, HEAD_SHA: head };
  const diff = script(contract, "Remind on contract changes without docs or ADR updates");
  const result = spawnSync("bash", ["-c", diff], { cwd: runner, env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /::notice::API, schema/);
});
