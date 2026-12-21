# Review notes: demo data button

How each finding from the review of the "Load demo data" button was resolved.

| Finding | Resolution | Where |
|---|---|---|
| A page with the same title in the space was reported "Already there" and had labels written to it, and the cleanup advice ("delete pages starting SOP:") could delete real procedures | The app only completes a page it created: the id is in its record, or the page carries the `fieldops-demo` label (the demo pages now carry it). Any other page with that title is left untouched (no label call, no create) and reported as "Left unchanged" with a message. Cleanup text in the settings page, README and demo script uses the `fieldops-demo` label for tickets and pages | `src/lib/seed.js`, `src/lib/demo-data.js`, `src/frontend/admin.jsx`, `README.md`, `DEMO_SCRIPT.md`, `test/seed.test.js`, `test/admin-page.test.jsx` |
| Jira and Confluence search are eventually consistent, so a quick second click could duplicate items | A small record in app storage (issue keys and page ids only; one key per project and one per space; at most 4 and 2 entries). Each item is checked first by a direct GET on the stored id; a 404 drops the entry and falls back to search then create. The entry is written right after the create, before the comment or labels. A storage failure falls back to search and never fails the seed | `src/lib/seed.js`, `src/lib/admin.js`, `test/seed.test.js` |
| Two admins clicking at the same instant can still both create | Not fixed: it needs a lock. Recorded as a known limit | `docs/DECISIONS.md` |
| Call bound was stated as about 17 and the test allowed 20 | Recounted: at most 23 Jira and Confluence calls after the admin check (24 with it), plus 2 storage reads and at most 12 writes. The same numbers are in the seed header and the decisions log; the test runs the worst case and asserts exactly 24 | `src/lib/seed.js`, `docs/DECISIONS.md`, `test/seed.test.js` |
| A search result with a malformed issue key or page id made the code create a new item | Now the item fails with no write | `src/lib/seed.js`, `test/seed.test.js` |
| Adding the `write:confluence-content` scope means an existing install must be upgraded and re-consented | Upgrade steps added to the README; scope table row added | `README.md` |
| "Running it again creates no duplicates" overstated the guarantee | Now "Running it again only adds what is missing." | `src/frontend/admin.jsx` |
| Consent error in the comment and label steps was untested | Tests for both; the code already rethrew it | `test/seed.test.js` |
| Project and space key length caps were untested | A 300-character project key and a 65-character space key are rejected before any call | `test/seed.test.js` |
| The JQL and CQL actually sent were not asserted | Tests check the quoting of key and title and the label clause | `test/seed.test.js` |
| The settings resolver for `seedDemo` was not tested to go through `safely()` | Test: an input error comes back as `{ error }` | `test/seed.test.js` |
| A failing search call was untested | Tests: HTTP 500 on either search fails the item with no create call | `test/seed.test.js` |
| A stored ticket key or page id confirmed by GET was trusted without checking what it points at | The ticket must be in the chosen project; the page must be of type page, in the chosen space (`space` added to the expand) and current. A mismatch drops the entry and falls through to search, never writing to that item | `src/lib/seed.js`, `test/seed.test.js` (ticket in another project; page not a page, in another space, trashed: no comment or label call) |
| The 404 test did not prove the stored entry was dropped | A new test makes the create calls fail after the item vanished and asserts both stored records are empty, for tickets and pages | `test/seed.test.js` |
| A page the app created but could not record or label is reported `untouched` on every later run | No new machinery. The `untouched` message (result and settings page) now says: if this page came from an earlier demo load, add the label `fieldops-demo` to it and run again. Limit recorded | `src/lib/seed.js`, `src/frontend/admin.jsx`, `test/admin-page.test.jsx`, `docs/DECISIONS.md` |
| An HTTP 500 on the lookup of a stored ticket or page id was untested | Test: with every stored id answering 500, all six items fail, with no create, comment, label, search or record write and the stored records unchanged. Mutation check: treating 500 like 404 fails it | `test/seed.test.js` |
| The stored page's space key was compared case-sensitively, but the key pattern allows lower case, so a lower case entry dropped the stored id and created a duplicate on every run | The comparison ignores case; what is sent to Confluence is unchanged. Test: two runs with a lower case key create the pages once. Mutation check: the old comparison fails it | `src/lib/seed.js`, `test/seed.test.js` |

## Needs a real site

These cannot be proven by the offline gate and are unverified:

- UI Kit `Link` behaviour for `/wiki` paths from the settings page.
- JSM request types and required custom fields on issue create (the create call sends only summary, description, labels and issue type).
- Real run time against the function time limit.
- Search lag in practice, and that a GET by id sees an item created a moment before.
- The consent prompt, and re-consent after the scope change on an upgraded install.
- Full `forge lint` with the new scope (the offline lint stands in for it).
