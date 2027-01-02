import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const workflows = [
  {
    name: "reusable-standards-guard.yml",
    text: readFileSync(path.join(repoRoot, ".github/workflows/reusable-standards-guard.yml"), "utf8"),
  },
  {
    name: "reusable-pr-guards-bundle.yml",
    text: readFileSync(path.join(repoRoot, ".github/workflows/reusable-pr-guards-bundle.yml"), "utf8"),
  },
];

function extractReleaseMetadataScript(workflowText, wfName) {
  const marker = "- name: Validate release metadata against pushed tag";
  const start = workflowText.indexOf(marker);
  assert.notEqual(start, -1, `${wfName}: release metadata step must exist`);
  const pyStart = workflowText.indexOf("python3 -I - <<'PY'\n", start);
  assert.notEqual(pyStart, -1, `${wfName}: python3 -I heredoc start must exist`);
  const codeStart = pyStart + "python3 -I - <<'PY'\n".length;
  const pyEnd = workflowText.indexOf("\n          PY", codeStart);
  assert.notEqual(pyEnd, -1, `${wfName}: python heredoc end must exist`);
  return workflowText
    .slice(codeStart, pyEnd)
    .split("\n")
    .map((line) => (line.startsWith("          ") ? line.slice(10) : line))
    .join("\n");
}

function runCheck(
  script,
  cwd,
  {
    tag,
    manifestPath,
    changelogPath = "",
    allowMonorepo = "true",
    scheme = "auto",
  },
) {
  return spawnSync("python3", ["-I", "-c", script], {
    cwd,
    env: {
      PATH: process.env.PATH,
      TAG_NAME: tag,
      ALLOW_MONOREPO: allowMonorepo,
      VERSION_SCHEME: scheme,
      RELEASE_MANIFEST_PATH: manifestPath,
      RELEASE_CHANGELOG_PATH: changelogPath,
    },
    encoding: "utf8",
  });
}

function withTempRepo(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), "release-meta-guard-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("both workflows declare optional release metadata inputs and pass them via env without interpolation in run", () => {
  const scripts = workflows.map(({ name, text }) => {
    assert.match(text, /release_manifest_path:\n[\s\S]*?default: ""/);
    assert.match(text, /release_changelog_path:\n[\s\S]*?default: ""/);
    assert.match(
      text,
      /- name: Checkout repository for release metadata check\n\s+if: \$\{\{ inputs\.release_manifest_path != '' \}\}\n\s+uses: actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7\.0\.1\n\s+with:\n\s+persist-credentials: false/,
    );
    assert.match(
      text,
      /- name: Validate release metadata against pushed tag\n\s+if: \$\{\{ inputs\.release_manifest_path != '' \|\| inputs\.release_changelog_path != '' \}\}[\s\S]*?run: \|\n\s+python3 -I - <<'PY'/,
    );
    assert.match(
      text,
      /RELEASE_MANIFEST_PATH: \$\{\{ inputs\.release_manifest_path \}\}/,
    );
    assert.match(
      text,
      /RELEASE_CHANGELOG_PATH: \$\{\{ inputs\.release_changelog_path \}\}/,
    );
    const script = extractReleaseMetadataScript(text, name);
    assert.doesNotMatch(script, /\$\{\{/, `${name}: script body must not interpolate GitHub expressions`);
    return script;
  });
  assert.equal(scripts[0], scripts[1], "both workflows must keep release metadata validator scripts in sync");
});

test("release metadata validation passes for package.json, app.json5, pyproject.toml, monorepo tags, and non-empty changelog", () => {
  withTempRepo((dir) => {
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "web", version: "2027.1.5" }));
    writeFileSync(
      path.join(dir, "app.json5"),
      `{
        // HarmonyOS app manifest
        app: {
          bundleName: 'com.langlink.podpilot',
          versionName: "2027.1.5",
          versionCode: 202701005, // meets floor
        },
      }`,
    );
    writeFileSync(
      path.join(dir, "pyproject.toml"),
      `[project]\nname = "demo"\nversion = "1.2.3"\n`,
    );
    writeFileSync(
      path.join(dir, "CHANGELOG.md"),
      [
        "# Changelog",
        "",
        "```md",
        "## 2027.1.5",
        "```",
        "",
        "## [v2027.1.5] - 2027-01-05",
        "- Shipped release metadata guard.",
        "",
        "## 1.2.3: Initial release",
        "- First package release.",
        "",
      ].join("\n"),
    );

    for (const { name, text } of workflows) {
      const script = extractReleaseMetadataScript(text, name);
      for (const tc of [
        { tag: "v2027.1.5", manifestPath: "package.json", changelogPath: "CHANGELOG.md", scheme: "calver" },
        { tag: "viewer-v2027.1.5", manifestPath: "app.json5", changelogPath: "CHANGELOG.md", scheme: "calver" },
        { tag: "@langlink-tech/web@1.2.3", manifestPath: "pyproject.toml", changelogPath: "CHANGELOG.md", scheme: "semver" },
        { tag: "v1.2.3", manifestPath: "pyproject.toml", scheme: "semver" },
      ]) {
        const res = runCheck(script, dir, tc);
        assert.equal(res.status, 0, `${name} failed ${JSON.stringify(tc)}: ${res.stderr}`);
      }
    }
  });
});

test("release metadata validation fails on tag mismatch, versionCode below floor, empty/missing changelog, and path traversal", () => {
  withTempRepo((dir) => {
    const outsideDir = mkdtempSync(path.join(tmpdir(), "release-meta-outside-"));
    try {
      const outsidePath = path.join(outsideDir, "outside.json");
      writeFileSync(outsidePath, JSON.stringify({ version: "2027.1.5" }));
      writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: "2027.1.5" }));
      writeFileSync(
        path.join(dir, "app.json5"),
        `{ app: { versionName: "2027.1.5", versionCode: 202701004 } }`,
      );
      writeFileSync(
        path.join(dir, "CHANGELOG.md"),
        [
          "# Changelog",
          "",
          "## 2027.1.5",
          "",
          "## 2027.1.4",
          "- Previous release.",
          "",
          "```md",
          "## 2027.1.6",
          "- Fenced heading should not count.",
          "```",
          "",
        ].join("\n"),
      );
      writeFileSync(path.join(dir, "pkg-missing-heading.json"), JSON.stringify({ version: "2027.1.6" }));
      symlinkSync(outsidePath, path.join(dir, "link-outside.json"));

      const relTraversal = path.relative(dir, outsidePath);
      assert.ok(relTraversal.startsWith(".."), "traversal test path must escape repo root");

      for (const { name, text } of workflows) {
        const script = extractReleaseMetadataScript(text, name);

        const mismatch = runCheck(script, dir, { tag: "v2027.1.4", manifestPath: "package.json" });
        assert.notEqual(mismatch.status, 0, `${name}: expected tag mismatch failure`);
        assert.match(mismatch.stderr, /tag version mismatch/);

        const lowCode = runCheck(script, dir, { tag: "v2027.1.5", manifestPath: "app.json5", scheme: "calver" });
        assert.notEqual(lowCode.status, 0, `${name}: expected versionCode floor failure`);
        assert.match(lowCode.stderr, /below CalVer floor/);

        const emptyChangelog = runCheck(script, dir, {
          tag: "v2027.1.5",
          manifestPath: "package.json",
          changelogPath: "CHANGELOG.md",
        });
        assert.notEqual(emptyChangelog.status, 0, `${name}: expected empty changelog failure`);
        assert.match(emptyChangelog.stderr, /empty changelog section/);

        const missingHeading = runCheck(script, dir, {
          tag: "v2027.1.6",
          manifestPath: "pkg-missing-heading.json",
          changelogPath: "CHANGELOG.md",
        });
        assert.notEqual(missingHeading.status, 0, `${name}: expected missing heading failure`);
        assert.match(missingHeading.stderr, /missing changelog heading/);

        const traversal = runCheck(script, dir, { tag: "v2027.1.5", manifestPath: "../outside.json" });
        assert.notEqual(traversal.status, 0, `${name}: expected path traversal failure`);
        assert.match(traversal.stderr, /escapes repository root/);

        const absPath = runCheck(script, dir, { tag: "v2027.1.5", manifestPath: outsidePath });
        assert.notEqual(absPath.status, 0, `${name}: expected absolute path failure`);
        assert.match(absPath.stderr, /must be a repo-relative path/);

        const symlinkEscape = runCheck(script, dir, { tag: "v2027.1.5", manifestPath: "link-outside.json" });
        assert.notEqual(symlinkEscape.status, 0, `${name}: expected symlink escape failure`);
        assert.match(symlinkEscape.stderr, /escapes repository root/);

        const changelogTraversal = runCheck(script, dir, {
          tag: "v2027.1.5",
          manifestPath: "package.json",
          changelogPath: "../CHANGELOG.md",
        });
        assert.notEqual(changelogTraversal.status, 0, `${name}: expected changelog traversal failure`);
        assert.match(changelogTraversal.stderr, /escapes repository root/);
      }
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});

test("release metadata validation checks versionCode int32 and seq <= 999 bounds", () => {
  withTempRepo((dir) => {
    mkdirSync(path.join(dir, "sub"), { recursive: true });
    writeFileSync(
      path.join(dir, "sub/over-int32.json5"),
      `{ app: { versionName: "2027.1.5", versionCode: 2147483648 } }`,
    );
    writeFileSync(
      path.join(dir, "sub/over-seq.json5"),
      `{ app: { versionName: "2027.1.1000", versionCode: 202702000 } }`,
    );
    for (const { name, text } of workflows) {
      const script = extractReleaseMetadataScript(text, name);
      const overInt32 = runCheck(script, dir, { tag: "v2027.1.5", manifestPath: "sub/over-int32.json5", scheme: "calver" });
      assert.notEqual(overInt32.status, 0);
      assert.match(overInt32.stderr, /exceeds int32 maximum/);

      const overSeq = runCheck(script, dir, { tag: "v2027.1.1000", manifestPath: "sub/over-seq.json5", scheme: "calver" });
      assert.notEqual(overSeq.status, 0);
      assert.match(overSeq.stderr, /exceeds maximum 999/);
    }
  });
});

test("release metadata validation enforces changelog-requires-manifest, positive int32 versionCode for SemVer, linked Keep-a-Changelog headings, and rejects legacy YMD tags", () => {
  withTempRepo((dir) => {
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: "2026.1.5" }));
    writeFileSync(path.join(dir, "semver-ok.json5"), `{ app: { versionName: "1.2.3", versionCode: 100 } }`);
    writeFileSync(path.join(dir, "semver-zero.json5"), `{ app: { versionName: "1.2.3", versionCode: 0 } }`);
    writeFileSync(path.join(dir, "semver-neg.json5"), `{ app: { versionName: "1.2.3", versionCode: -1 } }`);
    writeFileSync(path.join(dir, "semver-over.json5"), `{ app: { versionName: "1.2.3", versionCode: 2147483648 } }`);
    writeFileSync(path.join(dir, "calver-ok.json"), JSON.stringify({ version: "2027.1.5" }));
    writeFileSync(path.join(dir, "bad-suffix.json"), JSON.stringify({ version: "1.2.3" }));
    writeFileSync(
      path.join(dir, "CHANGELOG.md"),
      [
        "# Changelog",
        "",
        "## [1.2.3](https://example.com/compare/v1.2.2...v1.2.3) - 2027-01-05",
        "- Added release metadata guard.",
        "",
        "## [v2027.1.5](https://example.com/compare/v2027.1.4...v2027.1.5)",
        "- CalVer release entry.",
        "",
      ].join("\n"),
    );
    writeFileSync(
      path.join(dir, "CHANGELOG_EXTRA.md"),
      [
        "# Changelog",
        "",
        "## [1.2.3]extra",
        "- Should not match.",
        "",
      ].join("\n"),
    );

    for (const { name, text } of workflows) {
      const script = extractReleaseMetadataScript(text, name);

      // Fix 1: release_changelog_path requires release_manifest_path
      const noManifest = runCheck(script, dir, {
        tag: "v2027.1.5",
        manifestPath: "",
        changelogPath: "CHANGELOG.md",
      });
      assert.notEqual(noManifest.status, 0, `${name}: expected error when changelog set without manifest`);
      assert.match(noManifest.stderr, /release_changelog_path requires release_manifest_path/);

      // Fix 2: positive int32 versionCode enforced for SemVer too
      const semverOk = runCheck(script, dir, { tag: "v1.2.3", manifestPath: "semver-ok.json5", scheme: "semver" });
      assert.equal(semverOk.status, 0, `${name}: expected SemVer versionCode 100 to pass: ${semverOk.stderr}`);

      for (const [file, pattern] of [
        ["semver-zero.json5", /must be a positive integer >= 1/],
        ["semver-neg.json5", /must be a positive integer >= 1/],
        ["semver-over.json5", /exceeds int32 maximum/],
      ]) {
        const res = runCheck(script, dir, { tag: "v1.2.3", manifestPath: file, scheme: "semver" });
        assert.notEqual(res.status, 0, `${name}: expected failure for ${file}`);
        assert.match(res.stderr, pattern);
      }

      // Fix 3: Keep-a-Changelog linked headings pass, trailing suffix fails
      const linkedSemver = runCheck(script, dir, {
        tag: "v1.2.3",
        manifestPath: "semver-ok.json5",
        changelogPath: "CHANGELOG.md",
        scheme: "semver",
      });
      assert.equal(linkedSemver.status, 0, `${name}: expected linked SemVer heading to pass: ${linkedSemver.stderr}`);

      const linkedCalver = runCheck(script, dir, {
        tag: "v2027.1.5",
        manifestPath: "calver-ok.json",
        changelogPath: "CHANGELOG.md",
        scheme: "calver",
      });
      assert.equal(linkedCalver.status, 0, `${name}: expected linked CalVer heading to pass: ${linkedCalver.stderr}`);

      const extraSuffix = runCheck(script, dir, {
        tag: "v1.2.3",
        manifestPath: "bad-suffix.json",
        changelogPath: "CHANGELOG_EXTRA.md",
        scheme: "semver",
      });
      assert.notEqual(extraSuffix.status, 0, `${name}: expected [1.2.3]extra to fail`);
      assert.match(extraSuffix.stderr, /missing changelog heading/);

      // Fix 4: legacy YMD milestone tag rejected explicitly in auto mode
      const legacy = runCheck(script, dir, {
        tag: "v2026.01.05",
        manifestPath: "package.json",
        scheme: "auto",
      });
      assert.notEqual(legacy.status, 0, `${name}: expected legacy YMD tag failure`);
      assert.match(
        legacy.stderr,
        /legacy milestone tag 'v2026\.01\.05' \(vYYYY\.MM\.DD\(\.N\)\) is not supported with release_manifest_path/,
      );
    }
  });
});

test("release metadata validation ignores shadowed stdlib modules in repo root via python3 -I", () => {
  withTempRepo((dir) => {
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: "2027.1.5" }));
    writeFileSync(
      path.join(dir, "json.py"),
      `raise RuntimeError("shadowed json imported")\n`,
    );
    for (const { name, text } of workflows) {
      const script = extractReleaseMetadataScript(text, name);
      const res = runCheck(script, dir, { tag: "v2027.1.5", manifestPath: "package.json", scheme: "calver" });
      assert.equal(res.status, 0, `${name}: isolated mode must ignore repo json.py: ${res.stderr}`);

      // Sanity proof that non-isolated python3 would execute the shadowed module.
      const unisolated = spawnSync("python3", ["-c", script], {
        cwd: dir,
        env: {
          PATH: process.env.PATH,
          TAG_NAME: "v2027.1.5",
          ALLOW_MONOREPO: "true",
          VERSION_SCHEME: "calver",
          RELEASE_MANIFEST_PATH: "package.json",
          RELEASE_CHANGELOG_PATH: "",
        },
        encoding: "utf8",
      });
      assert.notEqual(unisolated.status, 0, `${name}: expected unisolated python3 to hit shadowed json.py`);
      assert.match(unisolated.stderr, /shadowed json imported/);
    }
  });
});
