#!/usr/bin/env node
// Seeds the Old Hand demo: 4 fleet/equipment tickets in a Jira or JSM project and
// 2 repair SOP pages in a Confluence space. Safe to re-run: existing items (matched by
// summary/title) are skipped.
//
// Env:
//   ATLASSIAN_SITE        e.g. your-site.atlassian.net (no https://)
//   ATLASSIAN_EMAIL       Atlassian account email for the API token
//   ATLASSIAN_API_TOKEN   https://id.atlassian.com/manage-profile/security/api-tokens
//   JIRA_PROJECT_KEY      e.g. FLEET
//   JIRA_ISSUE_TYPE       optional, default "Task" (JSM projects: use a request issue type such as "[System] Incident")
//   CONFLUENCE_SPACE_KEY  e.g. OPS
// Flags: --dry-run prints the plan without calling Atlassian.

import { adf, DEMO_LABEL, sops, tickets } from '../src/lib/demo-data.js';

const dryRun = process.argv.includes('--dry-run');
const env = (k, fallback) => {
  const v = process.env[k] ?? fallback;
  if (!v && !dryRun) {
    console.error(`Missing ${k}. See the header of scripts/seed-demo.mjs.`);
    process.exit(2);
  }
  return v;
};

const site = env('ATLASSIAN_SITE')?.replace(/^https?:\/\//, '').replace(/\/+$/, '');
const email = env('ATLASSIAN_EMAIL');
const token = env('ATLASSIAN_API_TOKEN');
const projectKey = env('JIRA_PROJECT_KEY', dryRun ? 'FLEET' : undefined);
const issueType = env('JIRA_ISSUE_TYPE', 'Task');
const spaceKey = env('CONFLUENCE_SPACE_KEY', dryRun ? 'OPS' : undefined);

if (!dryRun && !/^[a-z0-9-]+\.atlassian\.net$/i.test(site)) {
  console.error('ATLASSIAN_SITE must look like your-site.atlassian.net');
  process.exit(2);
}

const auth = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;

async function api(method, path, body) {
  const res = await fetch(`https://${site}${path}`, {
    method,
    headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    // Status and path only; never print the token or response bodies.
    throw new Error(`${method} ${path.split('?')[0]} failed with HTTP ${res.status}`);
  }
  return res.status === 204 ? null : res.json();
}

const jqlQuote = (s) => s.replace(/["\\]/g, ' ');

async function findIssue(summary) {
  const data = await api('POST', '/rest/api/3/search/jql', {
    jql: `project = "${projectKey}" AND labels = "${DEMO_LABEL}" AND summary ~ "\\"${jqlQuote(summary)}\\""`,
    fields: ['summary'],
    maxResults: 10,
  });
  return (data.issues ?? []).find((i) => i.fields.summary === summary) ?? null;
}

async function seedTickets() {
  const keys = {};
  for (const t of tickets) {
    if (dryRun) {
      console.log(`[dry-run] issue: ${t.summary}${t.techNote ? ' (+ technician comment)' : ''}`);
      continue;
    }
    const existing = await findIssue(t.summary);
    if (existing) {
      console.log(`skip  ${existing.key}  ${t.summary}`);
      keys[t.ref] = existing.key;
      continue;
    }
    const created = await api('POST', '/rest/api/3/issue', {
      fields: {
        project: { key: projectKey },
        issuetype: { name: issueType },
        summary: t.summary,
        description: adf(t.description),
        labels: [DEMO_LABEL],
      },
    });
    keys[t.ref] = created.key;
    if (t.techNote) await api('POST', `/rest/api/3/issue/${created.key}/comment`, { body: adf(t.techNote) });
    console.log(`made  ${created.key}  ${t.summary}`);
  }
  return keys;
}

// The page create takes a space id, not a key (v2 reference: GET /wiki/api/v2/spaces?keys=).
// The key is tried as typed, then once in upper case, and the result's key must match it.
async function spaceIdOf(key) {
  for (const k of new Set([key, key.toUpperCase()])) {
    const found = await api('GET', `/wiki/api/v2/spaces?keys=${encodeURIComponent(k)}&limit=250`);
    if (!Array.isArray(found?.results)) throw new Error('GET /wiki/api/v2/spaces returned an unexpected reply');
    const space = found.results.find((x) => x?.key?.toLowerCase() === key.toLowerCase());
    if (space) {
      if (typeof space.id !== 'string' || space.id === '') throw new Error('GET /wiki/api/v2/spaces returned an unexpected reply');
      return space.id;
    }
  }
  throw new Error('That Confluence space was not found, or you cannot see it.');
}

async function seedSops() {
  let spaceId;
  for (const s of sops) {
    if (dryRun) {
      console.log(`[dry-run] page: ${s.title} [${s.labels.join(', ')}]`);
      continue;
    }
    const cql = `space = "${spaceKey}" AND type = page AND title = "${s.title.replace(/"/g, '')}"`;
    const found = await api('GET', `/wiki/rest/api/content/search?cql=${encodeURIComponent(cql)}&limit=1`);
    if (found.results?.length) {
      console.log(`skip  page ${found.results[0].id}  ${s.title}`);
      continue;
    }
    spaceId ??= await spaceIdOf(spaceKey);
    const page = await api('POST', '/wiki/api/v2/pages', {
      spaceId,
      status: 'current',
      title: s.title,
      body: { representation: 'storage', value: s.body },
    });
    if (!/^\d{1,18}$/.test(String(page?.id))) throw new Error('POST /wiki/api/v2/pages returned an unexpected reply');
    await api('POST', `/wiki/rest/api/content/${page.id}/label`, s.labels.map((name) => ({ prefix: 'global', name })));
    console.log(`made  page ${page.id}  ${s.title}`);
  }
}

try {
  const keys = await seedTickets();
  await seedSops();
  if (!dryRun) {
    console.log(`\nDemo tickets: forklift ${keys['demo-forklift']}, bus ${keys['demo-bus']}.`);
    console.log('Confluence search indexing can take a minute before the SOPs show in the panel.');
  }
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
