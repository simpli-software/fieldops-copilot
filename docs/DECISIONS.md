# Decisions

| Date | Decision | Reason |
|---|---|---|
| 2026-12-10 | Added scopes `search:confluence` and `read:confluence-content.permission` beyond the brief's list. | `forge lint` requires `search:confluence` for CQL content search, and `read:confluence-content.permission` for the per-user page check in MCP actions. |
| 2026-12-10 | MCP action inputs `completedSteps` and `partsNeeded` are strings (JSON array or one item per line). | The Forge action input schema allows only boolean, integer, number and string. |
| 2026-12-10 | MCP actions run `asApp()` and enforce the caller's permissions in code (fail closed). | Remote MCP clients cannot complete `asUser()` consent (known Forge issue). Needs a dev-site check that `context.principal` is set and that `permissions/check` works for another account. |
| 2026-12-10 | Keep the last 20 sign-offs per issue in Forge storage, though no screen reads them yet. | The brief requires saving the sign-off in Forge storage; it is the app-side audit copy of the Jira comment. |
| 2026-12-10 | Repeat-failure count includes the current ticket. | "Failed 2+ times in 90 days" counts this breakdown too; the past-ticket list leaves it out. |
| 2026-12-10 | No technician-name prefill in the panel. | `/rest/api/3/myself` needs an extra `read:jira-user` scope; the comment already @mentions the submitter. |
| 2026-12-10 | `forge lint` replaced locally by `scripts/lint-offline.mjs` until a Forge login exists. | CLI 16.1 `forge lint` needs a login. The script runs the same `@forge/manifest` validation and client-side `@forge/lint` rules; run full `forge lint` before deploy. |
