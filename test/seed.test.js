// One-click demo data: bounded, idempotent, admin only, and every call made as the user.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAdminApi } from '../src/lib/admin.js';
import { sops, tickets } from '../src/lib/demo-data.js';
import { adfToText } from '../src/lib/matcher.js';
import { readFileSync } from 'node:fs';
import { safely } from '../src/lib/errors.js';

const route = (strings, ...vals) => strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '');
const res = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const perm = (have) => res({ permissions: { ADMINISTER: { havePermission: have } } });
const consent = () => Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' });

// A tiny fake site. `fail(kind)` returns true to make that call return HTTP 500. `lag` makes
// both searches return nothing (eventual consistency); a GET by id is always exact.
// `jiraSearch(summary)` / `pageSearch(title)` replace a search answer. `storageFail` breaks storage.
function site({ admin = true, types = [{ id: '10001', name: 'Task', subtask: false }], fail = () => false, throwOn = () => false, lag = false, jiraSearch = null, pageSearch = null, storageFail = {}, spaces = ['OPS', '~abc123'], spaceReply = null, pageGetReply, pageCreateReply } = {}) {
  const issues = []; // { key, summary, labels, comments }
  const pages = []; // { id, title, labels }
  const calls = [];
  const sent = []; // { kind, path, body }
  const store = new Map();
  const fieldsOf = (i) => ({ summary: i.summary, project: { key: i.project }, comment: { comments: i.comments.map((t) => ({ body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] } })) } });
  const requestJira = vi.fn(async (path, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    const kind = path.includes('mypermissions') ? 'perm' : path.includes('createmeta') ? 'meta' : path.includes('search/jql') ? 'search' : path.endsWith('/comment') ? 'comment' : /issue\/[^/]+\?/.test(path) ? 'iget' : 'create';
    calls.push(['jira', kind]);
    sent.push({ kind, path, body });
    if (throwOn(kind)) throw consent();
    if (kind === 'perm') return perm(admin);
    if (fail(kind)) return res({}, 500);
    if (kind === 'meta') return res({ issueTypes: types });
    if (kind === 'search') {
      const m = /summary ~ "\\"(.*)\\""/.exec(body.jql);
      if (jiraSearch) return res(jiraSearch(m[1]));
      if (lag) return res({ issues: [] });
      const proj = /project = "([^"]*)"/.exec(body.jql)[1];
      return res({ issues: issues.filter((i) => i.summary === m[1] && i.project === proj).map((i) => ({ id: i.key.replace(/\D/g, ''), key: i.key, fields: fieldsOf(i) })) });
    }
    if (kind === 'iget') {
      const key = decodeURIComponent(/issue\/([^/?]+)/.exec(path)[1]);
      const issue = issues.find((i) => i.key === key);
      return issue ? res({ key, fields: fieldsOf(issue) }) : res({}, 404);
    }
    if (kind === 'create') {
      const f = body.fields;
      const issue = { key: `FLEET-${issues.length + 1}`, project: f.project.key, summary: f.summary, labels: f.labels, issuetype: f.issuetype, comments: [] };
      issues.push(issue);
      return res({ key: issue.key });
    }
    const key = /issue\/([^/]+)\/comment/.exec(path)[1];
    issues.find((i) => i.key === key).comments.push(adfToText(body.body).trim());
    return res({});
  });
  const requestConfluence = vi.fn(async (path, init) => {
    const kind = path.includes('/label') ? 'label' : path.includes('content/search') ? 'psearch' : path.includes('/wiki/api/v2/spaces') ? 'space' : /\/wiki\/api\/v2\/pages\/\d+/.test(path) ? 'pget' : 'pcreate';
    calls.push(['confluence', kind]);
    sent.push({ kind, path, body: init?.body ? JSON.parse(init.body) : null });
    if (throwOn(kind)) throw consent();
    if (fail(kind)) return res({}, 500);
    if (kind === 'space') {
      if (spaceReply) return res(spaceReply);
      // The `keys` filter is case SENSITIVE here, the worst case the reference leaves open.
      const key = decodeURIComponent(/keys=([^&]*)/.exec(path)[1]);
      return res({ results: spaces.includes(key) ? [{ id: `sp-${key}`, key, name: 'A space' }] : [] });
    }
    if (kind === 'pget') {
      const id = /pages\/(\d+)/.exec(path)[1];
      const page = pages.find((p) => p.id === id);
      if (pageGetReply !== undefined && page) return res(pageGetReply);
      // The v2 call only ever returns pages: a blog post's id is a 404.
      return page && (page.type ?? 'page') === 'page' ? res({ id, title: page.title, status: page.status ?? 'current', spaceId: `sp-${page.space ?? 'OPS'}`, labels: { results: page.labels.map((name) => ({ id: '9', name, prefix: 'global' })) }, _links: { webui: `/spaces/OPS/pages/${id}/x` } }) : res({}, 404);
    }
    if (kind === 'psearch') {
      const t = /title%20%3D%20%22(.*?)%22/.exec(path)?.[1];
      if (pageSearch) return res(pageSearch(decodeURIComponent(t)));
      if (lag) return res({ results: [] });
      const sp = /space%20%3D%20%22(.*?)%22/.exec(path)?.[1];
      const found = pages.filter((p) => (p.space ?? 'OPS') === sp && (p.type ?? 'page') === 'page' && (p.status ?? 'current') === 'current' && (encodeURIComponent(p.title).replace(/%20/g, '%20') === t || p.title === decodeURIComponent(t ?? '')));
      return res({ results: found.map((p) => ({ id: p.id, _links: { webui: `/spaces/OPS/pages/${p.id}/x` }, metadata: { labels: { results: p.labels.map((name) => ({ name })) } } })) });
    }
    if (kind === 'pcreate') {
      const b = JSON.parse(init.body);
      if (pageCreateReply !== undefined) return res(pageCreateReply);
      const page = { id: String(100 + pages.length), title: b.title, labels: [], space: b.spaceId.slice(3) };
      pages.push(page);
      return res({ id: page.id, _links: { webui: `/spaces/OPS/pages/${page.id}/x` } });
    }
    const id = /content\/(\d+)\/label/.exec(path)[1];
    pages.find((p) => p.id === id).labels.push(...JSON.parse(init.body).map((l) => l.name));
    return res({});
  });
  const storage = {
    get: vi.fn(async (k) => { if (storageFail.get) throw new Error('storage down'); return store.get(k); }),
    set: vi.fn(async (k, v) => { if (storageFail.set) throw new Error('storage down'); store.set(k, structuredClone(v)); }),
    delete: vi.fn(),
    listPrefix: vi.fn(),
  };
  const api = createAdminApi({ requestJira, requestConfluence, route, storage });
  const writes = () => calls.filter(([, k]) => ['create', 'comment', 'pcreate', 'label'].includes(k)).length;
  return { api, issues, pages, calls, sent, store, requestJira, requestConfluence, storage, writes };
}
const GOOD = { projectKey: 'FLEET', spaceKey: 'OPS' };

describe('seedDemo', () => {
  it('creates 4 labelled tickets, 2 labelled pages, and reports the two demo ticket keys', async () => {
    const s = site();
    const r = await s.api.seedDemo(GOOD);
    expect(r.items.map((i) => i.status)).toEqual(Array(6).fill('created'));
    expect(r.failed).toBe(0);
    expect(s.issues).toHaveLength(4);
    expect(s.issues.every((i) => i.labels.includes('oldhand-demo'))).toBe(true);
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

  it('uses a fixed small number of calls, 25 at the worst (every stored id gone, everything recreated)', async () => {
    const s = site();
    await s.api.seedDemo(GOOD);
    expect(s.calls.length).toBe(19);
    s.issues.length = 0;
    s.pages.length = 0;
    const before = s.calls.length;
    const r = await s.api.seedDemo(GOOD);
    expect(r.items.map((i) => i.status)).toEqual(Array(6).fill('created'));
    expect(s.calls.length - before).toBe(25);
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
    { projectKey: 'FLEET', spaceKey: 'OPS/..' }, { projectKey: 7, spaceKey: 'OPS' }, { projectKey: `F${'A'.repeat(299)}`, spaceKey: 'OPS' }, { projectKey: 'FLEET', spaceKey: 'A'.repeat(65) }, { projectKey: 'FLEET', spaceKey: null }, undefined,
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

describe('seedDemo consent errors in the follow-up steps', () => {
  it('rethrows the consent error from the comment step and from the label step', async () => {
    const a = site({ throwOn: (k) => k === 'comment' });
    await expect(a.api.seedDemo(GOOD)).rejects.toMatchObject({ name: 'NEEDS_AUTHENTICATION_ERR' });
    const b = site({ throwOn: (k) => k === 'label' });
    await expect(safely(() => b.api.seedDemo(GOOD))).rejects.toMatchObject({ name: 'NEEDS_AUTHENTICATION_ERR' });
  });
});

describe('seedDemo record in app storage (search lag)', () => {
  const KEYS = ['oldhand-demo-seed:jira:FLEET', 'oldhand-demo-seed:confluence:OPS'];

  it('with a lagging search, a second and third run create nothing', async () => {
    const s = site({ lag: true });
    await s.api.seedDemo(GOOD);
    const before = s.writes();
    for (let n = 0; n < 2; n += 1) {
      const r = await s.api.seedDemo(GOOD);
      expect(r.items.map((i) => i.status)).toEqual(Array(6).fill('skipped'));
      expect(r.demoTickets).toEqual({ forklift: 'FLEET-3', bus: 'FLEET-4' });
    }
    expect(s.writes()).toBe(before);
    expect(s.issues).toHaveLength(4);
    expect(s.pages).toHaveLength(2);
  });

  it('holds only ids and keys, in two bounded keys', async () => {
    const s = site();
    await s.api.seedDemo(GOOD);
    expect([...s.store.keys()].sort()).toEqual([...KEYS].sort());
    const text = JSON.stringify([...s.store.values()]);
    for (const t of [...tickets.map((x) => x.summary), ...sops.map((x) => x.title)]) expect(text).not.toContain(t);
    expect(Object.values(s.store.get(KEYS[0]))).toHaveLength(4);
    expect(Object.values(s.store.get(KEYS[1]))).toEqual(['100', '101']);
    await s.api.seedDemo(GOOD);
    expect(s.store.size).toBe(2);
  });

  it('remembers an item whose follow-up call failed, so the next run completes it without a second create', async () => {
    let broken = true;
    const s = site({ lag: true, fail: (k) => broken && (k === 'comment' || k === 'label') });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = await s.api.seedDemo(GOOD);
    log.mockRestore();
    expect(first.failed).toBe(4);
    broken = false;
    const second = await s.api.seedDemo(GOOD);
    expect(second.items.map((i) => i.status)).toEqual(['completed', 'completed', 'skipped', 'skipped', 'completed', 'completed']);
    expect(s.issues).toHaveLength(4);
    expect(s.pages).toHaveLength(2);
    expect(s.issues[0].comments).toEqual([tickets[0].techNote]);
    expect(s.pages.map((p) => p.labels)).toEqual(sops.map((x) => x.labels));
  });

  it('a stored id that is gone (404) is dropped and the item is created again', async () => {
    const s = site();
    await s.api.seedDemo(GOOD);
    s.issues.length = 0;
    s.pages.length = 0;
    const r = await s.api.seedDemo(GOOD);
    expect(r.items.map((i) => i.status)).toEqual(Array(6).fill('created'));
    expect(s.issues).toHaveLength(4);
    expect(s.pages).toHaveLength(2);
    expect(s.calls.filter(([, k]) => k === 'iget')).toHaveLength(4);
    expect(s.calls.filter(([, k]) => k === 'pget')).toHaveLength(2);
    expect(Object.values(s.store.get(KEYS[0])).sort()).toEqual(['FLEET-1', 'FLEET-2', 'FLEET-3', 'FLEET-4']);
  });

  it('a 404 drops the stored entry for tickets and pages (proved by creates that fail afterwards)', async () => {
    let broken = false;
    const s = site({ fail: (k) => broken && (k === 'create' || k === 'pcreate') });
    await s.api.seedDemo(GOOD);
    s.issues.length = 0;
    s.pages.length = 0;
    broken = true;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await s.api.seedDemo(GOOD);
    log.mockRestore();
    expect(r.failed).toBe(6);
    expect(s.store.get(KEYS[0])).toEqual({});
    expect(s.store.get(KEYS[1])).toEqual({});
  });

  it('a stored id whose lookup returns HTTP 500 is failed, never treated as gone: no create, comment, label or record write', async () => {
    let broken = false;
    const s = site({ fail: (k) => broken && (k === 'iget' || k === 'pget') });
    await s.api.seedDemo(GOOD);
    const before = structuredClone([s.store.get(KEYS[0]), s.store.get(KEYS[1])]);
    const writesBefore = s.writes();
    const searchesBefore = s.calls.filter(([, k]) => k === 'search' || k === 'psearch').length;
    const setsBefore = s.storage.set.mock.calls.length;
    broken = true;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await s.api.seedDemo(GOOD);
    log.mockRestore();
    expect(r.items.map((i) => i.status)).toEqual(Array(6).fill('failed'));
    expect(s.writes()).toBe(writesBefore);
    expect(s.storage.set.mock.calls.length).toBe(setsBefore);
    expect([s.store.get(KEYS[0]), s.store.get(KEYS[1])]).toEqual(before);
    expect(s.calls.filter(([, k]) => k === 'search' || k === 'psearch').length).toBe(searchesBefore);
  });

  it('a lower case space key still recognises the stored page (Confluence reports the key in upper case)', async () => {
    const s = site();
    const lower = { projectKey: 'FLEET', spaceKey: 'ops' };
    await s.api.seedDemo(lower);
    const r = await s.api.seedDemo(lower);
    expect(s.pages).toHaveLength(2);
    expect(r.items.filter((i) => i.kind === 'page').map((i) => i.status)).toEqual(['skipped', 'skipped']);
    expect(s.sent.filter((x) => x.kind === 'pcreate').every((x) => x.body.spaceId === 'sp-OPS')).toBe(true);
  });

  it('a stored ticket key that is now in another project is dropped and never written to', async () => {
    const s = site();
    await s.api.seedDemo(GOOD);
    s.issues[0].project = 'OTHER';
    s.issues[0].comments = [];
    s.sent.length = 0;
    const r = await s.api.seedDemo(GOOD);
    expect(s.sent.filter((c) => c.path.includes('FLEET-1/'))).toEqual([]);
    expect(r.items[0]).toMatchObject({ status: 'created', key: 'FLEET-5' });
    expect(s.issues[0].comments).toEqual([]);
    expect(s.store.get(KEYS[0])['past-1']).toBe('FLEET-5');
  });

  it.each([
    ['not a page (the page call answers 404)', { type: 'blogpost' }],
    ['in another space', { space: 'OTHER' }],
    ['not current', { status: 'trashed' }],
  ])('a stored page id that is %s is dropped and never written to', async (_name, change) => {
    const s = site();
    await s.api.seedDemo(GOOD);
    Object.assign(s.pages[0], change, { labels: [] });
    s.sent.length = 0;
    const r = await s.api.seedDemo(GOOD);
    expect(s.sent.filter((c) => c.path.includes('/100') && c.kind !== 'pget')).toEqual([]);
    expect(s.pages[0].labels).toEqual([]);
    expect(r.items.filter((i) => i.kind === 'page')[0]).toMatchObject({ status: 'created' });
    expect(s.store.get(KEYS[1])['page-0']).toBe('102');
  });

  it('a gone record that search can still find is completed from search, not created twice', async () => {
    const s = site();
    await s.api.seedDemo(GOOD);
    s.store.set(KEYS[0], { 'demo-forklift': 'FLEET-99' });
    const before = s.writes();
    const r = await s.api.seedDemo(GOOD);
    expect(s.writes()).toBe(before);
    expect(r.items.every((i) => i.status === 'skipped')).toBe(true);
  });

  it('a storage failure falls back to search and the seed still succeeds', async () => {
    const s = site({ storageFail: { get: true, set: true } });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = await s.api.seedDemo(GOOD);
    const second = await s.api.seedDemo(GOOD);
    log.mockRestore();
    expect(first.items.map((i) => i.status)).toEqual(Array(6).fill('created'));
    expect(second.items.map((i) => i.status)).toEqual(Array(6).fill('skipped'));
    expect(s.issues).toHaveLength(4);
    expect(s.pages).toHaveLength(2);
    expect(s.store.size).toBe(0);
  });

  it('ignores a damaged record', async () => {
    const s = site();
    s.store.set(KEYS[0], { 'demo-forklift': 'x/../y', 'past-1': 7 });
    s.store.set(KEYS[1], 'nonsense');
    const r = await s.api.seedDemo(GOOD);
    expect(r.failed).toBe(0);
    expect(s.calls.filter(([, k]) => k === 'iget' || k === 'pget')).toEqual([]);
  });
});

describe('seedDemo never touches a page it did not create', () => {
  const foreign = (s, labels = ['sop']) => s.pages.push({ id: '900', title: sops[0].title, labels });

  it('leaves a customer page with the same title alone: no create, no label call, its own result', async () => {
    const s = site();
    foreign(s);
    const r = await s.api.seedDemo(GOOD);
    const page = r.items.filter((i) => i.kind === 'page');
    expect(page[0]).toMatchObject({ status: 'untouched', reason: expect.stringContaining('was left unchanged') });
    expect(page[0].reason).toContain('not created by Old Hand');
    expect(page[1].status).toBe('created');
    expect(s.pages[0]).toEqual({ id: '900', title: sops[0].title, labels: ['sop'] });
    expect(s.pages).toHaveLength(2);
    expect(s.sent.filter((c) => c.path.includes('/900'))).toEqual([]);
    expect(r.failed).toBe(0);
    expect(Object.keys(s.store.get('oldhand-demo-seed:confluence:OPS'))).toEqual(['page-1']);
  });

  it('stays untouched on every later run', async () => {
    const s = site();
    foreign(s);
    await s.api.seedDemo(GOOD);
    const r = await s.api.seedDemo(GOOD);
    expect(r.items.filter((i) => i.kind === 'page').map((i) => i.status)).toEqual(['untouched', 'skipped']);
    expect(s.pages[0].labels).toEqual(['sop']);
  });

  it('completes a page that carries the demo label even with no stored id', async () => {
    const s = site();
    foreign(s, ['oldhand-demo']);
    const r = await s.api.seedDemo(GOOD);
    expect(r.items.find((i) => i.kind === 'page').status).toBe('completed');
    expect(s.pages).toHaveLength(2);
    expect(s.pages[0].labels).toEqual(['oldhand-demo', ...sops[0].labels.filter((l) => l !== 'oldhand-demo')]);
  });
});

describe('seedDemo queries and bad search answers', () => {
  it('sends the quoted JQL and CQL, with the label clause', async () => {
    const s = site();
    await s.api.seedDemo(GOOD);
    const jql = s.sent.filter((c) => c.kind === 'search').map((c) => c.body.jql);
    expect(jql).toEqual(tickets.map((t) => `project = "FLEET" AND labels = "oldhand-demo" AND summary ~ "\\"${t.summary}\\""`));
    const cql = s.sent.filter((c) => c.kind === 'psearch').map((c) => decodeURIComponent(/cql=([^&]*)/.exec(c.path)[1]));
    expect(cql).toEqual(sops.map((x) => `space = "OPS" AND type = page AND title = "${x.title}"`));
    expect(s.sent.find((c) => c.kind === 'psearch').path).toContain('expand=metadata.labels');
  });

  it('a search result with a malformed issue key fails the item and writes nothing', async () => {
    const s = site({ jiraSearch: (summary) => ({ issues: [{ key: 'bad key/../x', fields: { summary } }] }) });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await s.api.seedDemo(GOOD);
    log.mockRestore();
    expect(r.items.filter((i) => i.kind === 'ticket').map((i) => i.status)).toEqual(Array(4).fill('failed'));
    expect(s.calls.filter(([, k]) => k === 'create' || k === 'comment')).toEqual([]);
    expect(s.store.has('oldhand-demo-seed:jira:FLEET')).toBe(false);
  });

  it('a search result with a malformed page id fails the item and writes nothing', async () => {
    const s = site({ pageSearch: (title) => ({ results: [{ id: '12/../x', title, metadata: { labels: { results: [{ name: 'oldhand-demo' }] } } }] }) });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await s.api.seedDemo(GOOD);
    log.mockRestore();
    expect(r.items.filter((i) => i.kind === 'page').map((i) => i.status)).toEqual(['failed', 'failed']);
    expect(s.calls.filter(([, k]) => k === 'pcreate' || k === 'label')).toEqual([]);
  });

  it('a search that fails (HTTP 500) fails the item with no create call', async () => {
    const a = site({ fail: (k) => k === 'search' });
    const b = site({ fail: (k) => k === 'psearch' });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ra = await a.api.seedDemo(GOOD);
    const rb = await b.api.seedDemo(GOOD);
    log.mockRestore();
    expect(ra.items.filter((i) => i.kind === 'ticket').map((i) => i.status)).toEqual(Array(4).fill('failed'));
    expect(a.calls.filter(([, k]) => k === 'create' || k === 'comment')).toEqual([]);
    expect(rb.items.filter((i) => i.kind === 'page').map((i) => i.status)).toEqual(['failed', 'failed']);
    expect(b.calls.filter(([, k]) => k === 'pcreate' || k === 'label')).toEqual([]);
    expect(ra.items.find((i) => i.status === 'failed').reason).toBe('HTTP 500');
  });
});

describe('seedDemo settings resolver', () => {
  it('goes through safely(): an input error comes back as { error }', async () => {
    vi.resetModules();
    const { InputError } = await import('../src/lib/service.js');
    const adminApi = { seedDemo: vi.fn(async () => { throw new InputError('Enter the Jira project key.'); }) };
    vi.doMock('../src/lib/forge.js', () => ({ serviceAsUser: () => ({}), adminApiAsUser: () => adminApi }));
    const admin = (await import('../src/resolvers/admin.js')).handler;
    expect(await admin({ call: { functionKey: 'seedDemo', payload: GOOD }, context: {} }, {})).toEqual({ error: 'Enter the Jira project key.' });
    vi.doUnmock('../src/lib/forge.js');
  });
});

describe('seedDemo: a malformed search reply is never read as "not there yet"', () => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());
  const WRITES = ['create', 'comment', 'pcreate', 'label'];
  const jiraShapes = [
    ['no issues', {}],
    ['issues null', { issues: null }],
    ['issues an object', { issues: {} }],
    ['issues a string', { issues: 'x' }],
    ['an issue without fields', { issues: [{ id: '1', key: 'FLEET-1' }] }],
    ['an issue without an id', { issues: [{ key: 'FLEET-1', fields: { summary: 'x' } }] }],
    ['an issue with a bad key', { issues: [{ id: '1', key: 'nope', fields: { summary: 'x' } }] }],
  ];
  const pageShapes = [['no results', {}], ['results null', { results: null }], ['results an object', { results: {} }], ['results a string', { results: 'x' }]];

  it.each(jiraShapes)('ticket search with %s: those tickets fail and nothing is created', async (_n, reply) => {
    const s = site({ jiraSearch: () => reply });
    const r = await s.api.seedDemo(GOOD);
    expect(r.items.filter((i) => i.kind === 'ticket').every((i) => i.status === 'failed')).toBe(true);
    expect(s.sent.filter((c) => c.kind === 'create' || c.kind === 'comment')).toEqual([]);
    expect(s.issues).toEqual([]);
  });

  it.each(pageShapes)('page search with %s: those pages fail and nothing is created', async (_n, reply) => {
    const s = site({ pageSearch: () => reply });
    const r = await s.api.seedDemo(GOOD);
    expect(r.items.filter((i) => i.kind === 'page').every((i) => i.status === 'failed')).toBe(true);
    expect(s.sent.filter((c) => c.kind === 'pcreate' || c.kind === 'label')).toEqual([]);
    expect(s.pages).toEqual([]);
  });

  it('real empty replies still create the demo data', async () => {
    const s = site({ jiraSearch: () => ({ issues: [] }), pageSearch: () => ({ results: [] }) });
    const r = await s.api.seedDemo(GOOD);
    expect(r.items.every((i) => i.status === 'created')).toBe(true);
    expect(s.sent.some((c) => WRITES.includes(c.kind))).toBe(true);
  });
});

describe('seedDemo pages on the current Confluence page API', () => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());
  const pageItems = (r) => r.items.filter((i) => i.kind === 'page');
  const KEY = 'oldhand-demo-seed:confluence:OPS';
  const pageWrites = (s) => s.sent.filter((c) => c.kind === 'pcreate' || c.kind === 'label');

  it('calls only the space, page read and page create paths of the v2 reference, with the documented fields', async () => {
    const s = site();
    await s.api.seedDemo(GOOD);
    await s.api.seedDemo(GOOD);
    const space = s.sent.find((c) => c.kind === 'space');
    expect(space.path).toBe('/wiki/api/v2/spaces?keys=OPS&limit=250');
    const get = s.sent.find((c) => c.kind === 'pget');
    expect(get.path).toBe('/wiki/api/v2/pages/100?include-labels=true');
    const create = s.sent.find((c) => c.kind === 'pcreate');
    expect(create.path).toBe('/wiki/api/v2/pages');
    expect(create.body).toEqual({ spaceId: 'sp-OPS', status: 'current', title: sops[0].title, body: { representation: 'storage', value: sops[0].body } });
    expect(s.requestConfluence.mock.calls.filter(([, init]) => init?.method === 'POST' && !init.body.includes('prefix')).every(([p]) => p === '/wiki/api/v2/pages')).toBe(true);
  });

  it('seed.js no longer contains the two removed content paths (the search, label and permission paths stay)', () => {
    const src = readFileSync(new URL('../src/lib/seed.js', import.meta.url), 'utf8');
    const rest = [...src.matchAll(/\/wiki\/rest\/api\/content[^\s`'"?]*/g)].map((m) => m[0]);
    expect(rest.sort()).toEqual(['/wiki/rest/api/content/${id}/label', '/wiki/rest/api/content/search']);
  });

  it('a space key that does not exist gives the clear message, creates and reads no page, and the tickets still run', async () => {
    const s = site({ spaces: ['OTHER'] });
    const r = await s.api.seedDemo(GOOD);
    expect(pageItems(r)).toHaveLength(2);
    for (const i of pageItems(r)) expect(i).toMatchObject({ status: 'failed', reason: expect.stringContaining('space was not found') });
    expect(s.calls.filter(([, k]) => ['pget', 'psearch', 'pcreate', 'label'].includes(k))).toEqual([]);
    expect(s.calls.filter(([, k]) => k === 'space')).toHaveLength(1);
    expect(r.items.filter((i) => i.kind === 'ticket').every((i) => i.status === 'created')).toBe(true);
    expect(s.pages).toEqual([]);
  });

  it('an unknown lower case key makes two lookups (as typed, then upper case) and creates nothing', async () => {
    const s = site();
    const r = await s.api.seedDemo({ ...GOOD, spaceKey: 'nope' });
    expect(s.sent.filter((c) => c.kind === 'space').map((c) => c.path)).toEqual(['/wiki/api/v2/spaces?keys=nope&limit=250', '/wiki/api/v2/spaces?keys=NOPE&limit=250']);
    expect(pageItems(r).every((i) => i.status === 'failed' && i.reason.includes('cannot see it'))).toBe(true);
    expect(s.pages).toEqual([]);
  });

  it('a lower case key is found on the second lookup; a result whose key differs is never accepted', async () => {
    const lower = site();
    await lower.api.seedDemo({ ...GOOD, spaceKey: 'ops' });
    expect(lower.sent.filter((c) => c.kind === 'space')).toHaveLength(2);
    expect(lower.pages).toHaveLength(2);
    const s = site({ spaceReply: { results: [{ id: 'sp-X', key: 'OTHER' }] } });
    const r = await s.api.seedDemo(GOOD);
    expect(pageItems(r).every((i) => i.status === 'failed')).toBe(true);
    expect(s.pages).toEqual([]);
  });

  it('a 403 on the page create tells the user it is a permission problem', async () => {
    const s = site();
    s.requestConfluence.mockImplementationOnce(async () => res({ results: [{ id: 'sp-OPS', key: 'OPS' }] }));
    s.requestConfluence.mockImplementationOnce(async () => res({ results: [] }));
    s.requestConfluence.mockImplementationOnce(async () => res({}, 403));
    const r = await s.api.seedDemo(GOOD);
    expect(pageItems(r)[0]).toMatchObject({ status: 'failed', reason: expect.stringContaining('HTTP 403: you do not have permission') });
  });

  it('a refused create fails only that page: the other is created and recorded', async () => {
    let n = 0;
    const s = site({ fail: (k) => k === 'pcreate' && ++n === 1 });
    const r = await s.api.seedDemo(GOOD);
    expect(pageItems(r).map((i) => i.status)).toEqual(['failed', 'created']);
    expect(pageItems(r)[0].reason).toBe('HTTP 500');
    expect(s.pages).toHaveLength(1);
    expect(s.store.get(KEY)).toEqual({ 'page-1': '100' });
  });

  it('a stored page id in the right space and current is trusted: no create, no search', async () => {
    const s = site();
    await s.api.seedDemo(GOOD);
    s.calls.length = 0;
    const r = await s.api.seedDemo(GOOD);
    expect(pageItems(r).map((i) => i.status)).toEqual(['skipped', 'skipped']);
    expect(s.calls.filter(([, k]) => k === 'pcreate' || k === 'psearch')).toEqual([]);
  });

  it('the space lookup fails with HTTP 500: both pages fail and nothing is created', async () => {
    const s = site({ fail: (k) => k === 'space' });
    const r = await s.api.seedDemo(GOOD);
    expect(pageItems(r).map((i) => [i.status, i.reason])).toEqual([['failed', 'HTTP 500'], ['failed', 'HTTP 500']]);
    expect(s.pages).toEqual([]);
    expect(s.calls.filter(([, k]) => k === 'psearch' || k === 'pcreate')).toEqual([]);
  });

  it('a consent error from the space lookup is rethrown unchanged', async () => {
    const s = site({ throwOn: (k) => k === 'space' });
    await expect(s.api.seedDemo(GOOD)).rejects.toMatchObject({ name: 'NEEDS_AUTHENTICATION_ERR' });
  });

  describe('a malformed 200 reply is a failed read, never "not there yet"', () => {
    const spaceShapes = [
      ['no results', {}], ['results null', { results: null }], ['results an object', { results: {} }], ['results a string', { results: 'x' }],
      ['a space without an id', { results: [{ key: 'OPS' }] }], ['a numeric space id', { results: [{ id: 7, key: 'OPS' }] }],
    ];
    it.each(spaceShapes)('space lookup with %s: both pages fail, no search, no create', async (_n, reply) => {
      const s = site({ spaceReply: reply });
      const r = await s.api.seedDemo(GOOD);
      expect(pageItems(r).map((i) => i.status)).toEqual(['failed', 'failed']);
      expect(s.calls.filter(([, k]) => ['psearch', 'pcreate', 'label'].includes(k))).toEqual([]);
      expect(s.pages).toEqual([]);
    });

    const getShapes = [
      ['no status', { id: '100', spaceId: 'sp-OPS', labels: { results: [] } }],
      ['no spaceId', { id: '100', status: 'current', labels: { results: [] } }],
      ['a numeric spaceId', { id: '100', status: 'current', spaceId: 5, labels: { results: [] } }],
      ['labels results null', { id: '100', status: 'current', spaceId: 'sp-OPS', labels: { results: null } }],
      ['labels results an object', { id: '100', status: 'current', spaceId: 'sp-OPS', labels: { results: {} } }],
      ['labels a string', { id: '100', status: 'current', spaceId: 'sp-OPS', labels: 'x' }],
      ['labels null', { id: '100', status: 'current', spaceId: 'sp-OPS', labels: null }],
      ['a null body', null],
    ];
    it.each(getShapes)('page read with %s: that page fails, no create, label or record change', async (_n, reply) => {
      const first = site();
      await first.api.seedDemo(GOOD);
      const record = structuredClone(first.store.get(KEY));
      const again = site({ pageGetReply: reply });
      again.pages.push(...structuredClone(first.pages));
      for (const [k, v] of first.store) again.store.set(k, structuredClone(v));
      const r = await again.api.seedDemo(GOOD);
      expect(pageItems(r)[0].status).toBe('failed');
      expect(pageWrites(again)).toEqual([]);
      expect(again.sent.filter((c) => c.path.includes('/100') && c.kind !== 'pget')).toEqual([]);
      expect(again.pages.map((p) => p.labels)).toEqual(first.pages.map((p) => p.labels));
      expect(again.store.get(KEY)).toEqual(record);
      expect(again.pages).toHaveLength(2);
    });

    // A page created whose label call then failed: the next click must add the labels.
    const allLabels = [...new Set(sops.flatMap((x) => x.labels))];
    it.each([
      ['labels absent (no labels on the page)', undefined, 'completed'],
      ['labels present and empty', { results: [] }, 'completed'],
      ['labels present with the demo labels', { results: allLabels.map((name) => ({ id: '9', name, prefix: 'global' })) }, 'skipped'],
    ])('page read with %s', async (_n, labels, status) => {
      const first = site();
      await first.api.seedDemo(GOOD);
      const again = site({ pageGetReply: { id: '100', status: 'current', spaceId: 'sp-OPS', ...(labels && { labels }) } });
      again.pages.push(...structuredClone(first.pages));
      for (const [k, v] of first.store) again.store.set(k, structuredClone(v));
      again.pages.forEach((p) => { p.labels = []; });
      const r = await again.api.seedDemo(GOOD);
      expect(pageItems(r).map((i) => i.status)).toEqual([status, status]);
      expect(again.sent.filter((c) => c.kind === 'label')).toHaveLength(status === 'completed' ? 2 : 0);
      expect(again.sent.filter((c) => c.kind === 'pcreate')).toEqual([]);
    });

    const createShapes = [['no id', {}], ['a non numeric id', { id: 'abc' }], ['an id of null', { id: null }], ['a null body', null]];
    it.each(createShapes)('page create with %s: the page fails and nothing is recorded or labelled', async (_n, reply) => {
      const s = site({ pageCreateReply: reply });
      const r = await s.api.seedDemo(GOOD);
      expect(s.sent.filter((c) => c.kind === 'pcreate').map((c) => c.path)).toEqual(['/wiki/api/v2/pages', '/wiki/api/v2/pages']);
      expect(pageItems(r).map((i) => i.status)).toEqual(['failed', 'failed']);
      expect(s.sent.filter((c) => c.kind === 'label')).toEqual([]);
      expect(s.store.get(KEY)).toBeUndefined();
    });
  });
});
