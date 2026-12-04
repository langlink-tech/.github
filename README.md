# LangLink GitHub Defaults

Default GitHub community health files, reusable workflows, shared actions, and entrypoint templates for LangLink repositories.

Contents:
- Issue forms (`.github/ISSUE_TEMPLATE/`), PR template (`.github/pull_request_template.md`), and labels (`.github/labels.json`)
- Reusable workflows (`.github/workflows/`) — see `docs/reusable-quality-workflows.md` and `docs/reusable-remote-image-build.md`
- Shared setup & CI actions (`.github/actions/`) — see `docs/ci-tree-reuse.md`
- Entrypoint templates (`templates/engineering-entry-standardization/`) — see `docs/engineering-entry-standardization.md`
- Repository contract (`docs/repo-contract.md`), CI efficiency (`docs/cicd-efficiency.md`), review disposition (`docs/review-thread-disposition.md`), and `workflow_run` hygiene (`docs/workflow-run-hygiene.md`)

Inheritance notes:
- Repositories with their own `.github/ISSUE_TEMPLATE/` or `pull_request_template.md` override these defaults.
- `CODEOWNERS` does not inherit; each repository must define its own `.github/CODEOWNERS`.
- `.github/workflows/issue-form-labels.yml` is a normal `issues: opened` workflow, not `workflow_call`, and is **not** inherited. Consumers wanting `Task Type` -> `kind/*` or `Area` -> `area/*` mapping on issue creation (edits do not retrigger) must copy it into their own `.github/workflows/`.
- Maintainer rollout, migration, and operator evidence live in the private control plane (`langlink-tech/plunet-governance` -> `docs/github-org/reusable-workflow-caller-matrix.md`), not this public repository.

Reviewed reusable workflow pins (pin immutable SHAs; never leave consumers on mutable `@main`):
- `langlink-tech/.github/.github/workflows/reusable-node-quality.yml@d533f85808e3313fe97ae3a092c62865a6f131e2 # quality-workflows-v6`
- `langlink-tech/.github/.github/workflows/reusable-python-quality.yml@d533f85808e3313fe97ae3a092c62865a6f131e2 # quality-workflows-v6`
- `langlink-tech/.github/.github/workflows/reusable-secret-scan.yml@7717a53d825005835142669a664b64f52f532304 # quality-workflows-v5`

PR verification exception:
- This repository has no repository-owned PR workflow exercising reusable interfaces; platform CodeQL does not validate them. Verify workflow-only PRs with `node --test tests/*.test.mjs .github/actions/*/*.test.mjs && actionlint` plus the `plunet-governance` all-workflow static audit.
