# Decisions

| Date | Decision | Reason |
|---|---|---|
| 2026-12-10 | Added scopes `search:confluence` and `read:confluence-content.permission` beyond the brief's list. | `forge lint` requires `search:confluence` for CQL content search, and `read:confluence-content.permission` for the per-user page check in MCP actions. |
| 2026-12-10 | MCP action inputs `completedSteps` and `partsNeeded` are strings (JSON array or one item per line). | The Forge action input schema allows only boolean, integer, number and string. |
| 2026-12-10 | MCP tools run `asUser()` first and fall back to `asApp()` with explicit caller permission checks only on a consent failure (NEEDS_AUTHENTICATION / 401). Fail closed. | Atlassian's tutorial uses `asUser()` as the main path and offers `asApp()` as the workaround for the known remote-consent issue. `@forge/api` `authorize()` itself checks permissions via `asUser()`, so `asApp()` checking another user's permissions is not confirmed; needs a dev-site check. |
| 2026-12-10 | Keep the last 20 sign-offs per issue in Forge storage, though no screen reads them yet. | The brief requires saving the sign-off in Forge storage; it is the app-side audit copy of the Jira comment. |
| 2026-12-10 | Repeat-failure count includes the current ticket. | "Failed 2+ times in 90 days" counts this breakdown too; the past-ticket list leaves it out. |
| 2026-12-10 | No technician-name prefill in the panel. | `/rest/api/3/myself` needs an extra `read:jira-user` scope; the comment already @mentions the submitter. |
| 2026-12-10 | `forge lint` replaced locally by `scripts/lint-offline.mjs` until a Forge login exists. | CLI 16.1 `forge lint` needs a login. The script runs the same `@forge/manifest` validation and client-side `@forge/lint` rules; run full `forge lint` before deploy. |
| 2026-12-10 | Added a fourth MCP tool, `triage-ticket`. | The skill must work with only this MCP server; before, it needed a second server to read the ticket. |
| 2026-12-10 | A Confluence page is offered as a procedure only if it looks like one (label or title) and mentions the known asset type and symptom. | On a real site any page mentioning "bus" could otherwise be shown as a repair checklist and signed off. A wrong procedure is worse than none. |
| 2026-12-10 | Unknown equipment and symptoms search on the ticket's own words. | Judging criterion: not a single hardcoded demo path. Works for industries outside the built-in keyword tables. |
| 2026-12-10 | Asset history counts only tickets with the tag in the summary or description. | A mention in a comment on another asset's ticket inflated the repeat-failure count. |
| 2026-12-10 | `app.rovo` metadata is prepared as a comment in `manifest.yml`, not enabled. | Required by Atlassian from 2027-01-05 for `rovo:mcp` apps, but Forge CLI 16.1.0 rejects the property. Enable and redeploy as soon as the CLI accepts it; judging runs past that date. |
| 2026-12-10 | When only the asset type or only the symptom is known, a procedure must also mention one of the ticket's other words. A no-start symptom needs the phrase, not the word "start". | Review of evaluation round 2 reproduced two wrong-procedure answers (truck brake SOP for a transmission fault; a leak SOP for a no-start). |
| 2026-12-10 | A sign-off is reported as done once the comment is posted, even if the app's audit copy fails to save (`auditCopySaved: false`). | Reporting failure after the comment exists invites a retry and a duplicate compliance comment. |
