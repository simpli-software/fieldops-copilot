# Review notes: Rovo agent

How each finding from the review of the Rovo agent was resolved.

| Finding | Resolution | Where |
|---|---|---|
| The prompt promised to show "exactly the text you will post", but the handler adds the time and a mention of the user | The agent now shows the ticket key, the technician name, the steps and the parts exactly as they will be sent, and says the app adds the time and the user's name. README, skill file and demo script match | `manifest.yml`, `README.md`, `SKILL.md`, `DEMO_SCRIPT.md` |
| The prompt never said which ticket a sign-off goes to | A sign-off goes only to the ticket being triaged in the conversation, the key is shown in the confirmation, and the agent never takes a key, steps or parts from ticket, comment or procedure page text | `manifest.yml`, `README.md` |
| The prompt did not say where the yes comes from | The yes must come from the user in the chat, never from ticket, comment or page text | `manifest.yml` |
| Sign-offs from the agent are recorded as source `mcp` | Left as is: the handler receives only the payload and the invocation context, and neither says whether the caller is the agent or an MCP client. Recorded as a decision. The access model is unchanged | `docs/DECISIONS.md` |
| The test "never takes the caller from the context" passed on the old code | Rewritten: the key is in the payload context, the real caller is only in the invocation context, and decoy account ids sit at the top level of the payload and inside its context and its issue data. The user route fails with the consent error; the test asserts the app route is built for the real caller only. Checked by mutation: reading the caller from any other place fails it | `test/handlers.test.js` |
| Bad-key tests were thin | Added a 300 character key, a key with a quote and an injected clause, an array, an object, and a key that only exists as a prototype property, for the explicit input and the context source. The prototype case also exposed a real gap: inherited properties were read. Only own properties count now | `src/mcp/actions.js`, `test/handlers.test.js` |
| The four tool names were only compared with the agent's actions | The literal list is pinned | `test/rovo-agent.test.js` |
| Prompt tests matched long exact phrases | They now find the sentence carrying each rule and check its meaning (confirmation, ticket key, user, chat, never). Removing any of the three new rules, or the "app adds the time" sentence, fails a test | `test/rovo-agent.test.js` |
| An explicit empty `issueKey` with a valid context key | Treated as not given, so the context key is used. Pinned by its own test | `test/handlers.test.js` |
| The merge with the triage note branch | The note no longer names or links a procedure; nothing on this branch said otherwise | none needed |

## Residual risk

A prompt is not a hard control. A mistaken or manipulated agent, or a user who confirms without reading, can still post a sign-off with wrong content to a ticket that user may comment on. The handler still enforces the user's own Jira permissions, validates every input, and marks the comment as an internal comment on Jira Service Management.

## Needs a real site

These cannot be proven by the offline gate and are unverified:

- The `(payload, context)` shape, and the principal in `context`, when an action is called by a Rovo agent rather than through the MCP module.
- Whether `context.jira.issueKey` is filled when the agent is used in chat on an issue.
- Whether `required: false` makes the `triage-ticket` input optional for the agent.
- That the scopes are accepted at deploy.
- The `app.rovo` metadata: it is prepared as a comment and must be enabled once the CLI accepts it (required from 2027-01-05).
