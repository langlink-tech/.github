# CI Tree Reuse

`.github/actions/ci-tree-reuse` lets a default-branch `push` skip tree-pure checks that a successful same-repository `pull_request` or `merge_group` run already passed on the exact same git tree ([cicd-efficiency.md](cicd-efficiency.md)). Pin to a reviewed immutable SHA; never use `@main`. Inputs and outputs are documented in `.github/actions/ci-tree-reuse/action.yml`.

## Proof Rules

1. **Publish.** A passing `pull_request` or `merge_group` run uploads `tested-tree-<tree>` (from GitHub's synthetic merge `github.sha` on `pull_request`). Publish only from a job that `needs:` **every** gate the push would skip, after verifying each gate succeeded; a workflow concludes `success` even when jobs are skipped.
2. **Resolve.** On `push`, the action checks the latest completed same-repository `merge_group` or merged `pull_request` run for the same workflow file and tree. If the newest candidate did not succeed (`newer-source-run-not-successful`), an older success is ignored. Any missing input, API error, fork head, expiry, or mismatch fails closed (`reuse=false`).
3. **Partial coverage.** Publishing `coverage: frontend` or `backend` writes `tested-tree-partial-<coverage>-<tree>`. Resolution requires `allow-partial: "true"`, still sets `reuse=false` with `coverage`, and lets an opted-in caller run only the complement plus migrations/common checks. Never compose multiple partial markers into a full artifact.

Skip only tree-pure checks (lint, typecheck, unit/integration tests, static contracts). Always run build/image jobs, release gates, and checks touching secrets, remote state, or live time.

## Caller Example

```yaml
on:
  pull_request:
  merge_group:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  reuse:
    if: github.event_name == 'push'
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
      actions: read
      pull-requests: read
    outputs:
      reuse: ${{ steps.reuse.outputs.reuse }}
    steps:
      - id: reuse
        uses: langlink-tech/.github/.github/actions/ci-tree-reuse@<reviewed-sha> # ci-tree-reuse-v2
        with:
          mode: resolve

  test:
    needs: [reuse]
    if: ${{ !cancelled() && needs.reuse.outputs.reuse != 'true' }}
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@<sha>
      # ... install and test ...

  build:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@<sha>
      # ... build and upload ...

  ci-required:
    needs: [reuse, test, build]
    if: ${{ always() }}
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - name: Require every gate
        env:
          REUSED: ${{ needs.reuse.outputs.reuse }}
          TEST: ${{ needs.test.result }}
          BUILD: ${{ needs.build.result }}
        run: |
          set -euo pipefail
          reusable() { [[ "$1" = success || ( "${REUSED:-}" = true && "$1" = skipped ) ]]; }
          reusable "$TEST" && [[ "$BUILD" = success ]]
      - name: Publish tested-tree evidence
        uses: langlink-tech/.github/.github/actions/ci-tree-reuse@<reviewed-sha> # ci-tree-reuse-v2
        with:
          mode: publish
```
