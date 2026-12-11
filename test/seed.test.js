// One-click demo data: bounded, idempotent, admin only, and every call made as the user.
import { describe, expect, it, vi } from 'vitest';
import { createAdminApi } from '../src/lib/admin.js';
import { sops, tickets } from '../src/lib/demo-data.js';
import { adfToText } from '../src/lib/matcher.js';
import { safely } from '../src/lib/errors.js';

const route = (strings, ...vals) => strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '');
const res = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const perm = (have) => res({ permissions: { ADMINISTER: { havePermission: have } } });
const consent = () => Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' });

// A tiny fake site. `fail(kind)` returns true to make that call return HTTP 500.
function site({ admin = true, types = [{ id: '10001', name: 'Task', subtask: false }], fail = () => false, throwOn = () => false } = {}) {
  const issues = []; // { key, summary, labels, comments }
  const pages = []; // { id, title, labels }
  const calls = [];
  const requestJira = vi.fn(async (path, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    const kind = path.includes('mypermissions') ? 'perm' : path.includes('createmeta') ? 'meta' : path.includes('search/jql') ? 'search' : path.endsWith('/comment') ? 'comment' : 'create';
    calls.push(['jira', kind]);
    if (throwOn(kind)) throw consent();
    if (kind === 'perm') return perm(admin);
    if (fail(kind)) return res({}, 500);
    if (kind === 'meta') return res({ issueTypes: types });
    if (kind === 'search') {
      const m = /summary ~ "\\"(.*)\\""/.exec(body.jql);
      return res({ issues: issues.filter((i) => i.summary === m[1]).map((i) => ({ key: i.key, fields: { summary: i.summary, comment: { comments: i.comments.map((t) => ({ body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] } })) } } })) });
    }
    if (kind === 'create') {
      const f = body.fields;
      const issue = { key: `FLEET-${issues.length + 1}`, summary: f.summary, labels: f.labels, issuetype: f.issuetype, comments: [] };
      issues.push(issue);
      return res({ key: issue.key });
    }
    const key = /issue\/([^/]+)\/comment/.exec(path)[1];
    issues.find((i) => i.key === key).comments.push(adfToText(body.body).trim());
    return res({});
  });
  const requestConfluence = vi.fn(async (path, init) => {
    const kind = path.includes('/label') ? 'label' : path.includes('content/search') ? 'psearch' : 'pcreate';
    calls.push(['confluence', kind]);
    if (throwOn(kind)) throw consent();
    if (fail(kind)) return res({}, 500);
    if (kind === 'psearch') {
      const t = /title%20%3D%20%22(.*?)%22/.exec(path)?.[1];
      const found = pages.filter((p) => encodeURIComponent(p.title).replace(/%20/g, '%20') === t || p.title === decodeURIComponent(t ?? ''));
      return res({ results: found.map((p) => ({ id: p.id, _links: { webui: `/spaces/OPS/pages/${p.id}/x` }, metadata: { labels: { results: p.labels.map((name) => ({ name })) } } })) });
    }
    if (kind === 'pcreate') {
      const b = JSON.parse(init.body);
      const page = { id: String(100 + pages.length), title: b.title, labels: [] };
      pages.push(page);
      return res({ id: page.id, _links: { webui: `/spaces/OPS/pages/${page.id}/x` } });
    }
    const id = /content\/(\d+)\/label/.exec(path)[1];
    pages.find((p) => p.id === id).labels.push(...JSON.parse(init.body).map((l) => l.name));
    return res({});
  });
  const storage = { get: vi.fn(), set: vi.fn(), delete: vi.fn(), listPrefix: vi.fn() };
  const api = createAdminApi({ requestJira, requestConfluence, route, storage });
  const writes = () => calls.filter(([, k]) => ['create', 'comment', 'pcreate', 'label'].includes(k)).length;
  return { api, issues, pages, calls, requestJira, requestConfluence, storage, writes };
}
const GOOD = { projectKey: 'FLEET', spaceKey: 'OPS' };

describe('seedDemo', () => {
  it('creates 4 labelled tickets, 2 labelled pages, and reports the two demo ticket keys', async () => {
    const s = site();
    const r = await s.api.seedDemo(GOOD);
    expect(r.items.map((i) => i.status)).toEqual(Array(6).fill('created'));
    expect(r.failed).toBe(0);
    expect(s.issues).toHaveLength(4);
    expect(s.issues.every((i) => i.labels.includes('fieldops-demo'))).toBe(true);
    expect(s.pages.map((p) => p.labels)).toEqual(sops.map((x) => x.labels));
    expect(r.demoTickets).toEqual({ forklift: 'FLEET-3', bus: 'FLEET-4' });
    expect(r.items.filter((i) => i.kind === 'ticket').map((i) => i.link)).toEqual(['/browse/FLEET-1', '/browse/FLEET-2', '/browse/FLEET-3', '/browse/FLEET-4']);
    expect(r.items.find((i) => i.kind === 'page').link).toBe('/wiki/spaces/OPS/pages/100/x');
    expect(s.issues[0].comments).toEqual([tickets[0].techNote]);
    expect(s.issues[2].comments).toEqual([]);
  });

  it('a second run creates nothing and reports everything as already there', async () => {
    const s = site();
    await s.api.seedDemo(GOOD);
    const before = s.writes();
    const r = await s.api.seedDemo(GOOD);
    expect(s.writes()).toBe(before);
    expect(r.items.map((i) => i.status)).toEqual(Array(6).fill('skipped'));
    expect(r.demoTickets).toEqual({ forklift: 'FLEET-3', bus: 'FLEET-4' });
    expect(s.issues).toHaveLength(4);
    expect(s.pages).toHaveLength(2);
  });

  it('uses a bounded number of calls', async () => {
    const s = site();
    await s.api.seedDemo(GOOD);
    expect(s.calls.length).toBeLessThanOrEqual(20);
  });

  it('reports a partial failure, and a second run finishes the job without duplicates', async () => {
    let broken = true;
    const s = site({ fail: (kind) => broken && (kind === 'pcreate' || kind === 'comment') });
    const first = await s.api.seedDemo(GOOD);
    const byStatus = (r, st) => r.items.filter((i) => i.status === st).length;
    expect(byStatus(first, 'failed')).toBe(4); // 2 comments, 2 pages
    expect(byStatus(first, 'created')).toBe(2); // the two tickets without a technician comment
    expect(first.failed).toBe(4);
    expect(first.items.find((i) => i.status === 'failed' && i.kind === 'ticket').key).toBe('FLEET-1');
    expect(JSON.stringify(first)).not.toContain('Hydraulic'); // statuses only, never response bodies
    broken = false;
    const second = await s.api.seedDemo(GOOD);
    expect(second.failed).toBe(0);
    expect(second.items.map((i) => i.status)).toEqual(['completed', 'completed', 'skipped', 'skipped', 'created', 'created']);
    expect(s.issues).toHaveLength(4);
    expect(s.pages).toHaveLength(2);
    expect(s.issues[0].comments).toEqual([tickets[0].techNote]);
    const third = await s.api.seedDemo(GOOD);
    expect(third.items.map((i) => i.status)).toEqual(Array(6).fill('skipped'));
    expect(s.issues[0].comments).toHaveLength(1);
  });

  it('a page created without its labels gets them on the next run', async () => {
    let broken = true;
    const s = site({ fail: (kind) => broken && kind === 'label' });
    const first = await s.api.seedDemo(GOOD);
    expect(first.items.filter((i) => i.kind === 'page').map((i) => i.status)).toEqual(['failed', 'failed']);
    broken = false;
    const second = await s.api.seedDemo(GOOD);
    expect(second.items.filter((i) => i.kind === 'page').map((i) => i.status)).toEqual(['completed', 'completed']);
    expect(s.pages).toHaveLength(2);
    expect(s.pages.map((p) => p.labels)).toEqual(sops.map((x) => x.labels));
  });

  it('a failed ticket does not stop the others', async () => {
    const s = site({ fail: (kind) => kind === 'create' });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await s.api.seedDemo(GOOD);
    log.mockRestore();
    expect(r.items.filter((i) => i.kind === 'ticket').every((i) => i.status === 'failed')).toBe(true);
    expect(r.items.filter((i) => i.kind === 'page').every((i) => i.status === 'created')).toBe(true);
    expect(r.demoTickets).toEqual({ forklift: null, bus: null });
  });
});

describe('seedDemo issue type', () => {
  it('uses the first type that is not a subtask', async () => {
    const s = site({ types: [{ id: '10002', name: 'Sub-task', subtask: true }, { id: '10003', name: 'Bug', subtask: false }, { id: '10004', name: 'Task', subtask: false }] });
    await s.api.seedDemo(GOOD);
    expect(s.issues.every((i) => i.issuetype.id === '10003')).toBe(true);
  });

  it('refuses a project with only subtask types, before creating anything', async () => {
    const s = site({ types: [{ id: '10002', name: 'Sub-task', subtask: true }] });
    await expect(s.api.seedDemo(GOOD)).rejects.toThrow(/no issue type/);
    expect(s.writes()).toBe(0);
    expect(s.requestConfluence).not.toHaveBeenCalled();
  });

  it('refuses a project with no types or one that cannot be read', async () => {
    const a = site({ types: [] });
    await expect(a.api.seedDemo(GOOD)).rejects.toThrow(/no issue type/);
    const b = site({ fail: (k) => k === 'meta' });
    await expect(b.api.seedDemo(GOOD)).rejects.toThrow(/Issue type lookup failed with HTTP 500/);
    expect(a.writes() + b.writes()).toBe(0);
  });
});

describe('seedDemo input and access', () => {
  const BAD = [
    { projectKey: '', spaceKey: 'OPS' }, { projectKey: 'FLEET', spaceKey: '' },
    { projectKey: 'fleet" OR project is not EMPTY', spaceKey: 'OPS' }, { projectKey: 'FLEET/../x', spaceKey: 'OPS' },
    { projectKey: '1FLEET', spaceKey: 'OPS' }, { projectKey: 'FLEET', spaceKey: 'OPS" OR title ~ "x' },
    { projectKey: 'FLEET', spaceKey: 'OPS/..' }, { projectKey: 7, spaceKey: 'OPS' }, { projectKey: 'FLEET', spaceKey: null }, undefined,
  ];
  it.each(BAD.map((b, i) => [i, b]))('rejects invalid keys (case %i) before any create or search', async (_i, input) => {
    const s = site();
    await expect(s.api.seedDemo(input)).rejects.toThrow(/key/);
    expect(s.calls.filter(([, k]) => k !== 'perm')).toEqual([]);
  });

  it('accepts a lower case project key as its upper case form and a personal space key', async () => {
    const s = site();
    const r = await s.api.seedDemo({ projectKey: ' fleet ', spaceKey: '~abc123' });
    expect(r.failed).toBe(0);
    expect(s.requestJira.mock.calls.some(([p]) => p === '/rest/api/3/issue/createmeta/FLEET/issuetypes')).toBe(true);
  });

  it('refuses a non-admin with no create, no Confluence call and no storage call', async () => {
    const s = site({ admin: false });
    await expect(s.api.seedDemo(GOOD)).rejects.toThrow(/Only Jira administrators/);
    expect(s.calls).toEqual([['jira', 'perm']]);
    expect(s.requestConfluence).not.toHaveBeenCalled();
    expect(Object.values(s.storage).some((f) => f.mock.calls.length > 0)).toBe(false);
  });

  it('turns a refusal into the page message through safely()', async () => {
    const s = site({ admin: false });
    expect(await safely(() => s.api.seedDemo(GOOD))).toEqual({ error: expect.stringContaining('Only Jira administrators') });
  });

  it('rethrows the consent error unchanged, from the first call or from a later one', async () => {
    const a = site({ throwOn: (k) => k === 'perm' });
    await expect(a.api.seedDemo(GOOD)).rejects.toMatchObject({ name: 'NEEDS_AUTHENTICATION_ERR' });
    expect(a.writes()).toBe(0);
    const b = site({ throwOn: (k) => k === 'create' });
    await expect(safely(() => b.api.seedDemo(GOOD))).rejects.toMatchObject({ name: 'NEEDS_AUTHENTICATION_ERR' });
    const c = site({ throwOn: (k) => k === 'pcreate' });
    await expect(c.api.seedDemo(GOOD)).rejects.toMatchObject({ name: 'NEEDS_AUTHENTICATION_ERR' });
  });

  it('is not reachable from the panel resolver', async () => {
    const adminApi = { seedDemo: vi.fn(async () => ({})) };
    vi.resetModules();
    vi.doMock('../src/lib/forge.js', () => ({ serviceAsUser: () => ({}), adminApiAsUser: () => adminApi }));
    const panel = (await import('../src/resolvers/index.js')).handler;
    const admin = (await import('../src/resolvers/admin.js')).handler;
    await expect(Promise.resolve().then(() => panel({ call: { functionKey: 'seedDemo', payload: GOOD }, context: {} }, {}))).rejects.toThrow();
    expect(adminApi.seedDemo).not.toHaveBeenCalled();
    await admin({ call: { functionKey: 'seedDemo', payload: GOOD }, context: {} }, {});
    expect(adminApi.seedDemo).toHaveBeenCalledWith(GOOD);
    vi.doUnmock('../src/lib/forge.js');
  });

  it('is not an MCP action either', async () => {
    const { readFileSync } = await import('node:fs');
    expect(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8')).not.toMatch(/seedDemo|seed-demo/);
    const fs = await import('node:fs');
    for (const f of fs.readdirSync(new URL('../src/mcp/', import.meta.url))) {
      expect(readFileSync(new URL(`../src/mcp/${f}`, import.meta.url), 'utf8')).not.toMatch(/seedDemo|seed\.js/);
    }
  });
});
