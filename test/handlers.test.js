// Resolver and MCP action wiring: where identities come from, which mode runs, error handling.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const makeSvc = () => ({
  getIssueContext: vi.fn(async (k) => ({ issueKey: k })),
  getAssetHistory: vi.fn(async (a) => a),
  findRepairSop: vi.fn(async (a) => a),
  triageTicket: vi.fn(async (a) => a),
  getChecklist: vi.fn(async () => ({ checked: {} })),
  setChecklistItem: vi.fn(async () => ({ ok: true })),
  logDiagnosticSignoff: vi.fn(async (a) => a),
  getShiftHandover: vi.fn(async (a) => a),
});
let userSvc;
let appSvc;
const serviceAsAppFor = vi.fn(() => appSvc);
vi.mock('../src/lib/forge.js', () => ({
  serviceAsUser: () => userSvc,
  serviceAsAppFor: (id) => serviceAsAppFor(id),
  invokerAccountId: (context) => context?.principal?.accountId ?? null,
}));

const { handler } = await import('../src/resolvers/index.js');
const actions = await import('../src/mcp/actions.js');
const { safely } = await import('../src/lib/errors.js');
const { InputError, createService } = await import('../src/lib/service.js');

const ctx = { extension: { issue: { key: 'FLEET-9', id: '10042' } } };
const callResolver = (functionKey, payload) => handler({ call: { functionKey, payload }, context: ctx }, { principal: { accountId: 'acc-1' } });
const caller = { principal: { accountId: 'acc-2' } };
const needsAuth = () => Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR', status: 401 });
const GENERIC = { error: 'Something went wrong talking to Jira or Confluence. Try again.' };

beforeEach(() => {
  vi.clearAllMocks();
  userSvc = makeSvc();
  appSvc = makeSvc();
});

describe('panel resolver', () => {
  it('takes the issue key and id from context, never the payload', async () => {
    await callResolver('getContext', { issueKey: 'HR-1' });
    expect(userSvc.getIssueContext).toHaveBeenCalledWith('FLEET-9');
    await callResolver('setChecklistItem', { issueId: '999', pageId: '1', itemId: 's-a', checked: 1 });
    expect(userSvc.setChecklistItem).toHaveBeenCalledWith('10042', '1', 's-a', true);
    await callResolver('signOff', { issueKey: 'HR-1', technician: 'Ana', completedSteps: ['a'], actorAccountId: 'evil' });
    expect(userSvc.logDiagnosticSignoff).toHaveBeenCalledWith(expect.objectContaining({ issueKey: 'FLEET-9', source: 'panel', actorAccountId: 'acc-1' }));
    expect(serviceAsAppFor).not.toHaveBeenCalled();
  });
});

describe('MCP actions', () => {
  it('run as the calling user when that works, and never touch app mode', async () => {
    await actions.triageTicket({ issueKey: 'FLEET-9' }, caller);
    expect(userSvc.triageTicket).toHaveBeenCalledWith({ issueKey: 'FLEET-9' });
    await actions.getAssetHistory({ assetId: 'ASSET-1', issueKey: 'FLEET-9' }, caller);
    expect(userSvc.getAssetHistory).toHaveBeenCalledWith({ assetId: 'ASSET-1', currentKey: 'FLEET-9' });
    await actions.logDiagnosticSignoff({ issueKey: 'FLEET-9', technician: 'Ana', completedSteps: '["a"]', partsNeeded: '', actorAccountId: 'evil' }, caller);
    expect(userSvc.logDiagnosticSignoff).toHaveBeenCalledWith(expect.objectContaining({ source: 'mcp', actorAccountId: 'acc-2' }));
    expect(serviceAsAppFor).not.toHaveBeenCalled();
  });

  it('fall back to app mode for the caller only when the user has no consent yet', async () => {
    userSvc.findRepairSop.mockRejectedValue(needsAuth());
    await expect(actions.findRepairSop({ assetType: 'pump', symptom: 'leak' }, caller)).resolves.toEqual({ assetType: 'pump', symptom: 'leak' });
    expect(serviceAsAppFor).toHaveBeenCalledWith('acc-2');
    expect(appSvc.findRepairSop).toHaveBeenCalledTimes(1);

    userSvc.triageTicket.mockRejectedValue(Object.assign(new Error('Issue lookup failed with HTTP 401'), { status: 401 }));
    await actions.triageTicket({ issueKey: 'FLEET-9' }, caller);
    expect(appSvc.triageTicket).toHaveBeenCalledWith({ issueKey: 'FLEET-9' });
  });

  it('tell the user how to grant access when neither route works', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    userSvc.triageTicket.mockRejectedValue(needsAuth());
    appSvc.triageTicket.mockRejectedValue(Object.assign(new Error('Permission check failed with HTTP 403'), { status: 403 }));
    const r = await actions.triageTicket({ issueKey: 'FLEET-9' }, caller);
    expect(r.error).toMatch(/Open the Old Hand panel on any Jira issue once/);
    // An outage in app mode is reported as an outage, not as a consent problem.
    appSvc.triageTicket.mockRejectedValue(Object.assign(new Error('Jira search failed with HTTP 503'), { status: 503 }));
    await expect(actions.triageTicket({ issueKey: 'FLEET-9' }, caller)).resolves.toEqual(GENERIC);
    appSvc.triageTicket.mockRejectedValue(Object.assign(new Error('Permission check failed with HTTP 429'), { status: 429 }));
    await expect(actions.triageTicket({ issueKey: 'FLEET-9' }, caller)).resolves.toEqual(GENERIC);
    appSvc.triageTicket.mockRejectedValue(new InputError('Issue not found, or you do not have permission to view it'));
    await expect(actions.triageTicket({ issueKey: 'HR-1' }, caller)).resolves.toEqual({ error: 'Issue not found, or you do not have permission to view it' });
    log.mockRestore();
  });

  it('do not fall back on other failures', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    userSvc.getAssetHistory.mockRejectedValue(Object.assign(new Error('Jira search failed with HTTP 403'), { status: 403 }));
    await expect(actions.getAssetHistory({ assetId: 'ASSET-1' }, caller)).resolves.toEqual(GENERIC);
    userSvc.logDiagnosticSignoff.mockRejectedValue(new InputError('technician is required'));
    await expect(actions.logDiagnosticSignoff({ issueKey: 'FLEET-9' }, caller)).resolves.toEqual({ error: 'technician is required' });
    expect(serviceAsAppFor).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('refuse the app-mode fallback when the invocation has no user', async () => {
    userSvc.findRepairSop.mockRejectedValue(needsAuth());
    for (const context of [undefined, {}, { principal: {} }, { principal: { accountId: '' } }]) {
      await expect(actions.findRepairSop({ assetType: 'pump' }, context)).resolves.toEqual({ error: 'This tool needs a signed-in Atlassian user' });
    }
    expect(serviceAsAppFor).not.toHaveBeenCalled();
  });
});

describe('triage-ticket issue key from the Rovo context', () => {
  const inChat = (key, extra = {}) => ({ context: { jira: { issueKey: key } }, ...extra });

  it('defaults to the issue open in the chat', async () => {
    await actions.triageTicket(inChat('FLEET-12'), caller);
    expect(userSvc.triageTicket).toHaveBeenCalledWith({ issueKey: 'FLEET-12' });
    for (const empty of [undefined, null, '']) {
      await actions.triageTicket(inChat('FLEET-13', { issueKey: empty }), caller);
      expect(userSvc.triageTicket).toHaveBeenLastCalledWith({ issueKey: 'FLEET-13' });
    }
  });

  it('lets an explicit input win over the context', async () => {
    await actions.triageTicket(inChat('FLEET-12', { issueKey: 'FLEET-99' }), caller);
    expect(userSvc.triageTicket).toHaveBeenCalledWith({ issueKey: 'FLEET-99' });
  });

  it('rejects an invalid key from the context the same as an invalid explicit key', async () => {
    const explicit = await actions.triageTicket({ issueKey: 'not a key' }, caller);
    expect(explicit).toEqual({ error: 'Invalid issue key' });
    const bads = ['not a key', 'fleet-1', 'FLEET-1/../x', 42, { key: 'FLEET-1' }, 'A'.repeat(300), `ABC-1" OR project = "X`, ['FLEET-1'], { toString: () => 'FLEET-1' }];
    for (const bad of bads) {
      await expect(actions.triageTicket({ issueKey: bad }, caller)).resolves.toEqual(explicit);
      await expect(actions.triageTicket(inChat(bad), caller)).resolves.toEqual(explicit);
    }
    // An invalid explicit key is not replaced by a valid context key.
    await expect(actions.triageTicket(inChat('FLEET-12', { issueKey: 'bad key' }), caller)).resolves.toEqual(explicit);
    expect(userSvc.triageTicket).not.toHaveBeenCalled();
  });

  it('does not count a key that only comes through a prototype property', async () => {
    const want = { error: 'No issue key given and no issue is open. Give an issue key such as FLEET-12.' };
    const viaProto = (obj) => Object.create(obj);
    const explicit = viaProto({ issueKey: 'FLEET-1' });
    const fromContext = { context: { jira: viaProto({ issueKey: 'FLEET-1' }) } };
    const wholeContext = { context: viaProto({ jira: { issueKey: 'FLEET-1' } }) };
    for (const payload of [explicit, fromContext, wholeContext]) {
      await expect(actions.triageTicket(payload, caller)).resolves.toEqual(want);
    }
    expect(userSvc.triageTicket).not.toHaveBeenCalled();
  });

  it('treats an explicit empty key as not given and falls back to the open issue', async () => {
    await actions.triageTicket(inChat('FLEET-14', { issueKey: '' }), caller);
    expect(userSvc.triageTicket).toHaveBeenCalledWith({ issueKey: 'FLEET-14' });
  });

  it('gives a clear input error when there is neither', async () => {
    const want = { error: 'No issue key given and no issue is open. Give an issue key such as FLEET-12.' };
    for (const payload of [undefined, {}, { issueKey: '' }, { context: {} }, { context: { jira: {} } }, { context: { jira: { issueKey: null } } }]) {
      await expect(actions.triageTicket(payload, caller)).resolves.toEqual(want);
    }
    expect(userSvc.triageTicket).not.toHaveBeenCalled();
    expect(serviceAsAppFor).not.toHaveBeenCalled();
  });

  it('keeps the access path when the key comes from the context: user first, app fallback only on a consent failure', async () => {
    await actions.triageTicket(inChat('FLEET-12'), caller);
    expect(serviceAsAppFor).not.toHaveBeenCalled();

    userSvc.triageTicket.mockRejectedValue(needsAuth());
    await actions.triageTicket(inChat('FLEET-12'), caller);
    expect(serviceAsAppFor).toHaveBeenCalledWith('acc-2');
    expect(appSvc.triageTicket).toHaveBeenCalledWith({ issueKey: 'FLEET-12' });

    // The app route still needs a caller, and a refusal is still the grant-access message.
    serviceAsAppFor.mockClear();
    await expect(actions.triageTicket(inChat('FLEET-12'), {})).resolves.toEqual({ error: 'This tool needs a signed-in Atlassian user' });
    expect(serviceAsAppFor).not.toHaveBeenCalled();
    appSvc.triageTicket.mockRejectedValue(Object.assign(new Error('Permission check failed with HTTP 403'), { status: 403 }));
    const refused = await actions.triageTicket(inChat('FLEET-12'), caller);
    expect(refused.error).toMatch(/Open the Old Hand panel on any Jira issue once/);
  });

  it('takes the caller only from the Forge invocation context', async () => {
    userSvc.triageTicket.mockRejectedValue(needsAuth());
    const payload = inChat('FLEET-12', { accountId: 'evil' });
    payload.context.accountId = 'evil';
    payload.context.jira.accountId = 'evil';
    payload.context.principal = { accountId: 'evil' };
    await actions.triageTicket(payload, { principal: { accountId: 'acc-2' }, accountId: 'evil' });
    expect(serviceAsAppFor).toHaveBeenCalledTimes(1);
    expect(serviceAsAppFor).toHaveBeenCalledWith('acc-2');
    expect(serviceAsAppFor).not.toHaveBeenCalledWith('evil');
    expect(appSvc.triageTicket).toHaveBeenCalledWith({ issueKey: 'FLEET-12' });

    // With no principal in the invocation context, a decoy in the payload gives no caller at all.
    serviceAsAppFor.mockClear();
    await expect(actions.triageTicket(payload, { accountId: 'evil' })).resolves.toEqual({ error: 'This tool needs a signed-in Atlassian user' });
    expect(serviceAsAppFor).not.toHaveBeenCalled();
  });
});

describe('safely', () => {
  it('passes input errors through and hides everything else', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(safely(async () => { throw new InputError('bad input'); })).resolves.toEqual({ error: 'bad input' });
    await expect(safely(async () => { throw new SyntaxError('Unexpected token < in JSON at position 0: <html>secret'); })).resolves.toEqual(GENERIC);
    expect(log).toHaveBeenLastCalledWith('Old Hand error: SyntaxError');
    await safely(async () => { throw new Error('Jira search failed with HTTP 500'); });
    expect(log).toHaveBeenLastCalledWith('Old Hand error: Jira search failed with HTTP 500');
    log.mockRestore();
  });
});

describe('consent errors in the panel resolver', () => {
  const calls = {
    getContext: ['getIssueContext', {}],
    getAssetHistory: ['getAssetHistory', { assetId: 'ASSET-1' }],
    findRepairSop: ['findRepairSop', { assetType: 'pump' }],
    getChecklist: ['getChecklist', { pageId: '1' }],
    setChecklistItem: ['setChecklistItem', { pageId: '1', itemId: 's-a', checked: true }],
    signOff: ['logDiagnosticSignoff', { technician: 'Ana', completedSteps: ['a'] }],
  };
  for (const [fn, [method, payload]] of Object.entries(calls)) {
    it(`${fn} lets the consent error out unchanged, and still hides any other failure`, async () => {
      const err = needsAuth();
      userSvc[method].mockRejectedValue(err);
      await expect(callResolver(fn, payload)).rejects.toBe(err);
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      userSvc[method].mockRejectedValue(new Error('boom'));
      await expect(callResolver(fn, payload)).resolves.toEqual(GENERIC);
      log.mockRestore();
    });
  }

  it('safely() rethrows a consent error without logging it, but not when the caller opts out', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = needsAuth();
    await expect(safely(async () => { throw err; })).rejects.toBe(err);
    expect(log).not.toHaveBeenCalled();
    await expect(safely(async () => { throw err; }, { rethrowConsent: false })).resolves.toEqual(GENERIC);
    log.mockRestore();
  });
});

describe('manual procedure search', () => {
  it('sends the two typed fields to findRepairSop as the user, and nothing else from the payload', async () => {
    await callResolver('findRepairSop', { assetType: 'forklift', symptom: 'hydraulic leak' });
    expect(userSvc.findRepairSop).toHaveBeenCalledWith({ assetType: 'forklift', symptom: 'hydraulic leak', text: undefined });
    expect(serviceAsAppFor).not.toHaveBeenCalled();
  });
});

describe('shift-handover project key', () => {
  const inChat = (jira, extra = {}) => ({ context: { jira }, ...extra });
  const NO_KEY = { error: 'No project key given and no project or issue is open. Give a project key such as FLEET.' };

  it('passes an explicit key and sinceHours to the user service, and never touches app mode', async () => {
    await actions.shiftHandover({ projectKey: 'FLEET', sinceHours: 8 }, caller);
    expect(userSvc.getShiftHandover).toHaveBeenCalledWith({ projectKey: 'FLEET', sinceHours: 8 });
    expect(serviceAsAppFor).not.toHaveBeenCalled();
  });

  it('lets an explicit key win over the chat context', async () => {
    await actions.shiftHandover(inChat({ projectKey: 'OPS', issueKey: 'HR-3' }, { projectKey: 'FLEET' }), caller);
    expect(userSvc.getShiftHandover).toHaveBeenCalledWith({ projectKey: 'FLEET', sinceHours: undefined });
  });

  it('uses the project open in the chat, then the project of the open issue', async () => {
    await actions.shiftHandover(inChat({ projectKey: 'OPS', issueKey: 'HR-3' }), caller);
    expect(userSvc.getShiftHandover).toHaveBeenLastCalledWith(expect.objectContaining({ projectKey: 'OPS' }));
    for (const empty of [undefined, null, '']) {
      await actions.shiftHandover(inChat({ issueKey: 'FLEET_2-12', projectKey: empty }, { projectKey: empty }), caller);
      expect(userSvc.getShiftHandover).toHaveBeenLastCalledWith(expect.objectContaining({ projectKey: 'FLEET_2' }));
    }
  });

  it('gives the clear error when nothing names a project', async () => {
    for (const payload of [undefined, {}, { projectKey: '' }, inChat({}), inChat({ projectKey: null, issueKey: '' }), { context: null }]) {
      await expect(actions.shiftHandover(payload, caller)).resolves.toEqual(NO_KEY);
    }
    expect(userSvc.getShiftHandover).not.toHaveBeenCalled();
  });

  it('checks the format before any call, whichever way the key arrives, and does not replace a bad explicit key', async () => {
    const bad = 'FLEET" OR project = "HR';
    const want = { error: 'Invalid project key' };
    for (const v of ['fleet', bad, 'F', 'A'.repeat(11), 42, { a: 1 }, ['FLEET'], { toString: () => 'FLEET' }]) {
      await expect(actions.shiftHandover({ projectKey: v }, caller)).resolves.toEqual(want);
      await expect(actions.shiftHandover(inChat({ projectKey: v }), caller)).resolves.toEqual(want);
    }
    await expect(actions.shiftHandover(inChat({ projectKey: 'OPS' }, { projectKey: bad }), caller)).resolves.toEqual(want);
    for (const issueKey of ['not a key', `ABC-1" OR project = "X`, 'fleet-1', `${'A'.repeat(20)}-1`, 7]) {
      await expect(actions.shiftHandover(inChat({ issueKey }), caller)).resolves.toEqual(want);
    }
    expect(userSvc.getShiftHandover).not.toHaveBeenCalled();
  });

  it('ignores a key or issue that only comes through a prototype property', async () => {
    const viaProto = (obj) => Object.create(obj);
    for (const payload of [viaProto({ projectKey: 'FLEET' }), { context: { jira: viaProto({ projectKey: 'FLEET', issueKey: 'FLEET-1' }) } }, { context: viaProto({ jira: { projectKey: 'FLEET' } }) }]) {
      await expect(actions.shiftHandover(payload, caller)).resolves.toEqual(NO_KEY);
    }
    const proto = viaProto({ sinceHours: 8 });
    proto.projectKey = 'FLEET';
    await actions.shiftHandover(proto, caller);
    expect(userSvc.getShiftHandover).toHaveBeenCalledWith({ projectKey: 'FLEET', sinceHours: undefined });
  });

  it('an empty project returns the text that names Load demo data, not an error', async () => {
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    const route = (strings, ...vals) => strings.reduce((acc, p, i) => acc + p + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '');
    const storage = { get: async () => undefined, set: async () => {}, delete: async () => {}, listPrefix: async () => [] };
    const real = createService({ requestJira: async () => ok({ issues: [] }), requestConfluence: async () => ok({}), route, storage, now: () => Date.parse('2026-12-10T12:00:00Z') });
    userSvc.getShiftHandover = real.getShiftHandover;
    const r = await actions.shiftHandover({ projectKey: 'FLEET' }, caller);
    expect(r.error).toBeUndefined();
    expect(r.empty).toBe(true);
    expect(r.text).toMatch(/No open tickets were found in FLEET.*Load demo data/);
  });

  it('falls back to app mode for the caller only on a consent failure, and refuses without a caller', async () => {
    userSvc.getShiftHandover.mockRejectedValue(needsAuth());
    await actions.shiftHandover({ projectKey: 'FLEET' }, caller);
    expect(serviceAsAppFor).toHaveBeenCalledWith('acc-2');
    expect(appSvc.getShiftHandover).toHaveBeenCalledWith({ projectKey: 'FLEET', sinceHours: undefined });
    serviceAsAppFor.mockClear();
    for (const context of [undefined, {}, { principal: {} }]) {
      await expect(actions.shiftHandover({ projectKey: 'FLEET' }, context)).resolves.toEqual({ error: 'This tool needs a signed-in Atlassian user' });
    }
    expect(serviceAsAppFor).not.toHaveBeenCalled();
  });

  it('shows the uniform not-found message and, for an app-mode permission failure, how to grant access', async () => {
    userSvc.getShiftHandover.mockRejectedValue(new InputError('Project not found, or you do not have permission to view it'));
    await expect(actions.shiftHandover({ projectKey: 'FLEET' }, caller)).resolves.toEqual({ error: 'Project not found, or you do not have permission to view it' });
    userSvc.getShiftHandover.mockRejectedValue(needsAuth());
    appSvc.getShiftHandover.mockRejectedValue(Object.assign(new Error('Permission check failed with HTTP 403'), { status: 403 }));
    expect((await actions.shiftHandover({ projectKey: 'FLEET' }, caller)).error).toMatch(/Open the Old Hand panel on any Jira issue once/);
  });
});

describe('triage-ticket: a failed procedure search keeps the access signals of the actions', () => {
  const res = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  const route = (strings, ...vals) => strings.reduce((acc, p, i) => acc + p + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '');
  const storage = { get: async () => undefined, set: async () => {}, delete: async () => {}, listPrefix: async () => [] };
  const PAGE = { id: '1', title: 'SOP: Forklift hydraulic leak', body: { storage: { value: '<p>Forklift hydraulic leak. Replace the seal kit.</p>' } }, metadata: { labels: { results: [{ name: 'sop' }] } }, _links: {} };
  const requestJira = async (path, init) => {
    if (path.includes('/permissions/check')) {
      const body = JSON.parse(init.body);
      return res({ projectPermissions: body.projectPermissions.map((pp) => ({ permission: pp.permissions[0], issues: pp.issues })) });
    }
    if (path === '/rest/api/3/search/jql') return res({ issues: [] });
    return res({ id: '9', key: 'FLEET-9', fields: { summary: 'Forklift ASSET-402 hydraulic leak', description: null } });
  };
  const real = (requestConfluence, extra = {}) => createService({ requestJira, requestConfluence, route, storage, now: () => Date.parse('2026-12-10T12:00:00Z'), ...extra });
  const log = () => vi.spyOn(console, 'error').mockImplementation(() => {});

  it('a 401 from the search as the user still triggers the as-app fallback', async () => {
    userSvc.triageTicket = real(async () => res({}, 401)).triageTicket;
    appSvc.triageTicket.mockResolvedValue({ from: 'app' });
    expect(await actions.triageTicket({ issueKey: 'FLEET-9' }, caller)).toEqual({ from: 'app' });
    expect(serviceAsAppFor).toHaveBeenCalledWith('acc-2');
  });

  it.each([401, 403])('a page permission check refused with %s as the app still gives the grant-access reply', async (status) => {
    userSvc.triageTicket.mockRejectedValue(needsAuth());
    appSvc.triageTicket = real(async (path) => (path.includes('/permission/check') ? res({}, status) : res({ results: [PAGE] })), { actor: { accountId: 'acc-2' } }).triageTicket;
    expect((await actions.triageTicket({ issueKey: 'FLEET-9' }, caller)).error).toMatch(/Open the Old Hand panel on any Jira issue once/);
  });

  it.each([
    ['a malformed reply', async () => res({})],
    ['a 404', async () => res({}, 404)],
    ['a 500', async () => res({}, 500)],
  ])('%s still gives the history and procedureSearchFailed through the action', async (_n, reply) => {
    log();
    userSvc.triageTicket = real(reply).triageTicket;
    const r = await actions.triageTicket({ issueKey: 'FLEET-9' }, caller);
    vi.restoreAllMocks();
    expect(r).toMatchObject({ procedureSearchFailed: true, procedure: null, history: { assetId: 'ASSET-402' } });
    expect(serviceAsAppFor).not.toHaveBeenCalled();
  });
});
