# Review notes: sign-off consequences

How each finding from the review of the sign-off labels, "parts requested" line and time-between-failures figure was resolved.

| Finding | Resolution | Where |
|---|---|---|
| The visibility check was one JQL `id in (...)` over the stored source tickets. Jira answers the whole query with an error when any id is unknown to the caller, so on a real site one invisible or deleted source ticket would hide every entry | The query and its helper are removed. An entry shows only if its source issue id is in the asset's own history list for the caller (the list already built for the history card, filtered by Jira as the user or by the per-caller browse check as the app). An empty or failed list shows nothing; a cut-off list shows an entry whose source ticket is in the part returned and hides one that is not | `src/lib/service.js`, `docs/DECISIONS.md` |
| One ticket naming an asset could be signed off repeatedly and fill the 10-entry list, pushing out other tickets' entries | Before the new entry is added, any existing entry with the same issue id is dropped, so a ticket holds at most one slot (its latest sign-off). Test: ten sign-offs on one ticket leave the other tickets' entries in place. Mutation check: without the drop it fails | `src/lib/service.js`, `test/service.test.js` |
| Sign-offs through the MCP action or the Rovo agent send no asset id, so they never fed the per-asset parts history | With no asset id sent, the first tag the ticket's own summary and description name (summary first, the panel's rule, stored prefix settings, no extra call) is used and the result carries `assetCopyAssetId`. An explicit id keeps the existing rule. A ticket with no tag writes no copy and succeeds (`assetCopySaved: null`). Tests through the MCP action in both actor modes, and in the service (first tag, no tag, explicit id kept) | `src/lib/service.js`, `test/parts-paths.test.js`, `test/service.test.js`, `docs/DECISIONS.md` |
| The comment, this file and DECISIONS.md said a truncated history list shows nothing | Reworded: a truncated list shows an entry whose source ticket is in the part returned and hides one that is not (the safe, intended behaviour) | `src/lib/service.js`, `docs/review-pr-e.md`, `docs/DECISIONS.md` |
| The signer supplies the asset id, so anyone who may comment on a ticket could attach a parts list to any asset, or push out its genuine entries with ten sign-offs | The per-asset copy is written only when the normalised asset id is one of the tags in the issue's own summary or description, found with the same matcher and stored prefix settings as the rest of the app, from the existing issue lookup (no extra call). Otherwise the sign-off goes ahead as before and the result carries `assetCopySaved: false` and an `assetCopyNote` the panel shows | `src/lib/service.js`, `src/lib/matcher.js`, `src/frontend/index.jsx` |
| The stored issue key goes stale when a ticket is moved, and the ticket being viewed was skipped by key | The key shown is the live key from the history list. The viewed ticket is skipped by issue id | `src/lib/service.js` |
| The newest entry can come from a ticket created after the one on screen, so "last time" is not always true | The panel says "Parts requested on KEY (date)", which holds either way. The agent prompt, skill file and README say the same | `src/frontend/index.jsx`, `manifest.yml`, `SKILL.md`, `README.md` |
| The procedure title was stored per asset and never read; a page title has its own permissions | No longer stored per asset. The comment and the per-issue audit copy still carry it. Recorded as a departure from the plan | `src/lib/service.js`, `docs/DECISIONS.md` |
| Two sign-offs for one asset at the same moment can lose an entry (read, then write) | Best effort, no lock. Recorded in the decisions and the README. A test pins that both sign-offs succeed and post one comment each | `docs/DECISIONS.md`, `README.md`, `test/service.test.js` |
| The agent prompt could turn history into a recommendation in the "parts likely needed" step, and the data rule did not name parts lists or technician notes | That step takes parts only from the procedure and says parts from another ticket are history, shown separately. The data rule names parts lists and technician notes. The prompt says to report a `false` `labelsAdded`. Every earlier rule is kept and action descriptions stay under 255 characters | `manifest.yml`, `SKILL.md` |
| The time-between-failures line could overstate: a cut-off list, or two tickets | It says how many tickets it is based on and gives no figure when the history was cut off | `src/lib/matcher.js`, `src/lib/service.js` |
| A deleted or corrected sign-off comment still feeds the list | Recorded; not retracted | `docs/DECISIONS.md` |
| A Jira Service Management internal note versus browse permission (predates this change, also true of the last technician note) | Recorded; the access model is unchanged | `docs/DECISIONS.md` |
| Storage value size of the per-issue audit list (predates this change) | Recorded | `docs/DECISIONS.md` |
| Test gaps: the next step when text is given but nothing is searchable, the resolver passing the parts line through the as-user service, the panel's own fallback wording, and the not-a-number and infinite guards in the time-between-failures text | Each has a test | `test/service.test.js`, `test/parts-paths.test.js`, `test/panel.test.jsx`, `test/matcher.test.js` |

## Tests

Read paths are tested through the panel resolver, `get-asset-history` and `triage-ticket`, as the user and as the app: shown when the source is in the caller's history list; hidden when it is not (invisible, deleted, other asset), when the list is empty, when the history call fails and when the list is cut off; never the viewed ticket; the live key after a move; no procedure title in output or storage; no `id in` query sent. Write-time tests cover a tag in the summary, only in the description, a second tag, an override the ticket does not name, and a prefix removed from the settings. A sign-off on one asset's ticket sent with another asset's id never shows there, and ten of them leave the genuine entry in place.

## Needs a real site

- `labels = parts-needed` finds a signed-off ticket (search indexing delay).
- The answer to the label update for a user who may comment but not edit the issue.
- `EDIT_ISSUES` in the per-caller permission check with issue ids.
- How the new text fields and button render in the UI Kit panel.
- The history list containing the earlier ticket soon after it was created.
