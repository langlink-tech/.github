// Run with: node --test tests/reusable-hub-extension-publish.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workflowPath = path.join(root, ".github/workflows/reusable-hub-extension-publish.yml");
const workflowRaw = readFileSync(workflowPath, "utf8");

function parseYaml(filePath) {
  const out = execFileSync(
    "python3",
    [
      "-c",
      "import json, sys, yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1], encoding='utf-8'))))",
      filePath,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(out);
}

const wf = parseYaml(workflowPath);

test("enforces zero GitHub Secrets, non-secret Infisical inputs, and id-token: write ONLY on publish", () => {
  const trigger = wf.on ?? wf.true;
  assert.ok(trigger?.workflow_call, "reusable-hub-extension-publish must define on.workflow_call");
  assert.equal(
    trigger.workflow_call.secrets,
    undefined,
    "reusable-hub-extension-publish must require zero GitHub Secrets",
  );
  assert.doesNotMatch(workflowRaw, /\$\{\{\s*secrets\./, "workflow must not reference ${{ secrets.* }}");

  const inputs = trigger.workflow_call.inputs;
  assert.equal(inputs.infisical_identity_id.required, true);
  assert.equal(inputs.infisical_identity_id.type, "string");
  assert.equal(inputs.infisical_project_slug.default, "cicd-release-hub-publish");
  assert.equal(inputs.infisical_domain.default, "https://secrets.langlink.tech");
  assert.equal(inputs.infisical_env_slug.default, "prod");
  assert.equal(inputs.infisical_ci_read_secret_path.default, "/ci-cd/shared/github-app-ci-read");
  assert.equal(inputs.infisical_r2_secret_path.default, "/ci-cd/shared/release-r2");
  assert.equal(inputs.dry_run.default, true);

  // Top-level and package job must NOT have id-token: write
  assert.deepEqual(wf.permissions, { contents: "read" });
  assert.deepEqual(wf.jobs.package.permissions, { contents: "read" });
  assert.equal(wf.jobs.package.permissions["id-token"], undefined);

  // Publish job gets actions: read + contents: read + id-token: write + packages: read and deployment environment
  assert.deepEqual(wf.jobs.publish.permissions, {
    actions: "read",
    contents: "read",
    "id-token": "write",
    packages: "read",
  });
  assert.equal(wf.jobs.publish.environment, "${{ inputs.environment }}");
  assert.equal(wf.jobs.publish.needs, "package");

  // All action uses must be pinned to 40-char lowercase SHAs
  for (const [jobName, job] of Object.entries(wf.jobs)) {
    for (const step of job.steps || []) {
      if (typeof step.uses === "string") {
        assert.match(step.uses, /@[0-9a-f]{40}$/, `${jobName} action must pin 40-hex SHA: ${step.uses}`);
      }
    }
  }
});

test("uses pinned Infisical OIDC actions, scrubs CI-read key before checkout, and skips R2 fetch on dry_run", () => {
  const steps = wf.jobs.publish.steps;
  const infisicalSha = "Infisical/secrets-action@d2e351f16c6ca20d17c85e6c992e04bdeb64e87d";
  const infisicalSteps = steps.filter((s) => s.uses === infisicalSha);
  assert.equal(infisicalSteps.length, 2, "expected 2 pinned Infisical/secrets-action steps");

  const [ciReadStep, r2Step] = infisicalSteps;
  for (const step of infisicalSteps) {
    assert.equal(step.with.method, "oidc");
    assert.equal(step.with["identity-id"], "${{ inputs.infisical_identity_id }}");
    assert.equal(step.with["oidc-audience"], "${{ inputs.infisical_domain }}");
    assert.equal(step.with.domain, "${{ inputs.infisical_domain }}");
    assert.equal(step.with["project-slug"], "${{ inputs.infisical_project_slug }}");
    assert.equal(step.with["env-slug"], "${{ inputs.infisical_env_slug }}");
  }
  assert.equal(ciReadStep.with["secret-path"], "${{ inputs.infisical_ci_read_secret_path }}");
  assert.equal(ciReadStep.if, undefined);
  assert.equal(r2Step.with["secret-path"], "${{ inputs.infisical_r2_secret_path }}");
  assert.equal(r2Step.if, "${{ !inputs.dry_run }}", "dry-run must skip R2 secret fetch");

  // GitHub App token uses vars + env (not secrets)
  const appTokenIdx = steps.findIndex(
    (s) => s.uses === "actions/create-github-app-token@f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc",
  );
  assert.ok(appTokenIdx > steps.indexOf(ciReadStep), "App token step must follow CI-read Infisical fetch");
  const appTokenStep = steps[appTokenIdx];
  assert.equal(appTokenStep.with["client-id"], "${{ vars.LANGLINK_CI_READ_CLIENT_ID }}");
  assert.equal(appTokenStep.with["private-key"], "${{ env.LANGLINK_CI_READ_APP_PRIVATE_KEY }}");

  // Scrubbing step must run immediately after App token generation and before release-hub checkout/scripts
  const scrubIdx = steps.findIndex(
    (s) => typeof s.run === "string" && s.run.includes('LANGLINK_CI_READ_APP_PRIVATE_KEY=" >> "${GITHUB_ENV}"'),
  );
  const checkoutIdx = steps.findIndex(
    (s) => typeof s.uses === "string" && s.uses.startsWith("actions/checkout@"),
  );
  const dryRunIdx = steps.findIndex((s) => s.name === "Dry-run Hub publication contract");
  const publishIdx = steps.findIndex((s) => s.name === "Publish unpacked extension to Hub");

  assert.ok(scrubIdx > appTokenIdx, "must scrub LANGLINK_CI_READ_APP_PRIVATE_KEY after token generation");
  assert.ok(scrubIdx < checkoutIdx, "must scrub LANGLINK_CI_READ_APP_PRIVATE_KEY before release-hub checkout");
  assert.ok(scrubIdx < dryRunIdx, "must scrub LANGLINK_CI_READ_APP_PRIVATE_KEY before release-hub scripts");
  assert.ok(dryRunIdx < steps.indexOf(r2Step), "dry-run must execute before fetching R2 credentials");
  assert.ok(steps.indexOf(r2Step) < publishIdx, "R2 fetch must execute before publish step");

  // Publish step passes GITHUB_TOKEN and RELEASE_HUB_REF for runner publisher invocation verification
  // and consumes R2 credentials from GITHUB_ENV (never secrets.* or steps[*].env env.*)
  const publishStep = steps[publishIdx];
  assert.equal(publishStep.if, "${{ !inputs.dry_run }}");
  assert.equal(publishStep.env.GITHUB_TOKEN, "${{ github.token }}");
  assert.equal(publishStep.env.RELEASE_HUB_REF, "${{ inputs.release_hub_ref }}");
  assert.match(publishStep.run, /RELEASE_R2_ACCOUNT_ID/);
  assert.match(publishStep.run, /RELEASE_R2_ACCESS_KEY_ID/);
  assert.match(publishStep.run, /RELEASE_R2_SECRET_ACCESS_KEY/);
  for (const job of Object.values(wf.jobs || {})) {
    for (const step of job.steps || []) {
      for (const [k, v] of Object.entries(step.env || {})) {
        assert.doesNotMatch(
          String(v),
          /\$\{\{[^}]*\benv\./,
          `step '${step.name}' env.${k} must not reference env.* context (GitHub Actions rejects it)`,
        );
      }
    }
  }
});

test("validate step uses POSIX ERE (no PCRE) and accepts/rejects inputs accurately", () => {
  const validateStep = wf.jobs.package.steps.find((s) => s.id === "validate");
  assert.ok(validateStep && typeof validateStep.run === "string");
  assert.doesNotMatch(validateStep.run, /\(\?:/, "bash =~ validation must use POSIX ERE, not PCRE (?:...)");

  const validEnv = {
    PATH: process.env.PATH,
    PRODUCT_SLUG: "webcat-chrome-ext",
    RELEASE_HUB_REF: "a".repeat(40),
    INFISICAL_IDENTITY_ID: "11111111-2222-3333-4444-555555555555",
    INFISICAL_PROJECT_SLUG: "cicd-release-hub-publish",
    INFISICAL_DOMAIN: "https://secrets.langlink.tech",
    INFISICAL_ENV_SLUG: "prod",
    INFISICAL_CI_READ_SECRET_PATH: "/ci-cd/shared/github-app-ci-read",
    INFISICAL_R2_SECRET_PATH: "/ci-cd/shared/release-r2",
  };

  function runValidate(overrides = {}) {
    execFileSync("bash", ["-euo", "pipefail", "-c", validateStep.run], {
      env: { ...validEnv, ...overrides },
      encoding: "utf8",
      stdio: "pipe",
    });
  }

  // Valid cases: multi-segment and single-segment slugs
  assert.doesNotThrow(() => runValidate());
  assert.doesNotThrow(() => runValidate({ PRODUCT_SLUG: "webcat", INFISICAL_ENV_SLUG: "staging" }));

  const badCases = [
    [{ PRODUCT_SLUG: "Bad_Slug" }, /product_slug/],
    [{ PRODUCT_SLUG: "-leading" }, /product_slug/],
    [{ PRODUCT_SLUG: "trailing-" }, /product_slug/],
    [{ PRODUCT_SLUG: "double--dash" }, /product_slug/],
    [{ RELEASE_HUB_REF: "not-a-sha" }, /release_hub_ref/],
    [{ RELEASE_HUB_REF: "A".repeat(40) }, /release_hub_ref/],
    [{ INFISICAL_IDENTITY_ID: "not-a-uuid" }, /infisical_identity_id/],
    [{ INFISICAL_PROJECT_SLUG: "Bad_Project" }, /infisical_project_slug/],
    [{ INFISICAL_PROJECT_SLUG: "../escape" }, /infisical_project_slug/],
    [{ INFISICAL_DOMAIN: "http://secrets.langlink.tech" }, /infisical_domain/],
    [{ INFISICAL_DOMAIN: "https://secrets.langlink.tech/api" }, /infisical_domain/],
    [{ INFISICAL_DOMAIN: "https://user:pass@secrets.langlink.tech" }, /infisical_domain/],
    [{ INFISICAL_ENV_SLUG: "PROD" }, /infisical_env_slug/],
    [{ INFISICAL_CI_READ_SECRET_PATH: "relative/path" }, /infisical_ci_read_secret_path/],
    [{ INFISICAL_CI_READ_SECRET_PATH: "/ci-cd/../secret" }, /infisical_ci_read_secret_path/],
    [{ INFISICAL_CI_READ_SECRET_PATH: "/" }, /infisical_ci_read_secret_path/],
    [{ INFISICAL_R2_SECRET_PATH: "ci-cd/shared/release-r2" }, /infisical_r2_secret_path/],
    [{ INFISICAL_R2_SECRET_PATH: "/ci-cd/shared/release-r2/" }, /infisical_r2_secret_path/],
    [{ INFISICAL_R2_SECRET_PATH: "/ci-cd/../../etc" }, /infisical_r2_secret_path/],
  ];

  for (const [overrides, expectedErr] of badCases) {
    assert.throws(() => runValidate(overrides), expectedErr, `expected rejection for ${JSON.stringify(overrides)}`);
  }
});

test("verify step accepts CalVer YYYY.M.N and SemVer without leading zeros and rejects leading zeros", () => {
  const verifyStep = wf.jobs.package.steps.find((s) => s.id === "verify");
  assert.ok(verifyStep && typeof verifyStep.run === "string");
  assert.match(verifyStep.run, /CalVer YYYY\.M\.N or SemVer X\.Y\.Z without leading zeros/);
  const regexMatch = verifyStep.run.match(/assert\.match\(\s*String\(manifest\.version\),\s*(\/[^/]+\/u)/);
  assert.ok(regexMatch, "verify step must match manifest.version with a regex");
  const versionRe = new RegExp(regexMatch[1].slice(1, -2), "u");
  for (const ok of ["2026.12.1", "2027.1.1", "0.9.9", "1.0.62"]) {
    assert.match(ok, versionRe, `expected valid extension version ${ok}`);
  }
  for (const bad of ["2027.01.1", "1.231206", "01.2.3", "v2026.12.1"]) {
    assert.doesNotMatch(bad, versionRe, `expected invalid extension version ${bad}`);
  }
});
