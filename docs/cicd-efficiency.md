# CI Efficiency Contract

Shared GitHub Actions rules (keep SHA pins, least-privilege `permissions`, health checks, deploy contracts).

## Principles (Priority Order)

| | Principle | Rule |
| --- | --- | --- |
| P0 | Correctness first | Savings never miss a check; missing/ambiguous evidence fails closed to full gate. |
| P1 | Run only affected | Changed paths + dependents; global triggers (lockfiles, pins, workflows, shared config, cross-repo contracts) force full gate. |
| P2 | Never rerun identical | Reuse only when tree, pinned tools/actions, runner image, and external inputs match. Restart failed jobs only; no empty pushes. |

## Required Contexts & Skip-If

- Required contexts report on every event via always-run aggregators (`ci-required` / `ci-summary`), accepting `skipped` only when intended. PR-router contexts must conclude `success` (gate steps inside the job).
- Downstream jobs of possibly skipped jobs use `${{ !cancelled() && ... }}`, never bare `success()`. Never put `paths:` on a required workflow.
- Avoid duplicate `push` + `pull_request` on same-repo PRs; use [ci-tree-reuse](ci-tree-reuse.md) on default-branch `push`.

## Budget, Reuse & Hygiene

- **Budget:** PRs adding workflows/jobs/triggers state expected billed min/mo (`50,000` org allowance, 80% alert).
- **One install/job:** Group cheap static checks; split only when work outweighs checkout/install + 1m rounding.
- **Concurrency:** `group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}`, `cancel-in-progress: ${{ github.event_name == 'pull_request' }}` (never cancel deploys).
- **Artifacts/Cache:** Build once in CI, pull in CD. Lockfile-keyed caches write on default branch, read on PRs.
- **Two-speed CI:** PRs run static, affected unit tests, compile; default-branch/merge-group adds publish/e2e/visual.
- **Drop-in runners:** Credential-free Linux/macOS CI may switch via `CI_RUNNER_PROVIDER` / `CI_RUNNER_MACOS_PROVIDER` (`;scheduling=flex` on crons). Keep write/deploy/secret & Windows jobs on GitHub Hosted.
- **Guards (`reusable-standards-guard.yml` `check_workflow_cost_hygiene`):** `ci-missing-concurrency` (PR workflows need `concurrency:`); `job-missing-timeout` (every `runs-on:` job needs `timeout-minutes:`); `artifact-missing-retention` (`actions/upload-artifact` needs `retention-days:` `<=30`, CI 1–7d); `premium-runner-on-push` (non-release `macos`/`windows` on branch `push` needs job `if:`). No cross-OS frontend rebuilds (`//go:embed` placeholder) or PR installer packaging; batch desktop release tags.
