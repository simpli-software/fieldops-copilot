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
// - the note never names or links a Confluence page: when a procedure matches it only says that
//   one is available in the Old Hand panel on the ticket, and the panel checks each
//   viewer's own permissions. Page restrictions can be checked, but space permissions cannot be
//   mapped to "everyone who can see this ticket", so a title or link could reach someone who
//   cannot open the page.
// Nothing here is reachable from the panel resolver, the admin resolver or the MCP actions.

import {
  adfToText, buildAssetJql, buildSopCql, extractAssetId, inferAssetType, inferSymptom, isValidIssueKey,
  PROJECT_KEY_RE, rankSops, sopQuery, summariseHistory,
} from './matcher.js';
import { CONFIG_KEY, normaliseConfig } from './config.js';
import { json, JSON_HEADERS, list } from './http.js';
import { buildTriageNoteAdf, INTERNAL_COMMENT_PROPERTIES } from './signoff.js';

export const CLAIM_PREFIX = 'autotriage:';
const ID_RE = /^\d{1,18}$/;
const SEARCH_MAX = 50;
const SOP_CANDIDATES = 25;
const EARLIER_KEYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;

// Name or HTTP status only: never a message or body, they can hold customer data.
function logFailure(err) {
  const status = Number.isInteger(err?.status) ? err.status : err?.responseDetails?.status;
  console.error(`Old Hand auto-triage stopped: ${Number.isInteger(status) ? `HTTP ${status}` : (err?.name ?? 'Error')}`);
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
  // Whether any procedure matches. One Confluence search; the page itself is only ranked here
  // and never leaves this function: no title, id, link, excerpt or label is kept.
  async function procedureMatches(config, summary, description) {
    const query = sopQuery({
      assetType: inferAssetType(summary, description),
      symptom: inferSymptom(summary, description),
      text: summary,
      assetPrefixes: config.assetPrefixes,
    });
    if (query.typeTerms.length + query.symptomTerms.length + query.keywordTerms.length === 0) return false;
    const cql = buildSopCql(query, config);
    const data = await json(
      await requestConfluence(route`/wiki/rest/api/content/search?cql=${cql}&limit=${SOP_CANDIDATES}&expand=body.storage,metadata.labels`),
      'Confluence search',
    );
    const pages = list(data, 'results', 'Confluence search')
      .filter((p) => ID_RE.test(String(p.id)))
      .map((p) => ({
        id: String(p.id),
        title: String(p.title ?? ''),
        body: p.body?.storage?.value ?? '',
        labels: (p.metadata?.labels?.results ?? []).map((l) => l.name),
      }));
    return rankSops(pages, query, 1, config.procedureLabels).length > 0;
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
    const returned = list(data, 'issues', 'Jira search');
    // Fail closed, but say so: a site whose search omits `security` would otherwise never count history.
    if (returned.some((i) => i?.fields?.security === undefined)) {
      console.error('Old Hand auto-triage: a search result had no security field, so earlier tickets were not counted');
    }
    const past = returned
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
    // Only tickets inside the window, so the keys agree with the count shown.
    const since = now() - h.windowDays * DAY_MS;
    const keys = h.tickets.filter((t) => Date.parse(t.created) >= since).slice(0, EARLIER_KEYS).map((t) => t.key);
    return { count: h.failuresInWindow, windowDays: h.windowDays, keys };
  }

  async function handle(event) {
    const issueId = String(event?.issue?.id ?? '');
    if (!ID_RE.test(issueId)) return { posted: false, reason: 'bad-event' };

    // Read the setting without the forgiving fallback of loadConfig: if storage fails, stop.
    // Stored settings that fail validation also stop the run: a damaged value must not turn the note on.
    const { config, errors } = normaliseConfig(await storage.get(CONFIG_KEY));
    if (Object.keys(errors).length > 0) return { posted: false, reason: 'bad-settings' };
    if (!config.autoTriage) return { posted: false, reason: 'off' };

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

    // Events are delivered at least once. The first delivery wins; claims expire (see forge.js).
    // Claimed only once the ticket is known to be in scope, so a ticket with no asset writes nothing.
    if (!(await claim(`${CLAIM_PREFIX}${issueId}`))) return { posted: false, reason: 'duplicate' };

    const repeat = await repeatFailure(config, { id: issueId, key: raw.key, assetId, created }, projectKey, projectId);
    let procedure = false;
    try {
      procedure = await procedureMatches(config, summary, description);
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
