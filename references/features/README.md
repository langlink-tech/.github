# Feature verification

| Observable symptom | Entry | Verification | Outside the local check |
| --- | --- | --- | --- |
| An edited PR loses its comparison range or a quality task skips unexpectedly | Pull request checks | [PR range and conditional checks](pr-range.md) | Hosted checkout and each consumer's pinned revision |
| A managed environment file changes during a Compose deployment | Deploy job | [Agent-managed deployment](agent-deploy.md) | Live identity, service health and production file ownership |
