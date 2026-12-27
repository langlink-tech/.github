// Run with: node --test tests/reusable-python-runner.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const workflow = readFileSync(path.join(root, ".github/workflows/reusable-python-quality.yml"), "utf8");

test("reusable Python quality keeps ubuntu-latest as the default runner", () => {
  const input = workflow.match(/      runs-on:\n(?:        .*\n)+/);
  assert.ok(input);
  assert.match(input[0], /type: string/);
  assert.match(input[0], /default: ubuntu-latest/);
});

test("every quality job consumes the optional runner input", () => {
  const jobs = workflow.split(/^  [a-z][a-z-]*:\n/m).slice(1);
  assert.equal(jobs.length, 5);
  for (const job of jobs) assert.match(job, /    runs-on: \$\{\{ inputs\.runs-on \}\}/);
  assert.doesNotMatch(workflow, /^    runs-on: ubuntu-latest$/m);
});

test("reusable Python quality supports single-job bundle and pre-baked actionlint reuse", () => {
  const input = workflow.match(/      single-job:\n(?:        .*\n)+/);
  assert.ok(input);
  assert.match(input[0], /type: boolean/);
  assert.match(input[0], /default: false/);
  assert.match(workflow, /^  quality-bundle:\n    if: \$\{\{ inputs\.single-job \}\}/m);
  assert.match(workflow, /\/opt\/actionlint\/version/);
});

test("reusable Python quality wires setup-python-tooling with auto GCP GCS cache", () => {
  const input = workflow.match(/      use-gcs-cache:\n(?:        .*\n)+/);
  assert.ok(input);
  assert.match(input[0], /type: string/);
  assert.match(input[0], /default: "auto"/);
  const setupCalls = workflow.match(/setup-python-tooling@fa0cccc0e45613c0a10876afd361a67398533225/g) || [];
  assert.equal(setupCalls.length, 4);
  const gcsExprs =
    workflow.match(
      /use-gcs-cache: \$\{\{ \(inputs\.use-gcs-cache == 'true' \|\| \(inputs\.use-gcs-cache == 'auto' && startsWith\(inputs\.runs-on, 'gcp-'\)\)\) && 'true' \|\| 'false' \}\}/g,
    ) || [];
  assert.equal(gcsExprs.length, 4);
});
