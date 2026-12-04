# `workflow_run` Trigger Hygiene

A `workflow_run` workflow executes after another workflow completes and can inherit privileges on `main` if triggered by fork PR CI. Apply this checklist whenever editing any `workflow_run` workflow:

1. Declare least-privilege top-level `permissions:` (usually `contents: read`).
2. Gate jobs with `if:` requiring `workflow_run.conclusion == 'success'` and `workflow_run.event == 'push'` (or an explicit allowlist) — never any completion.
3. Require `workflow_run.head_branch == 'main'` and `workflow_run.head_repository.full_name == github.repository`.
4. Pin `actions/checkout` to a 40-char SHA and check out a verified tip-of-main SHA — never `pull_request.head` or an unverified `head_branch` from a fork.
5. Never expose secrets to jobs reachable from fork PR CI completions.
6. Keep green required checks / artifact attestation gates on deploy jobs.

Anti-pattern (High severity with write permissions or secrets):

```yaml
on:
  workflow_run:
    workflows: ["CI"]
    types: [completed]
# ...
- uses: actions/checkout@<sha>
  with:
    ref: ${{ github.event.workflow_run.head_branch }} # unsafe if from fork PR
```
