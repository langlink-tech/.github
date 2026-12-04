# Reusable Remote Image Build

`.github/workflows/reusable-remote-image-build.yml` checks out the triggering SHA over Tailscale SSH, builds a named Compose file, and never starts or restarts containers.

Pin callers to a full commit SHA (never `@main`), and call only from `push` or `workflow_dispatch` on `refs/heads/main` (other branches/events fail closed).

```yaml
jobs:
  build-image:
    uses: langlink-tech/.github/.github/workflows/reusable-remote-image-build.yml@<reviewed-sha>
    with:
      project_name: TDL
      compose_file: docker-compose.prod.yaml
      search_paths: |
        /srv/<org>/projects/<project>
        /srv/<project>
      force_rebuild: ${{ inputs.force_rebuild || false }}
    secrets: inherit
```

Caller contracts:
- `compose_file` must be a relative basename (no slashes, `..`, or control chars); `search_paths` entries must be newline-separated absolute paths.
- Target host checkout must have `.env` distinct from `.env.example`, no tracked local changes, and a clean working tree after checkout (`--force` is never used).
- Set optional `SERVER_HOST_KEY` (`<keytype> <base64>` or `known_hosts` lines) to pin SSH host keys; without it, TOFU (`accept-new`) emits a warning.
- `SLACK_WEBHOOK` (optional) is host-allowlisted and uses `curl --fail`.
