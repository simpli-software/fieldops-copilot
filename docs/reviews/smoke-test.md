# Old Hand: site smoke test and runbook

Purpose: prove on a real Atlassian site every feature that exists, in an order where an early failure stops the run. Nothing here adds a feature. Site address is written `<site>`. Ticket keys are written by name: `<FORKLIFT>` is the demo ticket "Forklift ASSET-402 hydraulic leak at mast cylinder", `<BUS>` is "School bus UNIT-12 overheating on morning route", `<PAST1>` and `<PAST2>` are the two earlier ASSET-402 tickets.

Checks S1 to S32 come from the build plan and the protocols plan. S41 to S43 are new (S33 to S40 are reserved for features not yet built). Every check has one home stage; a few have a later sub-step, marked.

Who does what: the account owner types the login and `forge register`. Everything after that runs from the repository checkout, with a browser for the screens. Use `npx --no-install forge ...` for every Forge command (CLI 16.1.0 is a dev dependency).

## 1. Before the window (no login needed)

- [ ] Branch to deploy: the top of the reviewed stack, which holds every built feature (the rename, settings, demo data, triage note, Rovo agent, sign-off, fleet page, shift handover with its review fixes, and the failed-read fixes). At the time of writing that is the branch carrying this file, on top of `fix/failed-reads-and-wording`. Parked branches are not deployed. `main` holds nothing of the product.
- [ ] `npm ci`, then `npm run gate` green on that head (tests, manifest validation, offline Forge lint, 0 errors).
- [ ] `manifest.yml` `app.id` is the placeholder `ari:cloud:ecosystem::app/00000000-0000-0000-0000-000000000000`. A first deploy fails until `forge register` replaces it. Keep the rewritten `app.id` uncommitted until the run ends.
- [ ] Known first-deploy risks, in order of likelihood: (1) the placeholder app id; (2) `icon: resource:panel-icon;icon.svg` on `rovo:agent` (only the schema accepts it; if the install rejects it, delete that one line, see S27); (3) `filter: ignoreSelf: true` on the trigger (S17); (4) the `app.rovo` block must stay commented (CLI 16.1.0 rejects it, see S24). No environment variables are used; set none.
- [ ] Apply the temporary diagnostic lines in Appendix A before the first deploy (names only, never values; none are committed). Several checks cannot record field names without them.
- [ ] Have ready: a second, non-admin user with Jira access and no Confluence admin rights; a private browser window for that user; the Claude Code CLI with this repo's `SKILL.md`; a CSV file for E1 (command in E1).
- [ ] Do not touch the other app on the site (projects SHIP, INC, REL). Never edit a permission scheme or issue security scheme those projects share: create a new one and attach only FLEET.

## 2. Bring-up (commands in order)

1. **Login (owner).** `npx --no-install forge login`, then `npx --no-install forge whoami`. Success: whoami prints the account. Failure: wrong token or expired; log in again.
2. **Register (owner).** `npx --no-install forge register "Old Hand"` (options: `--personal`, `-s <Developer Space id>`; list spaces with `npx --no-install forge developer-spaces list`; `-y` accepts terms). Success: `manifest.yml` `app.id` is now a real UUID. Failure: a Developer Space is required and none exists: `forge developer-spaces create`. Note the UUID: it is `<appId>` for the MCP URL.
3. **Provision the demo site.** `npx --no-install forge site provision` (one demo site per developer account; `forge site deactivate` frees it, do not run that). Success: it prints a site address (wording not confirmed); record it as `<site>`. Failure: a demo site already exists for the account (then use it) or Jira/JSM/Confluence/Rovo not all present: stop and read the console message.
4. **Lint with the login.** `npx --no-install forge lint -e development`. Success: no errors. Failure: a scope or module error: fix `manifest.yml`, commit nothing yet, repeat. A warning about a missing `app.rovo` is expected (S24).
5. **Deploy.** `npx --no-install forge deploy -e development`. Success: deployment finishes without validation errors. Failures: placeholder `app.id` (redo step 2); `rovo:agent` icon rejected (S27); a module key error (read the first error line, fix that line in `manifest.yml`).
6. **Install on Jira first.** `npx --no-install forge install -e development --product jira --demo-site --confirm-scopes`. Success: "installed". Failure: "scopes changed" means add `--upgrade`; "already installed" is fine. **Stop here and run S12, S2 and S7 (Stage A) before step 7**, because S7 needs Confluence not yet installed.
7. **Enable the MCP tools, then install Confluence.** At admin.atlassian.com > Apps > Sites > `<site>` > Connected apps > Old Hand, switch on the five tools: `triage-ticket`, `get-asset-history`, `find-repair-sop`, `log-diagnostic-signoff`, `shift-handover` (wording not confirmed). If it fails with "not allowed to expose its tools", turn them off and on again. Then `npx --no-install forge install -e development --product confluence --demo-site --confirm-scopes`. If the tools turn off after the Confluence install, switch them on again and note it under S8.
8. **Confirm.** `npx --no-install forge install list -e development`. Success: two rows, Jira and Confluence, both in `development`.
9. **Logs.** There is no follow option: after each check run `npx --no-install forge logs -e development -s 5m -n 100`. Narrow to one function with `-f <functionKey>` (for example `-f issue-created-fn`, `-f shift-handover-fn`, `-f panel-resolver`), or one call with `-g` (group by invocation). Look for lines starting `Old Hand` and `DIAG`; a `Old Hand ... stopped` or `... failed with HTTP nnn` line names the failure.
10. **Fix loop.** Code change: `npx --no-install forge deploy -e development`, reload. A change to `scopes` or modules also needs `npx --no-install forge install --upgrade -e development --product jira --demo-site --confirm-scopes` (and again for confluence). `forge tunnel -e development` runs function code locally for quick edits (Docker need not confirmed); results from the tunnel do not replace a check on the deployed app.
11. **Site ground to create now (browser):** Jira project FLEET (software, key FLEET); project FLEETSD (service management; menu wording not confirmed); an empty software project FLEETE (used by S41 and E1); Confluence space OPS if it does not exist. Do not raise a highest-priority incident-type request in FLEETSD while the other app on the site is being tested. The second user needs access to FLEET and FLEETE, not FLEETSD.

## 3. The checks

For every check: **Proves** / **Steps** / **Expect** / **If it fails** / result line. Reload the page once before calling a screen wrong. After a create, Jira search and Confluence search can lag by up to a minute.

### Stage A: install and first render (stop on any fail)

Run S12, S2, S7 right after step 6 of the bring-up, then bring-up steps 7 and 8, then S1, S26, S27.

**S12 First use shows the access prompt (Jira only installed).**
Proves: the platform shows its "allow access" prompt, not an error, to a user who never used the app.
Steps: signed in as the owner, open any FLEET issue (create "Test issue no tag" first). Open the Old Hand panel (look in the issue view; under the apps/panels list if not visible, menu wording not confirmed). Click allow. Then open the Old Hand settings page (S13 gives the route); note whether a second prompt appears.
Expect: an access prompt appears before any content; after allow the panel loads. A second prompt for the settings page is acceptable, its absence too: record which. A repeat after a scope-adding upgrade is E2.
If it fails: a red "Something went wrong" or "Could not reach Old Hand" instead of a prompt means the consent error is being swallowed: `src/lib/errors.js` (`safely`, `isConsentError`), `src/frontend/index.jsx` `call()`, `src/frontend/admin.jsx` `call()`.
Result: [ ] pass [ ] fail  Notes:

**S2 Panel renders on a Jira issue and on a JSM request; UI Kit props behave.**
Proves: the three cards render and the form controls work on the real renderer.
Steps: on "Test issue no tag" (FLEET): watch the first moment as it loads. Type `ASSET-402` into the field (placeholder "ASSET-402 or UNIT-12"), click Load, then Change. Create a request in FLEETSD named "School bus overheating on morning route" (no asset tag) and open it in the agent view; open the panel. Click each checkbox that exists, once.
Expect: the title is "Old Hand". First render goes straight to "No asset tag found in this ticket. Enter one to load its history." with no earlier flash of that text on a ticket that has a tag (checked again on `<FORKLIFT>` in S3). Load shows the history card; Change shows the field with the current tag. Checkboxes tick and untick; lozenges show colour; links such as `/browse/KEY` open the issue. The JSM request shows the same panel.
If it fails: blank or spinner forever: `src/frontend/index.jsx`, `src/resolvers/index.js`; a wrong checkbox state: `onChange={(e) => ...e.target.checked}` in `index.jsx`; flash of the wrong text: the setter order in the `getContext` effect.
Result: [ ] pass [ ] fail  Notes:

**S7 Confluence missing is said plainly (Jira install only, Confluence not yet installed).**
Proves: the procedure card tells the user Confluence is not available, not a generic error.
Steps: on "Test issue no tag", set the asset tag `ASSET-402`; read the Repair procedure card. Open the settings page and read the setup checklist.
Expect: the procedure card says plainly that Confluence is not reachable or not installed; the checklist shows a red "No" for "Confluence reachable" with the install hint. Known gap: the card may show the generic text "Something went wrong talking to Jira or Confluence. Try again." (record which).
If it fails: the generic text is the known gap; fix in `src/lib/errors.js` and `src/lib/service.js` `findRepairSop` (map a Confluence 401/403/404 to a clear `InputError`).
Result: [ ] pass [ ] fail  Notes:

**S1 Manifest deploys and both installs succeed.**
Proves: the whole manifest is accepted by the platform.
Steps: bring-up steps 5, 6, 7 and 8 completed; `forge install list` read again.
Expect: deploy had no errors; two installs listed (Jira, Confluence).
If it fails: the console message names the module key; `manifest.yml`.
Result: [ ] pass [ ] fail  Notes:

**S26 Everything registers under the `oldhand-*` names.**
Proves: panel, settings page, fleet page, trigger, MCP server, agent are present under the new keys.
Steps: panel on an issue (title "Old Hand"); settings page "Old Hand"; project sidebar entry "Fleet health"; `forge logs` later shows function key `issue-created-fn` after S17; admin.atlassian.com lists "Old Hand MCP" with five tools; Rovo lists an agent "Old Hand". After S15, run JQL `labels = oldhand-demo` (4 tickets). After S6, the sign-off ticket has the label `oldhand-signed-off`.
Expect: all six present, the two labels exist. (The demo record is proven by S15's second click.)
If it fails: `manifest.yml` module keys; `src/lib/demo-data.js` `DEMO_LABEL`; `src/lib/service.js` `LABEL_SIGNED_OFF`.
Result: [ ] pass [ ] fail  Notes: (finish this one after Stage B)

**S27 The icon shows and the agent accepts it.**
Proves: `assets/icon.svg` appears on panel, settings page, fleet page; the Rovo agent accepts the `icon:` line.
Steps: look at the panel header, the settings page entry, the Fleet health entry; open the Rovo agent list.
Expect: the Old Hand icon shows on each. If the deploy or install was rejected over the agent icon, delete the single `icon:` line under `rovo:agent` in `manifest.yml`, redeploy, record it as a fail with the fix.
Result: [ ] pass [ ] fail  Notes:

### Stage B: the judge's path on demo data

Use the owner account. Order matters: the fleet page (S25) must be read before the new ticket of S17 (it adds a fourth ASSET-402 ticket).

**S13 Settings page: opens for an admin, appears under Get started, validates, saves.**
Proves: the admin check passes for a real administrator and settings persist.
Steps: (a) open the page from Jira settings > Apps, and from the Get started list (menu wording not confirmed). Read the setup checklist (Confluence reachable: Yes; reminder about MCP tools). (b) Set "Procedure space key (optional)" to `OPS`, click Save. (c) Type `A1` in "Asset prefixes", Save; then restore the defaults field. (d) Add `CR` to Asset prefixes, Save. Create "Crane CR-7 cable fraying" in FLEET; open it. (e) Later in Stage C, as the second user: try to reach the settings page.
Expect: (a) page opens, no "Only Jira administrators" message; (b) "Settings saved."; reload shows `OPS`; (c) red message under Asset prefixes and "Settings were not saved. Fix the fields marked below.", nothing saved; (d) the panel shows asset `CR-7` as the tag; (e) the second user cannot open it (not in the menu, or "Only Jira administrators can view or change Old Hand settings.").
If it fails: admin check false for an admin: `src/lib/admin.js` `requireAdmin` (`/rest/api/3/mypermissions?permissions=ADMINISTER`, field `permissions.ADMINISTER.havePermission`); not under Get started: `manifest.yml` `useAsGetStarted`.
Result: [ ] pass [ ] fail  Notes:

**S15 One click loads the demo data inside the time limit and a second click does nothing.**
Proves: the demo button works on a clean site.
Steps: on the settings page, "Demo data": type `FLEET` and `OPS`, click "Load demo data" and time it. Immediately click it again. Click a `/wiki` page link in the result. Run JQL `labels = oldhand-demo`. Write down `<FORKLIFT>`, `<BUS>`, `<PAST1>`, `<PAST2>`.
Expect: a green "Demo data is ready. Open the forklift ticket FLEET-n to see the panel." with 6 rows: 4 tickets and 2 pages marked "Created" (link text is the key or title); under about 25 seconds. Second click: all 6 rows "Already there". The page links open in Confluence. JQL returns 4 tickets. The JSM-project variant is E3.
If it fails: a red message or "Failed" rows: read `forge logs -f admin-resolver` (line `Old Hand demo data item failed: ...`); `src/lib/seed.js`, `src/lib/demo-data.js`. Over 25 seconds: split the work in `seed.js`. Pages "Failed" while tickets are "Created": the page calls use the older Confluence content paths (`/wiki/rest/api/content`); record the status code, since a replacement on the current page API is the prepared fallback.
Result: [ ] pass [ ] fail  Notes:

**S3 History: the search returns what the service expects.**
Proves: `POST /rest/api/3/search/jql` returns ids, comments and paging as the code reads them, and the phrase search finds `ASSET-402`.
Steps: open `<FORKLIFT>`; read the Asset history card (wait a minute and reload if empty).
Expect: a red "Repeat failure" box "ASSET-402 has 3 tickets in the last 90 days. Check root cause, not just the symptom."; two past tickets (`<PAST1>`, `<PAST2>`) as links with a status lozenge and a date; "Last note (<author>, <key>): ..." quoting the technician's comment (the tilt-fitting note, "Seal looks worn again"); a line about the time between tickets (probably "less than a day", the demo tickets were made together).
If it fails: an error under the card or "0 tickets": `src/lib/service.js` `getAssetHistory`, `src/lib/http.js` `issueList`, `src/lib/matcher.js` `buildAssetJql`; `forge logs -f panel-resolver`.
Result: [ ] pass [ ] fail  Notes:

**S4 Procedures: the CQL returns bodies and labels.**
Proves: the Confluence search finds the demo procedure with safety, steps and parts.
Steps: on `<FORKLIFT>` read the "Repair procedure" card and the "Sign off and request parts" card (wait one to three minutes after S15 if it says no procedure).
Expect: link "SOP: Forklift hydraulic leak repair" (opens in a new tab); "Safety first" with 3 checkboxes (lock out the key switch, PPE, lower the forks); "Steps" with 5 checkboxes; sign-off card "Parts from the procedure" lists `HC-4471-K` and `HO-AW32-5G`. Ticket `<BUS>` shows the cooling procedure with `TS-195-BUS`, `FB-8PK-1540`.
If it fails: still "No matching procedure" after 3 minutes: Confluence indexing or the CQL; `src/lib/matcher.js` `buildSopCql`, `src/lib/service.js` `findRepairSop`; check the "Procedure space key" is `OPS` and the pages have the label `sop`.
Result: [ ] pass [ ] fail  Notes:

**S5 Checklist ticks survive a reload.**
Proves: storage prefix reads and writes work.
Steps: on `<FORKLIFT>` tick the first two safety items and one step; reload the issue.
Expect: the same three boxes are still ticked; no "Tick not saved" warning. Untick one, reload: it stays unticked.
If it fails: `src/lib/service.js` `setChecklistItem`/`getChecklist`, `src/lib/forge.js` `storage.listPrefix`.
Result: [ ] pass [ ] fail  Notes:

**S6 Sign-off posts, is internal on JSM, and the mention renders.**
Proves: the compliance comment and its labels work.
Steps: on `<FORKLIFT>`: with the 3 ticks from S5, tick part `HC-4471-K`, type technician name `Test Tech`, click "Sign off 3 steps". Open the comment list. Then on the FLEETSD request from S2: tick two steps, tick one part, name, click Sign off; open it as an agent.
Expect: green "Signed off: Comment added to FLEET-n at <time>. 1 part(s) requested." The comment is headed "Old Hand diagnostic sign-off" with Technician, Signed at (UTC), "Submitted by" showing the owner as a clickable @name (not raw text), Asset, Procedure, the completed steps, "Parts needed (1)", and "Recorded by Old Hand via issue panel." On the JSM request the comment is marked as an internal note (not visible in the customer portal). On the software project it is an ordinary comment.
If it fails: no internal marking on JSM: `src/lib/signoff.js` `INTERNAL_COMMENT_PROPERTIES` (`sd.public.comment`); mention shows as text: `buildSignoffAdf` mention node; comment missing: `src/lib/service.js` `logDiagnosticSignoff`.
Result: [ ] pass [ ] fail  Notes:

**S25 Fleet health page (basic).**
Proves: the page is in project navigation, reads the project from its context, ranks assets, and shows the empty state.
Steps: open FLEET, then Fleet health in the project sidebar (menu wording not confirmed). Open FLEETSD, then its Fleet health. The 200-ticket load is E1.
Expect: FLEET: "Assets in FLEET ranked by tickets in the last 90 days. Repeat failure is 2 or more."; a table with ASSET-402 first (3 tickets, red "Repeat failure", latest ticket link and date, interval) and UNIT-12 (1, "No"), CR-7 if S13(d) was done. FLEETSD (only untagged requests): "No assets found in this project yet" with a pointer to Get started. Relative links inside table cells open the issue.
If it fails: "Could not tell which project this page is open in": the project key is not at `context.extension.project.key` (`src/resolvers/fleet.js`; read the `DIAG fleet` log line); table cell trouble: `src/frontend/fleet.jsx`.
Result: [ ] pass [ ] fail  Notes: (200-ticket timing in E1)

**S17 Triage note on a new ticket.**
Proves: the trigger fires once, runs as the app and posts one internal note; an unrelated ticket gets none.
Steps: in FLEET create a Task with summary `Forklift ASSET-402 leaking again` (empty description). Wait 10 seconds, reload it. Then create "Replace lobby light bulbs". Then `forge logs -f issue-created-fn -s 5m`.
Expect: one comment "Old Hand triage note": "Repeat failure: ASSET-402 has 4 tickets in the last 90 days, including this one.", "Earlier tickets:" with up to three keys, "Procedure: a matching repair procedure is available in the Old Hand panel on this ticket.", and "Posted automatically by Old Hand when the ticket was created." No Confluence title or link in it. The light-bulb ticket has no comment. The logs show one invocation per ticket and no `Old Hand auto-triage stopped` line (so the note did not start another run). A duplicate event cannot be forced; if the logs show two invocations for one ticket, check that only one note exists. Record how the note looks on this software project (ordinary comment?).
If it fails: no note: `forge logs` text names it (`HTTP 4xx` = a call refused); settings "Post a triage note on new tickets" off; `src/triggers/issue-created.js`, `src/lib/auto-triage.js`; two notes: the claim in `auto-triage.js` (storage `FAIL_IF_EXISTS` result); a loop: `manifest.yml` `ignoreSelf`.
Result: [ ] pass [ ] fail  Notes:

**S10 The created-event carries what the trigger needs.**
Proves: the event holds the issue id and key; records which fields arrive.
Steps: read the `DIAG event` line from S17's logs.
Expect: names only, such as event keys and `issue` keys including `id` and `key`. Pass means the note in S17 was posted and `idType`/`hasKey` show the id and key present. No identity field is needed (the trigger runs as the app).
If it fails: the trigger stops before the issue fetch: `src/lib/auto-triage.js` start of the handler.
Result: [ ] pass [ ] fail  Notes:

### Stage C: permissions and disclosure with the second user

Order: S9 first, then S41, S42, S43 on the same connection, because all four need a user who has never opened an Old Hand screen. Only after those, the second user opens the panel. If the MCP client cannot connect at all, fix that (see S8 notes) before the second user opens anything.

Setup (browser): the second user can browse FLEET and FLEETE, cannot browse FLEETSD. If FLEET's permission scheme is shared with another project, copy it to a new scheme for FLEET (menu wording not confirmed) and in the copy remove "Edit issues" for the second user's group or role while keeping "Add comments". Create an issue security scheme with a level "Restricted" whose members exclude the second user, attached to FLEET only. Connect the client as the second user: `claude mcp add --transport http oldhand https://mcp.atlassian.com/forge/<appId>` (replace `<appId>` with the UUID at the end of `app.id`), then `/mcp`, pick `oldhand`, sign in as the second user in a private window (re-authentication wording not confirmed).

**S9 Second user, no panel consent.**
Proves: an MCP call by a user who never used the panel either works through the app-mode fallback or says what to do.
Steps: call `triage-ticket` with `{"issueKey": "<FORKLIFT>"}`.
Expect: one of two results, record which: (1) a normal triage result (the fallback works); (2) `{"error": "Old Hand cannot act for you from this client yet. Open the Old Hand panel on any Jira issue once, allow access, then try again."}`. If (2), S41 to S43 cannot reach app mode: record them "not reached", they stay open.
If it fails: any other error (generic "Something went wrong"): `forge logs -f triage-ticket-fn`; `src/mcp/actions.js` `run`.
Result: [ ] pass [ ] fail  Notes: which of (1) or (2):

**S41 The project-level permission check as the app accepts `projects` and returns granted ids.**
Proves: `POST /rest/api/3/permissions/check` with `projectPermissions[].projects` (integer ids) answers with the granted project ids, so an empty project the caller may browse is not reported as missing.
Steps: second user, same connection, call `shift-handover` with `{"projectKey": "FLEETE"}` (empty project they can browse).
Expect: the normal text "No open tickets were found in FLEETE. To try Old Hand on sample tickets, open the Old Hand settings page in Jira administration and choose Load demo data." Read the `DIAG` lines in `forge logs -f shift-handover-fn`: reply field names including `projects` present.
If it fails: the uniform "Project not found, or you do not have permission to view it" means the reply did not list the project id as granted (entry absent, empty list, or the request shape was not accepted): `src/lib/service.js` `canBrowseProject`. Record the reply field names. A generic "Something went wrong" means the request itself failed.
Result: [ ] pass [ ] fail  Notes: (needs S9 outcome 1)

**S42 A caller with no permission on the project: entry omitted, empty list, or error.**
Proves: the same call for a project the second user cannot see gives the uniform message, identical to a project that does not exist.
Steps: second user calls `shift-handover` with `{"projectKey": "FLEETSD"}` (exists, they cannot browse) and with `{"projectKey": "ZZZNONE"}` (does not exist). Compare the replies word for word. Read the `DIAG` lines for FLEETSD.
Expect: both replies are "Project not found, or you do not have permission to view it", no counts. Record the raw shape seen in the logs, field names only: entry present with empty `projects`, entry absent, or an error status.
If it fails: the code answers the uniform message for anything short of a positive grant, so a difference can only come from a failed request for one of the two keys: read the log line. Different text between the two keys is a disclosure leak: stop and fix.
Result: [ ] pass [ ] fail  Notes: shape seen:

**S43 As the app, `GET /rest/api/3/project/{key}` for a project the app cannot see.**
Proves: which status Jira returns (404 or 403) and whether such a project exists on the site.
Steps: from the `DIAG project lookup` lines of S41 and S42 read the status for FLEETE and FLEETSD (the lookup runs only when the app's own search found issues and none was visible to the caller). If the app can see every project, no 403 or 404 occurs. To look for an app-invisible project, list projects in Jira and check whether any has access restricted to named people only (menu wording not confirmed); if one exists, create nothing in it, call the handover on its key as the second user and read the line.
Expect: record `200` for FLEETE and FLEETSD (the app can see them), and either the 404 or 403 seen for an app-invisible project, or "none exists on this site".
If it fails: a status other than 200, 403, 404 or 400 is thrown, not mapped: `canBrowseProject`.
Result: [ ] pass [ ] fail  Notes: statuses seen:

Now the second user opens an Old Hand panel and allows access. Run S13 step (e) from Stage B here.

**S21 Labels follow edit rights; the parts queue finds the ticket.**
Proves: `labels = parts-needed` finds a signed-off ticket and a comment-only user gets the note plus `labelsAdded: false`.
Steps: as the owner, run JQL `labels = parts-needed`. Second user (comment but no edit): open `<BUS>`, tick two steps and one part, name, Sign off.
Expect: owner's JQL finds `<FORKLIFT>` (indexing may take a minute). Second user: green "Signed off", the comment is posted, and a warning "The sign-off comment was posted, but you cannot edit this issue, so the labels were not added." (or "...Jira would not accept the labels..."); the ticket gets no labels. Record the exact text.
If it fails: label update answers differently: `src/lib/service.js` `logDiagnosticSignoff` label block (`LABELS_NO_EDIT`, `LABELS_REFUSED`).
Result: [ ] pass [ ] fail  Notes:

**S22 Parts history shows on a later ticket and is hidden from a user who cannot see the source.**
Proves: "Parts requested on KEY (date)" works and respects viewing rights.
Steps: open "Forklift ASSET-402 leaking again" (from S17) as the owner and as the second user. Then, as the owner, set issue security level "Restricted" on `<FORKLIFT>`. The second user reloads "leaking again".
Expect: before restricting, both see "Parts requested on `<FORKLIFT>` (date): HC-4471-K". After, the owner still sees it; the second user does not, and no key of `<FORKLIFT>` appears.
If it fails: shown to both after restriction: `src/lib/service.js` (the history list filter for the viewer) is leaking; stop and fix. Never shown: the sign-off copy was not saved (`assetCopySaved`), check S6 asset tag in the ticket.
Result: [ ] pass [ ] fail  Notes:

**S18 Triage note disclosure: security levels, JSM internal, `security: null`.**
Proves: the note never counts a secured issue; the search returns `security: null` for unsecured ones; the note is internal on JSM.
Steps: with `<FORKLIFT>` restricted (S22), create in FLEET "Forklift ASSET-402 leak third time". Read the note. Then create a request in FLEETSD "School bus UNIT-78 overheating on morning route" (customer portal or agent view) and open it as an agent. Read `forge logs -f issue-created-fn` for the line `a search result had no security field`.
Expect: FLEET note says "ASSET-402 has 4 tickets in the last 90 days, including this one" (`<PAST1>`, `<PAST2>`, "leaking again", this one) and does not list `<FORKLIFT>`. No log line about a missing security field. The FLEETSD note says only that a procedure is available in the panel (no repeat, nothing else), and is an internal note.
If it fails: a count including `<FORKLIFT>`: `src/lib/auto-triage.js` security check (the secured ticket is being counted: stop and fix); log line present: the search omits `security`, add it to the requested fields; note public on JSM: `INTERNAL_COMMENT_PROPERTIES`.
Result: [ ] pass [ ] fail  Notes:

### Stage D: Rovo agent and MCP from an outside client (owner account)

Switch the client back to the owner (re-authenticate as the owner). The ticket counts for ASSET-402 now include the extra tickets from Stage C; read them from the panel before comparing.

**S8 MCP from Claude Code as a normal user after panel consent.**
Proves: all tools work through the Atlassian MCP gateway as the calling user.
Steps: list tools; call `triage-ticket {"issueKey":"<FORKLIFT>"}`; `get-asset-history {"assetId":"ASSET-402"}`; `find-repair-sop {"assetType":"forklift","symptom":"hydraulic leak"}`; `log-diagnostic-signoff {"issueKey":"<BUS>","technician":"MCP Tester","completedSteps":"[\"Check coolant level\",\"Check fan clutch\"]","partsNeeded":"[\"TS-195-BUS\"]"}`.
Expect: five tools listed (four if `shift-handover` is off). triage returns the issue, asset `ASSET-402`, history with `repeatFailure: true`, the forklift procedure. History returns tickets, `failuresInWindow`, `lastTechnicianNote`. SOP search returns the forklift procedure with `safety`, `steps`, `parts`. Sign-off returns `ok`, `commentId`, `signedAt`, `labelsAdded: true`, and the comment on `<BUS>` says "via MCP" with the owner mentioned.
If it fails: tools missing: they were not switched on (bring-up 7) or the Confluence install turned them off; cannot connect: the `<appId>`; `{"error": ...}` text: `src/mcp/actions.js`.
Result: [ ] pass [ ] fail  Notes:

**S28 The skill and the `oldhand` client name work as written.**
Proves: README and `SKILL.md` instructions are right.
Steps: `mkdir -p ~/.claude/skills/oldhand-triage`, `cp SKILL.md ~/.claude/skills/oldhand-triage/SKILL.md`; start Claude Code; run `/oldhand-triage <BUS>`.
Expect: the skill reads the ticket, says there is no repeat warning for UNIT-12 (or notes the S8 sign-off), shows the cooling procedure with safety first and the parts, and asks for confirmation before posting anything. Then ask it for a shift handover of FLEET: it calls `shift-handover` and opens with the record-as-of line.
If it fails: `SKILL.md`, README "Use it from Claude Code".
Result: [ ] pass [ ] fail  Notes:

**S20 `triage-ticket` with no issue key.**
Proves: an input marked `required: false` is optional for MCP callers.
Steps: call `triage-ticket` with `{}`; then with `{"issueKey":"<FORKLIFT>"}`.
Expect: `{"error": "No issue key given and no issue is open. Give an issue key such as FLEET-12."}`; then a normal result. If the client refuses `{}` before calling, record that (the platform treats the input as required).
If it fails: `manifest.yml` action `triage-ticket` `required`, `src/mcp/actions.js` `triageIssueKey`.
Result: [ ] pass [ ] fail  Notes:

**S11 In Rovo chat on an issue the open issue key arrives in `payload.context`.**
Proves: no key typing is needed in chat.
Steps: open `<FORKLIFT>`, open Rovo chat from that page (how Rovo opens: wording not confirmed), choose the agent "Old Hand". Type "Triage this ticket". Read the `DIAG` line in `forge logs -f triage-ticket-fn`.
Expect: the agent answers for `<FORKLIFT>` without asking for a key; the log line shows `jira` keys including `issueKey`.
If it fails: the agent asks for the key: the context is not passed; the chat does not offer it: agent not visible (`rovo:agent` registered but not listed); `src/mcp/actions.js` `triageIssueKey`.
Result: [ ] pass [ ] fail  Notes:

**S19 Rovo agent end to end.**
Proves: the agent triages, keeps its rules, and acts as the chat user.
Steps: in the same chat: "Triage this ticket", "Has this asset failed before?", "Find the repair procedure", then "Sign off my diagnostic" on the "leaking again" ticket, giving name, steps and parts, and answer the confirmation with "yes".
Expect: history and the repeat warning first (count, days, last technician note with author and key), then the procedure with safety before steps, then a short card. For the sign-off it first shows the ticket key, name, steps and parts exactly as they will be posted and waits for a yes; after yes the comment appears and says it was submitted by the chat user (the owner). The log shows the `(payload, context)` field names.
If it fails: the agent posts without asking: the prompt in `manifest.yml`; the wrong identity on the comment: `src/lib/forge.js` `invokerAccountId`.
Result: [ ] pass [ ] fail  Notes:

**S23 Sign-off through the MCP tool and the Rovo agent feeds the parts history from the ticket's own tag.**
Proves: both paths store the per-asset copy when the ticket names the asset.
Steps: the MCP sign-off from S8 was on `<BUS>` (tag UNIT-12): call `get-asset-history {"assetId":"UNIT-12"}`. The agent sign-off from S19 was on the "leaking again" ticket (tag ASSET-402): call `get-asset-history {"assetId":"ASSET-402"}`.
Expect: UNIT-12: `partsLastTime` with `TS-195-BUS` and the key `<BUS>`. ASSET-402: `partsLastTime` names the "leaking again" key (the newest). Sign-off results carry `assetCopyAssetId`.
If it fails: `assetCopySaved: null` or false: the asset was not found in the ticket text (`src/lib/service.js`, first-tag rule).
Result: [ ] pass [ ] fail  Notes:

**S29 `shift-handover` from an MCP client (and the updated project-level answers).**
Proves: the read-only brief works with a key, with none, and for a project the caller cannot see.
Steps: call `shift-handover {"projectKey":"FLEET"}`; `shift-handover {}`. The project the caller cannot see is covered by S41 and S42; the 200-ticket timing is E1.
Expect: with the key: "This is the record as of <time>. Check the machine and the ticket before acting." Sections in order (left-open absent): Repeat failures with ASSET-402 and its open keys, Waiting on parts, In flight (all open FLEET tickets; count them in Jira with `project = FLEET AND statusCategory != Done` first), Since last shift (12 hours), and a first thing to do. As the owner (user mode) the cut-off notes can appear on large projects. With no key: "No project key given and no project or issue is open. Give a project key such as FLEET."
If it fails: `src/lib/service.js` `getShiftHandover`, `src/lib/handover.js`; HTTP 400 on a search: the JQL (S31).
Result: [ ] pass [ ] fail  Notes:

**S31 The two handover searches are accepted and return the expected fields.**
Proves: `statusCategory != Done` and `created >= "-90d"` work; the status category field names are as read.
Steps: read `forge logs -f shift-handover-fn` after S29 for `HTTP 400`; open Jira's issue search and run `project = FLEET AND statusCategory != Done ORDER BY created DESC` and `project = FLEET AND created >= "-90d"`.
Expect: both run; the handover lists the same open tickets. Record the status category field path seen (`fields.status.statusCategory.key`).
If it fails: the handover returns "Something went wrong" or an empty list that does not match Jira: `src/lib/handover.js` field names, `HANDOVER_FIELDS` in `service.js`.
Result: [ ] pass [ ] fail  Notes:

**S30 Rovo chat: "Brief me for my shift" with a project or issue open.**
Proves: the project key arrives without typing.
Steps: open the FLEET board or `<FORKLIFT>`, in Rovo chat with "Old Hand" type "Brief me for my shift". Read the `DIAG` line.
Expect: the brief for FLEET, sections as in S29, the time computed and the record-as-of line, and the first thing to do chosen by the tool. The log shows which `jira` field carried the project (`projectKey` or only `issueKey`).
If it fails: the agent asks for the key: `src/mcp/actions.js` `handoverProjectKey`.
Result: [ ] pass [ ] fail  Notes:

**S32 `sinceHours`.**
Proves: the argument changes the "since last shift" list, defaults to 12, and an out-of-range value is treated as the default.
Steps: `shift-handover {"projectKey":"FLEET","sinceHours":8}`, then without it, then `{"projectKey":"FLEET","sinceHours":500}`. Read the `DIAG` line `sinceHoursType`.
Expect: titles "Since last shift (8 hours)", "(12 hours)", "(12 hours)". Record the type it arrives as (number or string); a string "8" is accepted.
If it fails: `src/lib/handover.js` `normaliseSinceHours`.
Result: [ ] pass [ ] fail  Notes:

**S14 A setting saved on the settings page is seen by the MCP tools and the trigger.**
Proves: all surfaces read the same storage.
Steps: owner sets "Repeat threshold" to `4` and turns "Post a triage note on new tickets" off, Save. Reload `<FORKLIFT>`; call `get-asset-history {"assetId":"ASSET-402"}`; create "School bus UNIT-12 overheating again" in FLEET. Then restore threshold 2 and the checkbox on, Save.
Expect: panel and MCP report no repeat failure (3 tickets or more but below 4); the new ticket gets no note even though a procedure matches; after restoring, a repeat of the history shows the repeat flag again.
If it fails: one surface still sees the old value: `src/lib/config.js` `loadConfig` and the code that reads it on that path.
Result: [ ] pass [ ] fail  Notes:

### Stage E: edge cases and timings

**E1 Bulk load, then S25 (timing) and S29 (timing).**
Create a CSV outside the repository: `node -e "const r=['Summary,Description,Issue Type'];for(let i=1;i<=200;i++){r.push('Pump PUMP-'+(1+i%20)+' seal leak '+i+',\"'+'Hydraulic seal leak reported on the pump. '.repeat(250)+'\",Task')}require('fs').writeFileSync(process.argv[1],r.join('\n'))" <scratch-dir>/fleete.csv`. Import it into FLEETE (Jira settings > System > External system import > CSV; wording not confirmed). Open Fleet health in FLEETE as the owner; call `shift-handover {"projectKey":"FLEETE"}` as the owner and, after the second user has consented in Stage C, as the second user. Record seconds for each.
Expect: the fleet page loads within about 25 seconds and says "Only the most recent N tickets were read ... The time between tickets is not shown" with at most 50 assets; the handover answers with its "only the newest 100 tickets were read" note (as the owner) or one fixed note (as the app). `forge logs` shows no timeout.
If it fails: a timeout or memory line: `src/lib/fleet.js` (cap of 200) and `src/lib/service.js` `getShiftHandover` (the 40 sign-off reads).
Result S25 timing: [ ] pass [ ] fail  Notes:    Result S29 timing: [ ] pass [ ] fail  Notes:

**E2 S12 (second half): re-consent after an upgrade that adds a scope.**
Temporarily add `read:jira-user` to `permissions.scopes` in `manifest.yml` (scope name not confirmed against `forge lint`), deploy, run `forge install --upgrade -e development --product jira --demo-site --confirm-scopes`. Open the panel and the settings page as the owner. Then remove the line and redeploy (no new consent expected).
Expect: an access prompt for the new scope, not an error. Record under S12.
Result: [ ] pass [ ] fail  Notes:

**E3 S15 (JSM variant): demo data into a service project.**
Only after everything that counts ASSET-402 is done. On the settings page type `FLEETSD` and `OPS`, click Load demo data. Record: created, or failed rows with their text (required fields, no usable issue type). Pages read "Already there".
Result: [ ] pass [ ] fail  Notes:

**S16 A space key typed in a different case still finds the procedures.**
Proves: CQL `space =` is case-insensitive.
Steps: settings page: set "Procedure space key" to `ops` (lower case), Save; reload `<FORKLIFT>`; then set it back to `OPS`.
Expect: the same procedure card as S4. If it says no procedure, the CQL is case-sensitive: store the key as the space reports it.
If it fails: `src/lib/matcher.js` `buildSopCql` and `src/lib/config.js`.
Result: [ ] pass [ ] fail  Notes:

**S24 `app.rovo` metadata.**
Proves: whether the CLI now accepts `app.rovo` (required from 2027-01-05).
Steps: `npm view @forge/cli version`; if newer than 16.1.0, `npm install --no-save @forge/cli@latest`. Uncomment the `rovo:` block under `app:` in `manifest.yml`, run `npx --no-install forge lint -e development`.
Expect: pass: keep it, redeploy and re-run S1. Fail ("app should NOT have additional property 'rovo'"): re-comment it, record the CLI version; nothing more can be done now.
Result: [ ] pass [ ] fail  Notes:

**If the demo pages fail in S15 (tickets created, pages failed).** A prepared fallback moves the page read, the page create and the space lookup to the current Confluence page API. It lives on the branch `contingency/demo-pages-v2` and adds three scopes (`read:page:confluence`, `write:page:confluence`, `read:space:confluence`). Record the status code of each failing page call first. Then: merge that branch into the branch being deployed, `npm run gate`, `npx --no-install forge deploy -e development`, then `npx --no-install forge install --upgrade -e development --product confluence --demo-site --confirm-scopes` (and the same for jira), open the settings page, accept the new access prompt, and run S15 again. With the fallback in, also record: whether a page with no labels comes back without a `labels` field; whether a lower-case space key is found; where the new pages sit in the space. If the current calls work, the fallback stays unmerged.

## 4. Stop rules

Stop, fix, redeploy and re-run the stage from its first failed check:
- Anything in Stage A fails: S12 (no prompt or an error), S2 (panel blank), S1 (deploy or install).
- S13 admin check false for an administrator; S15 demo button fails or takes over 25 seconds; S3 history error; S4 no procedure after three minutes with the space key set correctly (everything after depends on them).
- S6 comment not posted; S17 note posted twice or on an unrelated ticket (spam risk).
- Any disclosure result: S22 shown to a user who cannot see the source, S18 counting a secured ticket, S42 different text for a hidden project and a missing one.
- S9 or S8 cannot connect at all (Stage D cannot start; Stage C continues without S41 to S43).

Note and carry on: S7 generic wording, S10 and S30/S32 field names, S16, S24, S27 if the agent works without the icon, S25 and S29 timings (note, then fix in the batch), S28 wording, S41 to S43 when the answer is only a different shape (record it), E2, E3.

Suggested time: Stage A 20 minutes, B 45, C 45 (including the permission setup), D 60, E 40.

## 5. After the run

Record the outcome in this table (copy below, one row per id; a failing id also names the file):

| id | result | note |
|---|---|---|
| S1 | | |
| ... to S32, S41, S42, S43, E1, E2, E3 | | |

Everything that failed is fixed in one batch on one branch, then redeployed once and only the failed checks (and the checks that depend on them) are repeated. Remove every `DIAG` line first (`git grep -n DIAG src` must print nothing). Commit the real `app.id` only on purpose.

## 6. Not covered

S33 to S40 are checks for features that are not built (left-open state, return-to-service check, handover on the fleet page, skipped-step reason); they belong to the protocols plan.

## Appendix A: temporary diagnostic lines (never committed; names only, no values)

Add before the first deploy; search for `DIAG` to remove.
- `src/mcp/actions.js`, first statement of `triageTicket` and `shiftHandover` (turn the arrow into a block): `console.error('DIAG', JSON.stringify({ payload: Object.keys(payload ?? {}), context: Object.keys(context ?? {}), jira: Object.keys(payload?.context?.jira ?? {}), sinceHoursType: typeof payload?.sinceHours }));`
- `src/triggers/issue-created.js`, first line of `handler`: `console.error('DIAG event', JSON.stringify({ top: Object.keys(event ?? {}), issue: Object.keys(event?.issue ?? {}), idType: typeof event?.issue?.id, hasKey: Boolean(event?.issue?.key) }));`
- `src/resolvers/fleet.js`, first line of the `getFleet` function: `console.error('DIAG fleet', JSON.stringify({ ext: Object.keys(context?.extension ?? {}), project: Object.keys(context?.extension?.project ?? {}) }));`
- `src/lib/service.js`, `canBrowseProject`: in the `catch` before `return false`: `console.error('DIAG project lookup', err.status);` after the successful lookup: `console.error('DIAG project lookup 200');` after the permission-check `json(...)`: `console.error('DIAG perm', JSON.stringify({ top: Object.keys(data), entries: (data.projectPermissions ?? []).map((e) => ({ keys: Object.keys(e), projects: Array.isArray(e.projects) ? e.projects.length : 'absent' })) }));`
