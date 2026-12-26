# PR range and conditional checks

## Sub-features

- Contract reminders compare the event's base and head commits.
- Blocking secret scans in `pr-diff` mode use the same event range.
- A merged same-repository PR may lose its branch before an edit triggers a check.
- Only the two range-dependent steps use the retained pull reference in that case.
- Conditional quality jobs may skip validation only after a successful empty diff.

## How to get to it

1. Open a PR and select Checks for the relevant head.
2. Inspect the contract reminder and the scan step separately.
3. For a run after merge compare the PR base and head with the original event.
4. Look for workflow and dependency checks under Node or Python quality.

## 怎么验证

- Run `node --test tests/pr-range.test.mjs tests/quality-checkout-credentials.test.mjs`.
- Run `node --test tests/*.test.mjs .github/actions/*/*.test.mjs && actionlint`.
- The range fixture squashes, deletes the branch and first reproduces a missing commit.
- It then checks the retained reference and the exact base-to-head scanner arguments.
- A scanner error, an absent head or an invalid base must still fail.
- A partial clone can detect a renamed contract without network access. Removing an old guide does not count as a documentation update.
- Diff exit codes 1 and 128 keep validation enabled. Only 0 permits a skip.
- Confirm the original range on a hosted merged PR before promoting any new pin.

## Gotchas

- Full scans, push events, open PRs and fork PRs keep their existing checkout behavior.
- The fixture captures scanner arguments. It does not claim hosted secret-scan success.
- A caller needs a reviewed pin update. Reverting that pin restores its previous behavior.
