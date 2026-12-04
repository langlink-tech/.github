# CI Efficiency Contract

Shared rules for GitHub Actions wall-clock, billed minutes, artifact reuse, and duplicate work. Do not override Action SHA pins, least-privilege `permissions`, deploy health checks, or deploy-contract classes.

## Principles (Priority Order)

| | Principle | Rule |
| --- | --- | --- |
| P0 | Correctness first | Savings never buy a missed check. Missing, stale, or ambiguous evidence fails closed to the full gate. |
| P1 | Run only what changed | Changed paths plus dependents; global triggers (lockfiles, toolchain pins, workflows/actions, shared config, generated code, cross-repo contracts) force full gate, plus periodic full-coverage runs. |
| P2 | Never rerun identical work | Reuse results only when the integration tree, pinned tools/actions, runner image, and external inputs match. Restart failed jobs only; never push empty commits to retrigger CI. |

## Required Contexts & Skip-If

- Required contexts report on every event via an always-run aggregator (`ci-required` / `ci-summary`), accepting `skipped` only when intentionally skipped. Contexts read by the PR router must conclude `success` (gate expensive steps inside the job, not the job itself).
- Downstream jobs of possibly skipped jobs must use `${{ !cancelled() && ... }}` instead of bare `success()`. Never put `paths:` on a required workflow (skipped workflows never report).
- Avoid duplicate `push` + `pull_request` runs on same-repo PRs; keep `pull_request` for forks, and use [ci-tree-reuse](ci-tree-reuse.md) on default-branch `push` when PR/merge-group already tested the exact tree.

## Budget, Clocks, and Reuse

- **Budget:** Every PR adding a workflow, job, or widened trigger must state expected billed minutes/month (`runs/mo × jobs/run × ceil(min/job)`). Org quota is 50,000 included minutes/month (80% alert in control plane).
- **One install per job:** Group cheap static checks (lint, typecheck, AntD CLI) in one checkout/install; split jobs only when post-install work outweighs checkout/install + 1-minute rounding.
- **Concurrency:** Include `github.workflow` in `group`; cancel superseded PR runs, never deploy runs:
  ```yaml
  concurrency:
    group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}
    cancel-in-progress: ${{ github.event_name == 'pull_request' }}
  ```
- **Artifacts & Cache:** Build immutable images/bundles once in CI and pull in CD (1–7 day retention). Key caches on lockfiles; write from default-branch pushes and restore on PRs (avoid per-PR keys churning the 10 GB LRU).
- **Two-speed CI:** PRs run static checks, affected unit tests, and compile; merge-group / default-branch push adds image publish, e2e, visual, and full shards if PR used a subset.
