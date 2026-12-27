// Run with: node --test tests/reusable-node-runner.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const workflow = readFileSync(path.join(root, ".github/workflows/reusable-node-quality.yml"), "utf8");

test("reusable Node quality keeps ubuntu-latest as the default runner", () => {
  const input = workflow.match(/      runs-on:\n(?:        .*\n)+/);
  assert.ok(input);
  assert.match(input[0], /type: string/);
  assert.match(input[0], /default: ubuntu-latest/);
});

test("every quality job consumes the optional runner input", () => {
  const jobs = workflow.split(/^  [a-z][a-z-]*:\n/m).slice(1);
  assert.equal(jobs.length, 7);
  for (const job of jobs) assert.match(job, /    runs-on: \$\{\{ inputs\.runs-on \}\}/);
  assert.doesNotMatch(workflow, /^    runs-on: ubuntu-latest$/m);
});

test("reusable Node quality wires setup-node-pnpm with auto GCP pnpm GCS cache", () => {
  const input = workflow.match(/      use-gcs-cache:\n(?:        .*\n)+/);
  assert.ok(input);
  assert.match(input[0], /type: string/);
  assert.match(input[0], /default: "auto"/);
  const setupCalls = workflow.match(/setup-node-pnpm@fa0cccc0e45613c0a10876afd361a67398533225/g) || [];
  assert.equal(setupCalls.length, 6);
  const gcsExprs =
    workflow.match(
      /use-gcs-cache: \$\{\{ \(inputs\.use-gcs-cache == 'true' \|\| \(inputs\.use-gcs-cache == 'auto' && inputs\.package-manager == 'pnpm' && startsWith\(inputs\.runs-on, 'gcp-'\)\)\) && 'true' \|\| 'false' \}\}/g,
    ) || [];
  assert.equal(gcsExprs.length, 6);
});
