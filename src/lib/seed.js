// One-click demo data. Runs as the signed-in administrator (every request goes through the
// user's own session) and only from the settings page resolver. Safe to run again: an item
// that already exists is skipped, and an item that exists without its technician comment or
// labels is completed. Work is bounded: 1 issue type lookup, then at most 4 tickets (a search,
// a create and a comment each) and 2 pages (a search, a create and a label call each).
import { adf, DEMO_LABEL, sops, tickets } from './demo-data.js';
import { SPACE_RE } from './config.js';
import { isConsentError } from './errors.js';
import { adfToText, isValidIssueKey } from './matcher.js';
import { InputError } from './service.js';

const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{1,254}$/;
const PAGE_ID_RE = /^\d{1,18}$/;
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

export function createSeeder({ requestJira, requestConfluence, route }) {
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

  async function seedTicket(t, { projectKey, issueTypeId }) {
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
    const existing = (found?.issues ?? []).find((i) => i.fields?.summary === t.summary && isValidIssueKey(i.key));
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

  async function seedPage(s, { spaceKey }) {
    const cql = `space = "${spaceKey}" AND type = page AND title = "${s.title.replace(/"/g, '')}"`;
    const found = await body(
      await requestConfluence(route`/wiki/rest/api/content/search?cql=${cql}&limit=1&expand=metadata.labels`),
      'Confluence search',
    );
    const existing = found?.results?.[0];
    let id;
    let link;
    let status = 'skipped';
    let have = [];
    if (existing && PAGE_ID_RE.test(String(existing.id))) {
      id = String(existing.id);
      link = pageLink(id, existing._links?.webui);
      have = (existing.metadata?.labels?.results ?? []).map((l) => l.name);
    } else {
      const page = await body(
        await requestConfluence(route`/wiki/rest/api/content`, {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({
            type: 'page',
            title: s.title,
            space: { key: spaceKey },
            body: { storage: { value: s.body, representation: 'storage' } },
          }),
        }),
        'Page create',
      );
      if (!PAGE_ID_RE.test(String(page?.id))) throw new StatusError('Page create', 502);
      id = String(page.id);
      link = pageLink(id, page._links?.webui);
      status = 'created';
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
      console.error(`FieldOps demo data item failed: ${err?.name ?? 'Error'} ${reasonOf(err)}`);
      return { kind: item.kind, ref: item.ref, title: item.title, status: 'failed', reason: reasonOf(err) };
    }
  }

  async function seedDemo(input) {
    const { projectKey, spaceKey } = validateSeedInput(input);
    const issueTypeId = await pickIssueType(projectKey);
    // Tickets run in order (the older breakdowns first); pages run beside them.
    const ticketTrack = async () => {
      const out = [];
      for (const t of tickets) out.push(await guarded({ kind: 'ticket', ref: t.ref, title: t.summary }, () => seedTicket(t, { projectKey, issueTypeId })));
      return out;
    };
    const pageTrack = async () => {
      const out = [];
      for (const s of sops) out.push(await guarded({ kind: 'page', ref: s.title, title: s.title }, () => seedPage(s, { spaceKey })));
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
