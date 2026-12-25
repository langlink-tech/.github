# Reusable Quality Workflows

Four reusable `workflow_call` entrypoints live under `.github/workflows/`:
- `reusable-node-quality.yml`
- `reusable-python-quality.yml`
- `reusable-secret-scan.yml`
- `reusable-remote-image-build.yml` (see `docs/reusable-remote-image-build.md`)

Pin callers to a reviewed immutable SHA (see `README.md` for current pins; keep the prior SHA callable for at least 14 days after a new tag, and give any emergency `@main` fallback an expiry date in the `governance` caller matrix).

## Node & Python Workflow Notes

- `actionlint` runs by default and downloads the pinned binary only when `.github/workflows` changed or base/head cannot be compared (fail closed). Opt out with `actionlint-enabled: false`; enable shellcheck with `actionlint-shellcheck: true` only after existing scripts are clean.
- Set `actionlint-inline: true` (and `forward-child-contexts: false` on Node when gating on your own aggregate job) to avoid billing 1-minute wrapper jobs when branch protection does not require separate child contexts.
- In `reusable-node-quality.yml`, omit `package-manager-version` if `package.json#packageManager` already pins pnpm.
- `upload-build-artifact-path` (Node) resolves relative to the checkout root; pass a working-directory-relative path only when `working-directory` is `.`.
- `reusable-python-quality.yml` archives `HEAD` via `git archive` (no untracked/generated files, 1-day retention) only when `test-command` is non-empty and `upload-source-artifact: true`.

Examples:

```yaml
jobs:
  quality:
    uses: langlink-tech/.github/.github/workflows/reusable-node-quality.yml@d533f85808e3313fe97ae3a092c62865a6f131e2 # quality-workflows-v6
    with:
      package-manager: pnpm
      cache-dependency-path: pnpm-lock.yaml
      install-command: pnpm install --frozen-lockfile
      lint-command: pnpm lint
      typecheck-command: pnpm typecheck
      test-command: pnpm test
      build-command: pnpm build
```

```yaml
jobs:
  quality:
    uses: langlink-tech/.github/.github/workflows/reusable-python-quality.yml@d533f85808e3313fe97ae3a092c62865a6f131e2 # quality-workflows-v6
    with:
      installer: uv
      cache-dependency-path: pyproject.toml
      install-command: uv sync --locked --extra test
      lint-command: uv run --no-sync ruff check .
      test-command: uv run --no-sync pytest tests/ -q
      upload-source-artifact: true
```

## Secret Scan Workflow

`reusable-secret-scan.yml` declares `permissions: contents: read` (callers must grant `contents: read`). Because of that ceiling, `upload-sarif: true` is non-fatal (`continue-on-error`) and rejected by Code Scanning; to publish SARIF, download the `infisical-secret-scan` artifact (retained 7 days) in a caller job that grants `security-events: write`. Verify artifact existence and SARIF ingestion separately from workflow status.

`scan-mode` defaults to `"full"` (full git history). Callers gating pull requests on incremental diffs may explicitly opt into `scan-mode: "pr-diff"`, which scans `BASE_SHA..HEAD_SHA` on `pull_request` (failing closed if base/head SHAs are unavailable) and scans full git history on non-PR events.

```yaml
jobs:
  secret-scan:
    permissions:
      contents: read
    uses: langlink-tech/.github/.github/workflows/reusable-secret-scan.yml@7717a53d825005835142669a664b64f52f532304 # quality-workflows-v5
```

## Release Workflows

- `.github/workflows/reusable-npm-mcp-publish.yml`: packages and verifies `@langlink/*` tarballs (`package_dir`, `package_script`, `artifact_name`), then publishes from `refs/heads/main` with npm Trusted Publishing (`id-token: write`).
- `.github/workflows/reusable-hub-extension-publish.yml`: builds unpacked Chrome extension ZIPs (`product_slug`, `extension_dir`, `package_script`), checks out pinned `internal-release-hub-cloudflare` (`release_hub_ref`), runs `release-chrome-unpacked.mjs --dry-run`, and publishes only when `dry_run: false`.
