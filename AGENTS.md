# LangLink GitHub defaults

- Preserve workflow inputs, outputs, permissions, secrets, matrix behavior, and caller compatibility unless a versioned migration is planned.
- Never imply `issue-form-labels.yml` or `CODEOWNERS` inherits automatically to consumer repositories.
- Keep private rollout inventories and operator evidence in `langlink-tech/plunet-governance`, not this public repository.
- Run `node --test tests/*.test.mjs .github/actions/*/*.test.mjs && actionlint`. For reusable-workflow interface changes, also run the `plunet-governance` all-workflow static audit; CodeQL alone is not interface evidence.
