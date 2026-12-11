# Plan: adjustments after the landscape review

Status: proposed 2026-12-10. Addendum to `docs/plans/old-hand-protocols.md` (features F1 to F5, site
checks S29 to S40, the drop rule) and `docs/plans/codegeist-build.md` (rules, S1 to S28, dates).
Nothing in those two plans is re-planned here.

Code read at `958f1a1` on `feat/shift-handover`. During this run that branch moved to `caefeec`
(handover review fixes), and the fix branch (failed reads through `list()`, the panel's first
render, "days between tickets") was merged up to it. This plan assumes both are in. Gate at the
three heads: 541, 558 and 613 tests in 19 files, offline manifest lint clean.

**Judge and measure.** Unchanged: contest judges on their own site, five equally weighted
criteria, and the rule that the app "must function as depicted in the video and/or expressed in
the text description". The constraint is still verification, not build time: nothing has run on a
real site, nothing new starts after 12-12, freeze 12-17, and whatever is not green on the site by
then is removed.

## 1. In, out and the order

### In, ranked by value toward the five criteria

| Order | Item | Verdict | Why this rank |
|---|---|---|---|
| 0 | **Demo pages on the documented API** (found during this run, section 2.0) | In, as a prepared branch off the stack | If the demo pages cannot be created, no judge sees a procedure. Worth more than every feature below |
| 1 | **C. Why it matched, and what was not offered** | In, reshaped | The lead claim of the product, visible on screen. Pure logic over data already fetched: no new call, so no new site assumption |
| 2 | **D. Guided first run** | In, reshaped | Decides how much of the rest a judge with ten minutes actually sees (criteria 1, 2, 5). No new Atlassian call |
| 3 | **A. Procedure version in the sign-off** | In, reshaped | Closes a gap a maintenance reader notices. One more field on an existing search, one new search |
| 4 | **B. Came back after sign-off** (Fleet health) | In, reshaped | Honest use of data the app already writes. Needs a sign-off and a later ticket before it shows anything, so it leans on D |
| 5 | **B2. The same rule on the ticket** | In, optional, cut first | One line in the history card from the same pure function. Small gain over "Parts requested on KEY" |

For item E the answer is step 0 and B2, and nothing else. Two more ideas are under Options.

Each reshaping is explained with its item in section 2. In one line each: C keeps the not-offered
list out of the agent and MCP results; D adds one demo ticket and builds its steps from a tested
table of shipped features; A records the version on panel sign-offs only and its notice only ever
asserts "changed"; B is "N of M" with three states and leaves the ranking alone.

### Out, and why

| Idea | Why not |
|---|---|
| The reliability term "bad actors" as a label | On a Jira page it reads as people, not machines. The page says what it counts in plain words |
| Version inputs on the sign-off tool (agent, MCP) | A language model would relay a number it read earlier. A wrong version in a record is worse than none. Those sign-offs say "version not recorded" |
| A "use this page" button on a not-offered page | Loads an unmatched page as a checklist: the path the matcher exists to prevent. A person opens the page or searches again |
| Reading the version again at sign-off | Would record a version the technician never saw |
| A percentage or "rate" for came-back tickets; re-ranking by it | Small numbers, and the app cannot tell the same fault from a different one |
| Running the demo load by itself when the page opens | A write that nobody asked for |
| A direct link to the Fleet health page | Its address is not known until S25. The step names the project and the sidebar entry |
| A second-person acknowledgement step, a failure-mode pick, a service-due column, printed asset labels, a hash of the sign-off | Not asked for here. Each adds a write path, a setting, a dependency or a claim that cannot be proven on a site by the freeze. F3 already carries the readiness check |
| Any new module, tool or admin setting | None is needed. New scopes appear only in step 0, and only if the site check calls for them |

### Cut line

- Nothing starts after 12-12. Cut from the bottom of the table: B2, then B, then A.
- A can ship in half: the version in the sign-off without the later notice.
- C and D are not cut. D shrinks by itself: it lists only what shipped.
- The drop rule of the protocols plan applies to each item separately, and each can be removed alone.

### How this interleaves with protocols steps 2 and 3

| File | F2 (step 2) | F3 (step 3) | C | D | A | B | B2 | Step 0 |
|---|---|---|---|---|---|---|---|---|
| `src/lib/service.js` | x | x | x (wiring) | | x | | x | |
| `src/resolvers/index.js` | x | x | x | | x | | | |
| `src/frontend/index.jsx` | x | | x | | x | | x | |
| `src/lib/matcher.js` | | | x (pure) | | | | | |
| `src/lib/signoff.js` | | | | | x | | | |
| `manifest.yml`, `src/mcp/actions.js` | | x | | | | | | x (scopes) |
| `src/lib/fleet.js`, `src/frontend/fleet.jsx` | | | | | | x | | |
| `src/lib/seed.js` | | | | x | | | | x |
| `src/lib/demo-data.js`, `src/lib/admin.js`, `src/frontend/admin.jsx` | | | | x | | | | |
| `src/lib/guide.js` (new) | 1 line | 1 line | 1 line | x | 1 line | 1 line | | |

Two lanes, each serial inside, parallel with each other:

- **Panel lane:** F2, then C wiring (step 3 below), then A, then F3, then B2. They share `service.js`, the panel resolver and `index.jsx`, so they stack. C and A go before F3 because they add no tool and no manifest change and rest on calls S4 and S6 already have to prove, while F3 adds a sixth tool and waits on S38. If F3 stays third as planned, C and A follow it and nothing else changes.
- **Side lane:** C's pure part (`matcher.js` only), then D, then B, then F4. None of these touches a panel-lane file. B and F4 share `fleet.jsx`, so B goes first.
- **Off the stack:** step 0, on its own branch. It shares `seed.js` with D (different functions) and is rebased onto D.
- **Cross-lane links, kept to one line each:** A's change carries the three-line `firstSignedAt` write that B reads, so B stays off `service.js` (B falls back to `signedAt`, so merge order does not matter). Each feature switches its own line in `src/lib/guide.js`.
- **README:** the protocols rule stands (only its steps 1 to 3 and 6 edit it). Exceptions: B and D each correct the sentences their code makes false. Everything else lands with the presentation step, after the site checks.

## 2. The items

Access model for all of them, unchanged: as the signed-in user first, so Jira and Confluence decide;
as the app only on a consent failure from an external client, with the caller's own permissions
checked per issue and per page, failing closed. Identity and the issue come from the Forge
invocation. App storage is not permission-aware, so a stored value is shown only when the thing it
refers to is in a list Jira or Confluence has already filtered for that caller.

### 2.0 Demo pages on the documented API (step 0)

**Finding.** The demo data button reads a page by id and creates a page with
`GET /wiki/rest/api/content/{id}` (`src/lib/seed.js:177`) and `POST /wiki/rest/api/content`
(`src/lib/seed.js:207`). Neither path is in Atlassian's current published reference for that API.
The documented replacements are `GET /wiki/api/v2/pages/{id}` and `POST /wiki/api/v2/pages`, which
list only the scopes `read:page:confluence` and `write:page:confluence`; a space key is turned into a space id with
`GET /wiki/api/v2/spaces?keys=` (`read:space:confluence`). The old paths still answered on a live
site when called directly on 2026-12-10. Whether Forge lets an app call them is not known. The
offline lint did not recognise the create call (already recorded in `docs/DECISIONS.md`).

**Plan.** Build the documented calls now, on a branch outside the stack: page read, page create
and the space lookup through v2, with those three scopes. The label call, the search and the
permission check stay as they are (all three are in the current reference). On the first day with
a site, S41 tries both builds. The documented path is merged if it passes there. If it does not and
the current calls work, the stack stays as it is and the risk is recorded.

**Permissions.** As the administrator who clicked, as today. Three more scopes on the consent
screen, for demo data only. An existing development install must be upgraded and re-consented.

### 2.1 C. Why it matched, and what was not offered

**Behaviour.** Under a matched procedure, one line of evidence built from the rule that selected
it: that the page counts as a procedure (which label, or the title word), and which of the ticket's
terms were found and where (title, label or body). When nothing matches, the card says so, gives
the reason at ticket level when there is one ("the ticket names the equipment but not what is
wrong"), and lists up to three closest procedure pages under the heading "Not offered", each with
a link and the gate it failed: does not mention the equipment type, does not mention the symptom,
does not mention any other word from the ticket, or only mentions the ticket's words in passing.
The manual search box stays below, and a manual search shows the same evidence and the same list.

**One rule.** A new pure function returns the score, the evidence and the failed gates together,
and the existing score becomes that function's score. Reasons cannot drift from the rule, and the
automatic note keeps its yes or no unchanged.

**Where.** Evidence: on every match, in the panel and in the tool results (data only; the agent
prompt and `SKILL.md` are not changed). Not-offered list: the issue panel only, and only when
nothing matched. The flag that asks for it is set by the panel resolver and is never read from
tool inputs.

**Reads and writes.** No new call. The candidates are the hits of the search the card already
runs as the viewer, so every title shown is a page that viewer can read. Nothing is written.

**Manifest.** No change.

**Fresh site.** The demo forklift ticket shows the procedure with its evidence line. The new demo
ticket "Forklift not working" shows no procedure, the ticket-level reason, and the forklift
procedure under "Not offered". Typing "forklift" and "hydraulic leak" into the search box loads it.

**Wording rules.** A not-offered page never shows steps, safety items, parts or a tick box. Never
"suggested", "recommended", "possible match" or "did you mean". The evidence line names terms and
places, never an excerpt of the page. The app still never selects a procedure by itself.

### 2.2 D. Guided first run

**Today.** After "Load demo data" the page shows one sentence naming the forklift ticket and a
status row per item. The result lives in the page's memory only: a reload loses it, and the page
does not remember which project and space were used (`src/frontend/admin.jsx`, `DemoData`).

**Behaviour.** After a load, a numbered list "Try it: about ten minutes" above the status rows.
Each step is one sentence and, where there is something to open, a link that opens in a new tab so
the list stays in place. Draft order, final at the freeze:

1. Open the forklift ticket: repeat-failure alert, earlier tickets, last technician note, the matched procedure and why it matched.
2. Tick two steps and the seal kit, type a name, sign off: the comment (with the procedure version), the labels, and the parts queue search.
3. Open "Forklift not working": no procedure offered, the reason, the closest page marked not offered.
4. Create a ticket with the summary "Forklift ASSET-402 leaking again": the automatic note within seconds; in its panel, "Parts requested on KEY".
5. Open Fleet health in the project sidebar: ASSET-402 first, and "came back after sign-off".
6. Edit and publish the forklift procedure page, reopen the forklift ticket: the changed notice.
7. Record a left-open state, then run the return-to-service check.
8. The shift handover: on the Fleet health page if F4 ships, otherwise in Rovo chat.
9. Optional, needs Rovo or an MCP client: the agent and the tools, with a pointer to the README.

**Only what is installed.** The steps live in one pure module with a table of features, each
either on or off, each tied to evidence in the build: a function on the panel resolver, a tool in
the manifest, or an export. A gate test checks both directions: a feature marked on whose evidence
is missing fails, and so does evidence present with the feature marked off. Removing a feature
under the drop rule therefore cannot leave its step behind. What the app cannot detect (Rovo on
the site, the tools enabled by an admin) is worded as a condition and listed last as optional.

**Remembered across a reload.** After a successful load the app stores the last project key and
space key (two keys, no content). The page opens with both fields filled and one line: demo data
was last loaded here; click Load demo data to show the steps again; nothing is created twice. The
steps always come from a fresh, verified run, never from stored keys alone.

**Fifth demo ticket.** "Forklift not working", with no asset tag, so it changes no count and no
alert. The demo load goes from at most 23 to at most 26 calls. If that ticket is missing or failed,
step 3 becomes "create a ticket with this summary": one code path covers both, and it is also the
fallback if S47 shows the load is too slow. S15 and S29 now expect five tickets, not four.

**Reads and writes.** The same seed run, as the administrator, behind the same admin check. One
more storage write (the two keys), returned only by the admin-only settings call. A failed write
is ignored. Links are relative product links built from validated keys and ids only.

**Manifest.** No change.

**Wording rules.** A step never promises a number the judge's site may not show (it says "the
alert", not "3 tickets", after step 4 has changed the count). It never says a feature works "with
Rovo" without the condition. The README judges' steps are the same list, in the same order.

### 2.3 A. Procedure version in the sign-off

**Behaviour.**

1. *Capture.* The procedure search asks for one more expansion, so each match carries its page id, title, version number and the time of that version. The panel keeps them as part of the same match object the checklist is drawn from.
2. *Carry.* The panel sign-off sends that captured page id and version with the title. The server checks their shape (numeric id, whole number from 1) and refuses the sign-off before any write if they are malformed. It makes no Confluence call during a sign-off.
3. *Record.* The comment reads "Procedure: TITLE (version N, as shown when signed)", or "(version not recorded)". The stored sign-off keeps the page id and version.
4. *Notice.* When the panel opens on a ticket whose latest sign-off recorded a version, it shows "Latest sign-off: DATE, against version N", then one of: "This procedure page has changed since then: now version M"; "No newer version was found when checked at TIME (search can lag a minute behind an edit)"; "Could not check the procedure page: it was not found, or you cannot view it".

**Where.** Issue panel. Sign-offs through the agent and the MCP tool record no version and say so.

**Reads and writes, as the viewer.** One search by page id (`id = N`, version expanded), under
scopes the app already has, only when a recorded version exists. Storage: the ticket's own sign-off
record, with the issue id from the Forge context. The title in the notice comes only from that
live search, never from storage, so a viewer who cannot read the page sees a version number and no
title. The version sent by the panel is a declared value, like the technician's name: it records
what the panel showed, and the comment says so.

**Manifest.** No change.

**Fresh site.** The demo pages are version 1. Sign off, edit and publish the page, reopen the
ticket: "changed since then: now version 2".

**Wording rules.** "Version" only. Never "approved", "controlled", "current revision", "document
control", "out of date" or "invalid". Confluence raises the number on every published edit, so the
notice says the page changed and passes no judgement on the sign-off. Equal versions are never
reported as "unchanged" without the time of the check.

### 2.4 B. Came back after sign-off

**Rule.** For each asset on Fleet health: of its tickets in the repeat window, how many were opened
after an earlier ticket for the same asset was first signed off in Old Hand, and within the window
length of that sign-off. Shown as "1 of 4". A ticket counts once. A later second sign-off on the
earlier ticket does not change the count.

**Where.** One column on Fleet health, "Came back after sign-off", and one sentence under the
intro stating the rule and that a ticket that came back may be a different fault. B2 adds one line
to the panel's history card on such a ticket: "Opened N days after the sign-off on KEY".

**Reads and writes.** The page's own search, as the viewer, unchanged. From storage: the per-asset
sign-off list the app already keeps, for assets with two or more tickets in the scan (at most 50
reads, in parallel). An entry counts only when its ticket is in the viewer's own search result and
names that asset. The page still returns counts and flags only: no parts, no text, no other keys.
One small write change: the per-asset entry keeps the time of the ticket's first sign-off. B2 uses
the list the history card already reads, under the rule "Parts requested on KEY" follows today.

**Three states.** A count; "No sign-off recorded" when the asset has none (never "0"); "could not
be read" when the storage read failed or the value is not understood. When the scan is cut off at
200 tickets, the existing warning covers this column too.

**Manifest.** No change.

**Fresh site.** "No sign-off recorded" for ASSET-402 until the judge signs off the forklift ticket.
After guide steps 2 and 4: "1 of 4".

**Wording rules.** Never "comeback rate", "rework", "failed repair", "same fault", "MTBF" or
"KPI". It counts tickets after a sign-off on the same asset and says nothing about why.

## 3. Assumptions and site checks

| # | Claim | Status |
|---|---|---|
| Q1 | The Confluence content search accepts `expand=version` and returns `version.number` and `version.when` | VERIFIED in the published reference (expansion list; `number` and `when` are required fields) and by an anonymous read of a public Cloud site on 2026-12-10. Through Forge under the app's scopes: UNVERIFIED, S42. A hit without a version is still a match, with "version not recorded" |
| Q2 | CQL `id = N` returns that page | VERIFIED: CQL field reference (`id`, operators `=`, `!=`, `IN`, `NOT IN`) and the same live read |
| Q3 | The version in a search hit is current straight after an edit | UNVERIFIED: S44. The notice asserts only "changed"; an equal number is reported with the time and the lag warning |
| Q4 | The body and the version in one search hit describe the same revision | UNVERIFIED: S44. If false, drop the notice and the number, keep the title |
| Q5 | Forge lets the app call the two page paths that are no longer in the published reference | UNVERIFIED: S41, first on the site. If false and step 0 is not ready, no judge gets demo pages |
| Q6 | The v2 page and space calls work under the three granular scopes next to the app's classic ones | UNVERIFIED: S41. Paths and scopes VERIFIED in the published v2 reference; the builder checks the create body against it |
| Q7 | `Link` takes `openNewTab` | VERIFIED: `@forge/react` 12.6.1 type definitions; the panel already uses it |
| Q8 | Relative links (`/browse/KEY`, `/wiki/...`, `/issues/?jql=...`) open from the admin page in a new tab | UNVERIFIED: S47 |
| Q9 | Fleet health with up to 50 storage reads stays inside the function time limit | UNVERIFIED: S48 (the same question as P9) |
| Q10 | The demo load with a fifth ticket stays inside the time limit | UNVERIFIED: S47 |
| Q11 | The contest rules as quoted in the two earlier plans | NOT RE-READ: the rules page returned HTTP 403 to an automated read again |
| Q12 | Which plans include Assets | NOT RELIED ON: the pages found disagree by date, so no text here makes a plan claim |

### Site checks to add after S40

- **S41 (run first, with S15)** Demo pages: record the HTTP status of the page read by id and the page create in the current build. Deploy the step 0 branch, upgrade, re-consent, and run the load on a clean space: two pages created, a second click creates nothing, labels added. Record which build is kept.
- S42 The procedure search returns a version number and time for each hit, as the user and in app mode. Field names only.
- S43 Panel sign-off on the demo forklift ticket: the comment shows the title and "version 1, as shown when signed". A sign-off through the MCP tool shows "version not recorded".
- S44 Edit a step on the demo page and publish. Reload the panel at once, after 10 seconds and after 60: record when the new number appears, and that the step text and the number change together. Reopen the signed-off ticket: the changed notice with both numbers.
- S45 A second user who cannot view the page: "could not check", and no title. The same after the page is deleted.
- S46 Evidence line on the forklift ticket. On "Forklift not working": no procedure, the reason, the forklift page under "Not offered" with a working link and no tick boxes; the search box then loads it. A user who cannot view the page sees neither. `find-repair-sop` from an MCP client never returns a not-offered list.
- S47 Clean site: one click creates five tickets and two pages inside the time limit. Every step's link opens in a new tab and the list stays. After a reload both fields are filled and one click brings the list back with every row "Already there". Someone who has not seen the app follows the list word for word; time it; every step does what it says.
- S48 Fleet health: "No sign-off recorded" before any sign-off; "1 of 4" after guide steps 2 and 4; still "1 of 4" after a second sign-off on the forklift ticket (the S37 sequence); a second user who cannot see the signed-off ticket gets no count from it. Load time on 200 tickets and 50 assets.
- S49 (B2) The new ticket's history card shows the "Opened N days after" line; a user who cannot see the earlier ticket does not.

## 4. Build steps

Every step: the repo gate green, a test review that confirms the new tests fail without the
change, and an independent code review given the diff and not the builder's notes. Steps 0, 4 and
5 get the more thorough first review (scopes; a changed write path; stored data shown on a page).
Each step adds its rows to `docs/DECISIONS.md`.

### Step 0: demo pages on the documented API (branch outside the stack)

Files: `src/lib/seed.js`, `test/seed.test.js`, `manifest.yml` (three scopes), README permissions
table and upgrade note.

Tests: every existing seed test passes against the new calls; a space key that is not found gives
the existing clear message and creates nothing; a refused create is reported for that item and the
others still run; a second run creates nothing; a source check that neither old path is called;
the offline lint names the three scopes.

Done when:
- [ ] Gate green on the branch.
- [ ] S41 recorded, and the branch is either merged or parked with a decisions row saying why.

### Step 1: match evidence, pure part (C)

Files: `src/lib/matcher.js`, `test/matcher.test.js`.

Tests: every existing score test passes untouched; evidence lists only terms that hit, with where,
and never page text; a non-procedure page is never listed; a matched page is never listed as not
offered; order is fixed and the list stops at three; one case per failed gate; "Forklift not
working" against the demo pages gives no match, the ticket-level reason and the forklift page; a
truck transmission ticket lists a truck brake page as not offered for the missing ticket word.

Done when:
- [ ] The score is defined by the new function, in one place.
- [ ] The automatic note's tests pass untouched.

### Step 2: guided first run (D)

Files: new `src/lib/guide.js`, `test/guide.test.js`; `src/lib/demo-data.js`, `src/lib/seed.js`,
`src/lib/admin.js`, `src/frontend/admin.jsx`; `test/demo-data.test.js`, `test/seed.test.js`,
`test/admin.test.js`, `test/admin-page.test.jsx`; README (five tickets, judges' steps),
`DEMO_SCRIPT.md` prep line.

Tests:
- Feature table, both directions, against the real manifest, the real resolver and real exports.
- Every link is relative and starts with `/browse/`, `/wiki/` or `/issues/`; a key or id that fails validation gives a step with no link; a missing or failed ticket gives the "create it yourself" wording.
- Fifth ticket: created, found again, never duplicated; no asset tag; no match against the demo pages; the four existing tickets and their counts are unchanged.
- The two keys are stored only after a run that got past validation; a failed write does not fail the load; a non-admin gets neither the keys nor the steps (refused before storage).
- Page: the list renders from one result object; fields are filled from the settings reply; no load starts by itself.

Done when:
- [ ] A load shows the numbered list with working links, built only from shipped features.
- [ ] Removing a feature's evidence fails the gate until its step is switched off (shown once in the test review).
- [ ] The README judges' steps and the page list match line for line (a reviewer reads both).

### Step 3: match evidence in the panel (C wiring; after step 1 and F2)

Files: `src/lib/service.js`, `src/resolvers/index.js`, new `src/frontend/match-evidence.jsx`,
`src/frontend/index.jsx`; `test/service.test.js`, `test/handlers.test.js`, `test/panel.test.jsx`;
one line in `src/lib/guide.js`.

Tests: evidence on every match in both modes, and in app mode only for pages that passed the
caller's read check; the not-offered list only with the panel's flag and only when nothing
matched; a tool payload that sends the flag gets no list; a failed search shows the existing error
and no list; not-offered rows render no tick box, step, safety item or part; a manual search
replaces the list; nothing new is logged.

Done when:
- [ ] The forklift ticket shows its evidence line; "Forklift not working" shows the reason and the not-offered page (unit-tested now, S46 later).
- [ ] No tool result carries a not-offered list (test).
- [ ] A reviewer has read every new string against the wording rules.

### Step 4: procedure version (A; after step 3)

Files: new `src/lib/procedure-version.js`, `test/procedure-version.test.js`;
`src/lib/service.js`, `src/lib/signoff.js`, `src/resolvers/index.js`, new
`src/frontend/signoff-record.jsx`, `src/frontend/index.jsx`; `test/service.test.js`,
`test/handlers.test.js`, `test/panel.test.jsx`, `test/parts-paths.test.js`; one line in
`src/lib/guide.js`.

Tests:
- Capture: a whole number from 1, otherwise "not recorded"; a hit without a version still matches.
- Carry: the panel sends the id and version of the match the checklist was drawn from; the only call on the button is the sign-off; the sign-off makes no Confluence call.
- Refusal: a malformed reference (text, zero, a fraction, an oversized number, extra characters) is refused before any Jira call; with none sent, every existing sign-off snapshot is unchanged.
- Tool path: sends no reference, and a reference placed in a tool payload is not read.
- Notice: each state; the issue comes from the Forge context (another issue in the payload is ignored); the page id is checked before it enters the query; when the search returns nothing, no stored title appears anywhere in the reply; a lower or unreadable number is "could not check"; unreadable storage is "could not be read".
- Panel: the notice renders from one reply; while a refresh after a new sign-off is pending, the old notice is not shown.
- Per-asset entry: the first sign-off time is kept across a second sign-off; the parts-history tests pass untouched.
- No title, name or step text in any log line.

Done when:
- [ ] The comment and the record carry the version the panel showed, or say it was not recorded.
- [ ] No path reports "unchanged" without the time of the check (reviewer reads the strings).
- [ ] The notice never shows a title to a viewer the search did not return the page to (test).

### Step 5: came back after sign-off (B; side lane, after step 2)

Files: new `src/lib/comeback.js`, `test/comeback.test.js`; `src/lib/fleet.js`,
`src/frontend/fleet.jsx`; `test/fleet.test.js`, `test/fleet-page.test.jsx`; README sentence on what
the page reads; one line in `src/lib/guide.js`.

Tests:
- Rule: before the sign-off, no; after and inside the window, yes; after and outside, no; the signed-off ticket itself, never; two earlier sign-offs, counted once; first sign-off time preferred, latest as fallback; dates that do not parse are ignored.
- Access: an entry whose ticket is not in the page's own search result is not counted; an entry for a ticket that does not name the asset is not counted; the project still comes from the context only.
- States: no entry gives "No sign-off recorded"; a rejected read or a value of the wrong shape gives "could not be read" for that row only; neither is ever shown as 0.
- Bounds: reads only for assets with two or more tickets, at most 50.
- The reply's field names are pinned, so no text, parts or extra keys can appear.

Done when:
- [ ] On fixtures of the demo data plus one sign-off and one later ticket, ASSET-402 shows "1 of 4".
- [ ] The README says what the page now reads from storage, and what the count does not mean.

### Step 6 (optional, cut first): the same rule on the ticket (B2; panel lane, last)

Files: `src/lib/service.js`, `src/frontend/index.jsx`, their tests. Tests: the line appears only
when the earlier ticket is in the caller's own history list, in both modes; it is absent on any
error; the automatic note never uses it (the existing source check, extended). Done when: the new
ticket in guide step 4 shows the line, and a caller who cannot see the earlier ticket does not.

### Dates

| By | What |
|---|---|
| 12-11 | Steps 0, 1 and 2 built and reviewed; step 3 as soon as F2 is in |
| 12-12 | Steps 4 and 5 built and reviewed; step 6 only if started by midday. Nothing new starts after this day |
| First site day | S41 before anything else, then S1 to S28, S29 to S40, S42 to S49 |
| 12-17 | Freeze. Drop rule. The guide's feature table, the README and the video script describe only what passed |

## 5. Video and README

### Video: still 4:40

Forty seconds of new material, paid for inside the protocols plan's timeline: the MCP part from 60
to 50 seconds, and 5 seconds each from the open, history, procedure, left-open, return-to-service
and handover shots.

| Time | Shot | New here |
|---|---|---|
| 0:00 to 0:15 | Hook | |
| 0:15 to 0:25 | Open the ticket | One clause: the tag is read from the ticket, nothing to set up |
| 0:25 to 0:50 | Asset history and the repeat alert | |
| 0:50 to 1:20 | Procedure: why it matched, safety first, ticks | The evidence line is on screen; one sentence |
| 1:20 to 1:40 | Sign-off | The comment shows the procedure version |
| 1:40 to 1:55 | **Refusal** | "Forklift not working": nothing offered, the reason, the closest page marked not offered |
| 1:55 to 2:15 | New ticket and the automatic note | |
| 2:15 to 2:30 | **Fleet health** | Came back after sign-off: 1 of 4 |
| 2:30 to 2:40 | **Procedure changed** | Page edited before recording; reopen the ticket; the notice |
| 2:40 to 2:55 | Left open | |
| 2:55 to 3:10 | Return-to-service check | |
| 3:10 to 3:35 | Shift handover | |
| 3:35 to 4:25 | MCP client: triage, then the sign-off with its confirmation | |
| 4:25 to 4:40 | Close | |

If a take runs long, cut in this order: the procedure-changed shot, the Fleet health shot, the
return-to-service shot. Never cut the refusal or the confirmation before a write. Narration says
what the screen shows and nothing more: "it shows why it matched, and when it has no strong match
it offers nothing and says why"; "the sign-off records the page version the technician saw"; "this
ticket came back after a sign-off". A shot is recorded only for a feature that passed its site
check. Record the guide's steps in the guide's order, so the video and the judge's first run agree.

### README

- "How matching works": the evidence line, the not-offered list and its four reasons, and that the list is in the panel only.
- Sign-off card: the version sentence, and that it is the version the panel showed (a record, not an approval).
- Fleet health: the new column, the rule in one sentence, its three states, and the corrected sentence on what the page reads from storage.
- "For Codegeist judges": the same numbered list as the page. Demo data: five tickets.
- "Permissions and data": the stored sign-off gains a page id and version; the last demo project and space keys. Scopes change only if step 0 is merged.
- A short section answering the Assets question, below.

### "Why does this not use Jira Service Management Assets?"

README text, true of the code today:

> Old Hand does not read or write Assets. It takes the equipment tag from the ticket's own summary
> and description, using the prefixes in Settings, and finds the history by searching Jira for that
> tag. That was a choice. It works on any Jira or Jira Service Management project as soon as it is
> installed, with no asset register to build, import or keep in step, and it works for teams whose
> equipment list lives somewhere else. The cost is real: a ticket that does not name its tag has no
> history until someone types one, a wrong tag is not caught, and the app knows nothing about a
> machine beyond its tickets and sign-offs (no model, location, owner or meter reading). Teams that
> keep their equipment in Assets lose nothing: put the tag in the ticket and both work. Reading the
> tag from an Assets field is the natural next step. It is not built.

Video: one clause in the "Open the ticket" shot ("it reads the tag from the ticket, so there is
nothing to set up"). Assets is not named in the video unless a line is free; the README carries the
answer. Neither says anything about which plans include Assets or what Assets can or cannot do.

## 6. Risks, and what is refused

1. **Demo pages (Q5).** The one-click path every judge starts with rests on two calls that are no longer in the published reference. Step 0 and S41 exist for this. It outranks every feature here.
2. **Verification load.** Nine more site checks on top of forty. Mitigation: C adds no call, D adds no Atlassian call, each item is removable alone, and the cut line is fixed in advance.
3. **False assurance.** "No newer version found" read as "the procedure is approved and unchanged"; "No sign-off recorded" or a low count read as "the repair held"; a not-offered page read as a recommendation. Mitigation: three-state results, fixed wording, the time on every check, no steps or tick boxes on a not-offered page, and a reviewer reads every new string.
4. **The guide is the most-read text in the product.** A step that fails on a judge's site costs more than a missing feature. Mitigation: the tested feature table, the drop rule, and S47 walked word for word by someone new to the app.
5. **The version is a declared value** sent by the panel and shape-checked. The comment says "as shown when signed"; it is not proof and is not described as one.
6. **Search lag (Q3, Q4).** If the version in a search hit trails an edit, the notice is late, never wrong. If body and version can disagree, the number is dropped.
7. **Video budget.** Fourteen shots in 4:40. Mitigation: the cut order above; the README and the guide carry whatever the video drops.
8. **Disclosure** is unchanged in kind: issue level, as for "Parts requested on KEY". The version notice shows a title only from a live read as the viewer.

**Refused:** everything in the Out table; any feature whose first run would be on the production
install; the words compliant, certified, approved, controlled, audit trail (beyond Jira's own
history), predicts, prevents, MTBF, rate; naming or comparing another product in the README, the
contest text or the video.

## 7. Needs the site owner

1. A yes or no on step 0's three added Confluence scopes, should S41 pass for the documented calls. Recommended: yes.
2. S41 run first on the day the site arrives, before the other checks.
3. The second user account already asked for (S9), also used by S45, S46, S48 and S49.
4. A proofread of the Assets paragraph and the guide's steps before they are published.

## Options (not in this plan)

1. A short README section "What Old Hand does not do": no preventive schedule, no meter readings, no photos or offline use of its own, no record beyond Jira's comment history. Recommended; text only; lands with the presentation step.
2. After the contest: the not-offered list and a version in the agent and MCP results, and a person choosing a not-offered page by hand, recorded as chosen by hand.
