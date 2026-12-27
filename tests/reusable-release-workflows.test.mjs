// Run with: node --test tests/reusable-release-workflows.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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

test("reusable-npm-mcp-publish.yml scopes id-token: write and attestations: write only to publish job", () => {
  const wf = read(".github/workflows/reusable-npm-mcp-publish.yml");
  const [header, jobsPart] = wf.split("\njobs:\n");
  assert.doesNotMatch(header, /id-token:\s*write/);
  assert.doesNotMatch(header, /attestations:\s*write/);
  assert.match(jobsPart, /publish:\n[\s\S]*permissions:\n\s+id-token:\s*write\n\s+attestations:\s*write/);
  assert.match(wf, /actions\/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8/);
  assert.match(wf, /npm publish \.\/release\/\*\.tgz --access public --ignore-scripts/);
});

test("reusable-npm-mcp-publish.yml supports optional advisory catalog repository_dispatch", () => {
  const wf = read(".github/workflows/reusable-npm-mcp-publish.yml");
  assert.match(
    wf,
    /notify_catalog_repo:\n[\s\S]*?required:\s*false\n[\s\S]*?type:\s*string\n[\s\S]*?default:\s*""/,
  );
  assert.match(
    wf,
    /catalog_dispatch_app_id:\n[\s\S]*?required:\s*false\n[\s\S]*?type:\s*string\n[\s\S]*?default:\s*""/,
  );
  assert.match(wf, /secrets:\n\s+CATALOG_DISPATCH_TOKEN:\n[\s\S]*?required:\s*false/);
  assert.match(wf, /CATALOG_DISPATCH_APP_PRIVATE_KEY:\n[\s\S]*?required:\s*false/);
  assert.match(wf, /actions\/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc/);
  assert.match(wf, /package_name:\s*\$\{\{\s*steps\.verify\.outputs\.package_name\s*\}\}/);
  assert.ok(wf.includes("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$"));

  const publishIdx = wf.indexOf("npm publish ./release/*.tgz --access public --ignore-scripts");
  const notifyIdx = wf.indexOf("- name: Notify catalog repository (advisory)");
  assert.ok(publishIdx > 0 && notifyIdx > publishIdx, "advisory notify step must run after npm publish");

  const notifyBlock = wf.slice(notifyIdx);
  assert.match(notifyBlock, /if:\s*\$\{\{\s*!inputs\.dry_run && inputs\.notify_catalog_repo != ''\s*\}\}/);
  assert.match(notifyBlock, /continue-on-error:\s*true/);
  assert.match(
    notifyBlock,
    /CATALOG_DISPATCH_TOKEN:\s*\$\{\{\s*steps\.catalog-dispatch-token\.outputs\.token \|\| secrets\.CATALOG_DISPATCH_TOKEN\s*\}\}/,
  );
  assert.match(notifyBlock, /https:\/\/registry\.npmjs\.org\/\$\{encodeURIComponent\(pkg\)\}\/latest/);
  assert.match(notifyBlock, /https:\/\/api\.github\.com\/repos\/\$\{repo\}\/dispatches/);
  assert.match(notifyBlock, /event_type:\s*"npm-mcp-published"/);

  // Extract and execute the POSIX ERE validation snippet from package job.
  const validateMatch = wf.match(
    /- name: Validate optional catalog dispatch target[\s\S]*?run: \|\n([\s\S]*?)\n\n\s+- uses: actions\/checkout/,
  );
  assert.ok(validateMatch, "Validate optional catalog dispatch target step not found");
  const validateScript = validateMatch[1].replace(/^ {10}/gm, "");

  for (const good of ["langlink-tech/ll-agent-key-management", "langlink-tech/.github", "a_1/b-2.3"]) {
    execFileSync("bash", ["-c", validateScript], {
      env: { ...process.env, NOTIFY_CATALOG_REPO: good },
      stdio: "pipe",
    });
  }
  for (const bad of ["not-a-repo", "a/b/c", "../evil", "langlink-tech/repo?x=1", "langlink-tech/bad repo", "org/.."]) {
    assert.throws(
      () =>
        execFileSync("bash", ["-c", validateScript], {
          env: { ...process.env, NOTIFY_CATALOG_REPO: bad },
          stdio: "pipe",
        }),
      `expected validation to reject ${bad}`,
    );
  }

  // Missing token in advisory step must exit 0 cleanly with a notice.
  const notifyRunMatch = notifyBlock.match(/run: \|\n([\s\S]*)$/);
  assert.ok(notifyRunMatch, "notify run block not found");
  const notifyScript = notifyRunMatch[1].replace(/^ {10}/gm, "");
  const out = execFileSync("bash", ["-c", notifyScript], {
    env: {
      ...process.env,
      NOTIFY_CATALOG_REPO: "langlink-tech/ll-agent-key-management",
      CATALOG_DISPATCH_TOKEN: "",
      PACKAGE_NAME: "@langlink/webcat-mcp",
      PACKAGE_VERSION: "0.2.1",
    },
    encoding: "utf8",
  });
  assert.match(out, /::notice::CATALOG_DISPATCH_TOKEN is not configured/);
});

test("reusable-hub-extension-publish.yml defaults to dry_run: true and validates slug + SHA", () => {
  const wf = read(".github/workflows/reusable-hub-extension-publish.yml");
  assert.match(wf, /dry_run:\n[\s\S]*?default:\s*true/);
  assert.match(wf, /--dry-run/);
  assert.match(wf, /\^\[a-z0-9\]\+\(-/);
  assert.match(wf, /\^\[0-9a-f\]\{40\}\$/);
});
