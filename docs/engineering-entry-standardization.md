# Engineering Entry Standardization

Repo entrypoint contract using `templates/engineering-entry-standardization/`.

## Separation of Concerns

- `mise.toml`: tool versions.
- `Taskfile.yml` (schema `3`, tasks `dev`, `test`, `lint`, `typecheck`, `build`, `docker:config`, `docker:up`, `ci`, `deploy`): action orchestration. Inapplicable tasks must fail explicitly (`exit 1`), never succeed silently. `task ci` wraps the existing PR baseline without inventing unapproved gates.
- `.env.example`: readable environment contract (secrets stay in the org secret manager or machine-local state).
- `renovate.json`: conservative dependency update baseline (Renovate PRs must pass normal CI and never bypass branch protection).

## Template Selection

| Repo shape | Template | `task ci` wraps |
| --- | --- | --- |
| Node/pnpm app, CLI, extension, or userscript | `Taskfile.node.yml` | `pnpm install --frozen-lockfile` + lint/typecheck/test/build (plus packaging for extensions/userscripts) |
| Python with `uv.lock` / `pyproject.toml` | `Taskfile.python-uv.yml` | `uv sync --locked` + ruff/mypy/pytest |
| Python with `requirements.txt` and pip | `Taskfile.python-pip.yml` | pip install + lint/test |
| Compose-first infra or monitoring | `Taskfile.compose.yml` | compose config + shell/rules/dashboard/smoke checks |

Copy the closest `Taskfile.*.yml` to `Taskfile.yml`, copy `templates/engineering-entry-standardization/renovate.json`, adapt placeholders to repo scripts, and verify with `templates/engineering-entry-standardization/verification-checklist.md`. Keep generated artifacts out of PRs unless already tracked.

## Structured Logging & Future Loki Contract

Prefer structured log fields: `timestamp`, `service`, `env`, `level`, `message`, `request_id`. Keep Loki labels low-cardinality (`service`, `env`, `level`, `host`); high-cardinality fields (`user_id`, `order_id`, `request_id`, full URL paths, tokens/secrets) belong in the log body, never labels.
