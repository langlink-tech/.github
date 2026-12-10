// Run with: node --test tests/reusable-release-workflows.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const RELEASE_WORKFLOWS = [
  ".github/workflows/reusable-npm-mcp-publish.yml",
  ".github/workflows/reusable-hub-extension-publish.yml",
];

const read = (rel) => readFileSync(path.join(root, rel), "utf8");

for (const rel of RELEASE_WORKFLOWS) {
  test(`${rel}: enforces workflow_call, main ref guard, SHA pins, and safe env passing`, () => {
    const wf = read(rel);
    assert.match(wf, /^\s*workflow_call:/m);
    assert.match(wf, /if:\s*github\.ref == 'refs\/heads\/main'/);
    assert.doesNotMatch(wf, /eval\s+/);

    // Never interpolate inputs.* or needs.* expressions directly inside run: blocks.
    const runBlocks = [...wf.matchAll(/^\s*run:\s*(?:\|[^\n]*\n((?:\s{10,}.*\n|\s*\n)*)|([^\n]+))/gm)];
    assert.ok(runBlocks.length > 0);
    for (const [, multiline, singleline] of runBlocks) {
      const body = multiline ?? singleline ?? "";
      assert.doesNotMatch(body, /\$\{\{\s*(?:inputs|needs|secrets)\./, `${rel} embeds expression directly in run:`);
    }

    // Every actions/checkout must set persist-credentials: false directly under with:.
    const checkouts = [...wf.matchAll(/\n( +)- uses: actions\/checkout@[^\n]*\n((?:\1  .*\n)*)/g)];
    assert.ok(checkouts.length >= 1);
    for (const [, , body] of checkouts) {
      assert.match(body, /^\s+with:\n\s+persist-credentials: false/m, body);
    }
  });
}

test("reusable-npm-mcp-publish.yml scopes id-token: write only to publish job", () => {
  const wf = read(".github/workflows/reusable-npm-mcp-publish.yml");
  const [header, jobsPart] = wf.split("\njobs:\n");
  assert.doesNotMatch(header, /id-token:\s*write/);
  assert.match(jobsPart, /publish:\n[\s\S]*permissions:\n\s+id-token:\s*write/);
  assert.match(wf, /npm publish \.\/release\/\*\.tgz --access public --ignore-scripts/);
});

test("reusable-hub-extension-publish.yml defaults to dry_run: true and validates slug + SHA", () => {
  const wf = read(".github/workflows/reusable-hub-extension-publish.yml");
  assert.match(wf, /dry_run:\n[\s\S]*?default:\s*true/);
  assert.match(wf, /--dry-run/);
  assert.match(wf, /\^\[a-z0-9\]\+\(\?:-/);
  assert.match(wf, /\^\[0-9a-f\]\{40\}\$/);
});
