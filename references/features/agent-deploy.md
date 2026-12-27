# Deploy with a host-managed environment file

## Sub-features

- Use `env_sync_mode: infisical-agent` for a Compose project managed by Infisical Agent.
- The agent renders the file. The deploy job checks it before checkout and before Compose.
- A project deploy script cannot be combined with this mode.
- Existing callers keep their current mode. The default remains `infisical-export`.

## How to get to it

1. Confirm that the host runs `infisical-agent.service` with the supported configuration.
2. Verify one template names the exact environment file for the project.
3. Pin a reviewed deployment workflow revision and verify its OIDC authorization.
4. Inspect the deploy job and the application health check separately.

## 怎么验证

- Run `node --test tests/reusable-tailscale-deploy.test.mjs` with Python 3 and PyYAML.
- Run `node --test tests/*.test.mjs .github/actions/*/*.test.mjs && actionlint`.
- Run the governance all-workflow audit against the same caller snapshots.
- The isolated tests check repeated success, inactive service, mismatched or duplicate
  destinations, bad permissions, a tracked target and a change during checkout.
- A successful check leaves the original file and its permissions in place.
- The host needs systemd and Python 3 with PyYAML available in isolated mode.

## Gotchas

- Only the deployment user may own the regular config and target files, both mode 0600.
- The host configuration is read locally. Never copy its contents into CI logs.
- Static success cannot prove the OIDC exchange, secret freshness or service availability.
- If verification fails, keep the file under its current manager and review the host setup.
  Revert the caller only to an authorized revision preserving that ownership.
