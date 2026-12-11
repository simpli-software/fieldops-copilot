# Review: evaluation round 2 (PR #6, `git diff e3d3457 753bbf6`)

Reviewer: sr-developer (independent). Head reviewed: 753bbf6. Gate: `npm run gate` passed
(vitest 90/90, offline manifest validation ok, forge client-side lint 0 errors / 0 warnings).

## Verdict: FIX FIRST

There is no security hole: every data or write path is either asUser or asApp with the
service's own per-caller checks, and identity never comes from tool inputs. Two matching
defects make `triage-ticket` return a wrong procedure as its headline answer. That breaks the
PR's own rule that "a wrong procedure is worse than none".

## Findings

1. **MEDIUM: a known asset type with an unknown symptom returns any procedure for that type.**
   `src/lib/matcher.js:152-157`. When `symKey` is null and `symptom` is empty (the usual case
   in `triageTicket`), `symptomTerms` is `[]`. `keywordTerms` are only filled when *both*
   groups are empty, so the ticket text is ignored and the only gate is the asset type.
   Reproduced: the ticket "Truck T-12 transmission slipping in 3rd gear" gives
   `{typeTerms:[truck,tractor], symptomTerms:[]}`, and "Truck brake inspection SOP" scores 5
   and is returned as `procedure`. The same happens the other way round when the symptom is
   known and the type is unknown, but there the symptom at least narrows the result.
   Fix: when `symKey` is null, take the symptom terms from `keywords(symptom || text, 4)` so
   they are required in the same way. If none are found, return no procedure instead of a
   type-only match. Add a matcher test for this case and a `triageTicket` test for it.

2. **MEDIUM: the no-start symptom gate matches almost every procedure.**
   `src/lib/matcher.js:153`. `no-start` is turned into the bare term `start`, which
   `termRegex` matches as start/starts/started/starting. Nearly every procedure says that
   somewhere ("Start the engine..."). Reproduced: forklift + no-start accepts "Forklift
   hydraulic leak repair procedure" (body "Start the forklift and raise the mast"), score 7.
   A second problem: `uniq(clean())` turns `won't start` into `won t start`, and that never
   matches page text, which still has the apostrophe. So the most common phrasing is lost
   from scoring.
   Fix: drop the bare `start`. Use the phrase keywords (`no start`, `wont start`,
   `fails to start`, `cranks but`) and normalise page text the same way before
   `countHits`: strip apostrophes on both sides, `won't`→`wont`. `fault-code` and
   `low-output` are fine (`fault code`, `low output`).

3. **LOW: the fallback runs on any `status === 401`, so a double sign-off is possible in
   principle.** `src/mcp/actions.js:15`. Today this is safe. A 401 on the comment POST means
   nothing was written, and `@forge/kvs` errors carry `responseDetails.status`, not
   `err.status`, so the audit write after the POST cannot trigger a re-run. But any future
   401 raised after the asUser comment POST would post the sign-off again in app mode. The
   Forge consent signal is `NeedsAuthenticationError` (name `NEEDS_AUTHENTICATION_ERR`,
   which @forge/api also gives status 401). Fix: fall back on `err.name` only. For
   `logDiagnosticSignoff`, a stricter fix is to never fall back once the comment request has
   been sent.

4. **LOW: any app-mode failure is reported as a consent problem.** `src/mcp/actions.js:29-32`.
   A Jira or Confluence 5xx, a 429 or a network error in app mode tells the user to "open
   the panel once, allow access". That advice is wrong, and it hides an outage behind a
   setup hint. Fix: show `GRANT_ACCESS` only for a consent or permission-check 401/403.
   Otherwise rethrow and let `safely()` return the generic failure.

5. **LOW: the panel now shows a warning for an ordinary ticket.** `src/frontend/index.jsx:205`
   with `src/lib/service.js:159`. The panel now always calls `findRepairSop`. When a
   ticket has nothing searchable (for example "Help please, urgent"), the panel shows the
   yellow warning "assetType, symptom or a description of the fault is required" where it
   used to say "No matching procedure". Fix: return `{ matches: [] }` for an empty query
   from the panel path, or have the panel skip the call when `c.assetType`, `c.symptom`
   and `c.summary` are all empty. Keep the InputError for the MCP tool.

6. **LOW: tests miss the identity and app-mode cases.**
   - `invokerAccountId` (`src/lib/forge.js:34`) is mocked in `test/handlers.test.js:19`. The
     `__getRuntime().aaid` fallback, the runtime-missing catch and the non-string reject
     are not exercised. Add a forge.js unit test with `global.__forge_runtime__` set and
     unset.
   - `triageTicket` is only tested without an actor. Add an app-mode (actor) test that
     proves history issues and procedure pages the caller cannot see are dropped, and that
     a ticket the caller cannot browse returns `NOT_FOUND_READ` before any search runs.
   - No negative matcher tests for findings 1 and 2. The existing no-start test passes
     only because `forkliftSop`'s body happens not to contain "start".

7. **NIT: the header comments are out of date.** `src/lib/forge.js:2-4` and
   `src/lib/service.js:5-9` still say MCP runs asApp. It now tries asUser first.

## Checked and sound

- **User-first, app-fallback.** User mode: the product enforces permissions. App mode:
  `serviceAsAppFor(caller)` runs `getIssueContext` (BROWSE_PROJECTS check, new),
  `getAssetHistory` (BROWSE_PROJECTS filter plus restricted-comment filter), `findRepairSop`
  (`canReadPage` per page) and `resolveIssueForComment` (BROWSE+ADD_COMMENTS). No path returns
  data without one of the two. With no caller, the fallback is refused.
- **Identity.** `__getRuntime().aaid` is what @forge/api's own `authorize()` reads
  (`node_modules/@forge/api/out/authorization/index.js:7`), so it is set by the platform for
  each invocation. `payload.actorAccountId` is never read, and a test proves it ("evil" is
  ignored). Risk to note: `__getRuntime` is an internal export and may change in a later
  @forge/api.
- **CQL/JQL injection.** `clean()` leaves only `[a-z0-9 -]`. `keywords()` also splits on `-`,
  so free text never reaches CQL with a leading `-` or with quotes. Labels and title words are
  constants. `route` escapes the whole query parameter. The asset JQL uses the strict
  normalised ID. Probe: `assetType='x" OR title ~ "y'` produced only `text ~ "title"`.
- **Regex.** `termRegex` escapes its term, and terms only contain `[a-z0-9 -]`. The pattern
  is linear. On 400k chars, `keywords()` plus `inferSymptom()` took 45 ms.
  `new RegExp(ASSET_RE.source, 'gi')` creates a fresh object, so the shared `ASSET_RE` keeps
  no `lastIndex` state.
- **triageTicket's swallowed InputError.** The only InputError `findRepairSop` can throw is the
  empty-query one, so nothing important is hidden. `HttpError`s still propagate.
- **Description disclosure.** In app mode the description is returned only after the
  per-issue BROWSE_PROJECTS check, which honours issue security levels. It is capped at
  1000 chars.
- **Minor matcher notes (not findings).** `semi` matches "semi-annual", `coach` matches
  "coaching", and `brake` does not match "braking". These are inflection limits worth a
  later table tweak.
