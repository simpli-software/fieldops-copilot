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
  adfToText, buildAssetJql, buildSopCql, describeMtbf, extractAssetId, inferAssetType, inferSymptom,
  isValidIssueKey, meanDaysBetween, normaliseAssetId, normaliseList, parseSop, rankSops, sopQuery, summariseHistory,
} from './matcher.js';
import { loadConfig } from './config.js';
import { buildSignoffAdf, buildSignoffRecord, INTERNAL_COMMENT_PROPERTIES } from './signoff.js';

const MAX_SIGNOFFS_KEPT = 20;
const TECH_MAX = 100;
const SEARCH_MAX = 50;
const SOP_RESULTS = 3;
const SOP_CANDIDATES_CHECKED = 10;
const MAX_ASSET_SIGNOFFS_KEPT = 10;
export const LABEL_SIGNED_OFF = 'fieldops-signed-off';
export const LABEL_PARTS_NEEDED = 'parts-needed';
const LABELS_NO_EDIT = 'The sign-off comment was posted, but you cannot edit this issue, so the labels were not added.';
const LABELS_REFUSED = 'The sign-off comment was posted, but Jira would not accept the labels (the Labels field may be missing from this issue\'s screen).';
const LABELS_FAILED = 'The sign-off comment was posted, but the labels could not be added.';
const NO_PROCEDURE_NEXT_STEP =
  'No matching procedure was found. Search again with a different equipment type or symptom, or ask an administrator to add a repair procedure page in Confluence.';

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
    // Same visible list as everything above: tickets the caller cannot see never count here either.
    const mean = meanDaysBetween(issues.map((i) => i.created));
    return {
      assetId: id,
      ...summariseHistory(issues, now(), { currentKey, windowDays: repeatWindowDays, threshold: repeatThreshold }),
      truncated,
      mtbfDays: mean === null ? null : Math.round(mean * 10) / 10,
      mtbfText: describeMtbf(mean),
      partsLastTime: await partsUsedLastTime(id, currentKey),
    };
  }

  /** Which of these issue ids the caller can see: one bounded call, as the user or checked for the actor. */
  async function visibleIssueIds(ids) {
    if (actor) return allowedIssueIds(['BROWSE_PROJECTS'], ids);
    const data = await json(
      await requestJira(route`/rest/api/3/search/jql`, {
        method: 'POST',
        headers: JSON_HEADERS,
        // The ids were validated as plain numbers when they were read from storage.
        body: JSON.stringify({ jql: `id in (${ids.join(',')})`, fields: ['created'], maxResults: MAX_ASSET_SIGNOFFS_KEPT }),
      }),
      'Jira search',
    );
    return new Set((data?.issues ?? []).map((i) => String(i.id)));
  }

  /**
   * "Parts used last time" for an asset: parts, date and source issue key of the newest earlier
   * sign-off that asked for parts. It discloses another ticket's sign-off, so it is checked on
   * every read: an entry shows only if the caller can see its source issue, and any failure or
   * malformed stored value shows nothing. It never returns the procedure title.
   */
  async function partsUsedLastTime(assetId, currentKey) {
    try {
      const stored = await storage.get(`asset-signoffs:${assetId}`);
      const entries = [];
      for (const e of Array.isArray(stored) ? stored.slice(0, MAX_ASSET_SIGNOFFS_KEPT) : []) {
        const issueId = String(e?.issueId ?? '');
        const signedAt = Date.parse(e?.signedAt);
        if (!ID_RE.test(issueId) || !Number.isSafeInteger(Number(issueId)) || !isValidIssueKey(e?.issueKey) || !Number.isFinite(signedAt)) continue;
        if (e.issueKey === currentKey) continue;
        const parts = normaliseList(e.partsNeeded);
        if (parts.length) entries.push({ issueId, issueKey: e.issueKey, signedAt: new Date(signedAt).toISOString(), parts });
      }
      if (entries.length === 0) return null;
      const visible = await visibleIssueIds([...new Set(entries.map((e) => e.issueId))]);
      const hit = entries.find((e) => visible.has(e.issueId));
      return hit ? { parts: hit.parts, signedAt: hit.signedAt, issueKey: hit.issueKey } : null;
    } catch (err) {
      console.error(`FieldOps parts-last-time not shown: ${err?.name ?? 'Error'}`);
      return null;
    }
  }

  async function findRepairSop({ assetType, symptom, text }) {
    const config = await getConfig();
    const query = sopQuery({ assetType, symptom, text, assetPrefixes: config.assetPrefixes });
    if (query.typeTerms.length + query.symptomTerms.length + query.keywordTerms.length === 0) {
      // A ticket with nothing searchable in it simply has no procedure; no input at all is a mistake.
      if (String(text ?? '').trim()) return { assetType: assetType ?? null, symptom: symptom ?? null, cql: null, matches: [], nextStep: NO_PROCEDURE_NEXT_STEP };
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
    return { assetType: assetType ?? null, symptom: symptom ?? null, cql, matches, ...(matches.length === 0 && { nextStep: NO_PROCEDURE_NEXT_STEP }) };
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
      ...(matches.length === 0 && { nextStep: NO_PROCEDURE_NEXT_STEP }),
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
          properties: INTERNAL_COMMENT_PROPERTIES,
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

    // Second copy by asset (last 10), read later as "parts used last time". Same rule as above:
    // a failure is reported, never a failed sign-off. The key comes from the normalised asset id.
    let assetCopySaved = null;
    if (record.assetId) {
      assetCopySaved = true;
      try {
        const key = `asset-signoffs:${record.assetId}`;
        const earlier = await storage.get(key);
        const entry = { issueId: issue.id, issueKey: issue.key, signedAt: record.signedAt, partsNeeded: parts, sopTitle: record.sopTitle };
        await storage.set(key, [entry, ...(Array.isArray(earlier) ? earlier : [])].slice(0, MAX_ASSET_SIGNOFFS_KEPT));
      } catch (err) {
        assetCopySaved = false;
        console.error(`FieldOps sign-off asset copy not saved: ${err?.name ?? 'Error'}`);
      }
    }

    const labels = await addSignoffLabels(issue.id, parts.length > 0);

    return { ok: true, issueKey: issue.key, commentId: comment?.id ?? null, signedAt: record.signedAt, stepsRecorded: steps.length, partsRequested: parts, auditCopySaved, assetCopySaved, ...labels };
  }

  /**
   * Labels follow the sign-off with the same authority as the sign-off itself: as the user, Jira
   * decides; as the app, the caller must hold EDIT_ISSUES on the issue or nothing is changed.
   * "add" never replaces labels already on the issue. Any failure only means labelsAdded: false.
   */
  async function addSignoffLabels(issueId, partsRequested) {
    const names = partsRequested ? [LABEL_SIGNED_OFF, LABEL_PARTS_NEEDED] : [LABEL_SIGNED_OFF];
    try {
      if (actor && !(await allowedIssueIds(['EDIT_ISSUES'], [issueId])).has(issueId)) {
        return { labelsAdded: false, labelsNote: LABELS_NO_EDIT };
      }
      await json(
        await requestJira(route`/rest/api/3/issue/${issueId}`, {
          method: 'PUT',
          headers: JSON_HEADERS,
          body: JSON.stringify({ update: { labels: names.map((add) => ({ add })) } }),
        }),
        'Adding labels',
      );
      return { labelsAdded: true };
    } catch (err) {
      console.error(`FieldOps sign-off labels not added: ${err instanceof HttpError ? err.message : (err?.name ?? 'Error')}`);
      if (err instanceof HttpError && (err.status === 401 || err.status === 403)) return { labelsAdded: false, labelsNote: LABELS_NO_EDIT };
      if (err instanceof HttpError && (err.status === 400 || err.status === 404)) return { labelsAdded: false, labelsNote: LABELS_REFUSED };
      return { labelsAdded: false, labelsNote: LABELS_FAILED };
    }
  }

  return { getIssueContext, getAssetHistory, findRepairSop, triageTicket, getChecklist, setChecklistItem, logDiagnosticSignoff };
}
