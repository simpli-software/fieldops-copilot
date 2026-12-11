// Builds the compliance comment (Atlassian Document Format) and the stored sign-off record.
// Pure: the caller supplies the timestamp.

const text = (t, marks) => (marks ? { type: 'text', text: t, marks } : { type: 'text', text: t });
const para = (...content) => ({ type: 'paragraph', content });
const bullets = (items) => ({
  type: 'bulletList',
  content: items.map((t) => ({ type: 'listItem', content: [para(text(t))] })),
});

export function buildSignoffRecord({ issueKey, technician, completedSteps, partsNeeded, assetId = null, sopTitle = null, source, actorAccountId = null, at }) {
  return {
    issueKey,
    technician,
    completedSteps,
    partsNeeded,
    assetId,
    sopTitle,
    source, // "panel" or "mcp"
    actorAccountId,
    signedAt: at,
  };
}

export function buildSignoffAdf(record) {
  const strong = [{ type: 'strong' }];
  const content = [
    { type: 'heading', attrs: { level: 3 }, content: [text('FieldOps diagnostic sign-off')] },
    para(text('Technician: ', strong), text(record.technician)),
    para(text('Signed at (UTC): ', strong), text(record.signedAt)),
  ];
  if (record.actorAccountId) {
    content.push(para(text('Submitted by: ', strong), { type: 'mention', attrs: { id: record.actorAccountId } }));
  }
  if (record.assetId) content.push(para(text('Asset: ', strong), text(record.assetId)));
  if (record.sopTitle) content.push(para(text('Procedure: ', strong), text(record.sopTitle)));
  content.push(para(text(`Completed steps (${record.completedSteps.length})`, strong)));
  content.push(record.completedSteps.length ? bullets(record.completedSteps) : para(text('None recorded.')));
  content.push(para(text(`Parts needed (${record.partsNeeded.length})`, strong)));
  content.push(record.partsNeeded.length ? bullets(record.partsNeeded) : para(text('No parts requested.')));
  content.push(para(text(`Recorded by FieldOps Copilot via ${record.source === 'mcp' ? 'MCP' : 'issue panel'}.`, [{ type: 'em' }])));
  return { type: 'doc', version: 1, content };
}

// Comment properties shared by every comment FieldOps posts. On Jira Service Management this
// makes the comment an internal note, so customers do not see it; on other Jira projects it is
// stored as a plain comment property.
export const INTERNAL_COMMENT_PROPERTIES = [{ key: 'sd.public.comment', value: { internal: true } }];

/**
 * The automatic triage note (Atlassian Document Format). Pure.
 * It carries counts, issue keys and a procedure name and link only. The caller passes the
 * procedure title and url only for a page that has no read restrictions; otherwise
 * `procedure` is { restricted: true } and the note names nothing.
 * note: { assetId, repeat: { count, windowDays, keys } | null, procedure: { title, url } | { restricted: true } | null }
 */
export function buildTriageNoteAdf({ assetId, repeat, procedure }) {
  const strong = [{ type: 'strong' }];
  const content = [{ type: 'heading', attrs: { level: 3 }, content: [text('FieldOps triage note')] }];
  if (repeat) {
    content.push(para(
      text('Repeat failure: ', strong),
      text(`${assetId} has ${repeat.count} tickets in the last ${repeat.windowDays} days, including this one.`),
    ));
    if (repeat.keys.length) content.push(para(text('Earlier tickets: ', strong), text(repeat.keys.join(', '))));
  }
  if (procedure?.restricted) {
    content.push(para(text('Procedure: ', strong), text('a matching repair procedure exists in Confluence. Ask your administrator for access.')));
  } else if (procedure) {
    const name = procedure.url ? text(procedure.title, [{ type: 'link', attrs: { href: procedure.url } }]) : text(procedure.title);
    content.push(para(text('Procedure: ', strong), name));
  }
  content.push(para(text('Posted automatically by FieldOps Copilot when the ticket was created.', [{ type: 'em' }])));
  return { type: 'doc', version: 1, content };
}
