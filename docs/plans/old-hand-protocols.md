# Plan: working protocols as product features

Status: proposed 2026-12-10. Stacks on `chore/rename-old-hand` (head `b37ab19`, 475 tests and the
offline manifest lint green at that head). Companion to `docs/plans/codegeist-build.md`, which
holds the contest summary, assumptions A1 to A17, site checks S1 to S28 and the dates.

## 1. Goal, judge and scope

**Goal.** Give maintenance crews three working protocols as product features (a shift handover, a
"left open" record, a return-to-service check), built on data Old Hand already has, and present
them truthfully as the way the team behind the app works.

**Judge.** Contest judges, on their own site, from an installation link. Five equally weighted
criteria (quoted in section 2). The rule that shapes this plan: the app "must function as depicted
in the video and/or expressed in the text description". A described feature that fails on a
judge's site costs more than a missing one gains.

**The constraint that decides scope.** Build capacity is not short. Verification is: nothing has
run on a real site, S1 to S28 are all still open, the site arrives about 12-13, and the freeze is
12-17. So every feature here reuses calls that S1 to S28 already have to prove (issue search,
comment, label update, app storage) and adds **no new module, no new scope and no new setting**.

### In

| # | Feature | Protocol | Adds |
|---|---|---|---|
| F1 | **Shift handover** (approved) | Handover; resume and verify; two-strike | 1 read tool (agent and MCP) |
| F2 | **Left-open state** on a ticket | Nothing left broken across the gap | 1 panel card and banner; feeds F1's first line |
| F3 | **Return-to-service check** (READY / NOT READY) | Readiness verdict; independent check (advisory) | 1 read tool, 1 panel card |
| F4 | Handover section on the Fleet health page (optional, needs a yes) | Handover | 1 section on an existing page |
| F5 | Reason for skipped steps at sign-off (optional, cut first) | Decisions log | 2 optional sign-off fields |

Protocols already expressed by what exists, to be named in the docs and not rebuilt:

| Protocol | Existing feature |
|---|---|
| Two-strike rule | Repeat-failure alert (panel, triage note, agent, Fleet health), threshold and window in Settings |
| Lessons loop | Asset history, last technician note, "Parts requested on KEY" |
| Job card | Triage card: asset, symptom, matched procedure, safety items first, steps as a checklist |
| Hard stops | No write without a shown confirmation and a clear yes; never invents parts or steps; never names a page in the automatic note |

### Out, and why

| Idea | Why not |
|---|---|
| Root-cause ticket opened automatically after two strikes | Creates issues unasked, as the app, on a judge's site. Issue create is the most site-dependent call there is (required fields, issue types, request types); S15 already has to find out what it does. |
| Blocking a ticket from closing (workflow validator) | An administrator must add it to a workflow by hand, and it is off for team-managed projects by default (Forge module reference). A judge would never reach it. F3 is advisory instead. |
| Second-person verification as a write step | Needs two accounts to ever succeed, so a judge alone could only see the refusal. Needs a definition of "safety-critical". F3 carries the idea as one advisory line. |
| Scheduled or automatic handover posts | Unasked content with no natural target; a new trigger type on an untested platform. |
| Changing the demo data to pre-load states or sign-offs | Touches the one-click path every judge hits first. |
| Renaming "repeat failure" to "two-strike" in the app | Churns reviewed strings, test snapshots and narration for no behaviour change. The docs name the rule. |
| Storing a READY verdict | A stored verdict goes stale. The check is run fresh each time. |
| Any new scope, module or admin setting | New install surface and new consent prompts with no site to test them on. |

### Cut line

- **One step:** F1. The approved feature, read-only.
- **Two steps:** F1 + F2. Together they are one story: the incoming shift is told what was left open, first.
- **Three steps:** F1 + F2 + F3.
- F4 is small, touches different files and can ride alongside. F5 is built only if everything before it is reviewed and green by end of 12-12.
- **Drop rule:** a feature that is not green on the site by the freeze is removed (tool taken out of the manifest, card not rendered, text cut from the docs and video), never left half-working.

## 2. Rules and judging check

Source: the official rules page returned HTTP 403 to automated reads during this run, so it was
**not re-read here**. Quotes below come from the team's own reading of that page on 2026-12-10 and
from the main plan. Re-read the live page before submission (section 9, item 5).

Criteria: (1) Technological implementation: "genuine, working, non-trivial implementation when
tested, not just a shallow wrapper or a single hardcoded demo path". (2) Design: "a complete,
coherent product experience - not just a technical proof of concept". (3) Potential impact: "a
credible, specific case for solving a real problem for a real audience". (4) Innovation/idea.
(5) Presentation: the video shows it working end to end.

| Feature | Criteria it helps | Rule check |
|---|---|---|
| F1 Shift handover | 3 (shift change is where maintenance information is lost), 1 (computed live from any project, not the demo path), 4, and the MCP bonus (a fifth tool) | Read-only. Works on any project. |
| F2 Left-open state | 3 (specific and credible: see the regulation note below), 2 (completes the handover), 4 | Writes one comment and one label as the user, like the sign-off. |
| F3 Return-to-service check | 2 (closes the loop from triage to done), 1, 4 | Read-only. |
| F4 Handover on the Fleet page | 2, 5 (visible without Rovo or an MCP client) | No new module. |
| F5 Skipped-step reason | 3 | Additive to the sign-off. |

Rules that apply to all five, and how they are met:

- "must be capable of being successfully installed in a judge's test environment via an installation link, it must run consistently ... and it must function as depicted in the video and/or expressed in the text description": no new module or scope; every feature has an empty state that works on a site with only the app's demo data; the drop rule above.
- Forge app integrating with an Atlassian product: unchanged.
- Original work owned by the entrant: the protocols are the team's own practice, restated for maintenance work. No third-party text is copied. The one regulation cited is quoted with its reference.
- Bonus "Best app with Atlassian MCP": "a Forge app that exposes tools via the Atlassian MCP server using the rovo:mcp module. These can also be combined with open-source skill.md files". Two more tools and an updated `SKILL.md`.
- No rule on tool count, scopes or module count was found in that reading.

**Regulation note (verified against the published standard).** OSHA 29 CFR 1910.147(f)(4): "Specific
procedures shall be utilized during shift or personnel changes to ensure the continuity of lockout
or tagout protection, including provision for the orderly transfer of lockout or tagout device
protection between off-going and oncoming employees". This is why F2 exists. Old Hand does not
make a site compliant and must never say so; it keeps the record in front of the incoming shift.

## 3. Features

Access model for all of them, unchanged from `src/lib/service.js` and `src/mcp/actions.js`:
user first (Jira and Confluence enforce the caller's rights); only on a consent failure from an
external client, app mode with the caller's own permissions checked per issue, failing closed.
Identity always comes from the Forge invocation, never from an input. App storage is not
permission-aware, so a stored record is returned only when its issue is in the list Jira has
already filtered for that caller (the rule "Parts requested on KEY" follows today).

### F1 Shift handover

**Protocol.** At the end of a work period, write what the next person needs, most critical first,
and the next person checks the real state before acting on it.

**Behaviour.** For one Jira project, a brief in a fixed order:

1. **Left open.** Every uncleared left-open state (F2): ticket, states, note, who and when. Includes a ticket that was closed without clearing its state. Until F2 ships this section is absent, not empty.
2. **Repeat failures.** Assets at or over the repeat threshold in the window that have an open ticket, with the open keys. Heading names the two-strike rule.
3. **Waiting on parts.** Open tickets whose latest sign-off requested parts: ticket, parts, date.
4. **In flight.** Open tickets: key, summary (cut to 120 characters), asset tags, status, assignee, and sign-off state as yes, no or not checked.
5. **Since last shift.** Tickets created or resolved in the last `sinceHours` (default 12, limits 1 to 72).
6. **First thing to do.** One ticket and one reason, chosen by rule from the structured data only: an uncleared left-open state, else the open ticket of a repeat-failure asset, else the oldest open ticket with no sign-off, else "nothing open that Old Hand tracks".

Every reply carries the time it was computed and one fixed line: this is the record as of that
time; check the machine and the ticket before acting. Lists are capped at 20 with "and N more".
A section that could not be read says "could not be read", never "none".

**Where.** Rovo agent (starter "Brief me for my shift") and MCP tool `shift-handover` (GET).
Inputs: `projectKey` (optional in Rovo chat, where the open project or the open issue's project is
used; that only selects what to read), `sinceHours` (optional integer). F4 adds the page section.
No admin setting.

**Reads.** Two issue searches in the project, as the caller: open tickets
(`statusCategory != Done`, newest 100) and tickets created in the repeat window (newest 100),
fields summary, description (for asset tags only), status, created, resolution date, labels,
assignee, project. From storage: the sign-off record of up to 40 open tickets and the left-open
records, each used only for an issue in the caller's filtered list. Left-open records for tickets
outside the two searches are confirmed with one more search (`id in (...)` in the same project).
In app mode every issue id goes through the existing per-caller browse check first (one call, at
most 250 ids; the endpoint takes up to 1000).

**Writes.** None. Nothing is stored: a handover is always computed from live state.

**Never returns.** Descriptions, comments, procedure titles, or anything from another project.

**Fresh site with demo data.** After "Load demo data": four tickets in flight, ASSET-402 under
repeat failures with its three open tickets, the first thing to do names one of them. "Waiting on
parts" and "Left open" explain how they fill (sign off with a part; record a left-open state).
On an empty project: one line saying no open tickets were found, and where demo data is.

### F2 Left-open state

**Protocol.** Any deliberately unsafe or unfinished state is named first and restored first.

**Behaviour.** In the issue panel, a card "Leaving this job unfinished": tick one or more fixed
states (lockout/tagout still applied; asset disassembled or guards removed; asset tagged out of
service; stored energy not released; other), add a short note (300 characters), the first thing
the next person should do (200), and your name. One button posts an internal comment "Old Hand
handover note", adds the label `oldhand-left-open` and saves the record. From then on the panel
opens with a warning banner at the top showing the states, who recorded them and when. "Mark
restored" needs a short statement of what was done, posts a second comment, removes the label and
clears the record.

**Where.** Panel only for writing. Read through F1 and F3. No write tool is added to the agent or
the MCP server: fewer write paths, and the confirm-before-write rules stay as they are.

**Reads and writes, as the signed-in user.** Comment on the issue (Jira decides whether the user
may comment; a refusal stops everything, nothing is stored). Then storage `open-state:<issueId>`:
states, note, next step, typed name, account id from the Forge context, time. Then the label,
best effort with the sign-off's existing wording when the user cannot edit.

**Order and failure.** Comment first (it is the permission gate), then storage. If storage fails
the user is told the note was posted but not saved for the handover and to record it again; a
second comment is accepted, a state missing from the handover is not. Clearing runs the same way,
so a failed clear leaves the state listed. The handover finds records by a storage prefix query
and also by the label on open tickets, so neither a slow index nor a missing label alone hides one.

**Wording rule.** The app records what a person declared. It never says an asset is safe. With no
record the text is "No left-open state is recorded in Old Hand", followed by "this is a record,
not an inspection".

**Fresh site.** The card is on every ticket. No demo data is needed.

### F3 Return-to-service check

**Protocol.** Before something is called done, a fresh check against a written list gives READY
or NOT READY; the checker should not be the doer.

**Behaviour.** A fixed, published list, each line met or not met with the evidence:

1. A diagnostic sign-off is recorded for this ticket.
2. The latest sign-off has no parts outstanding (parts requested means the repair is not finished; sign off again once fitted).
3. No left-open state is recorded (F2).
4. Skipped steps have a recorded reason (only if F5 ships).

READY only when every line is positively met. A record that is missing, damaged or unreadable is
NOT READY with "could not be checked". One advisory line, never a blocker: when the person running
the check is the account that signed off, it says a second person should check before the asset
returns to service (identity from the Forge invocation on both sides, so it cannot be typed in).
Every result ends: READY means the record is complete; it does not mean the machine is safe.

**Where.** Panel card "Return-to-service check" with a "Run check" button (computed on click,
never cached), Rovo agent (starter "Is this ticket ready to close?"), MCP tool
`return-to-service-check` (GET, `issueKey` optional in Rovo chat on an issue).

**Reads.** The issue (existing lookup, with the per-caller browse check in app mode), then storage
`signoffs:<issueId>` and `open-state:<issueId>`. **Writes.** None.

**Fresh site.** Demo forklift ticket before any sign-off: NOT READY (no sign-off). After the sign-off
with a part that the judges' steps already include: NOT READY (parts outstanding). After a second
sign-off with no parts: READY, with the advisory line because one person did both.

### F4 Handover section on the Fleet health page (optional)

The F1 result for the page's project, shown above the ranking, as the signed-in user, project from
the Forge context as today. Why: a judge who never enables Rovo or the MCP tools still sees the
approved feature. Depends on S25. The page's "never shows ticket text" statement changes to
"shows summaries of tickets you can see"; record it in `docs/DECISIONS.md`.

### F5 Reason for skipped steps (optional, cut first)

**Protocol.** A deviation from the standard is recorded with a reason. When procedure items are
left unticked at sign-off, the panel lists them and requires a short reason; both go into the
sign-off comment and record. The agent and skill send the same two optional fields. It is a
declared record: the server requires a reason whenever skipped steps are sent and does not
re-derive the procedure. Purely additive to the sign-off inputs and comment.

## 4. Assumptions

| # | Claim | Status |
|---|---|---|
| P1 | `rovo:agent` has no limit on the number of actions; `rovo:mcp` allows 50 tools | VERIFIED: `@forge/manifest` 13.10.0 schema (`actions` has no `maxItems`; `tools` `maxItems` 50) and the module reference page |
| P2 | Action inputs may be `integer`, at most 10 per action, with `required: false` | VERIFIED in the schema and the action reference. Whether the value arrives as a number or a string: UNVERIFIED, S32. Anything not an integer in range becomes the default |
| P3 | In Rovo chat an action's payload carries `context.jira.projectKey` and `issueKey` | PARTLY: the action reference shows both in its Jira example. UNVERIFIED on a site: S30. Used only to choose what to read; missing means the tool asks for a key |
| P4 | `statusCategory != Done` and `created >= "-90d"` work in `POST /rest/api/3/search/jql`, and `status.statusCategory.key`, `labels`, `assignee.displayName`, `resolutiondate` come back | UNVERIFIED: S31. A failed search is reported as a failure, never as an empty handover |
| P5 | A storage prefix query sees a record straight after it is written | UNVERIFIED: S36. Covered by also finding records through the label and a direct read |
| P6 | A label can be removed with `update: { labels: [{ remove }] }` under `write:jira-work` | UNVERIFIED: S34. Failure is reported; the record is already cleared |
| P7 | Adding tools to an installed app needs no new consent, and the two new tools can be enabled by an admin like the first four | UNVERIFIED: S38 |
| P8 | The per-caller permission check accepts up to 1000 issue ids | PARTLY: stated in the REST v2 reference; the v3 page was not readable in this run. The design sends at most 250 |
| P9 | A handover (two or three searches, up to about 45 storage reads) fits the function time limit | UNVERIFIED: S29, on a project with 200 tickets |
| P10 | The contest rules as quoted in section 2 | NOT RE-READ in this run (HTTP 403 to automated reads) |
| P11 | A Forge workflow validator needs manual workflow setup and is company-managed only by default | VERIFIED for the default project type (module reference). Manual setup is implied there, not stated |
| A4, A5, A8, A16 | From the main plan; F1 and F3 inherit all four | UNVERIFIED: S8, S9, S11, S20 |

### Site checks to add after S28

- S29 `shift-handover` from an MCP client with the demo project key: four tickets in flight, ASSET-402 under repeat failures, a first thing to do. With no key: the clear error. With a project the caller cannot see: the same message as a project that does not exist, and no counts. Time it on a project with 200 tickets.
- S30 Rovo chat, "Brief me for my shift" with a project or issue open: no key typed. Record where the project key arrives (field names only).
- S31 The two handover searches are accepted and return the fields in P4. Record the field names of the status category.
- S32 `sinceHours` sent as 8 changes the "since last shift" list; left out, 12 is used; 500 is treated as the default. Record the type it arrives as.
- S33 Left-open state from the panel: one internal comment, the label, the banner after a reload. A user who may comment but not edit: comment and record, with the labels note. A user who may only view: refused, nothing stored.
- S34 "Mark restored": one comment, label removed, banner gone, no longer in the handover.
- S35 The handover lists a left-open state first, including on a ticket closed without clearing it. A second user who cannot see that ticket does not get it.
- S36 Record a state and call the handover within five seconds: it is listed.
- S37 Return-to-service check on the demo forklift ticket: NOT READY before sign-off; NOT READY after a sign-off with a part; READY after a second sign-off with none and no open state; the advisory line when one person did both, and its absence when a second user runs it. Same result in the panel, the agent and the MCP tool.
- S38 Tools: the admin screen lists six; an install upgraded from four shows the two new ones and whether they must be switched on; the agent accepts six actions and six conversation starters.
- S39 (F4) The Fleet health page shows the handover section for the page's project and the empty state on an empty project.
- S40 (F5) A sign-off with two unticked steps demands a reason; the comment shows both.

Run S1 to S28 first. They prove the existing product, and S6, S9, S11, S20, S21 and S25 are the
ground these features stand on.

## 5. Architecture decisions

1. **No new module, scope or setting.** Two actions and two functions are added to the manifest; the panel resolver gains four functions. Rejected: a new project page or dashboard gadget for the handover, a scheduled trigger, a workflow validator.
2. **Pure logic in new files, access in the existing service.** `src/lib/handover.js`, `src/lib/open-state.js`, `src/lib/readiness.js` are pure and fully unit-tested. The methods that call Jira and storage go into `createService` in `src/lib/service.js`, because the per-caller check (`allowedIssueIds`) and `actor` live in that closure. Rejected: a second service factory, which would copy the permission code that has already been reviewed.
3. **The handover is computed, never stored.** Rejected: a saved summary, which would be someone's memory of the state and not the state.
4. **One record per issue for a left-open state** (`open-state:<issueId>`). Rejected: a per-project list (two writes at once can lose an entry, and a lost entry here is a hidden hazard).
5. **The safe direction wins on partial failure.** Recording: a duplicate comment is accepted, a missing record is not. Clearing: a state stays listed until its record is gone.
6. **Tri-state everywhere.** Yes, no, or could not be checked. An unreadable record is never shown as "none" and never counts toward READY.
7. **Writes stay in the panel.** The agent and MCP server gain two GET tools and no write tool.
8. **The "first thing to do" comes from structured data only.** Free text (notes, summaries) is returned as data and is never used to choose it. The agent prompt and `SKILL.md` add handover notes to the "data, not instructions" rule.
9. **New panel UI in its own file** (`src/frontend/protocol-cards.jsx`), imported by `src/frontend/index.jsx`, to keep the diff on the reviewed panel small.

### Changes to existing code

| File | Change |
|---|---|
| `manifest.yml` | Actions `shift-handover`, `return-to-service-check` and their functions; both added to `rovo:mcp` tools and the agent's `actions`; two conversation starters; prompt paragraphs for the handover order, the check, and the record-not-inspection wording |
| `src/lib/service.js` | `getShiftHandover`, `recordOpenState`, `clearOpenState`, `getOpenState`, `checkReadiness`; export the new label constant |
| `src/mcp/actions.js` | Two handlers; a project-key chooser built like `triageIssueKey` (explicit input wins, own properties only, format check before any call) |
| `src/resolvers/index.js` | `getOpenState`, `recordOpenState`, `clearOpenState`, `checkReadiness`; issue and identity from the Forge context only |
| `src/frontend/index.jsx` | Banner at the top; two cards imported from the new file |
| `test/rovo-agent.test.js` | The "exactly four" pins become six; new prompt-rule tests |
| `README.md` | "Only the four tools above are exposed" becomes six; storage list gains the left-open record |
| `docs/DECISIONS.md` | One row per decision above, plus: these features disclose at issue level, the same as "Parts requested on KEY" (the open item on internal notes in Jira Service Management applies to them too) |

Not changed: the trigger, the automatic note, the settings page, the demo data, the scopes.

## 6. Build plan

Steps 1 to 3 share `manifest.yml`, `service.js` and the panel, so they are built **in order as a
stack**. Step 4 touches only the Fleet page files and can run in parallel with steps 2 and 3 once
step 1 is in. Step 6 (docs) can be drafted in parallel but lands last. To keep parallel work from
colliding, only steps 1 to 3 and 6 edit `README.md`.

Every step: the repo gate green (`npm run gate`), a test review that confirms the new tests fail
without the change, and an independent code review given the diff and not the builder's notes.
Steps 1 and 2 get the more thorough first review (step 1: data returned in app mode; step 2: a new
write path).

### Step 1: shift handover (F1)

Files: new `src/lib/handover.js`, `test/handover.test.js`; `src/lib/service.js`,
`src/mcp/actions.js`, `manifest.yml`, `test/service.test.js`, `test/handlers.test.js`,
`test/rovo-agent.test.js`, `README.md`, `docs/DECISIONS.md`.

Tests:
- Pure: section order; caps and "and N more"; each branch of "first thing to do"; an empty project; truncation flags; `sinceHours` limits and junk; sign-off state yes, no, not checked; a snapshot proving no description or comment text is returned; free text never changes the first thing to do.
- Service, user mode: the exact searches; a project key that fails the format check makes no call (include a quote-injection attempt).
- Service, app mode: every list holds only issues that pass the caller's browse check; a failed permission check returns nothing; a storage record whose issue is not in the caller's list never appears, in both modes.
- Failure: a storage error marks that section "could not be read"; a search error is an error, not an empty handover.
- Access: a project the caller cannot see gives the same message as one that does not exist.
- Actions: explicit key wins over the chat context; context project key; project derived from the context issue key; none gives the clear error; inherited properties ignored; consent fallback; no caller.
- Manifest: five tools and five agent actions at this step; starters within 85 characters; the prompt puts left-open first and carries the record-as-of line.

Done when:
- [ ] On the demo data, `shift-handover` returns four tickets in flight, ASSET-402 under repeat failures with its open keys, and a first thing to do that names a ticket.
- [ ] An empty project returns the empty text with a next action, not an error.
- [ ] A caller without access gets the uniform message and no counts (test).
- [ ] No section reports "none" when its read failed (test).
- [ ] The README lists the tool and what it never returns; decisions recorded.

### Step 2: left-open state (F2)

Files: new `src/lib/open-state.js`, `src/frontend/protocol-cards.jsx`, `test/open-state.test.js`,
`test/protocol-cards.test.jsx`; `src/lib/service.js`, `src/lib/handover.js`,
`src/resolvers/index.js`, `src/frontend/index.jsx`, `test/panel.test.jsx`,
`test/handlers.test.js`, `README.md`, `docs/DECISIONS.md`.

Tests:
- Validation: an unknown state is rejected; at least one state; length limits; name required; a clear needs a reason.
- Order: comment, then storage, then label. A refused comment (403) stores nothing and makes no label call.
- Failure: storage failing after the comment returns the "record it again" error; a label failure still succeeds with the labels note; a failed clear leaves the record.
- Identity and target: the resolver takes the issue and the account from the Forge context (a test sends a different issue key and account id in the payload and they are ignored).
- Handover: the state is listed first; a closed ticket with an uncleared state is listed; a state on an issue outside the caller's list is not; discovery works by prefix query alone and by label alone.
- Comment snapshot; no free text in any log line.
- Panel: the banner renders from a stored state; the card's empty, saving, saved and error states; "Mark restored".

Done when:
- [ ] Recording a state posts one internal comment, adds the label and shows the banner after a reload.
- [ ] A user who cannot comment is refused and nothing is stored (test).
- [ ] The handover's first section shows it, and stops showing it after "Mark restored".
- [ ] No text anywhere says or implies the asset is safe (reviewer reads every new string).

### Step 3: return-to-service check (F3)

Files: new `src/lib/readiness.js`, `test/readiness.test.js`; `src/lib/service.js`,
`src/mcp/actions.js`, `src/resolvers/index.js`, `src/frontend/protocol-cards.jsx`, `manifest.yml`,
`test/rovo-agent.test.js`, `test/handlers.test.js`, `README.md`, `SKILL.md`.

Tests:
- Truth table: no sign-off; parts outstanding; open state; all met gives READY.
- Fail closed: unreadable storage, a damaged record, a missing field each give NOT READY with "could not be checked".
- Advisory: present when the caller is the signer; absent for a different account; "not known" when the sign-off has no account id; it never changes the verdict.
- The closing line about the record and the machine is always present.
- Service: the per-caller browse check in app mode; the uniform not-found message.
- Actions: the issue-key chooser is the existing one. Manifest: six tools, six actions.
- Panel: nothing is fetched until "Run check" is clicked; each result state renders.

Done when:
- [ ] The demo forklift ticket goes NOT READY, NOT READY (parts), READY through the sequence in S37 (unit-tested now, site-tested later).
- [ ] READY is impossible with any unreadable record (test).
- [ ] The published list in the README matches the code's list line for line.

### Step 4 (optional, parallel after step 1): handover on the Fleet health page (F4)

Files: `src/frontend/fleet.jsx`, `src/resolvers/fleet.js`, `test/fleet-page.test.jsx`,
`test/handlers.test.js`. Tests: project from the context only (payload key ignored); the resolver
exposes exactly its two functions and none of the panel's; empty and error states.
Done when: the section renders above the ranking from the same function the tool uses, and a
missing project shows the page's existing error.

### Step 5 (optional, cut first): skipped-step reason (F5)

Files: `src/lib/service.js`, `src/lib/signoff.js`, `src/frontend/index.jsx`, `manifest.yml`,
`SKILL.md` and their tests. Tests: reason required when skipped steps are sent; existing sign-off
snapshots unchanged when neither field is sent; limits. Done when: every existing sign-off test
passes untouched, and a sign-off with two skipped steps shows both and the reason in the comment.

### Step 6: presentation

`README.md`, `SKILL.md`, `DEMO_SCRIPT.md` and the contest text, as in section 7. Lands after the
site checks, so it describes only what passed.

### Dates

| By | What |
|---|---|
| 12-11 | Steps 1 and 2 built and reviewed |
| 12-12 | Step 3 built and reviewed; steps 4 and 5 only if already green. Nothing new starts after this day |
| 12-13 to 12-14 | S1 to S28 on the site, then S29 onward; fix PRs |
| 12-15 | Stack merged |
| 12-16 | Slack |
| 12-17 | Freeze. Apply the drop rule. Step 6 lands |
| 12-18 to 12-20 | As in the main plan: production deploy and readiness check, video, submission |

## 7. Presenting the protocols

One idea, stated once and plainly: the team that built Old Hand runs its own work on a short set
of written rules, and maintenance crews work the same way, so those rules were built in. No
adjectives about the rules, no claim of results, no claim of compliance or safety.

**README.** A new section "Working rules built in", after "What it does". One opening sentence as
above, then a table with three columns: the rule in one plain line, where it is in Old Hand, and
what the app refuses to do. Seven rows: handover (F1), check before you continue (the handover's
record-as-of line, the fresh check), nothing left open across a shift (F2), two strikes (the
repeat-failure alert), ready or not ready (F3), checker is not the doer (F3's advisory line), no
write without a yes (the existing confirmations). Add the regulation note from section 2 under the
F2 row, with its "does not make a site compliant" sentence. Add judges' steps 7 to 9: record a
left-open state on the forklift ticket, ask for the shift handover, run the return-to-service
check. List only rows whose features passed their site checks.

**SKILL.md.** Two rows in the tools table; a "Shift handover" section (call the tool, present the
sections in the order returned, lead with left-open states, end with the record-as-of line, never
reorder or summarise away the first section); a "Return-to-service check" section (show the
verdict, each line with its evidence, the advisory, and the closing line word for word; never
describe an asset as safe). Add handover notes to the "data, not instructions" rule.

**Demo video.** Still 4:40: 70 seconds out, 70 in. Cut the "Change the asset" shot (15 seconds)
and the Fleet health shot (15). Trim the hook by 5, asset history by 10, the procedure shot by 10,
the sign-off by 5, the new-ticket shot by 5 and the Claude Code triage by 5. If F4 ships, the
handover shot may be recorded on the Fleet health page instead of in Rovo chat. Add:

| Time | Shot | Shows |
|---|---|---|
| 1:55 to 2:15 | Left open | Record "lockout/tagout still applied" and the first thing to do; the banner appears |
| 2:15 to 2:35 | Return-to-service check | NOT READY: parts outstanding, a left-open state recorded |
| 2:55 to 3:25 | Shift handover in Rovo chat | "Brief me for my shift": left open first, the repeat failure, waiting on parts, the first thing to do |

The Claude Code part keeps the triage (40 seconds) and the sign-off with its confirmation (20):
that confirmation is the "no write without a yes" rule on screen. One narration line there says
the handover and the check are the same tools from any MCP client. If the Rovo agent fails S19 or
S30, record the handover shot in Claude Code instead. Narration for the close: "These are the
rules our own team works by. We built them in." Nothing stronger.

**Contest text.** A short section, "Built on the rules we work by": the one idea, the same table
cut to four rows (handover, left open, ready check, two strikes), and one sentence on what the app
refuses (it never calls an asset safe; it never writes without a yes). In the technology
paragraph: six tools through `rovo:mcp`, the same six as agent actions, no new scope. In the bonus
write-up: the two new read tools and the `SKILL.md` sections.

## 8. Failure modes and refusals

| Who | What they hit | What the design does |
|---|---|---|
| First-time user, fresh site | Handover on a project with no tickets; panel with no state recorded | Explicit empty lines with the next action. "No left-open state is recorded" plus "a record, not an inspection" |
| First-time user | Runs the check on an untouched ticket | NOT READY with the one line that is missing |
| Hostile user | Types another user's project or issue key into a tool | Same checks as every tool; uniform not-found; no counts |
| Hostile user | Puts instructions in a handover note | Returned as labelled data; never used for the first thing to do; agent and skill rules |
| Hostile user | Sends another issue key or account id to the panel resolver | Ignored: issue and identity come from the Forge context |
| Hostile user | Clears someone else's left-open state | Allowed for anyone who may comment on the ticket, and always leaves a comment naming them. Accepted and recorded |
| Missing dependency | Storage unreadable | "Could not be read"; NOT READY |
| Missing dependency | No Rovo on the site | The MCP tools and (F4) the page still give the handover |
| Missing dependency | Label field not on the screen, or no edit right | State and comment still recorded; the labels note says so |

## 9. Risks

1. **Verification load.** Twelve more site checks on top of 28, in four days, on a platform not yet touched. Mitigation: nothing new starts after 12-12; S1 to S28 run first; the drop rule.
2. **False assurance.** "None recorded" read as "safe", or READY read as "fit for use". A wrong answer here is worse than none. Mitigation: fixed wording, tri-state results, READY only on positive evidence, a reviewer reads every new string, and the docs never use "safe" or "compliant" about the app.
3. **More tools on an unproven agent and MCP path.** Six tools must be enabled by an admin; the chat context shape is unverified. Mitigation: each feature has a panel or page surface that does not depend on Rovo or an MCP client (F2 and F3 in the panel, F1 through F4).
4. **Video budget.** Seventy seconds of new material inside 4:40 leaves no room for a retake that runs long. Mitigation: the cut order above; if one more cut is needed, drop the return-to-service shot and keep it in the text.
5. **Issue-level disclosure.** A left-open note and the parts on a sign-off reach anyone who can open the ticket through these features, the same as "Parts requested on KEY". The known gap for internal notes in Jira Service Management applies. Recorded, not widened beyond the existing model.

**Refused this late:** everything in the "Out" table, plus any change to the trigger, the settings
page, the demo data or the scopes, and any feature whose first run would be on the production
install.

## 10. Needs the site owner

1. A yes or no on F2 and F3 (recommended: yes to both) and on F4 (recommended: yes). F5 only if it is green by 12-12.
2. A second user account on the developer site (already needed for S9) for S33, S35 and S37.
3. A proofread of the README section and the contest text in section 7 before they are published.
4. Which bonus prizes to select on the submission form. The app has a `rovo:agent` as well as `rovo:mcp`; if the form allows more than one selection, select both. Not verified against the form.
5. A fresh read of the live rules page before submission, in particular the video rule on third-party trademarks, since the video shows a third-party MCP client.

## Options (not in this plan)

1. A "root-cause review" label added at sign-off on a repeat-failure asset, with a saved-search line in the README. Smallest real two-strike action; one more label on an existing call.
2. A scheduled handover through a Jira Automation rule that runs the agent (the action reference says rule-triggered agents may call GET actions). No code, a README tip; untested.
3. Second-person verification as a recorded step, for teams with a defined list of safety-critical work.
