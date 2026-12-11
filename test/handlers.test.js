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
const { InputError } = await import('../src/lib/service.js');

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
    expect(r.error).toMatch(/Open the FieldOps Copilot panel on any Jira issue once/);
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

describe('safely', () => {
  it('passes input errors through and hides everything else', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(safely(async () => { throw new InputError('bad input'); })).resolves.toEqual({ error: 'bad input' });
    await expect(safely(async () => { throw new SyntaxError('Unexpected token < in JSON at position 0: <html>secret'); })).resolves.toEqual(GENERIC);
    expect(log).toHaveBeenLastCalledWith('FieldOps error: SyntaxError');
    await safely(async () => { throw new Error('Jira search failed with HTTP 500'); });
    expect(log).toHaveBeenLastCalledWith('FieldOps error: Jira search failed with HTTP 500');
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
