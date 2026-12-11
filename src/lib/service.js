// Old Hand service layer. Shared by the issue panel resolver and the Rovo MCP actions.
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
  adfToText, buildAssetJql, buildSopCql, describeTicketInterval, extractAssetId, extractAssetIds, inferAssetType, inferSymptom,
  isValidIssueKey, meanDaysBetween, normaliseAssetId, normaliseList, parseSop, PROJECT_KEY_RE, rankSops, sopQuery, summariseHistory,
} from './matcher.js';
import { loadConfig } from './config.js';
import { APP_MODE_NOTE, buildHandover, normaliseIssue, normaliseSinceHours, NO_PROJECT, signoffTargets } from './handover.js';
import { HttpError, issueList, json, JSON_HEADERS, list } from './http.js';
import {
  buildOpenStateAdf, buildOpenStateRecord, buildRestoredAdf, CLEAR_AGAIN, COMMENT_REFUSED, LABEL_LEFT_OPEN, LABEL_NOTE_ADD, LABEL_NOTE_REMOVE,
  NO_RECORD_TEXT, OPEN_STATE_PREFIX, openStateKey, readOpenState, RECORD_AGAIN, STATES, UNREAD_TEXT, validateOpenState, validateRestore,
} from './open-state.js';
import { buildSignoffAdf, buildSignoffRecord, INTERNAL_COMMENT_PROPERTIES } from './signoff.js';

const MAX_SIGNOFFS_KEPT = 20;
const TECH_MAX = 100;
const SEARCH_MAX = 50;
const HANDOVER_SEARCH_MAX = 100;
const LEFT_OPEN_RECORDS_MAX = 1000; // what storage.listPrefix returns at most
const HANDOVER_FIELDS = ['summary', 'description', 'status', 'created', 'resolutiondate', 'labels', 'assignee', 'project'];
const SOP_RESULTS = 3;
const SOP_CANDIDATES_CHECKED = 10;
const MAX_ASSET_SIGNOFFS_KEPT = 10;
export const LABEL_SIGNED_OFF = 'oldhand-signed-off';
export const LABEL_PARTS_NEEDED = 'parts-needed';
export { LABEL_LEFT_OPEN };
const LABELS_NO_EDIT = 'The sign-off comment was posted, but you cannot edit this issue, so the labels were not added.';
const LABELS_REFUSED = 'The sign-off comment was posted, but Jira would not accept the labels (the Labels field may be missing from this issue\'s screen).';
const LABELS_FAILED = 'The sign-off comment was posted, but the labels could not be added.';
const ASSET_COPY_NOT_IN_TICKET = 'The sign-off was posted, but this ticket does not name that asset, so its parts are not kept for the asset\'s later tickets.';
const NO_PROCEDURE_NEXT_STEP =
  'No matching procedure was found. Search again with a different equipment type or symptom, or ask an administrator to add a repair procedure page in Confluence.';

const PROCEDURE_SEARCH_FAILED_NEXT_STEP =
  'The procedure search failed, so it is not known whether a procedure exists. Try again, or check that you can read the Confluence space.';

const ID_RE = /^\d{1,18}$/;
const ITEM_RE = /^[sp]-[a-z0-9]{1,13}(-\d{1,3})?$/;
const ACCOUNT_RE = /^[a-zA-Z0-9:_-]{1,128}$/;
const NOT_FOUND = 'Issue not found, or you do not have permission to comment on it';
const NOT_FOUND_READ = 'Issue not found, or you do not have permission to view it';
const DESCRIPTION_MAX = 1000;

export class InputError extends Error {}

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
    // A reply without the list, or without an entry for a permission asked about, is a failed read
    // (502), never "nobody may": the callers then fail with an error instead of reporting "not found".
    const entries = list(data, 'projectPermissions', 'Permission check');
    const granted = permissions.map((p) => {
      const entry = entries.find((e) => e?.permission === p);
      if (!entry) throw new HttpError('Permission check', 502);
      return new Set((entry.issues ?? []).map(String));
    });
    return new Set(issueIds.map(String).filter((id) => granted.every((g) => g.has(id))));
  }

  /**
   * Whether the actor may browse a whole project (app mode only). The project id comes from a
   * project lookup as the app (404, 403 or 400 means no such project, as far as the caller is told).
   * Request and reply use `projects` (project ids), as in Atlassian's published schema for
   * POST /rest/api/3/permissions/check. UNVERIFIED on a site: S29. Any other failure throws.
   */
  async function canBrowseProject(projectKey) {
    let project;
    try {
      project = await json(await requestJira(route`/rest/api/3/project/${projectKey}`), 'Project lookup');
    } catch (err) {
      if (err instanceof HttpError && [400, 403, 404].includes(err.status)) return false;
      throw err;
    }
    const id = String(project?.id ?? '');
    if (!ID_RE.test(id)) throw new HttpError('Project lookup', 502);
    const data = await json(
      await requestJira(route`/rest/api/3/permissions/check`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ accountId: actor.accountId, projectPermissions: [{ permissions: ['BROWSE_PROJECTS'], projects: [Number(id)] }] }),
      }),
      'Permission check',
    );
    // Not list(): Jira may omit the entry when the caller has no access, and a 502 here would tell a
    // hidden project from a missing one. Only a reply that lists the project id as granted is true.
    const entries = Array.isArray(data?.projectPermissions) ? data.projectPermissions : [];
    const entry = entries.find((e) => e?.permission === 'BROWSE_PROJECTS');
    return Array.isArray(entry?.projects) && entry.projects.map(String).includes(id);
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
    const found = issueList(data, 'Jira search');
    let raw = found;
    if (actor) {
      const allowed = await allowedIssueIds(['BROWSE_PROJECTS'], raw.map((i) => i.id));
      raw = raw.filter((i) => allowed.has(String(i.id)));
    }
    const issues = raw.map((i) => ({
      id: String(i.id ?? ''),
      key: i.key,
      summary: i.fields?.summary ?? '',
      status: i.fields?.status?.name ?? 'Unknown',
      created: i.fields?.created,
      resolved: i.fields?.resolutiondate ?? null,
      comments: (i.fields?.comment?.comments ?? [])
        // Role- or group-restricted comments are never shown through Old Hand.
        .filter((c) => !c.visibility)
        .map((c) => ({ author: c.author?.displayName ?? 'Unknown', created: c.created, body: adfToText(c.body) })),
    }));
    // The cut-off comes from the app's own hit count, before the caller's filter. As the app that
    // would reveal how many tickets exist that the caller cannot see, so it is not reported: the
    // flag is null and one fixed note says the list may be incomplete. The interval figure, from the
    // visible tickets only, is still given: its "(from T tickets)" states what it covers.
    const cutOff = Boolean(data.nextPageToken) || found.length >= SEARCH_MAX;
    const truncated = actor ? null : cutOff;
    const { repeatWindowDays, repeatThreshold } = await getConfig();
    // Same visible list as everything above: tickets the caller cannot see never count here either.
    // No figure from a truncated list: it would describe only the newest tickets.
    const dated = issues.filter((i) => Number.isFinite(Date.parse(i.created))).length;
    const mean = cutOff && !actor ? null : meanDaysBetween(issues.map((i) => i.created));
    return {
      assetId: id,
      ...summariseHistory(issues, now(), { currentKey, windowDays: repeatWindowDays, threshold: repeatThreshold }),
      truncated,
      ...(actor ? { note: APP_MODE_NOTE } : {}),
      ticketIntervalDays: mean === null ? null : Math.round(mean * 10) / 10,
      ticketIntervalText: describeTicketInterval(mean, dated),
      partsLastTime: await partsUsedLastTime(id, issues, currentKey),
    };
  }

  /**
   * "Parts requested on an earlier sign-off" for an asset: parts, date and issue key of the newest
   * stored sign-off that asked for parts. It discloses another ticket's sign-off, so it is checked on
   * every read: an entry shows only if its source issue is in the asset's own history list, which
   * is already filtered for this caller (as the user by Jira, as the app by the per-caller browse
   * check). When that list is cut off, an entry whose source ticket is in the part that was
   * returned still shows and one whose source is not hides. Anything else (empty list, unknown
   * source, bad stored value, any error) shows nothing. The key shown is the live one from that list, never the stored key. The ticket
   * being viewed is skipped by issue id. It never returns the procedure title.
   */
  async function partsUsedLastTime(assetId, issues, currentKey) {
    try {
      const live = new Map(issues.filter((i) => ID_RE.test(i.id)).map((i) => [i.id, i]));
      const currentId = [...live.values()].find((i) => i.key === currentKey)?.id ?? null;
      const stored = await storage.get(`asset-signoffs:${assetId}`);
      for (const e of Array.isArray(stored) ? stored.slice(0, MAX_ASSET_SIGNOFFS_KEPT) : []) {
        const issueId = String(e?.issueId ?? '');
        const signedAt = Date.parse(e?.signedAt);
        if (!live.has(issueId) || issueId === currentId || !Number.isFinite(signedAt)) continue;
        const parts = normaliseList(e.partsNeeded);
        if (parts.length) return { parts, signedAt: new Date(signedAt).toISOString(), issueKey: live.get(issueId).key };
      }
      return null;
    } catch (err) {
      console.error(`Old Hand parts-last-time not shown: ${err?.name ?? 'Error'}`);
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
    const pages = list(data, 'results', 'Confluence search')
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
    let procedureSearchFailed = false;
    try {
      ({ matches } = await findRepairSop({ assetType: ctx.assetType, symptom: ctx.symptom, text: ctx.summary }));
    } catch (err) {
      if (err instanceof HttpError) {
        // A failed or unreadable Confluence reply (including no access) must not hide a good history,
        // and must not read as "no procedure": a separate state.
        console.error(`Old Hand procedure search not read: HTTP ${err.status}`);
        procedureSearchFailed = true;
      } else if (!(err instanceof InputError)) throw err; // nothing searchable in the ticket: no procedure
    }
    return {
      issue: { key: ctx.issueKey, summary: ctx.summary, description: ctx.description },
      asset: { id: ctx.assetId, type: ctx.assetType, symptom: ctx.symptom },
      history,
      procedure: matches[0] ?? null,
      ...(procedureSearchFailed
        ? { procedureSearchFailed: true, nextStep: PROCEDURE_SEARCH_FAILED_NEXT_STEP }
        : matches.length === 0 && { nextStep: NO_PROCEDURE_NEXT_STEP }),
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

  /** Returns { id, key, assetTags } (asset tags named in the issue's own summary or description) or throws the uniform not-found InputError. */
  async function resolveIssueForComment(issueKey) {
    let issue;
    try {
      issue = await json(await requestJira(route`/rest/api/3/issue/${issueKey}?fields=project,summary,description`), 'Issue lookup');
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
    const { assetPrefixes } = await getConfig();
    const assetTags = extractAssetIds(assetPrefixes, issue.fields?.summary, adfToText(issue.fields?.description));
    return { id, key: issue.key ?? issueKey, assetTags };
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
      console.error(`Old Hand sign-off audit copy not saved: ${err?.name ?? 'Error'}`);
    }

    // Second copy by asset (last 10), read later as "parts used last time". Same rule as above:
    // a failure is reported, never a failed sign-off. The key comes from the normalised asset id.
    // Only an asset the issue itself names (summary or description) gets a copy: the signer can type
    // any asset id, and a copy under someone else's asset would plant or push out its entries.
    // With no asset id sent (MCP action, Rovo agent) the first tag the ticket names is used, the
    // same one the panel picks. A ticket holds one slot per asset: its latest sign-off replaces its
    // earlier one, so repeated sign-offs on one ticket cannot push out other tickets' entries.
    // A lost update when two sign-offs for one asset land together is accepted (DECISIONS.md).
    const detected = !assetId && !record.assetId ? issue.assetTags[0] ?? null : null;
    const copyAssetId = record.assetId ?? detected;
    let assetCopySaved = null;
    let assetCopyNote;
    if (copyAssetId && !issue.assetTags.includes(copyAssetId)) {
      assetCopySaved = false;
      assetCopyNote = ASSET_COPY_NOT_IN_TICKET;
    } else if (copyAssetId) {
      assetCopySaved = true;
      try {
        const key = `asset-signoffs:${copyAssetId}`;
        const earlier = await storage.get(key);
        const entry = { issueId: issue.id, issueKey: issue.key, signedAt: record.signedAt, partsNeeded: parts };
        const others = (Array.isArray(earlier) ? earlier : []).filter((e) => e?.issueId !== issue.id);
        await storage.set(key, [entry, ...others].slice(0, MAX_ASSET_SIGNOFFS_KEPT));
      } catch (err) {
        assetCopySaved = false;
        console.error(`Old Hand sign-off asset copy not saved: ${err?.name ?? 'Error'}`);
      }
    }

    const labels = await addSignoffLabels(issue.id, parts.length > 0);

    return { ok: true, issueKey: issue.key, commentId: comment?.id ?? null, signedAt: record.signedAt, stepsRecorded: steps.length, partsRequested: parts, auditCopySaved, assetCopySaved, ...(detected && { assetCopyAssetId: detected }), ...(assetCopyNote && { assetCopyNote }), ...labels };
  }

  /**
   * Labels follow the sign-off with the same authority as the sign-off itself: as the user, Jira
   * decides; as the app, the caller must hold EDIT_ISSUES on the issue or nothing is changed.
   * "add" never replaces labels already on the issue. Any failure only means labelsAdded: false.
   */
  async function addSignoffLabels(issueId, partsRequested) {
    const names = partsRequested ? [LABEL_SIGNED_OFF, LABEL_PARTS_NEEDED] : [LABEL_SIGNED_OFF];
    return changeLabels(issueId, names.map((add) => ({ add })), { noEdit: LABELS_NO_EDIT, refused: LABELS_REFUSED, failed: LABELS_FAILED }, 'sign-off labels not added');
  }

  /** The label call shared by the sign-off and the left-open state: best effort, one note per failure. */
  async function changeLabels(issueId, operations, notes, logText) {
    try {
      if (actor && !(await allowedIssueIds(['EDIT_ISSUES'], [issueId])).has(issueId)) {
        return { labelsAdded: false, labelsNote: notes.noEdit };
      }
      await json(
        await requestJira(route`/rest/api/3/issue/${issueId}`, {
          method: 'PUT',
          headers: JSON_HEADERS,
          body: JSON.stringify({ update: { labels: operations } }),
        }),
        'Adding labels',
      );
      return { labelsAdded: true };
    } catch (err) {
      console.error(`Old Hand ${logText}: ${err instanceof HttpError ? err.message : (err?.name ?? 'Error')}`);
      if (err instanceof HttpError && (err.status === 401 || err.status === 403)) return { labelsAdded: false, labelsNote: notes.noEdit };
      if (err instanceof HttpError && (err.status === 400 || err.status === 404)) return { labelsAdded: false, labelsNote: notes.refused };
      return { labelsAdded: false, labelsNote: notes.failed };
    }
  }

  const accountOf = (given) => {
    const id = actor?.accountId ?? given;
    return typeof id === 'string' && ACCOUNT_RE.test(id) ? id : null;
  };

  /** The internal comment of a left-open note. Jira decides who may comment: a refusal is final and nothing else is done. */
  async function postHandoverComment(issueId, body) {
    try {
      return await json(
        await requestJira(route`/rest/api/3/issue/${issueId}/comment`, {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({ body, properties: INTERNAL_COMMENT_PROPERTIES }),
        }),
        'Posting comment',
      );
    } catch (err) {
      if (err instanceof HttpError && [401, 403, 404].includes(err.status)) throw new InputError(COMMENT_REFUSED);
      throw err;
    }
  }

  /**
   * What the panel shows for one issue: none, recorded, or unreadable (never "none" for a record
   * that could not be read). As the app the caller must be able to browse the issue.
   */
  async function getOpenState(issueId) {
    const id = String(issueId ?? '');
    if (!ID_RE.test(id)) throw new InputError('Invalid issue');
    if (actor && !(await allowedIssueIds(['BROWSE_PROJECTS'], [id])).has(id)) throw new InputError(NOT_FOUND_READ);
    const unreadable = { status: 'unreadable', text: UNREAD_TEXT, options: STATES };
    let value;
    try {
      value = await storage.get(openStateKey(id));
    } catch (err) {
      console.error(`Old Hand left-open record not read: ${err?.name ?? 'Error'}`);
      return unreadable;
    }
    if (value === undefined || value === null) return { status: 'none', text: NO_RECORD_TEXT, options: STATES };
    const state = readOpenState(value);
    return state ? { status: 'recorded', state, options: STATES } : unreadable;
  }

  /**
   * Order: comment (the permission gate; a refusal stores nothing and changes no label), then the
   * record, then the label (best effort). A record that fails to save after the comment is an error
   * telling the user to record it again: a second comment is accepted, a missing record is not.
   */
  async function recordOpenState({ issueKey, states, note, nextStep, name, actorAccountId = null }) {
    if (!isValidIssueKey(issueKey)) throw new InputError('Invalid issue key');
    const v = validateOpenState({ states, note, nextStep, name });
    if (v.error) throw new InputError(v.error);
    const issue = await resolveIssueForComment(issueKey);
    const record = buildOpenStateRecord({ issueId: issue.id, issueKey: issue.key, ...v, accountId: accountOf(actorAccountId), at: new Date(now()).toISOString() });
    await postHandoverComment(issue.id, buildOpenStateAdf(record));
    try {
      await storage.set(openStateKey(issue.id), record);
    } catch (err) {
      console.error(`Old Hand left-open record not saved: ${err?.name ?? 'Error'}`);
      throw new InputError(RECORD_AGAIN);
    }
    const { labelsAdded, labelsNote } = await changeLabels(issue.id, [{ add: LABEL_LEFT_OPEN }], LABEL_NOTE_ADD, 'left-open label not added');
    return { ok: true, issueKey: issue.key, state: readOpenState(record), labelChanged: labelsAdded, ...(labelsNote && { labelsNote }) };
  }

  /** Same order as recording. A failed clear leaves the record, so the state stays listed. */
  async function clearOpenState({ issueKey, reason, actorAccountId = null }) {
    if (!isValidIssueKey(issueKey)) throw new InputError('Invalid issue key');
    const v = validateRestore({ reason });
    if (v.error) throw new InputError(v.error);
    const issue = await resolveIssueForComment(issueKey);
    await postHandoverComment(issue.id, buildRestoredAdf({ reason: v.reason, accountId: accountOf(actorAccountId), at: new Date(now()).toISOString() }));
    try {
      await storage.delete(openStateKey(issue.id));
    } catch (err) {
      console.error(`Old Hand left-open record not cleared: ${err?.name ?? 'Error'}`);
      throw new InputError(CLEAR_AGAIN);
    }
    const { labelsAdded, labelsNote } = await changeLabels(issue.id, [{ remove: LABEL_LEFT_OPEN }], LABEL_NOTE_REMOVE, 'left-open label not removed');
    return { ok: true, issueKey: issue.key, cleared: true, labelChanged: labelsAdded, ...(labelsNote && { labelsNote }) };
  }

  /**
   * Input for the handover's "Left open" section. Records come from a storage prefix query and, for
   * open tickets that carry the label, a direct read, so a slow index or a missing label alone hides
   * nothing. A record counts only for an issue in the caller's own list: those already listed, plus
   * (one more search in the same project) the issues the other records belong to, which as the app
   * pass the per-caller browse check too. Any read that could hide a state sets `incomplete`.
   */
  async function readLeftOpen({ projectKey, lists, assetPrefixes, search }) {
    const records = new Map();
    let incomplete = false;
    try {
      const entries = await storage.listPrefix(OPEN_STATE_PREFIX);
      // As the app, a count of records would reflect tickets the caller cannot see: the handover's fixed note covers it.
      if (!actor && entries.length >= LEFT_OPEN_RECORDS_MAX) incomplete = true;
      for (const { key, value } of entries) {
        const id = key.slice(OPEN_STATE_PREFIX.length);
        if (ID_RE.test(id)) records.set(id, { ok: true, value });
      }
    } catch (err) {
      incomplete = true;
      console.error(`Old Hand handover left-open records not listed: ${err?.name ?? 'Error'}`);
    }
    await Promise.all(lists.open.filter((i) => i.labelled && !records.has(i.id)).map(async (i) => {
      try {
        records.set(i.id, { ok: true, value: await storage.get(openStateKey(i.id)) });
      } catch (err) {
        records.set(i.id, { ok: false });
        console.error(`Old Hand handover left-open record not read: ${err?.name ?? 'Error'}`);
      }
    }));
    const issues = new Map([...lists.open, ...lists.window].map((i) => [i.id, i]));
    const unknown = [...records.keys()].filter((id) => !issues.has(id));
    if (!actor && unknown.length > HANDOVER_SEARCH_MAX) incomplete = true;
    if (unknown.length) {
      try {
        const hit = await search(`project = "${projectKey}" AND id in (${unknown.slice(0, HANDOVER_SEARCH_MAX).join(',')}) ORDER BY created DESC`);
        let found = hit.raw.map((r) => normaliseIssue(r, projectKey, assetPrefixes)).filter(Boolean);
        if (actor) {
          const allowed = await allowedIssueIds(['BROWSE_PROJECTS'], found.map((i) => i.id));
          found = found.filter((i) => allowed.has(i.id));
        }
        for (const i of found) issues.set(i.id, i);
      } catch (err) {
        incomplete = true;
        console.error(`Old Hand handover left-open tickets not confirmed: ${err instanceof HttpError ? err.message : (err?.name ?? 'Error')}`);
      }
    }
    return { issues: [...issues.values()], records, incomplete };
  }

  /**
   * Shift handover for one project (read-only; nothing is stored). Two searches as the caller; as
   * the app, every hit goes through the per-caller browse check first. Sign-off records are read
   * only for issues that survive that list, and the live key is always the one shown. A search
   * error is an error. A project the caller cannot see answers like one that does not exist.
   */
  async function getShiftHandover({ projectKey, sinceHours }) {
    if (typeof projectKey !== 'string' || !PROJECT_KEY_RE.test(projectKey)) throw new InputError('Invalid project key');
    const { assetPrefixes, repeatWindowDays, repeatThreshold } = await getConfig();
    const nowMs = now();
    const search = async (jql) => {
      const data = await json(
        await requestJira(route`/rest/api/3/search/jql`, {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({ jql, fields: HANDOVER_FIELDS, maxResults: HANDOVER_SEARCH_MAX }),
        }),
        'Jira search',
      );
      const raw = list(data, 'issues', 'Jira search');
      return { raw, truncated: Boolean(data.nextPageToken) || raw.length >= HANDOVER_SEARCH_MAX };
    };
    let open;
    try {
      open = await search(`project = "${projectKey}" AND statusCategory != Done ORDER BY created DESC`);
    } catch (err) {
      if (err instanceof HttpError && [400, 403, 404].includes(err.status)) throw new InputError(NO_PROJECT);
      throw err;
    }
    const window = await search(`project = "${projectKey}" AND created >= "-${repeatWindowDays}d" ORDER BY created DESC`);

    const usable = (list) => list.raw.map((r) => normaliseIssue(r, projectKey, assetPrefixes)).filter(Boolean);
    let lists = { open: usable(open), window: usable(window) };
    if (actor) {
      const ids = [...new Set([...lists.open, ...lists.window].map((i) => i.id))];
      const allowed = await allowedIssueIds(['BROWSE_PROJECTS'], ids);
      lists = { open: lists.open.filter((i) => allowed.has(i.id)), window: lists.window.filter((i) => allowed.has(i.id)) };
      // Nothing visible: the caller may still browse an empty project (the normal empty text);
      // otherwise it reads as a project that does not exist. Fails closed on any error.
      if (lists.open.length + lists.window.length === 0 && !(await canBrowseProject(projectKey))) throw new InputError(NO_PROJECT);
    }

    const signoffs = new Map();
    await Promise.all(signoffTargets(lists.open).map(async (id) => {
      try {
        signoffs.set(id, { ok: true, value: await storage.get(`signoffs:${id}`) });
      } catch (err) {
        signoffs.set(id, { ok: false });
        console.error(`Old Hand handover sign-off not read: ${err?.name ?? 'Error'}`);
      }
    }));

    const leftOpen = await readLeftOpen({ projectKey, lists, assetPrefixes, search });

    return buildHandover({
      projectKey,
      nowMs,
      sinceHours: normaliseSinceHours(sinceHours),
      config: { repeatWindowDays, repeatThreshold },
      // As the app the cut-off flags are never shown: they would count tickets the caller cannot see.
      appMode: Boolean(actor),
      open: { issues: lists.open, truncated: open.truncated },
      window: { issues: lists.window, truncated: window.truncated },
      signoffs,
      leftOpen,
    });
  }

  return { getIssueContext, getAssetHistory, findRepairSop, triageTicket, getChecklist, setChecklistItem, logDiagnosticSignoff, getShiftHandover, getOpenState, recordOpenState, clearOpenState };
}
