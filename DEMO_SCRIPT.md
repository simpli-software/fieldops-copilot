# Old Hand demo script

Target length: about 4:40. Hard limit: under 5:00.

The script has two parts. The Jira panel and the project page come first (0:20 to 3:20). Claude Code and the MCP tools come second (3:20 to 4:25). The close follows.

## Prep checklist

Do this before you hit record.

- Install the app on your test site (see the README, Install and deploy).
- Enable the five MCP tools for the installation (see the README, Enable the MCP server). Open the panel on one issue and allow access. The panel is added from the issue's Apps menu (the grid icon under the title) > Old Hand.
- Open the app's Get started page as a Jira administrator: Jira Settings > Apps > Get started (or the app's "Get started" link), not the admin sidebar. In "Demo data", type the project key and the space key, and click Load demo data. Write down the forklift and bus ticket keys the result list shows. Click it a second time and check that every row says "Already there".
- Wait about a minute for Confluence indexing. Open the forklift ticket and check that the SOP card shows.
- To remove the demo data afterwards, search Jira and Confluence for the label `oldhand-demo` and delete those tickets and the two pages.
- Check the repeat-failure alert on the forklift ticket. The demo data has two past ASSET-402 tickets plus the open one, so the alert should read "ASSET-402 has 3 tickets in the last 90 days". Use the count the panel shows in the narration.
- Create one throwaway ticket with no asset ID in its summary or description. The demo data has no such ticket, and you need it for the Change shot.
- Do not create the "new ticket" shot ticket before the panel shots: it counts as another ASSET-402 ticket, so the demo forklift ticket would show 4, not 3. Record the panel shots first. The automatic note on the new ticket says 4 (two past, the demo ticket, and the new one). Read the count from the note on screen. To record the shot again, create a fresh ticket.
- In Settings, "Post a triage note on new tickets" must be on (it is by default). The note does not name or link the procedure. It says one is available in the Old Hand panel on the ticket.
- Do a dry run of the sign-off on the throwaway ticket first. Add Fleet health to the project's navigation by hand first: "+" > Apps > Fleet health > Add to navigation. Then open the project sidebar once and check that Fleet health is listed there. Each sign-off posts a new comment.
- Run `claude mcp add --transport http oldhand https://mcp.atlassian.com/forge/<appId>`. In Claude Code, run `/mcp`, pick `oldhand`, and finish the sign-in.
- Copy `SKILL.md` to `~/.claude/skills/oldhand-triage/SKILL.md`. No other MCP server is needed.
- Keep `.env` files and any tokens off screen.

## Shot list

| Time | Shot | On screen | Narration |
|---|---|---|---|
| 0:00 to 0:20 | Hook | Title card, then the Jira project board. | "Equipment fails again and again. Technicians re-diagnose the same fault. The repair procedure sits in Confluence. The sign-off is paperwork. Old Hand puts all of that on the Jira ticket." |
| 0:20 to 0:35 | Open the ticket | Open "Forklift ASSET-402 hydraulic leak at mast cylinder". Show the Old Hand panel. | "This is the ticket. The panel reads the asset ID from the summary. It found ASSET-402 without any input from me." |
| 0:35 to 1:15 | Asset history | Scroll to the asset history card. Show the repeat-failure alert, the past tickets and the last technician note. | "The history card lists the latest past tickets for ASSET-402. The alert says ASSET-402 has 3 tickets in the last 90 days. The last technician note says: seal looks worn again. The team knows this is a repeat problem before anyone opens the forklift." |
| 1:15 to 2:00 | Repair SOP | Scroll to the repair SOP card. Show the title, the safety items, then the steps. Tick the first two steps. Refresh the page. Show that the ticks are still there. | "The matching SOP is on the card. Safety comes first: lock out the key switch, wear PPE, lower the forks, and chock the wheels. The steps are checkboxes. I tick the first two. Now I refresh the page. The ticks stay, because they are saved for this issue." |
| 2:00 to 2:25 | Sign-off | In the sign-off card, tick the part HC-4471-K from the SOP. Type a technician name. Click the sign-off button. Scroll to the new comment on the ticket. | "The sign-off card lists the parts from the SOP. I tick the seal kit, HC-4471-K. I type the technician's name, and one click posts the sign-off. The comment has the technician, the UTC time, the asset, the procedure, the completed steps, and the parts to order. It also mentions the user who submitted it." |
| 2:25 to 2:50 | New ticket | Create a ticket in the demo project with the summary "Forklift ASSET-402 leaking again". Leave the description empty. Open it after a few seconds and show the Old Hand triage note in the comments. | "Now a new ticket. Nobody opens the panel. A technician reports the forklift leaking again. A few seconds later the app has already added an internal note. It says ASSET-402 has 4 tickets in the last 90 days and lists the earlier ticket keys. It points to the panel for the repair procedure. The note only holds counts and ticket keys. It never names or links a Confluence page. The panel shows the procedure to people who can open it." |
| 2:50 to 3:05 | Change the asset | Open the throwaway ticket with no asset ID. Show the asset field and Load button. Type ASSET-402 and click Load. The history card loads. | "If a ticket has no asset tag, the panel asks for one. I type the asset ID and click Load. The history loads for that asset. On any ticket, Change switches to a different asset." |
| 3:05 to 3:20 | Fleet health | In the demo project, open Fleet health from the project sidebar. Show ASSET-402 at the top with its ticket count and the repeat-failure flag, the latest ticket link and the time between tickets. | "Every project also has a Fleet health page. It ranks the assets in this project by tickets in the repeat window. ASSET-402 is at the top, flagged as a repeat failure, with its latest ticket and the average time between tickets. It only counts tickets I am allowed to see." |
| 3:20 to 4:05 | Triage from Claude Code | Switch to the terminal. Run `/oldhand-triage` with the bus ticket key (the UNIT-12 ticket the demo data page listed). Show the history result, the SOP title, the safety items, the steps and the two part numbers. | "The same actions work from Claude Code. This is the bus ticket, UNIT-12. The skill reads the ticket, then checks the asset history. The demo data has no past tickets for UNIT-12, so there is no repeat warning. Next, the cooling SOP. Safety first: never open the radiator cap on a hot engine. Then the steps, and the parts TS-195-BUS and FB-8PK-1540." |
| 4:05 to 4:25 | Sign-off from Claude Code | The skill asks for the technician name, the completed steps and the parts needed. It shows the ticket key, the name, the steps and the parts as they will be sent. Type yes. Show the commentId and signedAt in the output. Switch to the bus ticket in the browser and show the comment. | "The skill does not write anything on its own. It asks who did the work, which steps were done, and which parts are needed. It shows what will be sent first. I confirm. The sign-off posts, and the comment appears on the bus ticket." |
| 4:25 to 4:40 | Close | Show the repo page, with the SKILL.md file and the MIT licence visible. | "The matching is deterministic. The app does not use an AI model to match tickets. The code is MIT licensed, and the Claude Code skill is in the repo. Links are in the description." |

Total: 4:40.

## Notes for the recording

- Read every number on screen before you record the narration. The repeat-failure count and the part numbers must match the panel and the SOP exactly.
- Do not say that the app uses AI. Claude Code runs the skill in the terminal, and that part does use a model. Say so only if you show it.
- Put the links in the video description: the repo, the installation link from the Distribution page, and the README.
- If a take runs long, cut the Change shot first, then shorten the New ticket shot. Keep the history alert, the SOP ticks and the sign-off. The Fleet health count includes the ticket made in the New ticket shot, so read it on screen.
