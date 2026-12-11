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
