# Review notes: automatic triage note

How each finding from the review of the triage note was resolved.

| Finding | Resolution | Where |
|---|---|---|
| The note named and linked a Confluence procedure. Page restrictions can be checked, but space permissions cannot be mapped to "everyone who can see this ticket", so a title or link could reach someone who cannot open the page | The note never names or links a page and never carries its id, excerpt or labels. It says only that a matching procedure is available in the FieldOps Copilot panel on the ticket; the panel checks each viewer's own permissions. The restriction check, the ancestor walk and their calls and tests are removed. One procedure search remains. A note is posted for a repeat failure or a matched procedure | `src/lib/auto-triage.js`, `src/lib/signoff.js`, `test/auto-triage.test.js` (exact-body snapshot; a test that no page field reaches the note or the logs, also on failure paths; one search and no restriction call) |
| Demo script, README, settings help text and decisions log said the page permissions let everyone see the procedure | Rewritten: the note points to the panel, and the panel shows the procedure to people who can open it. The "known gap" decision is replaced by the decision above | `DEMO_SCRIPT.md`, `README.md`, `src/frontend/admin.jsx`, `docs/DECISIONS.md` |
| The request helpers were copied between the service and the triage code | One shared module, imported by both. The service diff is the import and the removed lines | `src/lib/http.js`, `src/lib/service.js`, `src/lib/auto-triage.js` |
| Stored settings that failed validation fell back to defaults and turned the note on | The run stops with no call at all. Tested with four kinds of damaged settings | `src/lib/auto-triage.js`, `test/auto-triage.test.js` |
| "Earlier tickets" could list tickets outside the repeat window, so the keys disagreed with the count | Only tickets inside the window are listed (at most three). Tested with one inside and one outside | `src/lib/auto-triage.js`, `test/auto-triage.test.js` |
| The storage claim was written before the issue was fetched, so a ticket with no asset tag still caused a write | The claim is made after the issue fetch and the asset check, before the history search and the comment. The atomic `FAIL_IF_EXISTS` claim is unchanged. Tests: order is issue, claim, search, comment; no asset means no claim; a repeated delivery posts one comment | `src/lib/auto-triage.js`, `test/auto-triage.test.js` |
| A search response without the `security` field made the code skip history silently | Still fails closed. It now logs one line with no keys or text, so a smoke test can see it | `src/lib/auto-triage.js`, `test/auto-triage.test.js` |
| A formatting change in a file the feature did not need to touch | Restored | `src/lib/matcher.js` |
| The README did not say that the note lists earlier ticket keys | One line added: on sites where people see only their own tickets by means other than security levels, turn the note off | `README.md` |
| The claim tests used a hand-made error, and the concurrent test could be read as proof of atomicity | The conflict error is built with the installed storage package's own error class. The package does not say what a conflict returns, so the values are assumptions, recorded in the decisions log; unknown errors still fail closed. A comment states that the concurrent test proves ordering, not atomicity | `test/auto-triage-wiring.test.js`, `test/auto-triage.test.js`, `docs/DECISIONS.md` |
| No tests for the cap on listed keys or for the issue-id mismatch guard | Added: six tickets give three keys, newest first; a lookup that returns a different issue id posts nothing | `test/auto-triage.test.js` |

## Needs a real site

These cannot be proven by the offline gate and are unverified:

- Whether the search returns `"security": null` for an issue with no security level. If it omits the field, history is never counted and the log line above appears.
- The internal-comment property (`sd.public.comment`) on Jira Service Management, and what it does on a software project (expected: an ordinary comment).
- The trigger event payload, and that `ignoreSelf` stops the app reacting to its own events.
- The status or code the storage layer returns when the claim key already exists.
- How fast the note appears after a ticket is created.
- That the posted comment does not start another run.
