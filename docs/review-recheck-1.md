# Re-check of fix round, 74636b9 (diff 0cabeb2..74636b9)

Verdict: PASS with notes (no blocker). `npm run gate`: vitest 74/74 in 5 files, manifest ok, forge client lint 0/0.

## Earlier findings
1 HIGH MCP bypass: FIXED. src/mcp/actions.js:8-12 (principal required), src/lib/service.js:62-90 (permission checks, fail closed: a failed check throws HttpError, nothing returned or written), :170-176 (page read check), :222 (uniform NOT_FOUND). Tests service.test.js:93-110, 233-241, handlers.test.js:40-52.
2 JSM public comment: FIXED. service.js:254-257, test service.test.js:213.
3 Lost updates: FIXED. One KVS key per item (service.js:182-205), forge.js:14-26 pagination; parallel test service.test.js:186. Client no longer overwrites with server copy (index.jsx:228-241).
4 Positional ids: FIXED. matcher.js:192-211 hash ids, checklist keyed by issue id + page id (service.js:180). Page edits that change step text drop that tick; intended.
5 Prototype keys: FIXED (matcher.js:117,119; test matcher.test.js:94).
6 normaliseList: FIXED (matcher.js:264).
7 Part regex: FIXED (matcher.js:171; test matcher.test.js:160).
8 signoffs history never read: NOT FIXED. service.js:264-267 still stores names/account ids with no reader and no retention. Now commented "Audit copy" but nothing reads it. Delete it, or accept and record in docs.
9 Error log: FIXED (errors.js:3-14).
10 Key vs id: FIXED (resolvers use issue id; signoffs:<id>).
11 Counts: PARTLY. "N+" flag added (service.js:141, index.jsx:80); current ticket still counted in failuresInWindow/totalTickets but not in tickets, and text is unchanged.
12 Nested lists in parseSop: NOT FIXED (not touched; low).
13 Test gaps: MOSTLY FIXED. handlers.test.js covers resolver, MCP principal, safely; service tests cover permissions. No test for source 'mcp' recording seen by grep.
14 Panel edge cases: FIXED. index.jsx:31-34 (apply leaves edit mode), :219-223 stale guard, :237-241 error shown.
15 INFO: manifest adds read:confluence-content.permission. Jira side unverified (see below).

## New issues
A. UNVERIFIED, deploy blocker for MCP only: nothing proves (1) `context.principal.accountId` is set for rovo:mcp calls from external clients, (2) asApp may call POST /rest/api/3/permissions/check with another accountId (docs may require Administer Jira), (3) manifest scopes cover that Jira endpoint (no new Jira scope added; check with logged-in `forge lint`). All fail closed, so the failure mode is "MCP tools return a generic error", not a leak. Verify on a dev site before enabling MCP.
B. LOW index.jsx:210-215: checklist load after a fast tick can overwrite the optimistic tick (setChecked replaces the map). Merge instead of replace, or ignore if any toggle is in flight.
C. LOW service.js:241-249 vs :73-90: a failing permission check gives the generic error while a denied one gives NOT_FOUND; only distinguishable on infrastructure faults, acceptable.
D. LOW service.js:150-157: JSM internal comments (jsdPublic false, no `visibility`) are shown in history; fine for agents, note only.
E. LOW matcher.js:171 lookahead `[A-Z0-9-]*\d` may match a digit beyond the 25-char limit; harmless.
No out-of-scope edits found beyond README/docs and the JSON_HEADERS/constant extraction in service.js (minor, in code being changed anyway).
