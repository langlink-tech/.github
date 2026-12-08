import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";

const root = path.resolve(import.meta.dirname, "..");

function walkFiles(dir, predicate = () => true) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, predicate));
    } else if (predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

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

function collectUses(node, acc = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectUses(item, acc);
  } else if (node && typeof node === "object") {
    if (typeof node.uses === "string") acc.push(node.uses);
    for (const val of Object.values(node)) collectUses(val, acc);
  }
  return acc;
}

test("all YAML files under .github/ and templates/ parse cleanly", () => {
  const yamlFiles = [
    ...walkFiles(path.join(root, ".github"), (f) => /\.(ya?ml)$/.test(f)),
    ...walkFiles(path.join(root, "templates"), (f) => /\.(ya?ml)$/.test(f)),
  ];
  assert.ok(yamlFiles.length >= 15, `expected >= 15 YAML files, found ${yamlFiles.length}`);
  for (const file of yamlFiles) {
    const parsed = parseYaml(file);
    assert.ok(parsed && typeof parsed === "object", `${path.relative(root, file)} parsed to empty/non-object`);
  }
});

test("reusable workflows pin external actions by 40-hex SHA and avoid relative ./ uses", () => {
  const workflowDir = path.join(root, ".github/workflows");
  const workflows = readdirSync(workflowDir)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => path.join(workflowDir, f));

  for (const wfPath of workflows) {
    const rel = path.relative(root, wfPath);
    const wf = parseYaml(wfPath);
    assert.ok(wf.permissions && typeof wf.permissions === "object", `${rel} must declare top-level permissions`);
    if (rel === ".github/workflows/reusable-node-quality.yml") {
      assert.deepEqual(wf.permissions, { contents: "read", packages: "read" });
    } else if (rel === ".github/workflows/reusable-tailscale-deploy.yml") {
      assert.deepEqual(wf.permissions, {
        contents: "read",
        "id-token": "write",
        packages: "read",
      });
    } else if (rel === ".github/workflows/reusable-remote-image-build.yml") {
      assert.deepEqual(wf.permissions, {
        contents: "read",
        "id-token": "write",
      });
    } else if (rel.includes("reusable-")) {
      assert.deepEqual(wf.permissions, { contents: "read" });
    }
    const usesList = collectUses(wf);
    for (const ref of usesList) {
      if (rel.includes("reusable-")) {
        assert.ok(!ref.startsWith("./"), `${rel} must not use relative action path: ${ref}`);
      }
      assert.match(ref, /@[0-9a-f]{40}$/, `${rel} action/workflow ref must pin a 40-char SHA: ${ref}`);
      assert.doesNotMatch(ref, /@main\b/, `${rel} must not reference @main: ${ref}`);
    }
  }
});

test("composite actions pin external uses by 40-hex SHA and are covered by dependabot", () => {
  const actionsDir = path.join(root, ".github/actions");
  const actionDirs = readdirSync(actionsDir).filter((d) =>
    statSync(path.join(actionsDir, d)).isDirectory(),
  );
  const dependabot = parseYaml(path.join(root, ".github/dependabot.yml"));
  const ghActionsEntry = dependabot.updates.find((u) => u["package-ecosystem"] === "github-actions");
  assert.ok(ghActionsEntry, ".github/dependabot.yml must configure github-actions");
  const dirs = new Set(ghActionsEntry.directories || []);

  for (const dir of actionDirs) {
    const actionYaml = path.join(actionsDir, dir, "action.yml");
    assert.ok(existsSync(actionYaml), `missing action.yml in ${dir}`);
    const parsed = parseYaml(actionYaml);
    assert.equal(parsed.runs?.using, "composite", `${dir}/action.yml must use composite`);
    const usesList = collectUses(parsed);
    for (const ref of usesList) {
      assert.match(ref, /@[0-9a-f]{40}$/, `${dir}/action.yml uses must pin 40-char SHA: ${ref}`);
    }
    if (usesList.length > 0) {
      assert.ok(
        dirs.has(`/.github/actions/${dir}`),
        `dependabot.yml must include /.github/actions/${dir}`,
      );
    }
  }
});

test("issue forms, labels.json, and issue-form-labels.yml stay consistent", () => {
  const labels = JSON.parse(readFileSync(path.join(root, ".github/labels.json"), "utf8"));
  assert.ok(Array.isArray(labels) && labels.length > 0);
  const labelNames = new Set();
  for (const label of labels) {
    assert.match(label.name, /^(kind|priority|area)\/[a-z0-9-]+$/);
    assert.match(label.color, /^[0-9A-Fa-f]{6}$/);
    assert.ok(typeof label.description === "string" && label.description.trim().length > 0);
    assert.ok(!labelNames.has(label.name), `duplicate label: ${label.name}`);
    labelNames.add(label.name);
  }

  const config = parseYaml(path.join(root, ".github/ISSUE_TEMPLATE/config.yml"));
  assert.equal(config.blank_issues_enabled, false);

  const mapperSource = readFileSync(path.join(root, ".github/workflows/issue-form-labels.yml"), "utf8");
  const templateDir = path.join(root, ".github/ISSUE_TEMPLATE");
  const forms = readdirSync(templateDir).filter((f) => f !== "config.yml" && /\.ya?ml$/.test(f));
  assert.ok(forms.length >= 3);

  for (const file of forms) {
    const form = parseYaml(path.join(templateDir, file));
    for (const staticLabel of form.labels || []) {
      assert.ok(labelNames.has(staticLabel), `${file} references unknown label ${staticLabel}`);
    }
    for (const field of form.body || []) {
      if (field.id === "area" && field.attributes?.options) {
        for (const opt of field.attributes.options) {
          assert.ok(labelNames.has(`area/${opt}`), `${file} area option '${opt}' missing in labels.json`);
          assert.ok(
            mapperSource.includes(`"area/${opt}"`),
            `issue-form-labels.yml missing area/${opt} mapping`,
          );
        }
      }
      if (field.id === "task-kind" && field.attributes?.options) {
        for (const opt of field.attributes.options) {
          assert.ok(labelNames.has(`kind/${opt}`), `${file} task-kind option '${opt}' missing in labels.json`);
          assert.ok(
            mapperSource.includes(`"kind/${opt}"`),
            `issue-form-labels.yml missing kind/${opt} mapping`,
          );
        }
      }
    }
  }
});

test("engineering-entry-standardization templates satisfy Taskfile and Renovate contracts", () => {
  const tplDir = path.join(root, "templates/engineering-entry-standardization");
  const expectedTasks = [
    "dev",
    "test",
    "lint",
    "typecheck",
    "build",
    "docker:config",
    "docker:up",
    "ci",
    "deploy",
  ];
  const taskfiles = readdirSync(tplDir).filter((f) => /^Taskfile\..+\.yml$/.test(f));
  assert.ok(taskfiles.length >= 4);
  for (const file of taskfiles) {
    const parsed = parseYaml(path.join(tplDir, file));
    assert.equal(String(parsed.version), "3", `${file} must use Taskfile version '3'`);
    for (const taskName of expectedTasks) {
      assert.ok(parsed.tasks?.[taskName], `${file} missing required task '${taskName}'`);
      assert.ok(
        Array.isArray(parsed.tasks[taskName].cmds) && parsed.tasks[taskName].cmds.length > 0,
        `${file} task '${taskName}' must define cmds`,
      );
    }
  }

  const renovate = JSON.parse(readFileSync(path.join(tplDir, "renovate.json"), "utf8"));
  assert.equal(renovate.timezone, "Asia/Shanghai");
  assert.equal(renovate.minimumReleaseAge, "10 days");
  assert.equal(renovate.automerge, false);
  assert.equal(renovate.dependencyDashboard, true);
});

test("docs, templates, and workflows never publish @main action examples or broken repo links", () => {
  const mdFiles = [
    path.join(root, "README.md"),
    path.join(root, "AGENTS.md"),
    path.join(root, ".github/pull_request_template.md"),
    ...walkFiles(path.join(root, "docs"), (f) => f.endsWith(".md")),
    ...walkFiles(path.join(root, "templates"), (f) => f.endsWith(".md")),
  ];

  const repoPathPattern = /`((?:docs|templates|\.github)\/[A-Za-z0-9_./-]+)`/g;
  const mdLinkPattern = /\[[^\]]+\]\(([^)#:\s][^)#\s]*)\)/g;

  for (const file of mdFiles) {
    const rel = path.relative(root, file);
    const content = readFileSync(file, "utf8");

    // No published uses: ...@main examples
    assert.doesNotMatch(
      content,
      /uses:\s*[^\s#]+@main\b/,
      `${rel} must not contain uses: ...@main example`,
    );

    // No machine-local paths or internal host names
    assert.doesNotMatch(
      content,
      /\/Users\/|\/home\/|tech-dept/,
      `${rel} must not contain machine-local or internal host paths`,
    );

    for (const m of content.matchAll(mdLinkPattern)) {
      const target = m[1];
      if (/^(https?:|mailto:)/.test(target)) continue;
      const resolved = path.resolve(path.dirname(file), target);
      assert.ok(existsSync(resolved), `${rel} has broken markdown link: ${target}`);
    }

    for (const m of content.matchAll(repoPathPattern)) {
      const target = m[1].replace(/\/$/, "");
      if (target.includes("*")) continue;
      // Cross-repo reference into langlink-tech/plunet-governance
      const lineStart = content.lastIndexOf("\n", m.index) + 1;
      const lineEnd = content.indexOf("\n", m.index);
      const line = content.slice(lineStart, lineEnd === -1 ? content.length : lineEnd);
      if (line.includes("plunet-governance")) continue;
      const resolved = path.join(root, target);
      assert.ok(existsSync(resolved), `${rel} references missing repo path: ${target}`);
    }
  }
});

test("issue-form-labels.yml script maps Task Type and Area at runtime and ignores blank values", async () => {
  const wf = parseYaml(path.join(root, ".github/workflows/issue-form-labels.yml"));
  const scriptSource = wf.jobs["apply-form-labels"].steps[0].with.script;

  async function runMapper(body) {
    const added = [];
    const logs = [];
    const context = {
      repo: { owner: "langlink-tech", repo: ".github" },
      issue: { number: 42 },
      payload: { issue: { body } },
    };
    const github = {
      rest: {
        issues: {
          async addLabels(params) {
            added.push(params);
          },
        },
      },
    };
    const core = {
      info(msg) {
        logs.push(msg);
      },
    };
    const fn = vm.runInNewContext(`(async (context, github, core) => {\n${scriptSource}\n})`, { RegExp });
    await fn(context, github, core);
    return { added, logs };
  }

  const engForm = parseYaml(path.join(root, ".github/ISSUE_TEMPLATE/03-engineering-task.yml"));
  const taskKinds = engForm.body.find((f) => f.id === "task-kind").attributes.options;
  const areas = engForm.body.find((f) => f.id === "area").attributes.options;

  for (const kind of taskKinds) {
    const res = await runMapper(`### Task Type\n\n${kind}\n\n### Area\n\ndevops\n`);
    assert.equal(res.added.length, 1);
    assert.deepEqual([...res.added[0].labels], [`kind/${kind}`, "area/devops"]);
  }
  for (const area of areas) {
    const res = await runMapper(`### Area\n\n${area}\n`);
    assert.equal(res.added.length, 1);
    assert.deepEqual([...res.added[0].labels], [`area/${area}`]);
  }
  const emptyRes = await runMapper("### Area\n\n<!-- comment -->\n_No response_\n");
  assert.equal(emptyRes.added.length, 0);
});

test("doc footprint stays within governance ratchet and retired docs remain absent", () => {
  for (const retired of [
    "docs/architecture.md",
    "docs/data-flow.md",
    "docs/workflow-config.md",
    "docs/workspace-optimization.md",
  ]) {
    assert.ok(!existsSync(path.join(root, retired)), `retired doc must remain deleted: ${retired}`);
  }

  const agentsSize = statSync(path.join(root, "AGENTS.md")).size;
  const readmeSize = statSync(path.join(root, "README.md")).size;
  const docFiles = walkFiles(path.join(root, "docs"), (f) => f.endsWith(".md"));
  const docsBytes = docFiles.reduce((sum, f) => sum + statSync(f).size, 0);

  assert.ok(agentsSize <= 700, `AGENTS.md (${agentsSize} B) exceeds 700 B budget`);
  assert.ok(readmeSize <= 2500, `README.md (${readmeSize} B) exceeds 2500 B budget`);
  assert.ok(docFiles.length <= 8, `expected <= 8 files in docs/, found ${docFiles.length}`);
  assert.ok(docsBytes <= 16500, `docs/ (${docsBytes} B) exceeds 16500 B budget`);
});
