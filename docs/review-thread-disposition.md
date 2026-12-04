# Review Thread Disposition Contract

Applies to all PR review threads (human and AI, e.g. `chatgpt-codex-connector`) across LangLink repositories. Branch protection enforces `required_conversation_resolution`; never resolve a thread without recording its disposition reply:

| Disposition | When | Required evidence in reply |
|---|---|---|
| `FIXED` | Commit on PR head (or later merged PR) resolves it | Commit SHA / PR link + verification run |
| `TRACKED` | Valid P2/P3 concern deferred without user-facing risk | Same-repo tracking issue URL with acceptance criteria |
| `FALSE_POSITIVE` | Premise is factually wrong | Short technical proof (quoted code, types, or docs) |
| `OBSOLETE` | Flagged code removed/rewritten for unrelated reasons | Addressing commit or PR link |

Rules:
- Never close a P1 thread as `TRACKED`.
- On a new PR head, resolve only with a pointer to the addressing commit (chronology alone is insufficient).
- Keep `TRACKED` issues open post-merge until fixed; Dependabot and supply-chain comments follow the same contract.
