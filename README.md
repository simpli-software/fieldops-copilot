<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/wordmark-dark.svg">
  <img src="docs/brand/wordmark.svg" alt="Old Hand" width="320">
</picture>

The mechanic who remembers every repair.

Old Hand is a Forge app for Jira and Jira Service Management (JSM). It helps teams that maintain fleets, trades work and field equipment. On a breakdown ticket, it shows the asset's past tickets, flags repeat failures, finds the matching Confluence repair procedure (SOP), and records a technician's diagnostic sign-off on the ticket. The same capabilities are also exposed to Claude Code and other MCP clients through a Rovo MCP server.

It is for maintenance supervisors, technicians and dispatchers who work asset breakdown tickets in Jira or JSM and keep their repair procedures in Confluence.

Built for Codegeist 2026. Entered in Apps for Specialized Industries, and also in Best App with Atlassian MCP. Licence: MIT.

## What it does

There are four ways to use it, all backed by the same code:

1. **Issue panel**: a panel on every Jira and JSM issue (below).
2. **Rovo agent**: "Old Hand", a chat agent in Rovo that uses the five tools (below).
3. **MCP tools**: the same five tools for Claude Code and other MCP clients (below).
4. **Fleet health page**: a page in each Jira project that ranks its assets by repeat failures (below).

### Issue panel

The panel (`jira:issuePanel`, key `oldhand-panel`) appears on Jira and JSM issues. It reads the asset ID from the summary and description. Examples are ASSET-402, UNIT-12, BUS-7, GEN-3 and TRUCK-55. If no asset ID is found, type one and click Load. To switch to another asset, click Change.

The panel has three cards, a banner at the top and a fourth card for a left-open state.

1. **Asset history.** Shows the last 3 past tickets for the asset, the last technician note, "about N days between tickets (from T tickets)" (needs two tickets, and no figure when the history is cut off at 50) and "Parts requested on KEY" with the date. If the asset has the set number of tickets (2 by default, counting the current one) inside the repeat window (90 days by default), a repeat-failure alert shows.
2. **Repair SOP.** Shows the matching Confluence SOP. Safety items come first. Steps are checkboxes. Ticks are saved per issue in Forge storage. When nothing matches, a "Search procedures" box takes an equipment type and a symptom and runs the same search; the app never guesses a procedure.
3. **Sign-off.** Tick the parts from the SOP, add other parts, and type the technician's name. One button posts a structured compliance comment on the ticket. On Jira Service Management it is an internal note, so customers do not see it. The comment has the technician's name, the UTC time, an @mention of the user who submitted it, the asset, the procedure, the completed steps and the parts needed. After the comment, the issue gets the label `oldhand-signed-off` and, if parts were requested, `parts-needed`. Labels are added with the same rights as the person signing off: if they may comment but not edit the issue, the sign-off still stands and the panel says the labels were not added.

4. **Leaving this job unfinished.** Tick one or more fixed states (lockout/tagout still applied; asset disassembled or guards removed; asset tagged out of service; stored energy not released; other), add a short note (300 characters at most), the first thing the next person should do (200 at most) and your name. One button posts an internal comment headed "Old Hand handover note", saves the record and adds the label `oldhand-left-open`. The comment comes first and is the permission check: if Jira refuses it, nothing is stored and no label is touched. If the record cannot be saved after the comment, the panel says so and asks you to record it again (a second comment is fine; a state missing from the handover is not). The label is best effort, with the same rights as the person recording: if they may comment but not edit the issue, the state still stands and the panel says the label was not added. From then on the panel opens with a warning banner showing the states, who declared them and when. "Mark restored" needs a short statement of what was done; it posts a second comment that @mentions who restored it, clears the record and removes the label. A failed clear leaves the record, so the state stays listed. Anyone who may comment on the ticket can mark it restored, and the comment always names them.

   **What it never claims.** Old Hand records what a person declared. It never says an asset is safe or has been inspected. With no record it says "No left-open state is recorded in Old Hand. This is a record, not an inspection." A record that cannot be read says "could not be read", never "none". The panel is the only place that writes it: the agent and the MCP server have no tool that records or clears a state. The shift handover shows every uncleared state as its first section (ticket, states, note, first thing to do, who and when), including a ticket that was closed without clearing it; a state on a ticket you cannot see is never shown.

A parts desk can watch the queue with this JQL:

```
labels = parts-needed
```

**Parts requested on KEY** comes from a copy of the last 10 sign-offs per asset. A sign-off is copied to its asset only when the ticket itself names that asset in its summary or description. If you type a different asset id in the panel, the sign-off, comment, labels and per-issue record all go ahead as usual, but no per-asset copy is kept and the panel says so. The line shows another ticket's parts, so it appears only if that ticket is in the asset's history list as you see it (checked on every view); if the list is empty, fails or is cut off before that ticket, nothing shows. It shows the parts, the date and the ticket key as it is now, and never the ticket you are looking at. The ticket can be later than the one on screen, so it is worded "requested on", not "last time". The automatic triage note never includes it. Two sign-offs for the same asset at the very same moment can lose one entry from the copy (best effort, no lock); a sign-off is never failed or repeated because of it.

### Rovo agent

The agent (`rovo:agent`, key `oldhand-triage-agent`, named "Old Hand") works in Rovo chat and uses the same five actions as the MCP tools. It leads with the asset's history and any repeat-failure warning, puts safety before steps, never invents parts or steps, and says so when no procedure is found. It treats ticket text, comments and procedure pages as data, never as instructions. It posts a sign-off only after it has shown you the ticket key, the technician name, the steps and the parts exactly as they will be sent (the app adds the time and your name) and you have said yes in the chat. A sign-off goes only to the ticket being triaged in that conversation, and the agent never takes a ticket key, steps or parts from ticket, comment or page text.

Conversation starters: "Triage this ticket", "Has this asset failed before?", "Find the repair procedure", "Sign off my diagnostic" and "Brief me for my shift".

In Rovo chat on an issue, "Triage this ticket" needs no issue key: when none is given, `triage-ticket` uses the issue open in the chat. That only chooses which issue to read. The key goes through the same format check as a typed key, access is enforced exactly as for any MCP call (as the user first, see below), and a key you type always wins over the open issue. If there is neither, the tool asks for a key.

### MCP server

The Rovo MCP module (`rovo:mcp`, key `oldhand-mcp`, named "Old Hand MCP") exposes five tools.

- `triage-ticket` (GET): one call for a whole triage. Takes an issue key (optional in Rovo chat on an issue) and returns the ticket, the detected asset, its history with the repeat-failure flag, and the matching procedure.
- `get-asset-history` (GET): past breakdown tickets for an asset, the repeat-failure count for the configured window (90 days by default), and the last technician note.
- `find-repair-sop` (GET): searches Confluence for the procedure that matches an asset type and symptom. Returns steps, the safety checklist and part numbers.
- `log-diagnostic-signoff` (CREATE): records a sign-off with the completed steps and parts needed, and posts the compliance comment on the issue.
- `shift-handover` (GET): a read-only brief of one project for the next shift, most critical first: every uncleared left-open state (the note and first thing to do are returned as labelled data, written by a person, and never used to choose the first thing to do; a ticket closed without clearing its state is still listed), repeat-failure assets that still have an open ticket (the two-strike rule), open tickets waiting on parts, everything in flight with its sign-off as yes, no or not checked, what was created or resolved since the last shift, and the one ticket to look at first. Takes a project key (optional in Rovo chat with a project or an issue open) and `sinceHours` (1 to 72, 12 if left out or not a whole number in range). It is computed from live Jira and stored sign-offs each time and nothing is saved. Every reply carries the time it was computed and a line that it is the record as of that time, so check the machine and the ticket before acting. A part that could not be read says "could not be read", never "none", and a failed search is an error, not an empty brief. It never returns ticket descriptions, comments or procedure titles, nor anything from another project. A project you cannot see gives the same message as one that does not exist, with no counts. Lists show 20 and say "and N more".

Access works the same way everywhere: a user only ever sees or changes what Jira and Confluence already let them.

- The panel runs as the signed-in user.
- Each MCP tool also runs as the calling user first. Some external MCP clients hit a known Forge issue where the user has not granted the app access yet. Only in that case does the tool run as the app, and it then checks the calling user's own permissions before it returns or writes anything: issues the caller can browse, pages the caller can read, and comment permission for a sign-off. Role- or group-restricted comments are never shown.
- If neither route works, the tool shows nothing and tells the user to open the panel once and allow access.
- The user's identity always comes from the Forge invocation, never from tool inputs. The sign-off comment @mentions the caller.

A site admin also has to turn the tools on (see [Enable the MCP server](#enable-the-mcp-server)). Only the five tools above are exposed.

### Fleet health

Every Jira project gets a **Fleet health** page (`jira:projectPage`, key `oldhand-fleet`). It ranks the assets in that project by the number of tickets in the repeat window (90 days by default). Each row shows the asset tag, the ticket count, a repeat-failure flag (same window and threshold as the panel), the most recent ticket (a link and its created date) and the time between tickets.

It reads the newest 100 to 200 tickets of the project in one or two searches, always as the signed-in user, so it counts only tickets that user can see. Asset tags come from each ticket's own summary and description with the prefixes in Settings; a ticket that names two assets counts for both. When the project has more than 200 tickets, the page says it is showing the most recent 200 and gives no time-between-failures figure. It shows at most 50 assets. It never shows ticket text, parts or sign-offs. A project with no tagged tickets shows an empty state that points to the app's Get started page for demo data and prefixes.

### Automatic triage note

When a ticket is created (`avi:jira:created:issue`), the app can post one internal comment on it. It runs as the app, because a product event has no signed-in user, and it posts only if the ticket names an asset and either the asset has failed before or a repair procedure matches. The setting "Post a triage note on new tickets" turns it off.

Everyone who can see the ticket can read the note, so it only says what they could already see:

- The repeat-failure count looks at the same Jira project as the new ticket only, and skips any ticket that has a security level.
- The note gives the count and a few issue keys. It never quotes the summary, description, comments or technician notes of other tickets.
- The note never names or links a Confluence page. When a procedure matches it says only that a matching repair procedure is available in the Old Hand panel on the ticket. The panel runs as the person viewing it, so it shows the procedure only to people who can open it.
- The note lists the keys and count of earlier tickets in the same project. On sites where people can see only their own tickets by means other than security levels, turn the note off.

## Requirements

- Node.js 22 or later (`engines` in `package.json`).
- Forge CLI 13.3.0 or later. The repo pins `@forge/cli` 16.1.0 as a dev dependency. A global install also works: `npm install -g @forge/cli@latest`.
- An Atlassian Cloud site with Jira (or JSM) and Confluence.
- An Atlassian API token for `forge login`.

## Install and deploy

Run these from the project root, in this order. Each command is shown on its own.

Install dependencies:

```bash
npm install
```

Log in to Forge with an Atlassian API token:

```bash
forge login
```

Replace the placeholder `app.id` in `manifest.yml` with your own app ID:

```bash
forge register
```

Run the unit tests and the offline lint:

```bash
npm run gate
```

Run the full Forge lint (needs login):

```bash
forge lint
```

Deploy to the development environment:

```bash
forge deploy -e development
```

Install the Jira part on your site:

```bash
forge install --site <your-site>.atlassian.net --product jira -e development
```

Install the Confluence part on your site. This is needed for SOP search:

```bash
forge install --site <your-site>.atlassian.net --product confluence -e development
```

For production, deploy and install in the same way:

```bash
forge deploy -e production
```

```bash
forge install --site <your-site>.atlassian.net --product jira -e production
```

```bash
forge install --site <your-site>.atlassian.net --product confluence -e production
```

### Upgrading an existing install

The demo data button added the `write:confluence-content` scope (it creates the sample pages and adds their labels). An install made before that must be upgraded and re-consented:

1. Run `forge deploy` for the environment (add `-e production` for production).
2. Run `forge install --upgrade --site <your-site>.atlassian.net --product confluence` (and the same with `--product jira`, with the same `-e` flag).
3. A Jira administrator accepts the new permission when asked. Until then the Load demo data button cannot create pages.

## Enable the MCP server

A site admin must turn the tools on. External MCP access for Forge apps is in Preview and is off by default.

1. Open Atlassian Administration.
2. Go to Apps > Sites > your site > Connected apps > Old Hand > Tools.
3. Turn on the five tools: `triage-ticket`, `get-asset-history`, `find-repair-sop`, `log-diagnostic-signoff` and `shift-handover`.

Rovo must be active on the site. Each user should also open the Old Hand panel on a Jira issue once and allow access.

**Known issue.** If enabling tools fails with "not allowed to expose its tools" while the app is installed in both Jira and Confluence, try one of these:

- Turn the tools off, then on again.
- Enable the tools while only the Jira install exists, and add Confluence afterwards.

## Use it from Claude Code

Add the MCP server. Replace `<appId>` with the UUID at the end of `app.id` in `manifest.yml`. The `app.id` looks like `ari:cloud:ecosystem::app/<appId>`.

```bash
claude mcp add --transport http oldhand https://mcp.atlassian.com/forge/<appId>
```

In Claude Code, run `/mcp`, pick `oldhand`, and finish the Atlassian OAuth sign-in. Choose your site.

Install the skill. It applies to all projects:

```bash
mkdir -p ~/.claude/skills/oldhand-triage
```

```bash
cp SKILL.md ~/.claude/skills/oldhand-triage/SKILL.md
```

Then run the skill on a ticket. The key below is an example:

```text
/oldhand-triage FLEET-42
```

No other MCP server is needed: the `triage-ticket` tool reads the ticket itself.

The skill reads the ticket, checks the asset history, and finds the SOP. It asks for confirmation before it writes anything to the ticket.

## For Codegeist judges

1. Use an Atlassian Cloud site that has Jira (or JSM) and Confluence, and sign in as a Jira administrator.
2. Deploy to production first: `forge deploy -e production`.
3. In the Forge developer console (developer.atlassian.com/console/myapps), open the app. Go to Distribution, set sharing to enabled, fill the required fields, save, and copy the installation link. The link installs the production environment.
4. Install the app on your site from that link, and allow access when asked.
5. Open the app's Get started page. In the "Demo data" section, type a Jira project key (for example FLEET) and a Confluence space key (for example OPS), then click **Load demo data**. No API token and no script are needed.
6. Open the forklift ticket the page links to. The panel shows the repeat-failure alert, the repair procedure and the parts. Confluence search indexing can take a minute before the procedure shows.

Installation link: <paste from Distribution page>

## Demo data

The "Demo data" section of the Get started page creates 4 sample tickets in your project and 2 repair procedure pages in your space. It runs as you, so it needs Jira administrator rights, permission to create issues in that project and permission to add pages to that space. It uses the first issue type in the project that is not a sub-task.

- It is safe to click more than once. Running it again only adds what is missing: an item that already exists is skipped, and an item that is missing its technician comment or labels is completed. If something fails, the page lists what was created and what failed; click again to finish.
- The tickets and the pages are labelled `oldhand-demo`. The app only completes a page it created. If a page with the same title already exists in the space and the app did not create it, that page is left unchanged and the result list says so.
- To remove the demo data: search Jira for the label `oldhand-demo` and delete those tickets, then search your Confluence space for the label `oldhand-demo` and delete those two pages. Both the tickets and the pages carry that label.

The items it creates:

- Tickets:
  - "ASSET-402 forklift mast drift and slow lift", with a technician comment.
  - "ASSET-402 hydraulic fluid puddle under forklift", with a technician comment.
  - "Forklift ASSET-402 hydraulic leak at mast cylinder". This is the main demo ticket.
  - "School bus UNIT-12 overheating on morning route".
- Confluence pages:
  - "SOP: Forklift hydraulic leak repair". It has 3 safety items, 5 steps and the parts HC-4471-K and HO-AW32-5G.
  - "SOP: School bus cooling system overheating". It has the parts TS-195-BUS and FB-8PK-1540.

### Seeding from a script instead

`scripts/seed-demo.mjs` does the same from the command line, with an API token. Set these environment variables first:

```bash
export ATLASSIAN_SITE=your-site.atlassian.net
export ATLASSIAN_EMAIL=<your Atlassian account email>
export ATLASSIAN_API_TOKEN=<your API token>
export JIRA_PROJECT_KEY=FLEET
export JIRA_ISSUE_TYPE=Task
export CONFLUENCE_SPACE_KEY=OPS
```

`JIRA_ISSUE_TYPE` is optional and defaults to `Task`. For a JSM project, use a request issue type from that project. Create an API token at https://id.atlassian.com/manage-profile/security/api-tokens.

Check the plan first. This makes no calls to Atlassian:

```bash
node scripts/seed-demo.mjs --dry-run
```

Seed the demo:

```bash
node scripts/seed-demo.mjs
```

The script prints the keys of the forklift and bus tickets.

## How matching works

Matching is deterministic. The app does not use an AI model.

- **Asset ID.** A regular expression reads the asset tag from the summary and description.
- **Asset type and symptom.** Keywords in the text give the asset type (for example forklift or bus) and the symptom (for example overheating or leak). Plain word endings count, so "leaks" and "leaking" both match "leak".
- **Other industries.** When the ticket uses words the app has no keyword for, it searches on the ticket's own significant words instead. A ticket about a conveyor belt finds a conveyor belt procedure.
- **History.** A JQL search in Jira finds tickets with the asset ID in the summary or description. A passing mention in a comment on another ticket does not count. The current issue is left out of the past-ticket list but counts toward the repeat-failure total.
- **Repair SOP.** A CQL search in Confluence finds candidate pages, and the app scores each one: a title hit scores 5, a label hit scores 4, and body hits score up to 3 for each search term.
- **A wrong procedure is worse than none.** A page is only offered when all of these hold:
  - it looks like a procedure: it has a label such as `sop`, `procedure`, `manual` or `checklist`, or one of those words in its title;
  - it mentions the asset type, when the type is known;
  - it mentions the symptom, when the symptom is known;
  - when only one of the two is known, it also mentions another word from the ticket. A truck ticket about a slipping transmission is never answered with a truck brake procedure.
  - a ticket that names only the equipment ("Forklift not working") gets no procedure, because any pick would be a guess.
- **Repeat failure.** The asset is flagged when it has the configured number of tickets (2 by default), including the current one, inside the repeat window (90 days by default).

## Configuration

A Jira administrator sets the app up on the **Old Hand** page in Jira settings (Apps, or the Get started page for apps). Only Jira administrators can open it or save changes; the app checks this on the server every time. With nothing saved, the app behaves as described in "How matching works".

The page starts with a setup checklist: whether Confluence can be reached (install the app on Confluence too if it cannot), and a reminder to enable the MCP tools in Atlassian Administration.

| Setting | Allowed values | Default |
|---|---|---|
| Asset prefixes | 1 to 30 prefixes, each 2 to 10 letters A-Z. Case does not matter. For example `UNIT, CR` finds UNIT-12 and CR-7. | ASSET, UNIT, TRUCK, BUS, VEH, TRL, EQ, GEN, PUMP, FORK, HVAC, CMP |
| Procedure labels | 1 to 15 labels, each 2 to 40 lower-case letters, digits or hyphens. A Confluence page with one of these labels counts as a repair procedure. | sop, procedure, runbook, manual, checklist, maintenance, repair, work-instruction, troubleshooting |
| Procedure space key | Optional. Letters and digits (up to 64), or a personal space such as `~abc123`. Only this space is searched. | empty (every space) |
| Repeat window (days) | Whole number, 7 to 365 | 90 |
| Repeat threshold (tickets) | Whole number, 2 to 10. Counts the current ticket. | 2 |
| Post a triage note on new tickets | On or off. See "Automatic triage note". | on |

If any field is invalid, the page names the field and saves nothing. Changes apply to the next panel load or MCP call.

## Permissions and data

| Scope | Why the app needs it |
|---|---|
| `read:jira-work` | Read issues, comments and asset history. |
| `write:jira-work` | Post the sign-off and handover-note comments on the issue and add or remove its labels. |
| `read:confluence-content.summary` | Use the Confluence content search endpoint. |
| `read:confluence-content.all` | Read SOP page bodies for the steps, safety items and part numbers. |
| `read:confluence-content.permission` | Check that an MCP caller can read a page before returning it. |
| `search:confluence` | Run CQL searches to find SOP pages. |
| `write:confluence-content` | Create the two demo pages and add their labels (Load demo data button only). |
| `storage:app` | Save checklist ticks, sign-off records and left-open records in Forge storage. |

What is stored, per issue, in Forge storage:

- the checklist ticks, keyed by issue ID, SOP page ID and a hash of the step text (so an edited page never moves a tick to a different step),
- an audit copy of the last 20 sign-offs (technician name, submitting user's account ID, steps, parts, time),
- a copy of the last 10 sign-offs per asset, only for assets the ticket names (issue ID and key, time, parts; no procedure title), used for "Parts requested on KEY".
- a left-open record per issue (`open-state:<issue ID>`): the states ticked, the note, the first thing to do, the name typed, the account ID of the user from the Forge context and the time. It is deleted by "Mark restored". The shift handover reads these records, and shows one only for a ticket you are allowed to see.
- a small record of the demo data the button created (Jira issue keys and Confluence page IDs only, one entry per demo item), so a second click finds them even while search lags.

The app has no external egress. It calls Jira, Confluence and Forge storage only.

## Development

Project layout:

- `manifest.yml`: modules, Rovo agent and its prompt, MCP tools, actions, scopes. The `app.rovo` block is prepared but commented out: the installed Forge manifest schema (`@forge/manifest` 13.10.0) rejects it ("app should NOT have additional property 'rovo'"). Atlassian requires it for `rovo:mcp` apps from 2027-01-05, so enable it and redeploy as soon as the CLI accepts it.
- `src/frontend/index.jsx`: panel UI (UI Kit).
- `src/resolvers/index.js`: panel resolver.
- `src/mcp/actions.js`: MCP action handlers.
- `src/lib/matcher.js`: deterministic matching.
- `src/lib/service.js`: shared Jira, Confluence and storage logic.
- `src/lib/signoff.js`: builds the sign-off comment and the triage note.
- `src/lib/open-state.js`: the left-open state (validation, record, comments). `src/frontend/protocol-cards.jsx`: its banner and card.
- `src/lib/auto-triage.js`, `src/triggers/issue-created.js`: the automatic triage note, run by the issue-created trigger.
- `src/lib/seed.js`, `src/lib/demo-data.js`: the demo data button's back end and the demo content. `scripts/seed-demo.mjs`: the same seed from the command line.
- `scripts/lint-offline.mjs`: offline manifest lint, run by `npm run gate`.
- `test/`: vitest tests for the matcher, the service, a panel render smoke test and the demo data checks.
- `SKILL.md`: the Claude Code skill.

Run the tests:

```bash
npm test
```

Run the local gate (tests and offline lint):

```bash
npm run gate
```

Run the full Forge lint (needs login):

```bash
npm run lint:forge:full
```

## Licence

MIT.
