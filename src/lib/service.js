// FieldOps service layer. Shared by the issue panel resolver and the Rovo MCP actions.
// All Atlassian and storage access is injected, so the same code runs as the user (panel)
// or as the app (MCP), and can be tested with fakes.
//
// Access model:
// - User mode (panel, and MCP tools by default): requests run asUser, so Jira and Confluence
//   enforce the caller's permissions.
// - App mode (MCP fallback when a remote client has no user consent yet): requests run asApp
//   and `actor` is set, so the service checks that user's permissions itself before returning
//   or writing data. Checks fail closed: if one cannot be made, nothing is returned or written.

import {
  adfToText, buildAssetJql, buildSopCql, extractAssetId, inferAssetType, inferSymptom,
  isValidIssueKey, normaliseAssetId, normaliseList, parseSop, rankSops, sopQuery, summariseHistory,
} from './matcher.js';
import { loadConfig } from './config.js';
import { buildSignoffAdf, buildSignoffRecord } from './signoff.js';

const MAX_SIGNOFFS_KEPT = 20;
const TECH_MAX = 100;
const SEARCH_MAX = 50;
const SOP_RESULTS = 3;
const SOP_CANDIDATES_CHECKED = 10;

const ID_RE = /^\d{1,18}$/;
const ITEM_RE = /^[sp]-[a-z0-9]{1,13}(-\d{1,3})?$/;
const ACCOUNT_RE = /^[a-zA-Z0-9:_-]{1,128}$/;
const NOT_FOUND = 'Issue not found, or you do not have permission to comment on it';
const NOT_FOUND_READ = 'Issue not found, or you do not have permission to view it';
const DESCRIPTION_MAX = 1000;

export class InputError extends Error {}

class HttpError extends Error {
  constructor(what, status) {
    super(`${what} failed with HTTP ${status}`);
    this.status = status;
  }
}

async function json(res, what) {
  // Status only: never echo response bodies, they can hold customer data.
  if (!res.ok) throw new HttpError(what, res.status);
  return res.status === 204 ? null : res.json();
}

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

/**
 * deps: {
 *   requestJira(path, init), requestConfluence(path, init): Promise<Response>
 *   route: tagged template from @forge/api (escapes interpolated values)
 *   storage: { get(key), set(key, value), delete(key), listPrefix(prefix): [{ key, value }] }
 *   now(): number (ms)
 *   actor: null when the product enforces permissions (asUser), or { accountId } when the
 *          service must enforce them for that user (asApp, MCP).
 * }
 */
export function createService({ requestJira, requestConfluence, route, storage, now = () => Date.now(), actor = null }) {
  // Settings are read once per invocation (a service is built per invocation) and passed down.
  let configPromise;
  const getConfig = () => (configPromise ??= loadConfig(storage));

  if (actor && !(typeof actor.accountId === 'string' && ACCOUNT_RE.test(actor.accountId))) {
    throw new InputError('This tool needs a signed-in Atlassian user');
  }

  /** Issue ids (strings) that the actor holds every listed permission on. */
  async function allowedIssueIds(permissions, issueIds) {
    if (issueIds.length === 0) return new Set();
    const data = await json(
      await requestJira(route`/rest/api/3/permissions/check`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({
          accountId: actor.accountId,
          projectPermissions: permissions.map((p) => ({ permissions: [p], issues: issueIds.map(Number) })),
        }),
      }),
      'Permission check',
    );
    const granted = permissions.map((p) => {
      const entry = (data?.projectPermissions ?? []).find((e) => e.permission === p);
      return new Set((entry?.issues ?? []).map(String));
    });
    return new Set(issueIds.map(String).filter((id) => granted.every((g) => g.has(id))));
  }

  async function canReadPage(pageId) {
    const data = await json(
      await requestConfluence(route`/wiki/rest/api/content/${pageId}/permission/check`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ subject: { type: 'user', identifier: actor.accountId }, operation: 'read' }),
      }),
      'Page permission check',
    );
    return data?.hasPermission === true;
  }

  async function getIssueContext(issueKey) {
    if (!isValidIssueKey(issueKey)) throw new InputError('Invalid issue key');
    let issue;
    try {
      issue = await json(await requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,description`), 'Issue lookup');
    } catch (err) {
      if (err instanceof HttpError && (err.status === 404 || err.status === 403)) throw new InputError(NOT_FOUND_READ);
      throw err;
    }
    if (actor) {
      const id = String(issue?.id ?? '');
      const allowed = ID_RE.test(id) ? await allowedIssueIds(['BROWSE_PROJECTS'], [id]) : new Set();
      if (!allowed.has(id)) throw new InputError(NOT_FOUND_READ);
    }
    const { assetPrefixes } = await getConfig();
    const summary = issue.fields?.summary ?? '';
    const description = adfToText(issue.fields?.description);
    return {
      issueKey: issue.key ?? issueKey,
      summary,
      description: description.trim().slice(0, DESCRIPTION_MAX),
      assetId: extractAssetId(assetPrefixes, summary, description),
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
        headers: JSON_HEADERS,
        body: JSON.stringify({
          jql: buildAssetJql(id),
          fields: ['summary', 'status', 'created', 'resolutiondate', 'comment'],
          maxResults: SEARCH_MAX,
        }),
      }),
      'Jira search',
    );
    let raw = data.issues ?? [];
    if (actor) {
      const allowed = await allowedIssueIds(['BROWSE_PROJECTS'], raw.map((i) => i.id));
      raw = raw.filter((i) => allowed.has(String(i.id)));
    }
    const issues = raw.map((i) => ({
      key: i.key,
      summary: i.fields?.summary ?? '',
      status: i.fields?.status?.name ?? 'Unknown',
      created: i.fields?.created,
      resolved: i.fields?.resolutiondate ?? null,
      comments: (i.fields?.comment?.comments ?? [])
        // Role- or group-restricted comments are never shown through FieldOps.
        .filter((c) => !c.visibility)
        .map((c) => ({ author: c.author?.displayName ?? 'Unknown', created: c.created, body: adfToText(c.body) })),
    }));
    const truncated = Boolean(data.nextPageToken) || (data.issues ?? []).length >= SEARCH_MAX;
    const { repeatWindowDays, repeatThreshold } = await getConfig();
    return { assetId: id, ...summariseHistory(issues, now(), { currentKey, windowDays: repeatWindowDays, threshold: repeatThreshold }), truncated };
  }

  async function findRepairSop({ assetType, symptom, text }) {
    const config = await getConfig();
    const query = sopQuery({ assetType, symptom, text, assetPrefixes: config.assetPrefixes });
    if (query.typeTerms.length + query.symptomTerms.length + query.keywordTerms.length === 0) {
      // A ticket with nothing searchable in it simply has no procedure; no input at all is a mistake.
      if (String(text ?? '').trim()) return { assetType: assetType ?? null, symptom: symptom ?? null, cql: null, matches: [] };
      throw new InputError('assetType, symptom or a description of the fault is required');
    }
    const cql = buildSopCql(query, config);
    const data = await json(
      await requestConfluence(route`/wiki/rest/api/content/search?cql=${cql}&limit=25&expand=body.storage,metadata.labels`),
      'Confluence search',
    );
    const base = data._links?.base ?? '';
    const pages = (data.results ?? [])
      .filter((p) => ID_RE.test(String(p.id)))
      .map((p) => ({
        id: String(p.id),
        title: p.title,
        body: p.body?.storage?.value ?? '',
        labels: (p.metadata?.labels?.results ?? []).map((l) => l.name),
        url: p._links?.webui ? `${base}${p._links.webui}` : null,
      }));
    let ranked = rankSops(pages, query, actor ? SOP_CANDIDATES_CHECKED : SOP_RESULTS, config.procedureLabels);
    if (actor) {
      const readable = [];
      for (const p of ranked) {
        if (await canReadPage(p.id)) readable.push(p);
        if (readable.length === SOP_RESULTS) break;
      }
      ranked = readable;
    }
    const matches = ranked.map((p) => ({ id: p.id, title: p.title, url: p.url, score: p.score, ...parseSop(p.body) }));
    return { assetType: assetType ?? null, symptom: symptom ?? null, cql, matches };
  }

  /** One call for a whole triage: the ticket, the asset's history and the best procedure. */
  async function triageTicket({ issueKey }) {
    const ctx = await getIssueContext(issueKey);
    const history = ctx.assetId ? await getAssetHistory({ assetId: ctx.assetId, currentKey: ctx.issueKey }) : null;
    let matches = [];
    try {
      ({ matches } = await findRepairSop({ assetType: ctx.assetType, symptom: ctx.symptom, text: ctx.summary }));
    } catch (err) {
      if (!(err instanceof InputError)) throw err; // nothing searchable in the ticket: no procedure
    }
    return {
      issue: { key: ctx.issueKey, summary: ctx.summary, description: ctx.description },
      asset: { id: ctx.assetId, type: ctx.assetType, symptom: ctx.symptom },
      history,
      procedure: matches[0] ?? null,
      otherProcedures: matches.slice(1).map(({ id, title, url }) => ({ id, title, url })),
    };
  }

  // Checklist ticks: one storage key per ticked item, scoped to issue id and SOP page id, so
  // parallel ticks cannot overwrite each other and ticks never carry over to another page.
  const checklistPrefix = (issueId, pageId) => `checklist:${issueId}:${pageId}:`;
  function checkChecklistIds(issueId, pageId) {
    if (!ID_RE.test(String(issueId ?? ''))) throw new InputError('Invalid issue');
    if (!ID_RE.test(String(pageId ?? ''))) throw new InputError('Invalid procedure page');
  }

  async function getChecklist(issueId, pageId) {
    checkChecklistIds(issueId, pageId);
    const prefix = checklistPrefix(issueId, pageId);
    const entries = await storage.listPrefix(prefix);
    const checked = {};
    for (const { key, value } of entries) {
      const itemId = key.slice(prefix.length);
      if (value === true && ITEM_RE.test(itemId)) checked[itemId] = true;
    }
    return { pageId: String(pageId), checked };
  }

  async function setChecklistItem(issueId, pageId, itemId, checked) {
    checkChecklistIds(issueId, pageId);
    if (typeof itemId !== 'string' || !ITEM_RE.test(itemId)) throw new InputError('Invalid checklist item');
    const key = `${checklistPrefix(issueId, pageId)}${itemId}`;
    if (checked) await storage.set(key, true);
    else await storage.delete(key);
    return { itemId, checked: Boolean(checked) };
  }

  /** Returns { id, key } or throws the uniform not-found InputError. */
  async function resolveIssueForComment(issueKey) {
    let issue;
    try {
      issue = await json(await requestJira(route`/rest/api/3/issue/${issueKey}?fields=project`), 'Issue lookup');
    } catch (err) {
      if (err instanceof HttpError && (err.status === 404 || err.status === 403)) throw new InputError(NOT_FOUND);
      throw err;
    }
    const id = String(issue?.id ?? '');
    if (!ID_RE.test(id)) throw new InputError(NOT_FOUND);
    if (actor) {
      const allowed = await allowedIssueIds(['BROWSE_PROJECTS', 'ADD_COMMENTS'], [id]);
      if (!allowed.has(id)) throw new InputError(NOT_FOUND);
    }
    return { id, key: issue.key ?? issueKey };
  }

  async function logDiagnosticSignoff({ issueKey, technician, completedSteps, partsNeeded, assetId = null, sopTitle = null, source = 'mcp', actorAccountId = null }) {
    if (!isValidIssueKey(issueKey)) throw new InputError('Invalid issue key');
    const tech = String(technician ?? '').replace(/\s+/g, ' ').trim().slice(0, TECH_MAX);
    if (!tech) throw new InputError('technician is required');
    const steps = normaliseList(completedSteps);
    const parts = normaliseList(partsNeeded);
    if (steps.length === 0) throw new InputError('completedSteps needs at least one step');

    const issue = await resolveIssueForComment(issueKey);
    const submitter = actor?.accountId ?? actorAccountId;

    const record = buildSignoffRecord({
      issueKey: issue.key,
      technician: tech,
      completedSteps: steps,
      partsNeeded: parts,
      assetId: assetId ? normaliseAssetId(assetId) : null,
      sopTitle: sopTitle ? String(sopTitle).slice(0, 200) : null,
      source,
      actorAccountId: typeof submitter === 'string' && ACCOUNT_RE.test(submitter) ? submitter : null,
      at: new Date(now()).toISOString(),
    });

    const comment = await json(
      await requestJira(route`/rest/api/3/issue/${issue.id}/comment`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({
          body: buildSignoffAdf(record),
          // Internal note on Jira Service Management, so customers do not see it.
          // On other Jira projects this is stored as a plain comment property.
          properties: [{ key: 'sd.public.comment', value: { internal: true } }],
        }),
      }),
      'Posting comment',
    );

    // Audit copy of the sign-off, kept with the app (last 20 per issue). The comment is the
    // record: once it is posted the sign-off has happened, so a storage failure must not be
    // reported as a failed sign-off (a retry would post the comment twice).
    let auditCopySaved = true;
    try {
      const key = `signoffs:${issue.id}`;
      const history = (await storage.get(key)) ?? [];
      await storage.set(key, [{ ...record, commentId: comment?.id ?? null }, ...history].slice(0, MAX_SIGNOFFS_KEPT));
    } catch (err) {
      auditCopySaved = false;
      console.error(`FieldOps sign-off audit copy not saved: ${err?.name ?? 'Error'}`);
    }

    return { ok: true, issueKey: issue.key, commentId: comment?.id ?? null, signedAt: record.signedAt, stepsRecorded: steps.length, partsRequested: parts, auditCopySaved };
  }

  return { getIssueContext, getAssetHistory, findRepairSop, triageTicket, getChecklist, setChecklistItem, logDiagnosticSignoff };
}
