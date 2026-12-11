# Build plan: Codegeist 2026 entry

Note: the product was renamed from FieldOps Copilot to Old Hand on 2026-12-10; this plan keeps the old name.

Status: scope approved 2026-12-10. Builds on PR #6 (`fix/eval-round-2`).

## Goal and judge

Make FieldOps Copilot a complete, installable product for maintenance teams that a judge can
install on their own site and see working in minutes.

Judged on five equally weighted criteria (official rules, section 6):

1. Technological implementation: "genuine, working, non-trivial ... not just a shallow wrapper or a single hardcoded demo path".
2. Design: "a complete, coherent product experience, not just a technical proof of concept".
3. Potential impact: "a credible, specific case for solving a real problem for a real audience".
4. Innovation/idea.
5. Presentation: the video shows the project "working end-to-end".

Category: Apps for Specialized Industries. Bonus: Best app with Atlassian MCP. One submission can
win one category prize and one bonus prize.

## Status (2026-12-10)

Steps 1 to 6 are built, reviewed and green as a stack of draft pull requests. Nothing is merged
or deployed, and nothing has run on a real Atlassian site yet: step 0 is the next gate.

| Step | Pull request | State |
|---|---|---|
| 1 Settings and admin page | #8 | built, reviewed, re-checked |
| 2 One-click demo data | #9 | built, reviewed, re-checked |
| 3 Triage note on new tickets | #10 | built, reviewed, re-checked |
| 4 Rovo agent | #11 | built, reviewed, re-checked |
| 5 Sign-off with consequences | #12 | built, reviewed, re-checked |
| 6 Fleet health page | #14 | built, reviewed, re-checked |

Review records: `docs/review-pr-a.md` to `docs/review-pr-f.md`. Decisions: `docs/DECISIONS.md`.

Changes made during the build that differ from the step text below (the code and
`docs/DECISIONS.md` are the authority):

- Steps 1 and 2: the issue panel and admin resolvers pass the Forge consent error through to the
  platform, so a first-time user is shown the access prompt. The MCP path keeps its fallback.
- Step 2: the demo button only ever writes to pages it created (a stored id or the
  `fieldops-demo` label), and keeps a small record of what it created so a second click does not
  depend on search, which lags behind new items.
- Step 3: the note never names or links a Confluence procedure. Page restrictions can be checked
  but space permissions cannot be mapped to "everyone who can see this ticket", so the note says a
  matching procedure is available in the panel, which checks each viewer's own access. The
  restriction check in the step text was removed.
- Step 5: a sign-off feeds an asset's parts history only when that asset's tag is in the ticket's
  own summary or description, and an earlier ticket's parts are shown only when that ticket is in
  the viewer's own history for the asset. The line reads "Parts requested on KEY (date)". The
  procedure title is not stored per asset. Sign-offs through the MCP tools and the Rovo agent take
  the asset from the ticket text.

## Constraints

- Submissions close 2026-12-22 12:00 PT. Judges install from a Forge installation link.
- Forge only; no external egress; Forge storage only.
- Forge function time limits (25 seconds for user-invoked calls per the Forge invocation limits page; confirm the current figure there): every handler below does a bounded, small number of API calls.
- From 2027-01-05 a `rovo:mcp` app must declare `app.rovo` metadata or deployments are blocked.
  Forge CLI 16.1.0 rejects the property today (see `manifest.yml`).
- The repo is public: no names, emails, hosts or internal notes in any file or commit.

## Assumptions

| # | Claim | Status |
|---|---|---|
| A1 | Manifest schema accepts `jira:adminPage` (UI Kit, `useAsGetStarted`), `trigger` (`events`, `function`), `rovo:agent` (`name`, `prompt`, `actions`, `conversationStarters`) | VERIFIED: `@forge/manifest` 13.10.0 schema |
| A2 | Any frontend of the app can invoke any function defined on the resolver it is wired to | VERIFIED: `@forge/resolver` dispatches by `functionKey` only. So admin functions need their own resolver and a server-side admin check |
| A3 | `asUser()` with no consent throws `NEEDS_AUTHENTICATION_ERR` (status 401) | VERIFIED: `@forge/api` source |
| A4 | `asUser()` works from an external MCP client once the user has consented in the product | UNVERIFIED: smoke test S8 |
| A5 | `asApp()` may call `POST /rest/api/3/permissions/check` for another account | UNVERIFIED: smoke test S9. Fails closed today |
| A6 | Trigger events are delivered at least once and carry `issue.id` and `issue.key` | UNVERIFIED: smoke test S10. Design is idempotent and re-fetches the issue |
| A7 | `sd.public.comment` makes a comment internal on JSM and is harmless elsewhere | UNVERIFIED: smoke test S6 |
| A8 | Rovo passes the open issue as `payload.context.jira.issueKey` to an action | UNVERIFIED: smoke test S11. Only used as a default, never for access |
| A9 | Creating Confluence pages and labels needs `write:confluence-content` | PARTLY: the offline lint named it for the label call; full `forge lint` still to run (S1) |
| A10 | The platform shows the access prompt when a UI resolver lets `NEEDS_AUTHENTICATION_ERR` leave the function, and the frontend `invoke` catch does not hide it | UNVERIFIED: smoke test S12 |
| A11 | `GET /rest/api/3/mypermissions?permissions=ADMINISTER` returns `havePermission: true` for a site admin under `read:jira-work` | UNVERIFIED: smoke test S13 (endpoint and scope checked against the REST reference) |
| A12 | The admin page, the panel, the trigger and the MCP actions all read the same app storage | UNVERIFIED: smoke test S14 |
| A13 | `kvs.set` with `keyPolicy: 'FAIL_IF_EXISTS'` rejects a second write, and the rejection is recognisable | UNVERIFIED: smoke test S17. Unknown storage errors fail closed |
| A14 | The history search returns `security: null` for issues without a security level | UNVERIFIED: smoke test S18. A missing field fails closed and logs one status line |
| A15 | The trigger accepts `filter.ignoreSelf`, and the app's own comment does not start another run | UNVERIFIED: smoke test S17 |
| A16 | An action input marked `required: false` is optional for Rovo and MCP callers | UNVERIFIED: smoke test S20 |
| A17 | A user who may comment but not edit gets a refusal on the label update, reported as `labelsAdded: false` | UNVERIFIED: smoke test S21 |

## Step 0: first run on a real site (blocks everything else)

Needs the site owner: a developer site with Jira, JSM, Confluence and Rovo, and a Forge login.
Then `forge register`, full `forge lint`, `forge deploy -e development`, install on Jira and Confluence.

Smoke test. Record each result in `docs/reviews/smoke-test.md`:

- S1 Manifest deploys. Both installs succeed.
- S2 Panel renders on a Jira issue and on a JSM request; UI Kit props behave (checkbox `e.target.checked`, text fields, relative links, lozenges).
- S3 History: `POST /rest/api/3/search/jql` returns `id`, comments and `nextPageToken` as the service expects; the phrase search finds `ASSET-402`.
- S4 Procedures: the CQL (`label in (...) OR title ~ ...`) returns `body.storage` and labels.
- S5 Checklist ticks survive a reload (KVS prefix query).
- S6 Sign-off comment posts, is internal on JSM, and the mention renders.
- S7 If Confluence is not installed, the procedure card says so plainly (fix: today it shows the generic error).
- S8 MCP from Claude Code: enable tools, connect, all four tools work as a normal user after panel consent.
- S9 MCP as a second user with no panel consent: either the app-mode fallback works, or the "open the panel once" message appears. Record which.
- S10 Create an issue and log (presence only, never values) which identity fields and event fields arrive.
- S11 In Rovo chat on an issue, an action receives the issue key in `payload.context`.
- S12 First use as a user who has never opened the app: the panel and the admin page each show the access prompt, not an error. Repeat after an upgrade that adds a scope.
- S13 Admin page: opens for a site admin, appears under Get started, refuses a non-admin, saves settings, and the panel and MCP tools use the saved prefixes (`CR-7` after adding `CR`).
- S14 A setting saved on the admin page is seen by the panel, the trigger and an MCP call.
- S15 Demo data: on a clean project and space, one click creates four tickets and two pages inside the function time limit; a second click right away creates nothing; `/wiki` links open; record what a JSM project with required fields does.
- S16 A space key typed in a different case still finds the procedures (CQL `space =`).
- S17 Triage note: creating "Forklift ASSET-402 leaking again" posts one internal note within seconds; an unrelated ticket gets none; delivering the event twice posts one note; the note does not start another run. Record the storage conflict status.
- S18 Triage note history: the search returns `security: null`; an issue with a security level is not counted; the note is internal on JSM and record how it appears on a software project.
- S19 Rovo agent: "Triage this ticket" on the demo ticket works without typing the key; record the `(payload, context)` shape (field names only) and that the caller identity is the chat user.
- S20 `triage-ticket` with no `issueKey` from an MCP client gives the clear error; with one it works.
- S21 Sign-off: labels are added for a user who may edit; a comment-only user gets the note and `labelsAdded: false`; `labels = parts-needed` finds the ticket.
- S22 Parts history: after signing off the demo forklift ticket with a part, a later ticket for the same asset shows "Parts requested on KEY (date)"; a user who cannot see the source ticket does not.
- S23 A sign-off through the MCP tool and through the Rovo agent feeds the parts history from the ticket's own tag.
- S24 `app.rovo` metadata: enable it as soon as the CLI accepts it (required from 2027-01-05).
- S25 Fleet health page: it appears in project navigation, receives the project from the page context, lists ASSET-402 first on the demo project, shows the empty state on a project with no tagged tickets, and loads inside the function limits on a project with 200 long tickets. Record where the context carries the project key (field names only).
- S26 First install under the Old Hand names: the panel, the admin page, the fleet page, the trigger, the MCP server and the Rovo agent all register under the `oldhand-*` keys; the demo button writes the `oldhand-demo` label and its record of created items; a sign-off adds `oldhand-signed-off`.
- S27 App icon: it shows on the issue panel, the admin page and the fleet page; the Rovo agent accepts the `icon` line (remove that one line from the manifest if the install rejects it).
- S28 The `/oldhand-triage` skill and the MCP client added under the name `oldhand` both work as SKILL.md and the README describe.

Done when: every S item is recorded as pass, or as a fix PR merged into the stack.

## Step 1: settings and configurable detection (PR A)

Why: criterion 1. Asset tags and thresholds are hardcoded; a judge's own tickets must work.

- `src/lib/config.js`: defaults, `normaliseConfig(input)` (pure) and load/save through storage key `config`.
  - `assetPrefixes`: 1-30 entries, each `^[A-Z]{2,10}$`. Default: today's `ASSET_PREFIXES`.
  - `procedureLabels`: 1-15 labels, `^[a-z0-9-]{2,40}$`. Default: today's `PROCEDURE_LABELS`.
  - `procedureSpaceKey`: optional, `^~?[A-Za-z0-9]{1,64}$`. Adds `space = "KEY"` to the CQL.
  - `repeatWindowDays` 7-365 (default 90), `repeatThreshold` 2-10 (default 2).
  - `autoTriage`: boolean, default true (used in step 3).
- `matcher.js`: asset detection, `buildSopCql`, `isProcedurePage` and `summariseHistory` take the config values as arguments. No module-level settings.
- `service.js`: loads config once per invocation and passes it down.
- New `jira:adminPage` (`key: fieldops-admin`, UI Kit, `useAsGetStarted: true`), resource `src/frontend/admin.jsx`, **its own resolver function** `admin-resolver`.
- Admin resolver: `getSettings`, `saveSettings`. Every admin function first checks, as the user, `GET /rest/api/3/mypermissions?permissions=ADMINISTER` and refuses unless `havePermission` is true. The check lives in one helper used by all admin functions.
- Admin page: a setup checklist (Confluence reachable: yes/no with the install hint; reminder to enable the MCP tools), the settings form with inline validation errors, Save.

Tests: `normaliseConfig` bounds and junk input; detection with custom prefixes (`CR-7`) and that removed prefixes stop matching; CQL with a space key (injection-safe); admin functions refuse a non-admin and never reach storage; the panel resolver exposes no admin function.

Done when:
- [ ] A ticket "Crane CR-7 cable fraying" is detected after adding prefix `CR`, in panel and MCP.
- [ ] A non-admin calling `saveSettings` gets a refusal and settings are unchanged (test).
- [ ] Invalid settings are rejected with a message naming the field; nothing partial is saved.
- [ ] Defaults reproduce today's behaviour exactly (existing tests pass unchanged apart from signatures).
- [ ] README "Configuration" section added.

Reviews: `pr-test-analyzer`; first `sr-developer` review on Opus (admin authorisation).

## Step 2: one-click demo data (PR B)

Why: judges test on their own site; today seeding needs a script and an API token.

- Move `scripts/demo-data.mjs` to `src/lib/demo-data.js`; the CLI script imports it from there.
- `service.seedDemo({ projectKey, spaceKey })`, run as the admin user:
  - issue type: first non-subtask type from `GET /rest/api/3/issue/createmeta/{projectKey}/issuetypes`;
  - skips tickets and pages that already exist (same rule as the script); labels tickets `fieldops-demo`;
  - returns created/skipped items with keys and links, and the two demo ticket keys.
- Admin page section "Demo data": project key and space key fields, "Load demo data" button, result list with links, and one line on how to remove it (filter by the `fieldops-demo` label; delete the two pages).
- Scope: add `write:confluence-content` (confirm with `forge lint`). Record in `docs/DECISIONS.md`.
- Admin check as in step 1. Partial failure reports what was created and what failed; a second click finishes the job.

Tests: idempotent second run creates nothing; partial failure report; non-admin refused; issue type selection skips subtasks; invalid keys rejected before any call.

Done when:
- [ ] On a clean site: install, open Get started, type two keys, one click, open the forklift ticket: repeat-failure alert, procedure and parts all show (smoke-tested and recorded).
- [ ] Clicking twice creates no duplicates.
- [ ] `node scripts/seed-demo.mjs --dry-run` still works.
- [ ] README "For Codegeist judges" rewritten around the button; DEMO_SCRIPT prep updated.

Reviews: `pr-test-analyzer`; `sr-developer`.

## Step 3: zero-click triage note (PR C)

Why: impact and design. The technician is warned before opening the ticket.

- `trigger` on `avi:jira:created:issue` -> `src/triggers/issue-created.js`. Runs as the app; there is no user.
- Flow: load config (stop if `autoTriage` is off) -> claim `autotriage:<issueId>` in storage (stop if already claimed: at-least-once delivery) -> fetch the issue -> detect the asset (stop if none) -> history -> procedure -> post one internal comment only if there is a repeat failure or a matched procedure.
- **Disclosure rules** (a note is visible to everyone who can see the issue, so it must not reveal what they could not otherwise see):
  - history is limited to the **same project** and excludes issues that have a security level;
  - the note gives counts, the repeat alert and issue keys only; it never quotes comments or technician notes;
  - a procedure is named and linked only if the page has **no read restrictions** (`/wiki/rest/api/content/{id}/restriction/byOperation/read`); otherwise the note says a procedure exists in Confluence without naming it.
- The comment uses the same internal property as the sign-off. Failures are logged by status only and never rethrown (no retry storms).
- Admin page toggle "Post a triage note on new tickets".

Tests: off switch; no asset; nothing useful to say -> no comment; duplicate delivery -> one comment; other-project issues never counted or named; security-level issues excluded; restricted page not named; comment body snapshot contains no comment text from other issues.

Done when:
- [ ] Creating "Forklift ASSET-402 leaking again" on the demo site produces one internal note within seconds, with the repeat alert and the procedure link.
- [ ] Creating an unrelated ticket produces nothing.
- [ ] All disclosure tests above exist and pass; `sr-developer` has traced each rule.
- [ ] README and SKILL unaffected; DEMO_SCRIPT gets the "new ticket" shot.

Reviews: `pr-test-analyzer`; first `sr-developer` review on Opus (app-mode data exposure).

## Step 4: Rovo agent (PR D)

Why: theme fit ("build with context") and a third way to use the same tools, inside Atlassian.

- `rovo:agent` `fieldops-triage-agent`, name "FieldOps Triage", with the four existing actions.
- Prompt: condensed from `SKILL.md` (same order: history and repeat warning first, safety before steps, never invent parts or steps, sign-off only after explicit confirmation showing exactly what will be posted).
- Conversation starters: "Triage this ticket", "Has this asset failed before?", "Find the repair procedure", "Sign off my diagnostic".
- `triage-ticket`: `issueKey` becomes optional in the manifest; when missing, the handler uses `payload.context.jira.issueKey`. That value selects which issue to read; access is still enforced as before.
- Enable `app.rovo` in `manifest.yml` if the CLI accepts it by then; otherwise leave the comment and note it in the README.

Tests: manifest validation; handler default from context; explicit input wins over context; missing both -> clear error.

Done when:
- [ ] In Rovo chat on the demo forklift ticket, "Triage this ticket" returns history, alert and procedure without typing the key (smoke-tested and recorded).
- [ ] The agent asks before posting a sign-off.
- [ ] README lists the three surfaces: panel, Rovo agent, MCP.

Reviews: `pr-test-analyzer`; `sr-developer` on Sonnet.

## Step 5: sign-off with consequences (PR E)

Why: impact. A sign-off should move work, and the stored history should be used.

- On sign-off, add labels `fieldops-signed-off` and, when parts were requested, `parts-needed` (issue update; a label failure is reported as `labelsAdded: false`, never as a failed sign-off). README shows the one-line JQL for a parts desk queue.
- Store a second copy by asset: `asset-signoffs:<ASSET-ID>`, last 10 `{ issueId, issueKey, signedAt, partsNeeded, sopTitle }`.
- History card and `get-asset-history`/`triage-ticket`: "Parts used last time" from that list, **only for issues the caller can see** (user mode: confirm with one JQL `id in (...)`; app mode: the existing browse check).
- Mean time between failures: pure function over ticket created dates (needs 2+ tickets), shown as "about N days between failures".
- Panel: a "Search procedures" box on the procedure card when nothing matched (type and symptom fields -> `findRepairSop`). Pairs with the rule that the app never guesses.

Tests: labels added and failure path; asset copy capped at 10; parts-last-time hidden for an issue the caller cannot see (both modes); MTBF maths incl. one ticket and same-day tickets; manual search wiring.

Done when:
- [ ] After signing off the demo forklift ticket with a part, `labels = parts-needed` finds it.
- [ ] A later ticket for the same asset shows the parts used last time, with the source ticket key.
- [ ] A user who cannot see the source ticket does not see its parts (test).
- [ ] The "open the panel once" and "no matching procedure" paths both offer a next action.

Reviews: `pr-test-analyzer`; `sr-developer`.

## Step 6 (cut first if time is short): fleet health page (PR F)

`jira:projectPage`: assets in this project ranked by tickets in the window, with the repeat flag,
last ticket and average days between failures. User mode only, project-scoped JQL, capped at 200
issues with a "showing the most recent" note.

Done when: the demo project shows ASSET-402 at the top with 3 tickets, and a project with no
tagged tickets shows an empty state that links to Get started.

## Step 7: submission pack

- Merge the stack to `main` in order once step 0 passes, so the public repo shows the product.
- Production deploy, sharing enabled, installation link; a clean-site install test following the README word for word.
- Final READY CHECK (architect) on the production head: `docs/reviews/codegeist-ready.md`.
- Video under 5 minutes from `DEMO_SCRIPT.md`, updated for: Get started button, the automatic note on a new ticket, the panel, the Rovo agent, Claude Code with `/fieldops-triage`, the parts queue.
- Devpost text: problem, audience, what it does, how it meets the technology requirement (Forge modules used), the MCP bonus write-up (rovo:mcp tools + open-source `SKILL.md`), judge setup steps.

## Dates

| By | What |
|---|---|
| 12-10 | Steps 1 to 6 built and reviewed (done) |
| 12-13 | Step 0 complete on a real site; fixes from it merged into the stack |
| 12-15 | Stack merged to `main` |
| 12-17 | Code freeze |
| 12-18 | Production deploy, clean-site install test, READY CHECK |
| 12-19 | Video recorded |
| 12-20 | Submission entered (two days of slack) |

## Needs the site owner

1. Developer site and Forge login (blocks step 0; needed by 12-13).
2. Screen recording of the demo on the real site, and the Devpost submission itself.
3. Sharing the app in the developer console to get the installation link.

## Not in scope

Marketplace listing, Teamwork Graph, JSM Assets integration (noted as the natural next step in
the README), deleting demo data from the app, languages other than English.
