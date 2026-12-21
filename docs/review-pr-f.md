# Review notes: Fleet health page

How each finding from the review of the Fleet health page was resolved.

| Finding | Resolution | Where |
|---|---|---|
| The empty state sent every user to the Get started page, which only Jira administrators can open | Reworded: no equipment tags were found in this project's tickets, and a Jira administrator can load demo data or change the tag prefixes on the FieldOps Copilot settings page (Get started). Page test updated | `src/frontend/fleet.jsx`, `test/fleet-page.test.jsx` |
| When the 200-ticket cap cuts the list, counts in the window can be too low and a repeat flag can be missed | The note now says so: only the most recent 200 tickets were read, so counts may be too low and a repeat failure may be missed. A search that returns more than 200 tickets is now trimmed and marked truncated, whatever the page token says | `src/frontend/fleet.jsx`, `src/lib/fleet.js`, `test/fleet-page.test.jsx`, `test/fleet.test.js` |
| `totalTickets` was in the output but not shown on the page | Removed from the output and its tests. The result holds one less field, so there is nothing new to disclose | `src/lib/fleet.js`, `test/fleet.test.js`, `test/fleet-page.test.jsx` |
| Test gap: an asset with only old tickets (3 tickets at 200+ days, threshold 2) | New test: 0 in the window, no repeat flag. A mutant that flags on all tickets fails it | `test/fleet.test.js` |
| Test gap: ordering of recent against old-only assets | New test: the asset with a recent ticket ranks first. Removing the count term fails it | `test/fleet.test.js` |
| Test gap: window boundary | New test: a ticket exactly at the edge counts, one millisecond outside does not. This is the same rule as the history panel (edge included) and the test compares the page with the panel's own count. Moving the edge either way fails it | `test/fleet.test.js` |
| Test gap: tie-break on the most recent ticket | New test: tag order and date order disagree, so the date term decides. Removing the date term fails it | `test/fleet.test.js` |
| Test gap: threshold from settings | New test: 2 tickets under threshold 3 gives no flag, 3 tickets gives a flag. A hard-coded threshold fails it | `test/fleet.test.js` |
| Test gap: the 200 cap | New test: a search returning 250 tickets is trimmed to 200 and marked truncated. Removing the trim or the mark fails it | `test/fleet.test.js` |
| Housekeeping carried from earlier reviews: a page with no space key matched an admin-typed key of "undefined" | The page side now compares with optional chaining, so a page with no space never matches. Test: a stored page whose lookup returns no space and an admin key of "undefined" is dropped and never written to. Restoring the old comparison fails it | `src/lib/seed.js`, `test/seed.test.js` |
| Housekeeping carried from earlier reviews: redundant second half in the per-asset copy condition (`!assetId && !record.assetId`) | Left as is. The two halves differ when an asset id is sent but normalises to nothing: the record then holds no asset id, and dropping the first half would start picking a tag from the ticket instead of writing no copy. No existing test shows the two are the same | `src/lib/service.js` |
| Housekeeping carried from earlier reviews: a comment sat above the wrong helper | Moved to the function it describes | `src/mcp/actions.js` |

Every new test was checked by mutation: with the behaviour removed, the test fails.

## Needs a real site

These cannot be checked offline and are open until the app runs on a Jira site.

- Where a project page receives the project key in the Forge context (the page reads `context.extension.project.key`; if it is not there the page shows an input error).
- Where the page appears in project navigation.
- The table component: cells holding elements, and a relative link inside a cell.
- The first-time access prompt for a user who has not yet granted access.
- Real function time and memory with 200 large descriptions.
