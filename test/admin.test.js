// Admin back end: every function checks Jira administrator rights first and never reaches
// storage on a refusal, and the issue panel resolver offers no admin function.
import { describe, expect, it, vi } from 'vitest';
import { createAdminApi } from '../src/lib/admin.js';
import { CONFIG_KEY, DEFAULT_CONFIG } from '../src/lib/config.js';
import { safely } from '../src/lib/errors.js';

const route = (strings, ...vals) => strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '');
const ok = (body, status = 200) => ({ ok: true, status, json: async () => body });
const perm = (have) => ok({ permissions: { ADMINISTER: { havePermission: have } } });

function make({ jira, confluence = async () => ok({ results: [] }) } = {}) {
  const m = new Map();
  const storage = {
    get: vi.fn(async (k) => m.get(k)),
    set: vi.fn(async (k, v) => void m.set(k, v)),
    delete: vi.fn(async (k) => void m.delete(k)),
    listPrefix: vi.fn(async () => []),
  };
  const requestJira = vi.fn(jira ?? (async () => perm(true)));
  const requestConfluence = vi.fn(confluence);
  const api = createAdminApi({ requestJira, requestConfluence, route, storage });
  return { api, storage, requestJira, requestConfluence, m };
}
const touched = (storage) => Object.values(storage).some((f) => f.mock.calls.length > 0);
const GOOD = { assetPrefixes: ['CR'], procedureLabels: ['sop'], procedureSpaceKey: '', repeatWindowDays: 30, repeatThreshold: 3, autoTriage: false };

describe('admin check', () => {
  it('asks Jira, as the caller, about ADMINISTER', async () => {
    const { api, requestJira } = make();
    await api.getSettings();
    expect(requestJira).toHaveBeenCalledWith('/rest/api/3/mypermissions?permissions=ADMINISTER');
  });

  const refusals = {
    'a non-admin': async () => perm(false),
    'a missing permission entry': async () => ok({ permissions: {} }),
    'a string "true"': async () => ok({ permissions: { ADMINISTER: { havePermission: 'true' } } }),
    'an HTTP error': async () => ({ ok: false, status: 500, json: async () => ({}) }),
    'a 401': async () => ({ ok: false, status: 401, json: async () => ({}) }),
    'a thrown error': async () => { throw new Error('network'); },
    'an unreadable body': async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }),
    'a null body': async () => ok(null),
    'a non-200 status whose body says havePermission true': async () => ({ ok: false, status: 403, json: async () => ({ permissions: { ADMINISTER: { havePermission: true } } }) }),
  };
  for (const [name, jira] of Object.entries(refusals)) {
    it(`refuses saveSettings and getSettings for ${name}, and never touches storage`, async () => {
      const { api, storage, requestConfluence } = make({ jira });
      await expect(api.saveSettings(GOOD)).rejects.toThrow(/administrator/);
      await expect(api.getSettings()).rejects.toThrow(/administrator/);
      expect(touched(storage)).toBe(false);
      expect(requestConfluence).not.toHaveBeenCalled();
    });
  }

  it('returns the refusal to the page through safely()', async () => {
    const { api, storage } = make({ jira: async () => perm(false) });
    const r = await safely(() => api.saveSettings(GOOD));
    expect(r).toEqual({ error: 'Only Jira administrators can view or change FieldOps Copilot settings.' });
    expect(touched(storage)).toBe(false);
  });
});

describe('getSettings', () => {
  it('returns the stored settings (defaults when none) and whether Confluence answers', async () => {
    const a = make();
    await expect(a.api.getSettings()).resolves.toEqual({ config: DEFAULT_CONFIG, setup: { confluenceReachable: true } });
    const b = make({ confluence: async () => ({ ok: false, status: 404, json: async () => ({}) }) });
    expect((await b.api.getSettings()).setup).toEqual({ confluenceReachable: false });
    const c = make({ confluence: async () => { throw new Error('no confluence'); } });
    expect((await c.api.getSettings()).setup).toEqual({ confluenceReachable: false });
  });
});

describe('saveSettings (as an admin)', () => {
  it('stores valid settings', async () => {
    const { api, m } = make();
    const r = await api.saveSettings(GOOD);
    expect(r).toMatchObject({ saved: true, config: { assetPrefixes: ['CR'], repeatThreshold: 3 } });
    expect(m.get(CONFIG_KEY)).toEqual(r.config);
  });

  it('rejects invalid settings naming the field, and saves nothing', async () => {
    const { api, storage } = make();
    const r = await api.saveSettings({ ...GOOD, repeatWindowDays: 2, assetPrefixes: ['no good'] });
    expect(r.saved).toBe(false);
    expect(r.errors.repeatWindowDays).toContain('Repeat window');
    expect(r.errors.assetPrefixes).toContain('Asset prefixes');
    expect(storage.set).not.toHaveBeenCalled();
  });

  it('rejects a missing payload', async () => {
    const { api, storage } = make();
    expect(await api.saveSettings(undefined)).toMatchObject({ saved: false, errors: { config: expect.any(String) } });
    expect(await api.saveSettings('x')).toMatchObject({ saved: false, errors: { config: expect.any(String) } });
    expect(storage.set).not.toHaveBeenCalled();
  });
});

describe('resolvers', () => {
  it('the panel resolver exposes no admin function, and the admin resolver only the two', async () => {
    const adminApi = { getSettings: vi.fn(async () => ({})), saveSettings: vi.fn(async () => ({})) };
    vi.resetModules();
    vi.doMock('../src/lib/forge.js', () => ({ serviceAsUser: () => ({}), adminApiAsUser: () => adminApi }));
    const panel = (await import('../src/resolvers/index.js')).handler;
    const admin = (await import('../src/resolvers/admin.js')).handler;
    for (const fn of ['getSettings', 'saveSettings']) {
      await expect(Promise.resolve().then(() => panel({ call: { functionKey: fn, payload: { config: GOOD } }, context: {} }, {}))).rejects.toThrow();
    }
    expect(adminApi.getSettings).not.toHaveBeenCalled();
    expect(adminApi.saveSettings).not.toHaveBeenCalled();
    await admin({ call: { functionKey: 'saveSettings', payload: { config: GOOD } }, context: {} }, {});
    expect(adminApi.saveSettings).toHaveBeenCalledWith(GOOD);
    // and the admin resolver does not answer panel functions
    await expect(Promise.resolve().then(() => admin({ call: { functionKey: 'signOff', payload: {} }, context: {} }, {}))).rejects.toThrow();
    vi.doUnmock('../src/lib/forge.js');
  });
});

describe('consent errors', () => {
  const consent = () => Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' });

  it('are rethrown unchanged by every admin function, with storage and Confluence untouched', async () => {
    const err = consent();
    const { api, storage, requestConfluence } = make({ jira: async () => { throw err; } });
    await expect(api.getSettings()).rejects.toBe(err);
    await expect(api.saveSettings(GOOD)).rejects.toBe(err);
    expect(touched(storage)).toBe(false);
    expect(requestConfluence).not.toHaveBeenCalled();
  });

  it('are rethrown when only the Confluence check needs consent', async () => {
    const err = consent();
    const { api } = make({ confluence: async () => { throw err; } });
    await expect(api.getSettings()).rejects.toBe(err);
  });

  it('come out of the admin resolver functions as the same error, not a message', async () => {
    const err = consent();
    const adminApi = { getSettings: vi.fn(async () => { throw err; }), saveSettings: vi.fn(async () => { throw err; }) };
    vi.resetModules();
    vi.doMock('../src/lib/forge.js', () => ({ serviceAsUser: () => ({}), adminApiAsUser: () => adminApi }));
    const admin = (await import('../src/resolvers/admin.js')).handler;
    await expect(admin({ call: { functionKey: 'getSettings', payload: {} }, context: {} }, {})).rejects.toBe(err);
    await expect(admin({ call: { functionKey: 'saveSettings', payload: { config: GOOD } }, context: {} }, {})).rejects.toBe(err);
    // any other failure still gives the safe generic result
    adminApi.getSettings.mockRejectedValue(new Error('boom'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(admin({ call: { functionKey: 'getSettings', payload: {} }, context: {} }, {})).resolves.toEqual({ error: 'Something went wrong talking to Jira or Confluence. Try again.' });
    log.mockRestore();
    vi.doUnmock('../src/lib/forge.js');
  });
});
