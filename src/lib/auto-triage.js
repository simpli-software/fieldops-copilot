// Automatic triage note for a newly created issue. Runs as the APP from a product event: there
// is no signed-in user and no caller to check permissions for.
//
// This is deliberately separate from service.js (user mode, and app mode for a named caller).
// The note is one internal comment that everyone who can see the new issue can read, so instead
// of per-caller checks this path only ever uses data that is safe for that audience:
// - history comes from the SAME project as the new issue and only from issues without a
//   security level (in the JQL, and checked again on every returned issue);
// - the note holds counts, the repeat alert and issue keys. It never carries a summary,
//   description, comment or technician note from another issue;
// - a procedure is named and linked only if its page and the pages above it have no read
//   restrictions. A failed or odd restriction check counts as restricted.
// Nothing here is reachable from the panel resolver, the admin resolver or the MCP actions.

import {
  adfToText, buildAssetJql, buildSopCql, extractAssetId, inferAssetType, inferSymptom, isValidIssueKey,
  PROJECT_KEY_RE, rankSops, sopQuery, summariseHistory,
} from './matcher.js';
import { CONFIG_KEY, normaliseConfig } from './config.js';
import { buildTriageNoteAdf, INTERNAL_COMMENT_PROPERTIES } from './signoff.js';

export const CLAIM_PREFIX = 'autotriage:';
const ID_RE = /^\d{1,18}$/;
const SEARCH_MAX = 50;
const SOP_CANDIDATES = 25;
const MAX_ANCESTORS = 4; // page + 4 ancestors = at most 5 restriction checks
const EARLIER_KEYS = 3;
const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

class StepError extends Error {
  constructor(what, status) {
    super(`${what} failed with HTTP ${status}`);
    this.name = 'StepError';
    this.status = status;
  }
}

async function json(res, what) {
  if (!res.ok) throw new StepError(what, res.status);
  return res.json();
}

// Name or HTTP status only: never a message or body, they can hold customer data.
function logFailure(err) {
  const status = Number.isInteger(err?.status) ? err.status : err?.responseDetails?.status;
  console.error(`FieldOps auto-triage stopped: ${Number.isInteger(status) ? `HTTP ${status}` : (err?.name ?? 'Error')}`);
}

/** True only for a restriction answer that says, in the expected shape, that nobody is restricted. */
export function hasNoReadRestrictions(data) {
  const user = data?.restrictions?.user?.results;
  const group = data?.restrictions?.group?.results;
  return data?.operation === 'read' && Array.isArray(user) && Array.isArray(group) && user.length === 0 && group.length === 0;
}

/**
 * deps: {
 *   requestJira(path, init), requestConfluence(path, init): asApp requests
 *   route: tagged template from @forge/api
 *   storage: { get(key) }                        settings
 *   claim(key): Promise<boolean>                 true for the first caller only (atomic)
 *   now(): number (ms)
 * }
 * Returns a function that handles one event and never throws.
 */
export function createAutoTriage({ requestJira, requestConfluence, route, storage, claim, now = () => Date.now() }) {
  async function pageIsPublic(page) {
    if (!Array.isArray(page.ancestors) || page.ancestors.length > MAX_ANCESTORS) return false;
    const chain = [page.id, ...page.ancestors.map((a) => a?.id)];
    for (const id of chain) {
      if (!ID_RE.test(String(id))) return false;
      try {
        const data = await json(
          await requestConfluence(route`/wiki/rest/api/content/${String(id)}/restriction/byOperation/read?expand=restrictions.user,restrictions.group`),
          'Restriction check',
        );
        if (!hasNoReadRestrictions(data)) return false;
      } catch (err) {
        logFailure(err);
        return false;
      }
    }
    return true;
  }

  async function findProcedure(config, summary, description) {
    const query = sopQuery({
      assetType: inferAssetType(summary, description),
      symptom: inferSymptom(summary, description),
      text: summary,
      assetPrefixes: config.assetPrefixes,
    });
    if (query.typeTerms.length + query.symptomTerms.length + query.keywordTerms.length === 0) return null;
    const cql = buildSopCql(query, config);
    const data = await json(
      await requestConfluence(route`/wiki/rest/api/content/search?cql=${cql}&limit=${SOP_CANDIDATES}&expand=body.storage,metadata.labels,ancestors`),
      'Confluence search',
    );
    const base = data._links?.base ?? '';
    const pages = (data.results ?? [])
      .filter((p) => ID_RE.test(String(p.id)))
      .map((p) => ({
        id: String(p.id),
        title: String(p.title ?? ''),
        body: p.body?.storage?.value ?? '',
        labels: (p.metadata?.labels?.results ?? []).map((l) => l.name),
        ancestors: p.ancestors,
        url: p._links?.webui ? `${base}${p._links.webui}` : null,
      }));
    const [top] = rankSops(pages, query, 1, config.procedureLabels);
    if (!top) return null;
    if (!(await pageIsPublic(top))) return { restricted: true };
    return { title: top.title, url: typeof top.url === 'string' && top.url.startsWith('https://') ? top.url : null };
  }

  async function repeatFailure(config, issue, projectKey, projectId) {
    const data = await json(
      await requestJira(route`/rest/api/3/search/jql`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({
          jql: buildAssetJql(issue.assetId, projectKey),
          // Dates, project and security level only: nothing a reader could not already see.
          fields: ['created', 'project', 'security'],
          maxResults: SEARCH_MAX,
        }),
      }),
      'Jira search',
    );
    const past = (data.issues ?? [])
      .filter((i) => ID_RE.test(String(i?.id)) && String(i.id) !== issue.id && isValidIssueKey(i.key))
      .filter((i) => String(i.fields?.project?.id) === projectId && i.fields?.project?.key === projectKey)
      .filter((i) => i.fields?.security === null)
      .map((i) => ({ key: i.key, summary: '', status: '', created: i.fields?.created }));
    // The new issue may not be searchable yet, so it is added here and never read from the search.
    const current = { key: issue.key, summary: '', status: '', created: issue.created };
    const h = summariseHistory([current, ...past], now(), {
      currentKey: issue.key,
      windowDays: config.repeatWindowDays,
      threshold: config.repeatThreshold,
    });
    if (!h.repeatFailure) return null;
    return { count: h.failuresInWindow, windowDays: h.windowDays, keys: h.tickets.slice(0, EARLIER_KEYS).map((t) => t.key) };
  }

  async function handle(event) {
    const issueId = String(event?.issue?.id ?? '');
    if (!ID_RE.test(issueId)) return { posted: false, reason: 'bad-event' };

    // Read the setting without the forgiving fallback of loadConfig: if storage fails, stop.
    const config = normaliseConfig(await storage.get(CONFIG_KEY)).config;
    if (!config.autoTriage) return { posted: false, reason: 'off' };

    // Events are delivered at least once. The first delivery wins; claims expire (see forge.js).
    if (!(await claim(`${CLAIM_PREFIX}${issueId}`))) return { posted: false, reason: 'duplicate' };

    const raw = await json(await requestJira(route`/rest/api/3/issue/${issueId}?fields=summary,description,project,created`), 'Issue lookup');
    const projectKey = raw?.fields?.project?.key;
    const projectId = String(raw?.fields?.project?.id ?? '');
    if (String(raw?.id) !== issueId || !isValidIssueKey(raw?.key) || !PROJECT_KEY_RE.test(projectKey ?? '') || !ID_RE.test(projectId)) {
      return { posted: false, reason: 'no-project' };
    }
    const summary = raw.fields.summary ?? '';
    const description = adfToText(raw.fields.description);
    const assetId = extractAssetId(config.assetPrefixes, summary, description);
    if (!assetId) return { posted: false, reason: 'no-asset' };
    const created = Number.isNaN(Date.parse(raw.fields.created)) ? new Date(now()).toISOString() : raw.fields.created;

    const repeat = await repeatFailure(config, { id: issueId, key: raw.key, assetId, created }, projectKey, projectId);
    let procedure = null;
    try {
      procedure = await findProcedure(config, summary, description);
    } catch (err) {
      logFailure(err); // no procedure is better than no note about the repeat failure
    }
    if (!repeat && !procedure) return { posted: false, reason: 'nothing-to-say' };

    await json(
      await requestJira(route`/rest/api/3/issue/${issueId}/comment`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ body: buildTriageNoteAdf({ assetId, repeat, procedure }), properties: INTERNAL_COMMENT_PROPERTIES }),
      }),
      'Posting comment',
    );
    return { posted: true };
  }

  return async function onIssueCreated(event) {
    try {
      return await handle(event);
    } catch (err) {
      logFailure(err);
      return { posted: false, reason: 'error' };
    }
  };
}
