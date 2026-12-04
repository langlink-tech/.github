# Repo Contract

Baseline for new repositories and initial cleanup of active ones.

## Required Files & Entry Points

- Files: `.env.example`, `README.md` (purpose, setup, testing, deployment, architecture), `.github/CODEOWNERS`.
- Top-level commands (`package.json`, `Makefile`, or wrapper): `dev`, `test`, `build`, `verify` (recommended: `lint`, `typecheck`, `smoke`).

## Archetypes

- `react-app`: `pnpm`, `lint`, `typecheck`, `test`, `build`, optional deployment smoke
- `browser-automation`: `pnpm`, `test`, `typecheck`, `build`, package or userscript artifact
- `node-service`: `pnpm` or `npm`, `test`, `build`, container or process healthcheck
- `python-api`: `pyproject.toml`, `test`, `lint`, `verify`, container or HTTP healthcheck
- `compose-stack`: `docker compose config`, service smoke checks, deployment notes

## Shared CI Baseline

- Call reusable workflows in `langlink-tech/.github` pinned to reviewed immutable SHAs (see `README.md`; never `@main`). Keep local jobs only for domain invariants, packaging, contract checks, or env smoke tests.
- Every CI/CD workflow sets least-privilege `permissions`, `concurrency` with PR `cancel-in-progress`, and `timeout-minutes` on quality jobs.
- Follow `docs/workflow-run-hygiene.md` for `workflow_run` and `docs/cicd-efficiency.md` for skip-if/caching/artifact reuse.
