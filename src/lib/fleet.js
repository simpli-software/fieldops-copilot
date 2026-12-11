// Fleet health page back end: the assets in one project ranked by tickets in the repeat window.
// rankAssets is pure. createFleetApi runs as the signed-in user only (Jira enforces what they can
// see), reads settings and nothing else from storage, and returns tags, counts, flags, the latest
// ticket's key and date, and the time-between-failures text. Never ticket text.
import { adfToText, describeTicketInterval, extractAssetIds, meanDaysBetween, PROJECT_KEY_RE } from './matcher.js';
import { loadConfig } from './config.js';
import { issueList, json, JSON_HEADERS } from './http.js';
import { InputError } from './service.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const PAGE_SIZE = 100;
export const MAX_TICKETS = 200;
export const MAX_ASSETS = 50;
const NO_PROJECT = 'Could not tell which project this page is open in. Open Fleet health from a project and try again.';

/**
 * issues: [{ key, summary, description (plain text), created }]. Tags come only from each ticket's
 * own summary and description; a ticket naming two assets counts for both. Ranked by tickets in
 * the window, then most recent ticket, then tag. `truncated` means the list is only the newest
 * tickets, so counts inside the window can be too low (a repeat flag can be missed) and no
 * time-between-failures figure is given.
 */
export function rankAssets(issues, nowMs, { prefixes, windowDays, threshold, truncated = false, maxAssets = MAX_ASSETS }) {
  const since = nowMs - windowDays * DAY_MS;
  const byAsset = new Map();
  for (const issue of issues) {
    const createdMs = Date.parse(issue.created);
    if (!Number.isFinite(createdMs)) continue;
    for (const tag of extractAssetIds(prefixes, issue.summary, issue.description)) {
      if (!byAsset.has(tag)) byAsset.set(tag, []);
      byAsset.get(tag).push({ key: issue.key, created: issue.created, createdMs });
    }
  }
  const rows = [...byAsset].map(([assetId, tickets]) => {
    const latest = tickets.reduce((a, b) => (b.createdMs > a.createdMs || (b.createdMs === a.createdMs && String(b.key) < String(a.key)) ? b : a));
    const ticketsInWindow = tickets.filter((t) => t.createdMs >= since).length;
    return {
      assetId,
      ticketsInWindow,
      repeatFailure: ticketsInWindow >= threshold,
      latestKey: latest.key,
      latestCreated: latest.created,
      latestMs: latest.createdMs,
      ticketIntervalText: truncated ? null : describeTicketInterval(meanDaysBetween(tickets.map((t) => t.created)), tickets.length),
    };
  });
  rows.sort((a, b) => b.ticketsInWindow - a.ticketsInWindow || b.latestMs - a.latestMs || a.assetId.localeCompare(b.assetId));
  return {
    totalAssets: rows.length,
    assetsCapped: rows.length > maxAssets,
    assets: rows.slice(0, maxAssets).map(({ latestMs, ...row }) => row),
  };
}

/** deps: requestJira (run as the signed-in user), route, storage (settings only), now(). */
export function createFleetApi({ requestJira, route, storage, now = () => Date.now() }) {
  async function search(jql, pageToken) {
    return json(
      await requestJira(route`/rest/api/3/search/jql`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ jql, fields: ['summary', 'description', 'created'], maxResults: PAGE_SIZE, ...(pageToken ? { nextPageToken: pageToken } : {}) }),
      }),
      'Jira search',
    );
  }

  async function getFleet({ projectKey }) {
    if (typeof projectKey !== 'string' || !PROJECT_KEY_RE.test(projectKey)) throw new InputError(NO_PROJECT);
    const jql = `project = "${projectKey}" ORDER BY created DESC`;
    const first = await search(jql);
    let raw = issueList(first, 'Jira search');
    let truncated = false;
    if (first.nextPageToken) {
      const second = await search(jql, first.nextPageToken);
      raw = raw.concat(issueList(second, 'Jira search'));
      truncated = Boolean(second.nextPageToken);
    }
    if (raw.length > MAX_TICKETS) truncated = true;
    raw = raw.slice(0, MAX_TICKETS);
    const { assetPrefixes, repeatWindowDays, repeatThreshold } = await loadConfig(storage);
    const issues = raw.map((i) => ({
      key: i.key,
      summary: i.fields?.summary ?? '',
      description: adfToText(i.fields?.description),
      created: i.fields?.created,
    }));
    const ranked = rankAssets(issues, now(), { prefixes: assetPrefixes, windowDays: repeatWindowDays, threshold: repeatThreshold, truncated });
    return { projectKey, windowDays: repeatWindowDays, threshold: repeatThreshold, ticketsScanned: issues.length, truncated, ...ranked };
  }

  return { getFleet };
}
