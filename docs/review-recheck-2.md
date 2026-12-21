# Re-check of fix round 694ee08 (PR #6)

Gate: `npm run gate` passed (vitest 101/101, manifest ok, forge lint 0/0).

## Earlier findings
1. FIXED in the common case (src/lib/matcher.js:171-175, contextTerms). PARTLY for the empty case:
   when every ticket word is filtered as "known" or a stopword, contextTerms is [] and the type
   alone passes. "Forklift ASSET-3 not working" scores 6 against "Forklift hydraulic leak repair
   procedure". The review asked for no procedure in that case.
2. PARTLY. Bare `start` is gone, but SYMPTOM_SOP_TERMS['no-start'] (matcher.js:144) has no
   `won't`/`wont` phrase. Page text "won't start" matches none of: no start, no-start, not
   start, fails to start, cranks. Reproduced: ticket "Forklift ASSET-5 won't start" scores 0
   against a page titled "Forklift won't start troubleshooting" (and the generator equivalent),
   while "Forklift no start procedure" scores 10. This is a regression: before the round the bare
   `start` accepted these pages. The review's own fix list named `wont start` and apostrophe
   normalisation on the page side; neither was done (scoreSop lowercases only).
3. FIXED for the double-post risk (src/lib/service.js:~295-307, auditCopySaved). Nothing can
   throw between the successful comment POST and return. The 401 fallback (actions.js:16) is
   still `err?.status === 401`, but with the post-POST path closed the only 401 source is the
   POST itself, which wrote nothing. Residual: `kvs` read of `storage.get` is inside the try,
   good. Accept; recommend `err.name` only as hardening, not required.
4. FIXED (actions.js:30-35): only permission-check 401/403 gives GRANT_ACCESS.
5. FIXED (service.js:160-162): non-empty text with nothing searchable returns matches [].
6. FIXED in the diff (test/forge.test.js +52, handlers, service, matcher tests added). Not
   re-audited line by line.
7. FIXED (forge.js and service.js headers, actions.js header).

## New issues
- N1 (above, finding 2): `won't start` rejected.
- N2 LOW: plural reduction turns "batteries" into "batterie" (matcher.js:134), which matches
  "batteries" but not "battery". "Forklift ASSET-3 batteries not charging" rejects a page
  "Forklift battery replacement procedure" (0). Reduce `ies` to `y`, or exclude `ies`.
- N3 LOW: "Truck T-12 needs attention" gives contextTerm "attention", so every truck page
  without that word is rejected (0 for brake page, correct), fine; no wrong accept found.

## Demo tickets
past-1, past-2 and demo-forklift all give the forklift SOP (26) and the bus SOP 0; demo-bus
gives the bus SOP (29) and the forklift SOP 0. Intended.

## Not found
No wrong-accept via the `known` filter countHits both ways in tried pairs. Transmission, flat
tire and brake-vs-transmission pairs behave as intended.
