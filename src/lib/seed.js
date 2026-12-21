// One-click demo data. Runs as the signed-in administrator (every request goes through the
// user's own session) and only from the settings page resolver. Safe to run again: an item
// that already exists is skipped, and an item that exists without its technician comment or
// labels is completed. The app only ever completes a page it created (the id is in its
// record, or the page carries the oldhand-demo label); any other page with the same title is
// left untouched. Search is eventually consistent, so every item is looked up first by the id in
// a small record in app storage (a direct GET), then by search. The record holds ids and keys
// only. Work is bounded. Worst case after the admin check: 26 Jira and Confluence calls
// (1 issue type lookup; per ticket a GET, a search, a create and, for 2 of the 4, a comment;
// per page a GET, a search, a create and a label call; one space lookup for the pages, or two
// when the key is typed in lower case and the first finds nothing: 25 for a key in upper
// case), plus 2 storage reads and
// at most 12 storage writes. Two invocations at the very same instant can still both create
// (no lock).
import { adf, DEMO_LABEL, sops, tickets } from './demo-data.js';
import { SPACE_RE } from './config.js';
import { isConsentError } from './errors.js';
import { adfToText, isValidIssueKey } from './matcher.js';
import { issueList, list } from './http.js';
import { InputError } from './service.js';

const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{1,254}$/;
const PAGE_ID_RE = /^\d{1,18}$/;
const NO_SPACE = 'That Confluence space was not found, or you cannot see it. No page was created.';
const LEFT_ALONE = 'A page with this title already exists in this space and was not created by Old Hand. It was left unchanged. If this page came from an earlier demo load, add the label oldhand-demo to it and run again.';
const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

// Status only: never echo response bodies, they can hold customer data.
class StatusError extends Error {
  constructor(what, status) {
    super(`${what} failed with HTTP ${status}`);
    this.status = status;
  }
}

const body = async (res, what) => {
  if (!res.ok) throw new StatusError(what, res.status);
  return res.status === 204 ? null : res.json();
};

const once = (fn) => {
  let p;
  return () => (p ??= fn());
};

const reasonOf = (err) => (Number.isInteger(err?.status) ? `HTTP ${err.status}` : 'request failed');
const jqlQuote = (s) => s.replace(/["\\]/g, ' ');

/** Relative product link for a Confluence page, never an absolute or protocol-relative URL. */
const pageLink = (id, webui) =>
  typeof webui === 'string' && /^\/[^/\\]/.test(webui) ? `/wiki${webui}` : `/wiki/pages/viewpage.action?pageId=${id}`;

export function validateSeedInput({ projectKey, spaceKey } = {}) {
  const project = typeof projectKey === 'string' ? projectKey.trim().toUpperCase() : '';
  const space = typeof spaceKey === 'string' ? spaceKey.trim() : '';
  if (!PROJECT_KEY_RE.test(project)) {
    throw new InputError('Enter the Jira project key, for example FLEET: capital letters, digits and underscores.');
  }
  if (!SPACE_RE.test(space)) {
    throw new InputError('Enter the Confluence space key, for example OPS: letters and digits only.');
  }
  return { projectKey: project, spaceKey: space };
}

// What the seed created, by demo ref: ids and keys only, never titles or content. A storage
// failure never fails the seed: the item falls back to the search path.
function ledger(storage, storageKey, refs, valid) {
  const data = {};
  const warn = (op) => console.error(`Old Hand demo record ${op} failed`);
  const save = async () => {
    try {
      await storage.set(storageKey, data);
    } catch {
      warn('write');
    }
  };
  return {
    async load() {
      try {
        const stored = await storage.get(storageKey);
        for (const ref of refs) if (valid(stored?.[ref])) data[ref] = stored[ref];
      } catch {
        warn('read');
      }
    },
    get: (ref) => data[ref],
    put: (ref, value) => { data[ref] = value; return save(); },
    drop: (ref) => { delete data[ref]; return save(); },
  };
}

export function createSeeder({ requestJira, requestConfluence, route, storage }) {
  async function pickIssueType(projectKey) {
    let data;
    try {
      data = await body(await requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`), 'Issue type lookup');
    } catch (err) {
      if (err?.status === 404 || err?.status === 403) {
        throw new InputError('That Jira project was not found, or you cannot create issues in it.');
      }
      throw err;
    }
    const types = data?.issueTypes ?? data?.values ?? [];
    const type = types.find((t) => t && t.subtask !== true && /^\d{1,18}$/.test(String(t.id)));
    if (!type) throw new InputError('That project has no issue type the demo tickets can use. Pick another project.');
    return String(type.id);
  }

  async function seedTicket(t, { projectKey, issueTypeId, record }) {
    let existing = null;
    const stored = record.get(t.ref);
    if (stored) {
      const res = await requestJira(route`/rest/api/3/issue/${stored}?fields=summary,comment,project`);
      const found = res.status === 404 ? null : await body(res, 'Ticket lookup');
      // A stored key that now points into another project is not the app's ticket: drop it, never write to it.
      if (found?.fields?.project?.key === projectKey) existing = { key: stored, fields: found.fields };
      else await record.drop(t.ref);
    }
    if (!existing) {
      const found = await body(
        await requestJira(route`/rest/api/3/search/jql`, {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({
            jql: `project = "${projectKey}" AND labels = "${DEMO_LABEL}" AND summary ~ "\\"${jqlQuote(t.summary)}\\""`,
            fields: ['summary', 'comment'],
            maxResults: 10,
          }),
        }),
        'Jira search',
      );
      existing = issueList(found, 'Jira search').find((i) => i.fields?.summary === t.summary) ?? null;
      if (existing && !isValidIssueKey(existing.key)) throw new StatusError('Jira search', 502);
    }
    let key = existing?.key;
    let status = 'skipped';
    let needsNote = false;
    if (existing) {
      const notes = (existing.fields?.comment?.comments ?? []).map((c) => adfToText(c.body));
      needsNote = Boolean(t.techNote) && !notes.some((n) => n.includes(t.techNote));
    } else {
      const created = await body(
        await requestJira(route`/rest/api/3/issue`, {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({
            fields: {
              project: { key: projectKey },
              issuetype: { id: issueTypeId },
              summary: t.summary,
              description: adf(t.description),
              labels: [DEMO_LABEL],
            },
          }),
        }),
        'Ticket create',
      );
      if (!isValidIssueKey(created?.key)) throw new StatusError('Ticket create', 502);
      key = created.key;
      status = 'created';
      await record.put(t.ref, key);
      needsNote = Boolean(t.techNote);
    }
    if (needsNote) {
      try {
        await body(
          await requestJira(route`/rest/api/3/issue/${key}/comment`, {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ body: adf(t.techNote) }),
          }),
          'Comment create',
        );
        if (status === 'skipped') status = 'completed';
      } catch (err) {
        if (isConsentError(err)) throw err;
        return { kind: 'ticket', ref: t.ref, title: t.summary, status: 'failed', key, link: `/browse/${key}`, reason: `ticket exists, technician comment not added (${reasonOf(err)})` };
      }
    }
    return { kind: 'ticket', ref: t.ref, title: t.summary, status, key, link: `/browse/${key}` };
  }

  // The space key as typed, turned into the space id the page calls use. null when no such space.
  // Whether the reference's `keys` filter is case sensitive is unknown: the key is tried as typed
  // and, when that finds nothing and the upper case form differs, once more in upper case.
  async function lookupSpace(spaceKey) {
    let space;
    for (const key of new Set([spaceKey, spaceKey.toUpperCase()])) {
      const found = await body(await requestConfluence(route`/wiki/api/v2/spaces?keys=${key}&limit=250`), 'Space lookup');
      space = list(found, 'results', 'Space lookup').find((x) => x?.key?.toLowerCase() === spaceKey.toLowerCase());
      if (space) break;
    }
    if (!space) return null;
    if (typeof space.id !== 'string' || space.id === '') throw new StatusError('Space lookup', 502);
    return space.id;
  }

  async function seedPage(s, { spaceKey, spaceId, record, slot }) {
    let existing = null;
    const stored = record.get(slot);
    const space = await spaceId();
    if (space === null) return { kind: 'page', ref: s.title, title: s.title, status: 'failed', reason: NO_SPACE };
    if (stored) {
      const res = await requestConfluence(route`/wiki/api/v2/pages/${stored}?include-labels=true`);
      const page = res.status === 404 ? null : await body(res, 'Page lookup');
      if (res.status !== 404 && !(page && typeof page.status === 'string' && typeof page.spaceId === 'string')) throw new StatusError('Page lookup', 502);
      // Current, and in this space (this call only ever returns pages): anything else is not
      // the app's page (never written to).
      const ours = page && page.spaceId === space && page.status === 'current';
      if (!ours) await record.drop(slot);
      else existing = { ...page, id: stored, metadata: { labels: { results: page.labels === undefined ? [] : list(page.labels, 'results', 'Page lookup') } } };
    }
    if (!existing) {
      const cql = `space = "${spaceKey}" AND type = page AND title = "${s.title.replace(/"/g, '')}"`;
      const found = await body(
        await requestConfluence(route`/wiki/rest/api/content/search?cql=${cql}&limit=1&expand=metadata.labels`),
        'Confluence search',
      );
      existing = list(found, 'results', 'Confluence search')[0] ?? null;
      if (existing && !PAGE_ID_RE.test(String(existing.id))) throw new StatusError('Confluence search', 502);
      // A page with this title that the app did not create: no label call, no create.
      if (existing && !(existing.metadata?.labels?.results ?? []).some((l) => l.name === DEMO_LABEL)) {
        return { kind: 'page', ref: s.title, title: s.title, status: 'untouched', reason: LEFT_ALONE };
      }
    }
    let id;
    let link;
    let status = 'skipped';
    let have = [];
    if (existing) {
      id = String(existing.id);
      link = pageLink(id, existing._links?.webui);
      have = (existing.metadata?.labels?.results ?? []).map((l) => l.name);
    } else {
      const page = await body(
        await requestConfluence(route`/wiki/api/v2/pages`, {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({
            spaceId: space,
            status: 'current',
            title: s.title,
            body: { representation: 'storage', value: s.body },
          }),
        }),
        'Page create',
      );
      if (!PAGE_ID_RE.test(String(page?.id))) throw new StatusError('Page create', 502);
      id = String(page.id);
      link = pageLink(id, page._links?.webui);
      status = 'created';
      await record.put(slot, id);
    }
    const missing = s.labels.filter((l) => !have.includes(l));
    if (missing.length > 0) {
      try {
        await body(
          await requestConfluence(route`/wiki/rest/api/content/${id}/label`, {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify(missing.map((name) => ({ prefix: 'global', name }))),
          }),
          'Label create',
        );
        if (status === 'skipped') status = 'completed';
      } catch (err) {
        if (isConsentError(err)) throw err;
        return { kind: 'page', ref: s.title, title: s.title, status: 'failed', link, reason: `page exists, labels not added (${reasonOf(err)})` };
      }
    }
    return { kind: 'page', ref: s.title, title: s.title, status, link };
  }

  // One item must not stop the others. The consent error is the exception: the platform needs it.
  async function guarded(item, fn) {
    try {
      return await fn();
    } catch (err) {
      if (isConsentError(err)) throw err;
      console.error(`Old Hand demo data item failed: ${err?.name ?? 'Error'} ${reasonOf(err)}`);
      const reason = item.kind === 'page' && err?.status === 403 ? `${reasonOf(err)}: you do not have permission to add pages in this space` : reasonOf(err);
      return { kind: item.kind, ref: item.ref, title: item.title, status: 'failed', reason };
    }
  }

  async function seedDemo(input) {
    const { projectKey, spaceKey } = validateSeedInput(input);
    const issueTypeId = await pickIssueType(projectKey);
    // Tickets run in order (the older breakdowns first); pages run beside them. Each track
    // has its own record key, so the two never overwrite each other.
    const ticketTrack = async () => {
      const record = ledger(storage, `oldhand-demo-seed:jira:${projectKey}`, tickets.map((t) => t.ref), (v) => isValidIssueKey(v));
      await record.load();
      const out = [];
      for (const t of tickets) out.push(await guarded({ kind: 'ticket', ref: t.ref, title: t.summary }, () => seedTicket(t, { projectKey, issueTypeId, record })));
      return out;
    };
    const pageTrack = async () => {
      const spaceId = once(() => lookupSpace(spaceKey));
      const record = ledger(storage, `oldhand-demo-seed:confluence:${spaceKey.replace('~', '_')}`, sops.map((_, i) => `page-${i}`), (v) => typeof v === 'string' && PAGE_ID_RE.test(v));
      await record.load();
      const out = [];
      for (const [i, s] of sops.entries()) {
        out.push(await guarded({ kind: 'page', ref: s.title, title: s.title }, () => seedPage(s, { spaceKey, spaceId, record, slot: `page-${i}` })));
      }
      return out;
    };
    const [ticketItems, pageItems] = await Promise.all([ticketTrack(), pageTrack()]);
    const items = [...ticketItems, ...pageItems];
    const keyOf = (ref) => ticketItems.find((i) => i.ref === ref && i.key)?.key ?? null;
    return {
      items,
      failed: items.filter((i) => i.status === 'failed').length,
      demoTickets: { forklift: keyOf('demo-forklift'), bus: keyOf('demo-bus') },
    };
  }

  return { seedDemo };
}
