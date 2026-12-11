# FieldOps Copilot demo script

Target length: about 4:00. Hard limit: under 5:00.

The script has two parts. The Jira panel comes first (0:20 to 2:40). Claude Code and the MCP tools come second (2:40 to 3:45). The close follows.

## Prep checklist

Do this before you hit record.

- Install the app on your test site (see the README, Install and deploy).
- Enable the four MCP tools for the installation (see the README, Enable the MCP server). Open the panel on one issue and allow access.
- Open the app's Get started page as a Jira administrator. In "Demo data", type the project key and the space key, and click Load demo data. Write down the forklift and bus ticket keys the result list shows. Click it a second time and check that every row says "Already there".
- Wait about a minute for Confluence indexing. Open the forklift ticket and check that the SOP card shows.
- To remove the demo data afterwards, search Jira and Confluence for the label `fieldops-demo` and delete those tickets and the two pages.
- Check the repeat-failure alert on the forklift ticket. The demo data has two past ASSET-402 tickets plus the open one, so the alert should read "ASSET-402 has 3 tickets in the last 90 days". Use the count the panel shows in the narration.
- Create one throwaway ticket with no asset ID in its summary or description. The demo data has no such ticket, and you need it for the Change shot.
- Do a dry run of the sign-off on the throwaway ticket first. Each sign-off posts a new comment.
- Run `claude mcp add --transport http fieldops https://mcp.atlassian.com/forge/<appId>`. In Claude Code, run `/mcp`, pick `fieldops`, and finish the sign-in.
- Copy `SKILL.md` to `~/.claude/skills/fieldops-triage/SKILL.md`. No other MCP server is needed.
- Keep `.env` files and any tokens off screen.

## Shot list

| Time | Shot | On screen | Narration |
|---|---|---|---|
| 0:00 to 0:20 | Hook | Title card, then the Jira project board. | "Equipment fails again and again. Technicians re-diagnose the same fault. The repair procedure sits in Confluence. The sign-off is paperwork. FieldOps Copilot puts all of that on the Jira ticket." |
| 0:20 to 0:35 | Open the ticket | Open "Forklift ASSET-402 hydraulic leak at mast cylinder". Show the FieldOps Copilot panel. | "This is the ticket. The panel reads the asset ID from the summary. It found ASSET-402 without any input from me." |
| 0:35 to 1:15 | Asset history | Scroll to the asset history card. Show the repeat-failure alert, the past tickets and the last technician note. | "The history card lists past tickets for ASSET-402 from the last 90 days. The alert says ASSET-402 has 3 tickets in the last 90 days. The last technician note says: seal looks worn again. The team knows this is a repeat problem before anyone opens the forklift." |
| 1:15 to 2:00 | Repair SOP | Scroll to the repair SOP card. Show the title, the safety items, then the steps. Tick the first two steps. Refresh the page. Show that the ticks are still there. | "The matching SOP is on the card. Safety comes first: lock out the key switch, wear PPE, lower the forks, and chock the wheels. The steps are checkboxes. I tick the first two. Now I refresh the page. The ticks stay, because they are saved for this issue." |
| 2:00 to 2:25 | Sign-off | In the sign-off card, tick the part HC-4471-K from the SOP. Type a technician name. Click the sign-off button. Scroll to the new comment on the ticket. | "The sign-off card lists the parts from the SOP. I tick the seal kit, HC-4471-K. I type the technician's name, and one click posts the sign-off. The comment has the technician, the UTC time, the asset, the procedure, the completed steps, and the parts to order. It also mentions the user who submitted it." |
| 2:25 to 2:40 | Change the asset | Open the throwaway ticket with no asset ID. Show the asset field and Load button. Type ASSET-402 and click Load. The history card loads. | "If a ticket has no asset tag, the panel asks for one. I type the asset ID and click Load. The history loads for that asset. On any ticket, Change switches to a different asset." |
| 2:40 to 3:25 | Triage from Claude Code | Switch to the terminal. Run `/fieldops-triage` with the bus ticket key (the UNIT-12 ticket the demo data page listed). Show the history result, the SOP title, the safety items, the steps and the two part numbers. | "The same actions work from Claude Code. This is the bus ticket, UNIT-12. The skill reads the ticket, then checks the asset history. The demo data has no past tickets for UNIT-12, so there is no repeat warning. Next, the cooling SOP. Safety first: never open the radiator cap on a hot engine. Then the steps, and the parts TS-195-BUS and FB-8PK-1540." |
| 3:25 to 3:45 | Sign-off from Claude Code | The skill asks for the technician name, the completed steps and the parts needed. It shows the exact text. Type yes. Show the commentId and signedAt in the output. Switch to the bus ticket in the browser and show the comment. | "The skill does not write anything on its own. It asks who did the work, which steps were done, and which parts are needed. It shows the exact text first. I confirm. The sign-off posts, and the comment appears on the bus ticket." |
| 3:45 to 4:00 | Close | Show the repo page, with the SKILL.md file and the MIT licence visible. | "The matching is deterministic. The app does not use an AI model to match tickets. The code is MIT licensed, and the Claude Code skill is in the repo. Links are in the description." |

Total: 4:00.

## Notes for the recording

- Read every number on screen before you record the narration. The repeat-failure count and the part numbers must match the panel and the SOP exactly.
- Do not say that the app uses AI. Claude Code runs the skill in the terminal, and that part does use a model. Say so only if you show it.
- Put the links in the video description: the repo, the installation link from the Distribution page, and the README.
- If a take runs long, cut the Change shot first. Keep the history alert, the SOP ticks and the sign-off.
