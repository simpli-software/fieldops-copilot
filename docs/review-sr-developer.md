# Senior developer review: FieldOps Copilot

- Branch: feat/demo-seed, head 3feda0a (commits 9bf9e25..3feda0a, whole tree reviewed)
- Date: 2026-12-10
- Gate: `npm run gate` passed. vitest 57/57 in 4 files; manifest validation ok; forge client-side lint 0 errors, 0 warnings. Full `forge lint` not run (no login).

## Verdict: FIX FIRST

One high finding: the asApp MCP actions let any MCP caller read and write past their own Jira and Confluence permissions. Everything else is medium or low.

## Findings

### 1. HIGH: asApp MCP actions bypass the caller's permissions
Files: `src/mcp/actions.js:4-18`, `src/lib/forge.js:5`, `src/lib/service.js:50-77, 117-151`

The three actions run as the app and never look at who is calling. Any user who can connect an MCP client to the site can:
- **Read:** `get-asset-history` runs a site-wide JQL `text ~ "ASSET-n"` as the app. It returns summaries, statuses, dates and the last comment (up to 500 chars) from every project the app can browse, including projects the caller cannot see (HR, security, restricted JSM queues). Asset tags are easy to enumerate (ASSET-1..N, UNIT-1..N).
- **Read:** `find-repair-sop` returns parsed content from any Confluence page the app can read, including spaces the caller is not allowed into.
- **Write:** `log-diagnostic-signoff` posts a comment as the app on any issue key, including issues the caller cannot browse or comment on. `technician` is free text, so a caller can sign off in someone else's name. The record does not store the caller's identity (`actorAccountId` stays null for `source: 'mcp'`). The different responses for a missing issue (404 → generic error) and an existing one (ok) also tell the caller whether an issue exists.

**What the handler receives:** a Forge function handler is called as `(payload, context)`. The second argument is the runtime payload, and `context.principal.accountId` is the invoking user. `@forge/resolver` reads it from the same place for the panel: `node_modules/@forge/resolver/out/index.js:38`, `backendRuntimePayload?.principal?.accountId`. The action handlers ignore that second argument. Action inputs arrive on `payload`, and Rovo also adds `payload.context` (cloudId, moduleKey, product context).

**Practical mitigation inside Forge**, keeping asApp so remote MCP clients avoid the consent issue:
1. In every action, read `context?.principal?.accountId`. Refuse the call if it is missing or the principal is not a user.
2. `log-diagnostic-signoff`: before writing, check BROWSE_PROJECTS and ADD_COMMENTS for that accountId on the issue, using `POST /rest/api/3/permissions/check` (asApp) with `accountId` and `projectPermissions: [{ permissions: [...], issues: [issueId] }]`. Return the same "Issue not found or you cannot comment on it" for a missing issue and for one without permission. Store the principal as `actorAccountId` so the comment shows the mention for MCP sign-offs too.
3. `get-asset-history`: after the search, run the same bulk check for BROWSE_PROJECTS over the returned issue ids and drop issues the caller cannot browse before summarising. Also drop comments with restricted visibility.
4. `find-repair-sop`: for the top 3 ranked pages only, call `POST /wiki/rest/api/content/{id}/permission/check` with `subject: { type: 'user', identifier: accountId }, operation: 'read'` and drop pages that fail.
5. Verify on a dev site that `principal` is populated for `rovo:mcp` invocations from an external client. Also verify that the app may call `permissions/check` for another accountId: the docs require Administer Jira to check other users. If the app is refused, `GET /rest/api/3/user/permission/search?permissions=BROWSE_PROJECTS,ADD_COMMENTS&issueKey=...&accountId=...` is the fallback. If neither works, remove the write action from MCP rather than ship it unchecked.

Is the current state acceptable? It is fine for a single-admin demo site. It is not acceptable for any installed customer site: it is a permission bypass for every licensed user.

### 2. MEDIUM: on JSM, the sign-off comment is public to the customer
File: `src/lib/service.js:137-144`

`POST /rest/api/3/issue/{key}/comment` on a JSM request creates a public reply by default. The customer sees the comment, and may be emailed it: technician name, the submitter mention, and internal parts and steps. This affects both the panel and MCP.
Fix: add `properties: [{ key: 'sd.public.comment', value: { internal: true } }]` to the comment body. On non-JSM projects this is only stored as a property. Add a test that asserts it.

### 3. MEDIUM: checklist lost updates, server side and client side
Files: `src/lib/service.js:106-115`, `src/frontend/index.jsx:209-217`

`setChecklistItem` does get, modify, then set on a single KVS key. Two quick ticks run in parallel: both read `{}`, and the last write wins, so one tick is lost. The client then calls `setChecked(saved.checked)` with whichever response returns last, which overwrites the optimistic state with the stale server copy. The box visibly un-ticks, and the sign-off then omits a step the technician did.
Fix: one KVS key per item (`checklist:<issueId>:<itemId>`, true or deleted; read them with a prefix query), or a KVS transaction. On the client, keep the optimistic state and show an error on failure instead of replacing the whole map. Add a test that runs two parallel toggles.

### 4. MEDIUM: checklist ids are positional, so ticks can move to different steps
Files: `src/lib/matcher.js:192-193`, `src/frontend/index.jsx:236-240`, `src/lib/service.js:103,111`

Ids are `s1` / `p1` by position within whichever SOP ranks top when the panel loads. If the page is edited (a step inserted) or another page outranks it later, the stored ticks attach to different steps. The sign-off then certifies steps that were not done, which matters for a compliance record.
Fix: store the SOP page id and version with the checklist, and key items by a short hash of the step text. Ignore or clear stored ticks when the page id or version differs, and tell the user.

### 5. LOW: prototype-named inputs crash the SOP search
File: `src/lib/matcher.js:117,119`

`ASSET_TYPES[typeKey]` and `SYMPTOMS[symKey]` index plain objects with raw input. Verified: `buildSopCql('constructor'|'__proto__'|'toString', 'leak')` throws `(ASSET_TYPES[typeKey] ?? []).slice is not a function`. The caller gets the generic error and the log gets noise.
Fix: `Object.hasOwn(ASSET_TYPES, typeKey) ? ASSET_TYPES[typeKey] : []`, and the same for SYMPTOMS. Add a test.

### 6. LOW: normaliseList drops the last item of malformed bracketed input
File: `src/lib/matcher.js:247-249`

Verified: `normaliseList('[a, b')` returns `['a']`. The fallback `slice(1, -1)` removes a real character when there is no closing `]`. MCP clients often send loose input like this.
Fix: `s.replace(/^\[/, '').replace(/\]$/, '')`.

### 7. LOW: the part-number regex catches ordinary words
File: `src/lib/matcher.js:170`

The `i` flag also applies to the capture group. Verified: the prose "Check the part number before ordering. Part No. listed below" yields parts `['BEFORE', 'LISTED']`. These then appear as orderable parts in the panel.
Fix: require at least one digit in the capture, e.g. `((?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,24})`, or match the capture case-sensitively.

### 8. LOW: sign-off history is stored but never read
File: `src/lib/service.js:146-148`

`signoffs:<key>` holds technician names and account ids, but nothing in src reads it. It is personal data with no reader and no retention rule, and the Jira comment is already the record.
Fix: delete it and its two tests, or add the feature that reads it.

### 9. LOW: error log can carry part of a response body
File: `src/lib/errors.js:10`

`err.message` is logged as is. In Node 22, a `res.json()` SyntaxError includes the start of the body (`Unexpected token '<', "<html>..." is not valid JSON`). KVS and fetch errors can include keys or URLs.
Fix: log our own error messages in full; for anything else, log `err.name` and a fixed tag.

### 10. LOW: storage is keyed by issue key, not issue id
File: `src/lib/service.js:103,111,146`

Moving an issue to another project changes its key. The checklist is then orphaned, and the new key starts empty.
Fix: use `context.extension.issue.id`, as part of the change in finding 4.

### 11. LOW: summariseHistory counts are inconsistent and silently capped
Files: `src/lib/matcher.js:216-217,230-231`, `src/lib/service.js:58`

`failuresInWindow` and `totalTickets` include the current ticket, but `tickets` excludes it. The panel's "N in total" therefore counts the ticket being worked. The search fetches 50 results, so `totalTickets` silently stops at 50.
Fix: decide whether the current ticket counts (it is defensible for "repeat failure") and say so in the text. Report "50+" when `isLast` is false or there is a next page token.

### 12. LOW: parseSop merges nested lists
File: `src/lib/matcher.js:179`

Verified: `<li>Outer<ul><li>inner</li></ul></li>` becomes a single step, "Outerinner". Real Confluence SOPs often have sub-steps.
Fix: strip nested `<ul>`/`<ol>` blocks out of each item before extracting text, or walk the markup with a small tokenizer.

### 13. MEDIUM: test gaps
Files: `test/`

- There are no tests for `src/resolvers/index.js`, `src/mcp/actions.js` or `src/lib/errors.js`.
- Nothing tests that the resolver takes the issue key from context and ignores `payload.issueKey`.
- Nothing tests that MCP records `source: 'mcp'`.
- Nothing tests that `safely` hides non-input errors from the caller.
- After finding 1 is fixed, add negative tests for the MCP permission checks: no principal, a caller without permission (write refused, no comment posted), and history filtered by permission.
- Add a test for parallel checklist toggles (finding 3), and for the internal JSM comment flag (finding 2).

### 14. LOW: panel state edge cases
File: `src/frontend/index.jsx`

- Line 30: clicking Change and then loading the same asset id leaves the bar stuck in edit mode, because `assetId` does not change and the effect does not fire.
- Lines 205-208: the history fetch has no stale-response guard. If the user changes the asset twice quickly, an older response can overwrite the newer one. Ignore responses whose `assetId` is not the current one.
- Line 216: a failed checklist save is silent.

### 15. INFO: manifest
File: `manifest.yml`

- Line 109: `app.id` is a placeholder. Deploy fails until `forge register` runs.
- Scopes cover the calls the code makes: search/jql, issue, comment, CQL content search with body.storage, and KVS. `read:confluence-content.summary` looks redundant next to `.all`; confirm with a logged-in `forge lint`.
- If finding 1's permission-check endpoints are adopted, Jira user-permission checks may need `read:jira-user`.

## Asked about, no finding

- **JQL and CQL injection:** `buildAssetJql` only accepts ids matching `^[A-Z]{2,10}-\d{1,6}$`, so input cannot break out of the phrase. `buildSopCql` terms are reduced to `[a-z0-9 -]`. The CQL goes through the `route` tag, which URL-encodes interpolated values (`@forge/api/out/safeUrl.js:48-54`). The test fake reproduces that encoding.
- **Seed script:** the JQL quoting strips `"` and `\`. `projectKey` and `spaceKey` come from the operator's own env and go into the queries without escaping (`scripts/seed-demo.mjs:58,100`). That is low risk, but they should be validated against `^[A-Z][A-Z0-9_]+$`. The token is only sent to a host matching `*.atlassian.net`, it is never printed, and errors print method, path and status only. `.env` is gitignored.
- **ADF:** user text only ever lands in `text` nodes built as objects and serialised with JSON. Empty strings are filtered out. The mention id is regex-checked and comes only from the Forge context, never from the payload.
- **Resolver trust boundary:** the issue key comes from `context.extension.issue.key`, and the panel calls run asUser, so Jira enforces permissions on reads and the comment.
