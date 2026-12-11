// FieldOps service layer. Shared by the issue panel resolver and the Rovo MCP actions.
// All Atlassian and storage access is injected, so the same code runs as the user (panel)
// or as the app (MCP), and can be tested with fakes.

import {
  adfToText, buildAssetJql, buildSopCql, extractAssetId, inferAssetType, inferSymptom,
  isValidIssueKey, normaliseAssetId, normaliseList, parseSop, rankSops, summariseHistory,
} from './matcher.js';
import { buildSignoffAdf, buildSignoffRecord } from './signoff.js';

const MAX_SIGNOFFS_KEPT = 20;
const TECH_MAX = 100;

export class InputError extends Error {}

async function json(res, what) {
  if (!res.ok) {
    // Status only: never echo response bodies, they can hold customer data.
    throw new Error(`${what} failed with HTTP ${res.status}`);
  }
  return res.status === 204 ? null : res.json();
}

/**
 * deps: {
 *   requestJira(path, init), requestConfluence(path, init): Promise<Response>
 *   route: tagged template from @forge/api (escapes interpolated values)
 *   storage: { get(key), set(key, value) }
 *   now(): number (ms)
 * }
 */
export function createService({ requestJira, requestConfluence, route, storage, now = () => Date.now() }) {
  async function getIssueContext(issueKey) {
    if (!isValidIssueKey(issueKey)) throw new InputError('Invalid issue key');
    const issue = await json(
      await requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description`),
      'Issue lookup',
    );
    const summary = issue.fields?.summary ?? '';
    const description = adfToText(issue.fields?.description);
    return {
      issueKey,
      summary,
      assetId: extractAssetId(summary, description),
      assetType: inferAssetType(summary, description),
      symptom: inferSymptom(summary, description),
    };
  }

  async function getAssetHistory({ assetId, currentKey = null }) {
    const id = normaliseAssetId(assetId);
    if (!id) throw new InputError('assetId must look like ASSET-402 or UNIT-12');
    const data = await json(
      await requestJira(route`/rest/api/3/search/jql`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jql: buildAssetJql(id),
          fields: ['summary', 'status', 'created', 'resolutiondate', 'comment'],
          maxResults: 50,
        }),
      }),
      'Jira search',
    );
    const issues = (data.issues ?? []).map((i) => ({
      key: i.key,
      summary: i.fields?.summary ?? '',
      status: i.fields?.status?.name ?? 'Unknown',
      created: i.fields?.created,
      resolved: i.fields?.resolutiondate ?? null,
      comments: (i.fields?.comment?.comments ?? []).map((c) => ({
        author: c.author?.displayName ?? 'Unknown',
        created: c.created,
        body: adfToText(c.body),
      })),
    }));
    return { assetId: id, ...summariseHistory(issues, now(), { currentKey }) };
  }

  async function findRepairSop({ assetType, symptom }) {
    if (!String(assetType ?? '').trim() && !String(symptom ?? '').trim()) {
      throw new InputError('assetType or symptom is required');
    }
    const cql = buildSopCql(assetType ?? '', symptom ?? '');
    const data = await json(
      await requestConfluence(route`/wiki/rest/api/content/search?cql=${cql}&limit=25&expand=body.storage,metadata.labels`),
      'Confluence search',
    );
    const base = data._links?.base ?? '';
    const pages = (data.results ?? []).map((p) => ({
      id: p.id,
      title: p.title,
      body: p.body?.storage?.value ?? '',
      labels: (p.metadata?.labels?.results ?? []).map((l) => l.name),
      url: p._links?.webui ? `${base}${p._links.webui}` : null,
    }));
    const ranked = rankSops(pages, assetType, symptom);
    const matches = ranked.map((p) => ({ id: p.id, title: p.title, url: p.url, score: p.score, ...parseSop(p.body) }));
    return { assetType: assetType ?? null, symptom: symptom ?? null, cql, matches };
  }

  async function getChecklist(issueKey) {
    if (!isValidIssueKey(issueKey)) throw new InputError('Invalid issue key');
    return (await storage.get(`checklist:${issueKey}`)) ?? { checked: {} };
  }

  async function setChecklistItem(issueKey, itemId, checked) {
    if (!isValidIssueKey(issueKey)) throw new InputError('Invalid issue key');
    if (typeof itemId !== 'string' || !/^[a-z0-9-]{1,40}$/i.test(itemId)) throw new InputError('Invalid checklist item');
    const current = await getChecklist(issueKey);
    const next = { checked: { ...current.checked } };
    if (checked) next.checked[itemId] = true;
    else delete next.checked[itemId];
    await storage.set(`checklist:${issueKey}`, next);
    return next;
  }

  async function logDiagnosticSignoff({ issueKey, technician, completedSteps, partsNeeded, assetId = null, sopTitle = null, source = 'mcp', actorAccountId = null }) {
    if (!isValidIssueKey(issueKey)) throw new InputError('Invalid issue key');
    const tech = String(technician ?? '').replace(/\s+/g, ' ').trim().slice(0, TECH_MAX);
    if (!tech) throw new InputError('technician is required');
    const steps = normaliseList(completedSteps);
    const parts = normaliseList(partsNeeded);
    if (steps.length === 0) throw new InputError('completedSteps needs at least one step');

    const record = buildSignoffRecord({
      issueKey,
      technician: tech,
      completedSteps: steps,
      partsNeeded: parts,
      assetId: assetId ? normaliseAssetId(assetId) : null,
      sopTitle: sopTitle ? String(sopTitle).slice(0, 200) : null,
      source,
      actorAccountId: typeof actorAccountId === 'string' && /^[a-zA-Z0-9:_-]{1,128}$/.test(actorAccountId) ? actorAccountId : null,
      at: new Date(now()).toISOString(),
    });

    const comment = await json(
      await requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: buildSignoffAdf(record) }),
      }),
      'Posting comment',
    );

    const key = `signoffs:${issueKey}`;
    const history = (await storage.get(key)) ?? [];
    await storage.set(key, [{ ...record, commentId: comment?.id ?? null }, ...history].slice(0, MAX_SIGNOFFS_KEPT));

    return { ok: true, issueKey, commentId: comment?.id ?? null, signedAt: record.signedAt, stepsRecorded: steps.length, partsRequested: parts };
  }

  return { getIssueContext, getAssetHistory, findRepairSop, getChecklist, setChecklistItem, logDiagnosticSignoff };
}
