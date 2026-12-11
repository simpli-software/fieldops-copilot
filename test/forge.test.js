// The real Forge wiring, with @forge/api and @forge/kvs stubbed.
import { beforeEach, describe, expect, it, vi } from 'vitest';

let runtime;
const pages = [];
const clients = vi.hoisted(() => {
  const make = (who) => ({
    requestJira: vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: true } }, results: [] }) })),
    requestConfluence: vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ results: [] }) })),
    who,
  });
  return { user: make('user'), app: make('app') };
});
vi.mock('@forge/api', () => ({
  default: { asUser: vi.fn(() => clients.user), asApp: vi.fn(() => clients.app) },
  route: (s) => s.join(''),
  __getRuntime: () => {
    if (!runtime) throw new Error('Forge runtime not found.');
    return runtime;
  },
}));
vi.mock('@forge/kvs', () => {
  const builder = (state) => ({
    where: (field, cond) => builder({ ...state, cond }),
    limit: (n) => builder({ ...state, n }),
    cursor: (c) => builder({ ...state, c }),
    getMany: async () => pages[state.c ? Number(state.c) : 0],
  });
  return { kvs: { query: () => builder({}) }, WhereConditions: { beginsWith: (v) => ({ beginsWith: v }) } };
});

const api = (await import('@forge/api')).default;
const { adminApiAsUser, fleetApiAsUser, invokerAccountId, storage } = await import('../src/lib/forge.js');

beforeEach(() => {
  vi.clearAllMocks();
  runtime = undefined;
  pages.length = 0;
});

describe('invokerAccountId', () => {
  it('prefers the handler context, then the Forge runtime record', () => {
    runtime = { aaid: 'from-runtime' };
    expect(invokerAccountId({ principal: { accountId: 'from-context' } })).toBe('from-context');
    expect(invokerAccountId({})).toBe('from-runtime');
    expect(invokerAccountId(undefined)).toBe('from-runtime');
  });
  it('returns null when there is no user or no runtime', () => {
    expect(invokerAccountId({ principal: {} })).toBeNull();
    runtime = {};
    expect(invokerAccountId({ principal: { accountId: '' } })).toBeNull();
    runtime = { aaid: 42 };
    expect(invokerAccountId({})).toBeNull();
  });
});

describe('storage.listPrefix', () => {
  it('follows cursors until the last page', async () => {
    pages.push({ results: [{ key: 'a', value: true }], nextCursor: '1' }, { results: [{ key: 'b', value: true }] });
    expect(await storage.listPrefix('checklist:1:2:')).toEqual([{ key: 'a', value: true }, { key: 'b', value: true }]);
  });
});

describe('adminApiAsUser', () => {
  it('calls Jira and Confluence as the signed-in user, never as the app', async () => {
    pages.push({ results: [], nextCursor: undefined });
    await expect(adminApiAsUser().getSettings()).resolves.toMatchObject({ setup: { confluenceReachable: true } });
    expect(api.asUser).toHaveBeenCalled();
    expect(api.asApp).not.toHaveBeenCalled();
    expect(clients.user.requestJira).toHaveBeenCalledWith(expect.stringContaining('mypermissions'), undefined);
    expect(clients.user.requestConfluence).toHaveBeenCalled();
    expect(clients.app.requestJira).not.toHaveBeenCalled();
    expect(clients.app.requestConfluence).not.toHaveBeenCalled();
  });
});

describe('fleetApiAsUser', () => {
  it('calls Jira as the signed-in user, never as the app', async () => {
    clients.user.requestJira.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ issues: [] }) });
    await expect(fleetApiAsUser().getFleet({ projectKey: 'FLEET' })).resolves.toMatchObject({ projectKey: 'FLEET', assets: [] });
    expect(api.asUser).toHaveBeenCalled();
    expect(api.asApp).not.toHaveBeenCalled();
    expect(clients.user.requestJira).toHaveBeenCalledWith('/rest/api/3/search/jql', expect.objectContaining({ method: 'POST' }));
    expect(clients.app.requestJira).not.toHaveBeenCalled();
    expect(clients.app.requestConfluence).not.toHaveBeenCalled();
    expect(clients.user.requestConfluence).not.toHaveBeenCalled();
  });
});
