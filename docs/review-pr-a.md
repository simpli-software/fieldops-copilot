# Review notes: settings and admin page

How each finding from the code review and the test analysis of this change was resolved.

| Finding | Resolution | Where |
|---|---|---|
| The `get-asset-history` description and the README still said "last 90 days" although the window is a setting | Reworded to "the configured window (90 days by default)"; README lines for the same claim updated | `manifest.yml`, `README.md` |
| A crafted list entry such as `[{"toString":1}]` made the field error throw, so the admin saw the generic error | The message never stringifies a non-string entry; it says "an entry" | `src/lib/config.js`, `test/config.test.js` |
| The Forge consent error was swallowed by `safely()` and by the admin check, so the "Allow access" prompt could never show | One `isConsentError` helper; `safely()` and `requireAdmin()` (and the Confluence reachability check) rethrow it unchanged and unlogged. MCP actions keep their fallback by passing `rethrowConsent: false` | `src/lib/errors.js`, `src/lib/admin.js`, `src/mcp/actions.js`, `test/handlers.test.js`, `test/admin.test.js` |
| Possible double submit on the settings page | A ref guard in `save` plus `isDisabled` while saving | `src/frontend/admin.jsx`, `test/admin-page.test.jsx` |
| The label and space-key patterns were duplicated in the matcher | Exported from `config.js` and imported by the matcher (no storage code involved) | `src/lib/config.js`, `src/lib/matcher.js` |
| Space key case | Kept as typed; the open question is recorded | `docs/DECISIONS.md` |
| Nothing proved the real admin wiring uses `asUser` | Test mocks `@forge/api` and checks `asApp` is never called | `test/forge.test.js` |
| The repeat threshold was only tested at the default | Test with a stored threshold of 3 (two hits: no flag; three hits: flag) | `test/service.test.js` |
| Asset prefixes on the Confluence search path were untested | Test with stored prefix `CR` checks the tag is not in the query | `test/service.test.js` |
| Validation limits and injection characters were partly untested | Tests for `a"b`, `A"B`, `OPS)`, prefix length 10 and 11, label length 40 and 41 | `test/config.test.js` |
| A non-200 admin check with `havePermission: true` in the body | Test shows it is refused and storage is untouched | `test/admin.test.js` |

## Needs a real site

These cannot be proven by the offline gate and are unverified:

- `havePermission` returns true for a real Jira administrator and false for others.
- The settings page appears under Get started.
- Full `forge lint` accepts the manifest (the offline lint stands in for it).
- The consent prompt appears on first use of the issue panel and of the settings page.
- MCP calls read the same app storage as the settings page.
- Whether CQL `space =` matches a space key typed in a different case.
