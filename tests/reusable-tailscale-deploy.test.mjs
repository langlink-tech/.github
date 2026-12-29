// Run with: node --test tests/reusable-tailscale-deploy.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workflowPath = path.join(root, ".github/workflows/reusable-tailscale-deploy.yml");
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

function dedent(block) {
  const lines = block.split("\n");
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return lines.map((l) => l.slice(indent)).join("\n");
}

function between(source, start, end) {
  const found = source.indexOf(start);
  const to = source.indexOf(end, found);
  assert.ok(found !== -1 && to !== -1, `markers not found: ${start} .. ${end}`);
  const from = source.lastIndexOf("\n", found) + 1;
  return dedent(source.slice(from, to + end.length));
}

test("enforces least-privilege job isolation and zero GitHub Secrets", () => {
  const trigger = wf.on ?? wf.true;
  assert.ok(trigger?.workflow_call, "reusable-tailscale-deploy must define on.workflow_call");
  assert.equal(trigger.workflow_call.secrets, undefined, "reusable-tailscale-deploy must require zero GitHub Secrets");
  assert.deepEqual(wf.permissions, {
    contents: "read",
    "id-token": "write",
    packages: "read",
  });

  // Guardrail 2: prepare has NO id-token: write; deploy has environment + id-token: write
  const prepare = wf.jobs.prepare;
  const deploy = wf.jobs.deploy;
  assert.equal(prepare["runs-on"], "ubuntu-slim");
  assert.ok(prepare["timeout-minutes"] <= 15);
  assert.deepEqual(prepare.permissions, { contents: "read", packages: "read" });
  assert.equal(prepare.permissions["id-token"], undefined);
  assert.deepEqual(deploy.permissions, { "id-token": "write", packages: "read" });
  assert.equal(deploy.environment, "${{ inputs.environment }}");
  assert.equal(deploy.needs, "prepare");

  const resolveStep = prepare.steps.find((s) => s.id === "resolve_image");
  assert.ok(resolveStep && typeof resolveStep.run === "string");
  assert.doesNotMatch(resolveStep.run, /\bdocker\s+(login|buildx|pull|inspect|run|push)\b/, "prepare must resolve GHCR digest via OCI v2 without docker CLI");
  assert.match(resolveStep.run, /curl -fsSL -K -/, "token auth must pass via curl stdin config");
  assert.match(resolveStep.run, /curl -fsSI -K -/, "manifest HEAD auth must pass via curl stdin config");
  assert.doesNotMatch(resolveStep.run, /curl[^\n]*(-u\s|-H\s+["']Authorization)/, "never pass tokens on curl argv");
  assert.match(resolveStep.run, /x-access-token:/, "use x-access-token so [bot] actors work");
  assert.match(resolveStep.run, /sha256:\[0-9a-f\]\{64\}/);

  // Neither job runs actions/checkout
  for (const [jobName, job] of Object.entries(wf.jobs)) {
    for (const step of job.steps || []) {
      if (typeof step.uses === "string") {
        assert.doesNotMatch(step.uses, /^actions\/checkout@/, `${jobName} must not run actions/checkout`);
        assert.match(step.uses, /@[0-9a-f]{40}$/, `${jobName} action must pin 40-hex SHA: ${step.uses}`);
      }
    }
  }
});

test("uses verified Infisical OIDC and Tailscale actions with expected paths and flags", () => {
  const deploySteps = wf.jobs.deploy.steps;
  const infisicalSteps = deploySteps.filter(
    (s) => s.uses === "Infisical/secrets-action@d2e351f16c6ca20d17c85e6c992e04bdeb64e87d",
  );
  assert.equal(infisicalSteps.length, 2, "expected 2 Infisical OIDC fetch steps");
  for (const step of infisicalSteps) {
    assert.equal(step.with.method, "oidc");
    assert.equal(step.with["oidc-audience"], "${{ needs.prepare.outputs.infisical_domain }}");
    assert.equal(step.with["env-slug"], "prod");
  }
  const secretPaths = infisicalSteps.map((s) => s.with["secret-path"]);
  assert.deepEqual(secretPaths, [
    "/ci-cd/shared/tailscale",
    "/ci-cd/hosts/${{ needs.prepare.outputs.host_slug }}",
  ]);

  const tsStep = deploySteps.find(
    (s) => s.uses === "tailscale/github-action@064b10558093f38325e838ddea35486bdc6b1d5c",
  );
  assert.ok(tsStep, "expected pinned tailscale/github-action step");
  assert.equal(tsStep.with["oauth-client-id"], "${{ env.TAILSCALE_OAUTH_CLIENT_ID }}");
  assert.equal(tsStep.with["oauth-secret"], "${{ env.TAILSCALE_OAUTH_SECRET }}");
  assert.equal(tsStep.with.version, "1.86.2");
  assert.equal(tsStep.with.args, "--ssh");
});

test("SSH step unsets TAILSCALE_OAUTH_*, masks token, passes creds via stdin, and forbids git checkout --force", () => {
  const sshStep = wf.jobs.deploy.steps.find((s) => s.name === "Deploy to VPS via Tailscale SSH");
  assert.ok(sshStep && typeof sshStep.run === "string");
  const run = sshStep.run;

  // Guardrail 2: immediate unset of Tailscale OAuth credentials
  assert.match(run, /set -euo pipefail\nunset TAILSCALE_OAUTH_CLIENT_ID TAILSCALE_OAUTH_SECRET/);

  // Guardrail 3: mask github.token, stdin-only passing, remote docker logout trap
  assert.match(run, /echo "::add-mask::\$\{GHCR_TOKEN\}"/);
  assert.match(run, /printf 'GHCR_TOKEN=%q\\n' "\$\{GHCR_TOKEN\}"/);
  assert.doesNotMatch(run, /ssh[^\n]*GHCR_TOKEN/);
  assert.doesNotMatch(run, /ssh[^\n]*env\s+/);
  assert.match(run, /docker logout ghcr\.io >\/dev\/null 2>&1 \|\| true/);
  assert.match(run, /trap cleanup EXIT/);

  // Guardrail 1: locked deploy directory & GHCR prefix (with optional validated suffix)
  assert.match(run, /DEPLOY_DIR="\/opt\/tech-dept\/projects\/\$\{REPO_NAME\}"/);
  assert.match(run, /ghcr\\\.io\/\$\{REPO_LOWER\}\$\{IMAGE_NAME_SUFFIX\}@sha256:\[0-9a-f\]\{64\}/);

  // Guardrail 4: universal-auth login via env var (never --client-secret on argv)
  assert.match(run, /INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET="\$\{INFISICAL_CLIENT_SECRET\}"/);
  assert.match(run, /infisical login --method=universal-auth/);
  assert.doesNotMatch(workflowRaw, /--client-secret/);

  // Guardrail 5: no git checkout --force, no accept-new TOFU, supports deploy_script
  assert.doesNotMatch(workflowRaw, /git checkout --force/);
  assert.doesNotMatch(workflowRaw, /StrictHostKeyChecking\s+accept-new/);
  assert.match(run, /StrictHostKeyChecking yes/);
  assert.match(run, /bash "\$\{DEPLOY_SCRIPT\}" --ci --image "\$\{APP_IMAGE\}"/);
});

test("prepare validation script accepts valid inputs and rejects injection/traversal payloads", () => {
  const validateStep = wf.jobs.prepare.steps.find((s) => s.id === "validate");
  assert.ok(validateStep && typeof validateStep.run === "string");

  const validEnv = {
    PATH: process.env.PATH,
    GITHUB_SHA: "a".repeat(40),
    REPO_NAME: "gdrive-permission-governance",
    INPUT_HOST_SLUG: "sg-prod-01",
    INPUT_DEPLOY_SHA: "b".repeat(40),
    INPUT_ENV_SYNC_MODE: "infisical-export",
    INPUT_ENV_FILE: ".env.production",
    INPUT_DEPLOY_SCRIPT: "scripts/deploy.sh",
    INPUT_HEALTHCHECK_URL: "http://127.0.0.1:18990/api/health",
    INPUT_COMPOSE_FILES: "docker-compose.yml,docker-compose.prod.yml",
    INPUT_IMAGE_ENV_VAR: "APP_IMAGE",
    INPUT_IMAGE_NAME_SUFFIX: "-api",
    INPUT_TARGET_BRANCH: "main",
    INPUT_INFISICAL_IDENTITY_ID: "11111111-2222-3333-4444-555555555555",
    INPUT_INFISICAL_PROJECT_SLUG: "cicd-deploy-tech-prod",
    INPUT_INFISICAL_DOMAIN: "https://secrets.langlink.tech",
    INPUT_TAILSCALE_TAGS: "tag:ci-cd",
    WORKFLOW_RUN_HEAD_SHA: "",
  };

  function runValidate(overrides = {}) {
    const tmp = mkdtempSync(path.join(tmpdir(), "rtd-val-"));
    const outFile = path.join(tmp, "github_output");
    writeFileSync(outFile, "");
    execFileSync("bash", ["-euo", "pipefail", "-c", validateStep.run], {
      env: { ...validEnv, ...overrides, GITHUB_OUTPUT: outFile },
      encoding: "utf8",
      stdio: "pipe",
    });
    return readFileSync(outFile, "utf8");
  }

  const okOut = runValidate();
  assert.match(okOut, /host_slug=sg-prod-01/);
  assert.match(okOut, /image_name_suffix=-api/);
  assert.match(okOut, /target_branch=main/);
  assert.match(okOut, new RegExp(`deploy_sha=${"b".repeat(40)}`));
  const devOut = runValidate({ INPUT_TARGET_BRANCH: "dev", INPUT_IMAGE_NAME_SUFFIX: "" });
  assert.match(devOut, /target_branch=dev/);

  const managed = runValidate({ INPUT_ENV_SYNC_MODE: "infisical-agent", INPUT_DEPLOY_SCRIPT: "" });
  assert.match(managed, /^env_sync_mode=infisical-agent$/m);
  const managedTmpfs = runValidate({ INPUT_ENV_SYNC_MODE: "infisical-agent-tmpfs" });
  assert.match(managedTmpfs, /^env_sync_mode=infisical-agent-tmpfs$/m);
  const managedTmpfsNoScript = runValidate({ INPUT_ENV_SYNC_MODE: "infisical-agent-tmpfs", INPUT_DEPLOY_SCRIPT: "" });
  assert.match(managedTmpfsNoScript, /^env_sync_mode=infisical-agent-tmpfs$/m);
  assert.match(runValidate({ INPUT_ENV_SYNC_MODE: "existing-file" }), /^env_sync_mode=existing-file$/m);

  const badCases = [
    [{ INPUT_ENV_SYNC_MODE: "infisical-agent" }, /deploy_script/],
    [{ INPUT_HOST_SLUG: "../other" }, /host_slug/],
    [{ INPUT_HOST_SLUG: "SG_PROD" }, /host_slug/],
    [{ INPUT_DEPLOY_SHA: "not-a-sha" }, /deploy_sha/],
    [{ INPUT_ENV_SYNC_MODE: "overwrite" }, /env_sync_mode/],
    [{ INPUT_ENV_FILE: "../.env" }, /env_file/],
    [{ INPUT_ENV_FILE: "sub/.env" }, /env_file/],
    [{ INPUT_DEPLOY_SCRIPT: "../evil.sh" }, /deploy_script/],
    [{ INPUT_DEPLOY_SCRIPT: "/etc/passwd" }, /deploy_script/],
    [{ INPUT_DEPLOY_SCRIPT: "scripts/deploy.sh; id" }, /deploy_script/],
    [{ INPUT_HEALTHCHECK_URL: "http://169.254.169.254/latest/meta-data" }, /healthcheck_url/],
    [{ INPUT_HEALTHCHECK_URL: "https://127.0.0.1:8000/health" }, /healthcheck_url/],
    [{ INPUT_COMPOSE_FILES: "../docker-compose.yml" }, /compose_files/],
    [{ INPUT_COMPOSE_FILES: "docker-compose.yml;rm -rf /" }, /compose_files/],
    [{ INPUT_IMAGE_ENV_VAR: "bad_var" }, /image_env_var/],
    [{ INPUT_IMAGE_NAME_SUFFIX: "/other-repo" }, /image_name_suffix/],
    [{ INPUT_IMAGE_NAME_SUFFIX: "UPPER" }, /image_name_suffix/],
    [{ INPUT_TARGET_BRANCH: "feature/foo" }, /target_branch/],
    [{ INPUT_INFISICAL_IDENTITY_ID: "not-a-uuid" }, /infisical_identity_id/],
    [{ INPUT_TAILSCALE_TAGS: "invalid-tag" }, /tailscale_tags/],
    [{ REPO_NAME: "../escape" }, /Invalid repository name/],
  ];

  for (const [overrides, expectedErr] of badCases) {
    assert.throws(() => runValidate(overrides), expectedErr, `expected rejection for ${JSON.stringify(overrides)}`);
  }
});

test("SERVER_HOST_KEY strict pinning accepts valid keys and fails closed when empty or malformed", () => {
  const sshStep = wf.jobs.deploy.steps.find((s) => s.name === "Deploy to VPS via Tailscale SSH");
  const snippet = between(
    sshStep.run,
    "# Require host metadata from Infisical (strict pinning, no TOFU)",
    "chmod 600 ~/.ssh/config",
  );

  function runPin(envOverrides) {
    const home = mkdtempSync(path.join(tmpdir(), "rtd-ssh-"));
    execFileSync("bash", ["-euo", "pipefail", "-c", snippet], {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        SERVER_HOST: "vps-prod",
        SERVER_USER: "deploy",
        SERVER_HOST_KEY: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKey\r\n",
        ...envOverrides,
      },
      encoding: "utf8",
      stdio: "pipe",
    });
    return home;
  }

  const home1 = runPin({});
  assert.equal(
    readFileSync(path.join(home1, ".ssh/known_hosts"), "utf8"),
    "vps-prod ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKey\n",
  );
  assert.match(readFileSync(path.join(home1, ".ssh/config"), "utf8"), /StrictHostKeyChecking yes/);

  const home2 = runPin({ SERVER_HOST_KEY: "vps-prod ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKey" });
  assert.equal(
    readFileSync(path.join(home2, ".ssh/known_hosts"), "utf8"),
    "vps-prod ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleKey\n",
  );

  assert.throws(() => runPin({ SERVER_HOST_KEY: "" }), /Missing required host metadata/);
  assert.throws(() => runPin({ SERVER_HOST_KEY: "invalid-only-one-token" }), /Invalid SERVER_HOST_KEY/);
});

test("atomic .env export writes 0600 via .env.tmp and preserves previous .env on failure", () => {
  const sshStep = wf.jobs.deploy.steps.find((s) => s.name === "Deploy to VPS via Tailscale SSH");
  const envSnippet = between(
    sshStep.run,
    "# Atomic .env sync or existing-file verification",
    'export ENV_FILE="${ENV_FILE}"',
  );
  const syncBlock = envSnippet;

  const workdir = mkdtempSync(path.join(tmpdir(), "rtd-env-"));
  const binDir = path.join(workdir, "bin");
  execFileSync("mkdir", ["-p", binDir]);
  const envPath = path.join(workdir, ".env");
  writeFileSync(envPath, "OLD_SECRET=keep\n", { mode: 0o600 });

  const mockInfisical = path.join(binDir, "infisical");
  const wrapped = `
set -euo pipefail
ENV_TMP_FILE=""
cleanup() {
  if [ -n "\${ENV_TMP_FILE:-}" ]; then
    rm -f "\${ENV_TMP_FILE}"
  fi
}
trap cleanup EXIT
${syncBlock}
`;

  // 1. Failing infisical export must preserve OLD_SECRET and leave no .env.tmp
  writeFileSync(mockInfisical, "#!/bin/bash\necho PARTIAL=1\nexit 1\n", { mode: 0o755 });
  assert.throws(() =>
    execFileSync("bash", ["-c", wrapped], {
      env: {
        PATH: `${binDir}:${process.env.PATH}`,
        DEPLOY_DIR: workdir,
        ENV_SYNC_MODE: "infisical-export",
        ENV_FILE: ".env",
      },
      stdio: "pipe",
    }),
  );
  assert.equal(readFileSync(envPath, "utf8"), "OLD_SECRET=keep\n");
  assert.equal(existsSync(path.join(workdir, ".env.tmp")), false);

  // 2. Empty infisical export must fail and preserve OLD_SECRET
  writeFileSync(mockInfisical, "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  assert.throws(() =>
    execFileSync("bash", ["-c", wrapped], {
      env: {
        PATH: `${binDir}:${process.env.PATH}`,
        DEPLOY_DIR: workdir,
        ENV_SYNC_MODE: "infisical-export",
        ENV_FILE: ".env",
      },
      stdio: "pipe",
    }),
  );
  assert.equal(readFileSync(envPath, "utf8"), "OLD_SECRET=keep\n");
  assert.equal(existsSync(path.join(workdir, ".env.tmp")), false);

  // 3. Successful universal-auth login + infisical export (with .infisical.json projectId) atomically replaces .env.production with mode 0600
  writeFileSync(path.join(workdir, ".infisical.json"), JSON.stringify({ workspaceId: "proj-uuid-123" }));
  writeFileSync(
    mockInfisical,
    `#!/bin/bash
if [ "$1" = "login" ]; then
  [ "\${INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET:-}" = "super-secret" ] || exit 2
  echo "mock-jwt-token"
  exit 0
fi
if [ "$1" = "export" ]; then
  [ "\${INFISICAL_TOKEN:-}" = "mock-jwt-token" ] || exit 3
  [[ "$*" == *"--projectId proj-uuid-123"* ]] || exit 5
  echo "NEW_SECRET=fresh"
  exit 0
fi
exit 4
`,
    { mode: 0o755 },
  );
  execFileSync("bash", ["-c", wrapped], {
    env: {
      PATH: `${binDir}:${process.env.PATH}`,
      DEPLOY_DIR: workdir,
      ENV_SYNC_MODE: "infisical-export",
      ENV_FILE: ".env.production",
      INFISICAL_CLIENT_ID: "client-id-123",
      INFISICAL_CLIENT_SECRET: "super-secret",
      INFISICAL_API_URL: "https://secrets.langlink.tech/api",
    },
    stdio: "pipe",
  });
  const prodEnvPath = path.join(workdir, ".env.production");
  assert.equal(readFileSync(prodEnvPath, "utf8"), "NEW_SECRET=fresh\n");
  assert.equal(statSync(prodEnvPath).mode & 0o777, 0o600);
  assert.equal(existsSync(path.join(workdir, ".env.production.tmp")), false);
});

test("Agent deployments prove ownership without exporting or replacing the env file", (t) => {
  const run = wf.jobs.deploy.steps.find((s) => s.name === "Deploy to VPS via Tailscale SSH").run;
  const start = run.indexOf("# Verify Agent ownership");
  const end = run.indexOf('export ENV_FILE="${ENV_FILE}"', start);
  assert.ok(start > 0 && start < run.indexOf("git fetch --tags") && end > start);
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'agent-"check-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, ".env");
  const config = path.join(dir, "agent.yaml");
  const trace = path.join(dir, "operations");
  // Keep the temporary path out of executable source, even if it contains quotes.
  const configPath = 'Path("/etc/infisical/agent/agent.yaml")';
  assert.ok(run.slice(start, end).includes(configPath));
  const script = run.slice(start, end).replace(configPath, 'Path.cwd() / "agent.yaml"');
  function stub(name, body) {
    writeFileSync(path.join(dir, name), "#!/bin/bash\nset -eu\n" + body + "\n", { mode: 0o700 });
  }
  stub("systemctl", [
    'if [ "$1" = is-active ]; then test "$ACTIVE" = yes; exit; fi',
    'test "$1" = show',
    'echo "argv[]=/usr/bin/infisical agent start --config $UNIT_CONFIG --telemetry=false ;"',
  ].join("\n"));
  stub("git", [
    'echo "git $1" >> "$TRACE"',
    'case "$1" in',
    '  ls-tree) if [ "$TRACKED" = "$3" ]; then echo .env; fi ;;',
    '  rev-parse) echo "$DEPLOY_SHA" ;;',
    '  checkout) if [ "$LATE" = yes ]; then chmod 644 "$ENV_FILE"; fi ;;',
    'esac',
  ].join("\n"));
  stub("docker", 'echo "docker $1" >> "$TRACE"');
  stub("infisical", 'echo unexpected-export >> "$TRACE"; exit 1');
  const template = {
    "destination-path": target,
    "template-content": "{{ example }}",
    config: { "file-permission": "0600" },
  };
  const content = "SYNTHETIC=marker\n";
  writeFileSync(target, content, { mode: 0o600 });
  const inode = statSync(target).ino;
  function check({ templates = [template], options = {}, malformed = false, ok = false } = {}) {
    writeFileSync(trace, "");
    writeFileSync(config, malformed ? "templates: [PRIVATE_MARKER" : JSON.stringify({ templates }), { mode: 0o600 });
    const env = {
      PATH: dir + ":" + process.env.PATH, DEPLOY_DIR: dir, ENV_SYNC_MODE: "infisical-agent",
      DEPLOY_SHA: "a".repeat(40), TARGET_BRANCH: "main", ENV_FILE: ".env", GHCR_USERNAME: "stub",
      GHCR_TOKEN: "mock", APP_IMAGE: "offline", TRACE: trace, UNIT_CONFIG: config,
      ACTIVE: "yes", TRACKED: "no", LATE: "no", ...options,
    };
    const invoke = () => execFileSync("bash", ["-euo", "pipefail", "-s"], {
      cwd: dir, env, input: script, stdio: "pipe", encoding: "utf8",
    });
    if (ok) {
      assert.doesNotMatch(invoke(), /SYNTHETIC|PRIVATE_MARKER/);
      assert.match(readFileSync(trace, "utf8"), /git checkout/);
    } else {
      assert.throws(invoke, (err) => {
        assert.match(err.stderr, /Agent/);
        assert.doesNotMatch(err.stderr + err.stdout, /PRIVATE_MARKER|SYNTHETIC/);
        return true;
      });
      const calls = readFileSync(trace, "utf8");
      if (options.LATE === "yes") assert.match(calls, /git checkout/);
      else assert.doesNotMatch(calls, /git checkout|docker login/);
    }
    assert.doesNotMatch(readFileSync(trace, "utf8"), /unexpected-export/);
    assert.equal(readFileSync(target, "utf8"), content);
    assert.equal(statSync(target).ino, inode);
    if (ok) assert.equal(statSync(target).mode & 0o777, 0o600);
    assert.equal(existsSync(target + ".tmp"), false);
  }
  check({ ok: true });
  check({ options: { ACTIVE: "no" } });
  check({ options: { UNIT_CONFIG: config + ".bak" } });
  check({ templates: [] });
  check({ templates: [template, template] });
  check({ templates: [{ ...template, "destination-path": target + ".other" }] });
  check({ templates: [{ ...template, config: { "file-permission": "0644" } }] });
  check({ malformed: true });
  check({ options: { TRACKED: "HEAD" } });
  check({ options: { TRACKED: "a".repeat(40) } });
  check({ options: { ENV_FILE: ".absent" } });
  check({ templates: [{ ...template, "template-content": " " }] });
  chmodSync(config, 0o644);
  check();
  chmodSync(config, 0o600);
  check({ options: { LATE: "yes" } });
  check();
  chmodSync(target, 0o600);
  symlinkSync(target, path.join(dir, "link"));
  check({ options: { ENV_FILE: "link" }, templates: [{ ...template, "destination-path": path.join(dir, "link") }] });
  check({ ok: true });
});

test("Agent tmpfs deployments verify private raw template, strict JSON, and export SECRETS_JSON_FILE", (t) => {
  const run = wf.jobs.deploy.steps.find((s) => s.name === "Deploy to VPS via Tailscale SSH").run;
  const start = run.indexOf("# Verify Agent ownership");
  const end = run.indexOf('export ENV_FILE="${ENV_FILE}"', start);
  assert.ok(start > 0 && start < run.indexOf("git fetch --tags") && end > start);
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "agent-tmpfs-check-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repoName = "sample-app";
  const rawDir = path.join(dir, ".raw");
  const jsonDir = path.join(dir, repoName);
  mkdirSync(rawDir, { recursive: true, mode: 0o700 });
  mkdirSync(jsonDir, { recursive: true, mode: 0o700 });
  const rawPath = path.join(rawDir, `${repoName}.env`);
  const jsonPath = path.join(jsonDir, "app.json");
  const runtimeEnv = path.join(dir, ".env.runtime");
  const config = path.join(dir, "agent.yaml");
  const trace = path.join(dir, "operations");
  writeFileSync(runtimeEnv, "APP_PORT=3000\n", { mode: 0o644 });
  writeFileSync(rawPath, 'API_KEY="synthetic_marker"\n', { mode: 0o600 });
  writeFileSync(jsonPath, JSON.stringify({ API_KEY: "synthetic_marker" }), { mode: 0o640 });

  const mountsFile = path.join(dir, "mounts");
  writeFileSync(mountsFile, `tmpfs ${dir} tmpfs rw,nosuid,nodev 0 0\n`, { mode: 0o600 });
  const configPath = 'Path("/etc/infisical/agent/agent.yaml")';
  const mountsPath = 'Path("/proc/mounts")';
  const script = run
    .slice(start, end)
    .replaceAll(configPath, 'Path.cwd() / "agent.yaml"')
    .replaceAll(mountsPath, 'Path.cwd() / "mounts"')
    .replaceAll("/run/infisical-agent", dir)
    + '\nprintf "SECRETS_JSON_FILE=%s\\n" "${SECRETS_JSON_FILE:-}"\n';

  function stub(name, body) {
    writeFileSync(path.join(dir, name), "#!/bin/bash\nset -eu\n" + body + "\n", { mode: 0o700 });
  }
  stub("systemctl", [
    'if [ "$1" = is-active ]; then test "$ACTIVE" = yes; exit; fi',
    'test "$1" = show',
    'echo "argv[]=/usr/bin/infisical agent start --config $UNIT_CONFIG ${UNIT_EXTRA:---log-format plain --telemetry=false} ;"',
  ].join("\n"));
  stub("git", [
    'echo "git $1" >> "$TRACE"',
    'case "$1" in',
    '  ls-tree) if [ "$TRACKED" = "$3" ]; then echo .env.runtime; fi ;;',
    '  rev-parse) echo "$DEPLOY_SHA" ;;',
    '  checkout) ;;',
    'esac',
  ].join("\n"));
  stub("docker", 'echo "docker $1" >> "$TRACE"');
  stub("infisical", 'echo unexpected-export >> "$TRACE"; exit 1');

  const template = {
    "destination-path": rawPath,
    "template-content": "{{ example }}",
    config: { "file-permission": "0600" },
  };
  function check({ templates = [template], options = {}, ok = false } = {}) {
    writeFileSync(trace, "");
    writeFileSync(config, JSON.stringify({ templates }), { mode: 0o600 });
    const env = {
      PATH: dir + ":" + process.env.PATH,
      REPO_NAME: repoName,
      DEPLOY_DIR: dir,
      ENV_SYNC_MODE: "infisical-agent-tmpfs",
      DEPLOY_SHA: "a".repeat(40),
      TARGET_BRANCH: "main",
      ENV_FILE: ".env.runtime",
      GHCR_USERNAME: "stub",
      GHCR_TOKEN: "mock",
      APP_IMAGE: "offline",
      TRACE: trace,
      UNIT_CONFIG: config,
      ACTIVE: "yes",
      TRACKED: "no",
      ...options,
    };
    const invoke = () => execFileSync("bash", ["-euo", "pipefail", "-s"], {
      cwd: dir, env, input: script, stdio: "pipe", encoding: "utf8",
    });
    if (ok) {
      const out = invoke();
      assert.match(out, new RegExp(`SECRETS_JSON_FILE=${jsonPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
      assert.doesNotMatch(out, /synthetic_marker/);
      assert.match(readFileSync(trace, "utf8"), /git checkout/);
    } else {
      assert.throws(invoke, (err) => {
        assert.match(err.stderr, /Agent/);
        assert.doesNotMatch(err.stderr + err.stdout, /synthetic_marker/);
        return true;
      });
    }
    assert.doesNotMatch(readFileSync(trace, "utf8"), /unexpected-export/);
  }

  check({ ok: true });
  check({ options: { ACTIVE: "no" } });
  check({ options: { TRACKED: "HEAD" } });
  check({ options: { UNIT_EXTRA: "--config /tmp/override.yaml" } });
  chmodSync(rawPath, 0o644);
  check();
  chmodSync(rawPath, 0o600);
  chmodSync(jsonPath, 0o644);
  check();
  chmodSync(jsonPath, 0o650);
  check();
  chmodSync(jsonPath, 0o640);
  // Fail closed when /proc/mounts is absent.
  rmSync(mountsFile);
  check();
  // Fail closed when .raw is backed by persistent storage even if JSON dir is tmpfs.
  writeFileSync(mountsFile, `tmpfs ${dir} tmpfs rw 0 0\n/dev/vda1 ${rawDir} ext4 rw 0 0\n`, { mode: 0o600 });
  check();
  writeFileSync(mountsFile, `tmpfs ${dir} tmpfs rw,nosuid,nodev 0 0\n`, { mode: 0o600 });
  writeFileSync(jsonPath, '{"API_KEY":"synthetic_marker"', { mode: 0o640 });
  check();
  writeFileSync(jsonPath, "{}", { mode: 0o640 });
  check();
  writeFileSync(jsonPath, JSON.stringify({ API_KEY: "synthetic_marker" }), { mode: 0o640 });
  const linkJson = path.join(dir, "app-link.json");
  symlinkSync(jsonPath, linkJson);
  rmSync(jsonPath);
  symlinkSync(linkJson, jsonPath);
  check();
});
