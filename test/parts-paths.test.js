// "Parts requested on an earlier sign-off" through every real read path: the panel resolver,
// get-asset-history and triage-ticket, as the user and as the app. The services are the real
// ones, with a fake Jira, so the checks that run are the ones that ship.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createService } from '../src/lib/service.js';

const route = (strings, ...vals) => strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '');
const ok = (body, status = 200) => ({ ok: true, status, json: async () => body });
const fail = (status) => ({ ok: false, status, json: async () => ({ secret: 'body' }) });
const CALLER = '5b10ac8d82e05b22cc7d4ef5';
const NOW = Date.parse('2026-12-10T12:00:00Z');

// One world per test: stored entries, the asset's history list, what the app may browse, and a
// switch that makes the history search fail.
let world;
const memoryStorage = () => {
  const m = new Map();
  return {
    get: async (k) => m.get(k), set: async (k, v) => void m.set(k, v), delete: async (k) => void m.delete(k),
    listPrefix: async (p) => [...m.entries()].filter(([k]) => k.startsWith(p)).map(([key, value]) => ({ key, value })), _m: m,
  };
};
const tk = (id, over = {}) => ({ id: String(id), key: `FLEET-${id}`, fields: { summary: 'ASSET-402', status: { name: 'Done' }, created: `2026-11-${10 + (id % 10)}T09:00:00Z` }, ...over });
const entry = (id, over = {}) => ({ issueId: String(id), issueKey: `FLEET-${id}`, signedAt: `2026-11-${10 + (id % 10)}T09:00:00.000Z`, partsNeeded: [`P-${id}`], ...over });
const THIS_TICKET = { id: '9', key: 'FLEET-9', fields: { summary: 'Forklift ASSET-402 leak', description: null } };

const needsConsent = () => Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR', status: 401 });

function jira({ asUser }) {
  return vi.fn(async (path, init) => {
    if (asUser && world.mode === 'app') throw needsConsent(); // the MCP route then falls back to the app
    if (path === '/rest/api/3/search/jql') {
      if (world.historyFails) return fail(500);
      // As the user Jira already hides what the user cannot see; as the app the search sees everything.
      return ok({ issues: world.mode === 'app' ? world.list : world.list.filter((i) => !world.hiddenFromUser.includes(i.id)) });
    }
    if (path.startsWith('/rest/api/3/permissions/check')) {
      const body = JSON.parse(init.body);
      return ok({ projectPermissions: body.projectPermissions.map((pp) => ({ permission: pp.permissions[0], issues: pp.issues.filter((i) => !world.hiddenFromUser.includes(String(i))) })) });
    }
    if (path.startsWith('/rest/api/3/issue/FLEET-9')) return ok(THIS_TICKET);
    throw new Error(`unexpected ${path}`);
  });
}
const build = (asUser, accountId) => createService({
  requestJira: world.requests[asUser ? 'user' : 'app'], requestConfluence: vi.fn(async () => ok({ results: [] })), route, storage: world.storage, now: () => NOW,
  actor: asUser ? null : { accountId },
});
vi.mock('../src/lib/forge.js', () => ({
  serviceAsUser: () => build(true),
  serviceAsAppFor: (id) => build(false, id),
  invokerAccountId: (context) => context?.principal?.accountId ?? null,
}));

const { handler } = await import('../src/resolvers/index.js');
const actions = await import('../src/mcp/actions.js');

const caller = { principal: { accountId: CALLER } };
const panel = (payload) => handler({ call: { functionKey: 'getAssetHistory', payload }, context: { extension: { issue: { key: 'FLEET-9', id: '9' } } } }, caller);
const mcpHistory = (payload) => actions.getAssetHistory(payload, caller);
const mcpTriage = async () => { const t = await actions.triageTicket({ issueKey: 'FLEET-9' }, caller); return t.history ?? t; };

function setWorld({ mode, list, stored, hiddenFromUser = [], historyFails = false }) {
  world = { mode, list, hiddenFromUser, historyFails, storage: memoryStorage(), requests: { user: null, app: null } };
  world.storage._m.set('asset-signoffs:ASSET-402', stored);
  world.requests.user = jira({ asUser: true });
  world.requests.app = jira({ asUser: false });
}

// Each read path, and the modes it can run in. The panel always runs as the user.
const PATHS = [
  ['the panel resolver', ['user'], async () => (await panel({ assetId: 'ASSET-402' }))],
  ['get-asset-history', ['user', 'app'], async () => mcpHistory({ assetId: 'ASSET-402', issueKey: 'FLEET-9' })],
  ['triage-ticket', ['user', 'app'], async () => mcpTriage()],
];
const cases = PATHS.flatMap(([name, modes, read]) => modes.map((mode) => [name, mode, read]));
const partsOf = (r) => r?.partsLastTime ?? null;

beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}));

describe.each(cases)('parts via %s, as %s', (_name, mode, read) => {
  it('shows an entry whose source is in the history list, with the live key and no procedure title', async () => {
    setWorld({ mode, list: [tk(9), tk(70, { key: 'MOVED-70' })], stored: [entry(70, { issueKey: 'OLD-70', sopTitle: 'Private page title' })] });
    const r = await read();
    expect(partsOf(r)).toEqual({ parts: ['P-70'], signedAt: '2026-11-10T09:00:00.000Z', issueKey: 'MOVED-70' });
    expect(JSON.stringify(r)).not.toMatch(/sopTitle|Private page title|OLD-70/);
    expect(JSON.stringify([...world.storage._m.entries()])).toContain('P-70');
  });

  it('hides an entry whose source is invisible to the caller, deleted, or on another asset', async () => {
    setWorld({ mode, list: [tk(9), tk(7)], hiddenFromUser: ['7'], stored: [entry(7), entry(8), entry(6)] });
    const r = await read();
    expect(partsOf(r)).toBeNull(); // 7 hidden from the caller, 8 deleted (not listed), 6 is not a ticket of this asset
    expect(JSON.stringify(r)).not.toMatch(/P-7|P-8|P-6/);
  });

  it('hides everything when the history list is empty', async () => {
    setWorld({ mode, list: [tk(9)], stored: [entry(7)] });
    const r = await read();
    expect(partsOf(r)).toBeNull();
  });

  it('shows nothing when the history call errors', async () => {
    setWorld({ mode, list: [tk(9), tk(7)], stored: [entry(7)], historyFails: true });
    const r = await read();
    expect(r).toEqual({ error: expect.any(String) });
    expect(JSON.stringify(r)).not.toContain('P-7');
  });

  it('never shows the ticket being viewed as its own earlier sign-off, even when its stored key is out of date', async () => {
    setWorld({ mode, list: [tk(9), tk(7)], stored: [entry(9, { issueKey: 'OLD-9' }), entry(7)] });
    expect(partsOf(await read())).toMatchObject({ issueKey: 'FLEET-7', parts: ['P-7'] });
    setWorld({ mode, list: [tk(9)], stored: [entry(9, { issueKey: 'OLD-9' })] });
    expect(partsOf(await read())).toBeNull();
  });

  it('sends no id-in query, only the asset search', async () => {
    setWorld({ mode, list: [tk(9), tk(7)], stored: [entry(7)] });
    await read();
    const all = [...world.requests.user.mock.calls, ...world.requests.app.mock.calls];
    const jqls = all.map(([, init]) => init?.body && JSON.parse(init.body).jql).filter(Boolean);
    expect(jqls.length).toBeGreaterThan(0);
    expect(jqls.some((j) => /id in \(/i.test(j))).toBe(false);
  });
});

describe('planting through the panel is not readable', () => {
  it('a sign-off on a ticket that names ASSET-1, sent with ASSET-2, never shows on ASSET-2 tickets; ten do not push out the genuine entry', async () => {
    setWorld({ mode: 'user', list: [tk(9), tk(7)], stored: [entry(7)] });
    world.storage._m.set('asset-signoffs:ASSET-2', [entry(7)]);
    const issues = { 'FLEET-11': { id: '10042', key: 'FLEET-11', fields: { summary: 'Pump ASSET-1 leak', description: null } } };
    const signoffSvc = createService({
      requestJira: vi.fn(async (path) => (path.endsWith('/comment') ? ok({ id: '1' }, 201) : path.includes('/issue/10042') ? ok(null, 204) : ok(issues['FLEET-11']))),
      requestConfluence: vi.fn(), route, storage: world.storage, now: () => NOW,
    });
    for (let i = 0; i < 10; i++) {
      await signoffSvc.logDiagnosticSignoff({ issueKey: 'FLEET-11', technician: 'Ana', completedSteps: ['a'], partsNeeded: [`PLANTED-${i}`], assetId: 'ASSET-2' });
    }
    // The ASSET-2 history of another ticket still shows the genuine entry and nothing planted.
    world.requests.user = vi.fn(async (path) => (path === '/rest/api/3/search/jql' ? ok({ issues: [tk(9), tk(7)] }) : fail(500)));
    const r = await handler({ call: { functionKey: 'getAssetHistory', payload: { assetId: 'ASSET-2' } }, context: { extension: { issue: { key: 'FLEET-9', id: '9' } } } }, caller);
    expect(r.partsLastTime).toMatchObject({ issueKey: 'FLEET-7', parts: ['P-7'] });
    expect(JSON.stringify(r)).not.toContain('PLANTED');
    expect(JSON.stringify([...world.storage._m.entries()].filter(([k]) => k.startsWith('asset-signoffs:')))).not.toContain('PLANTED');
  });
});

describe.each(['user', 'app'])('sign-off through the MCP action with no asset id, as %s', (mode) => {
  const signoffJira = (asUser, fields) => vi.fn(async (path) => {
    if (asUser && mode === 'app') throw needsConsent();
    if (path.startsWith('/rest/api/3/permissions/check')) return ok({ projectPermissions: [] });
    if (path.startsWith('/rest/api/3/issue/FLEET-11')) return ok({ id: '11', key: 'FLEET-11', fields });
    if (path.endsWith('/comment')) return ok({ id: '1' }, 201);
    return ok(null, 204);
  });
  const run = async (fields) => {
    setWorld({ mode, list: [], stored: [] });
    world.storage._m.delete('asset-signoffs:ASSET-402');
    const allow = (asUser) => {
      const req = signoffJira(asUser, fields);
      return !asUser ? vi.fn(async (path, init) => (path.startsWith('/rest/api/3/permissions/check')
        ? ok({ projectPermissions: JSON.parse(init.body).projectPermissions.map((pp) => ({ permission: pp.permissions[0], issues: pp.issues })) })
        : req(path, init))) : req;
    };
    world.requests.user = allow(true);
    world.requests.app = allow(false);
    return actions.logDiagnosticSignoff({ issueKey: 'FLEET-11', technician: 'Ana', completedSteps: '["a"]', partsNeeded: 'P-1' }, caller);
  };
  const copies = () => [...world.storage._m.keys()].filter((k) => k.startsWith('asset-signoffs:'));

  it('a ticket naming ASSET-402 writes the copy for ASSET-402', async () => {
    const r = await run({ summary: 'Forklift ASSET-402 leak', description: null });
    expect(r).toMatchObject({ ok: true, assetCopySaved: true, assetCopyAssetId: 'ASSET-402' });
    expect(copies()).toEqual(['asset-signoffs:ASSET-402']);
    expect((await world.storage.get('asset-signoffs:ASSET-402'))[0]).toMatchObject({ issueKey: 'FLEET-11', partsNeeded: ['P-1'] });
  });

  it('a ticket with no tag writes no copy and still succeeds', async () => {
    const r = await run({ summary: 'Hydraulic leak', description: null });
    expect(r).toMatchObject({ ok: true, assetCopySaved: null });
    expect(r.assetCopyAssetId).toBeUndefined();
    expect(copies()).toEqual([]);
  });
});
