// Resolver and MCP action wiring: where identities come from, and error handling.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const svc = {
  getIssueContext: vi.fn(async (k) => ({ issueKey: k })),
  getAssetHistory: vi.fn(async (a) => a),
  findRepairSop: vi.fn(async (a) => a),
  getChecklist: vi.fn(async () => ({ checked: {} })),
  setChecklistItem: vi.fn(async () => ({ ok: true })),
  logDiagnosticSignoff: vi.fn(async (a) => a),
};
const serviceAsUser = vi.fn(() => svc);
const serviceAsAppFor = vi.fn(() => svc);
vi.mock('../src/lib/forge.js', () => ({ serviceAsUser: () => serviceAsUser(), serviceAsAppFor: (id) => serviceAsAppFor(id) }));

const { handler } = await import('../src/resolvers/index.js');
const actions = await import('../src/mcp/actions.js');
const { safely } = await import('../src/lib/errors.js');
const { InputError } = await import('../src/lib/service.js');

const ctx = { extension: { issue: { key: 'FLEET-9', id: '10042' } } };
const callResolver = (functionKey, payload) => handler({ call: { functionKey, payload }, context: ctx }, { principal: { accountId: 'acc-1' } });

beforeEach(() => vi.clearAllMocks());

describe('panel resolver', () => {
  it('takes the issue key and id from context, never the payload', async () => {
    await callResolver('getContext', { issueKey: 'HR-1' });
    expect(svc.getIssueContext).toHaveBeenCalledWith('FLEET-9');
    await callResolver('setChecklistItem', { issueId: '999', pageId: '1', itemId: 's-a', checked: 1 });
    expect(svc.setChecklistItem).toHaveBeenCalledWith('10042', '1', 's-a', true);
    await callResolver('signOff', { issueKey: 'HR-1', technician: 'Ana', completedSteps: ['a'], actorAccountId: 'evil' });
    expect(svc.logDiagnosticSignoff).toHaveBeenCalledWith(expect.objectContaining({ issueKey: 'FLEET-9', source: 'panel', actorAccountId: 'acc-1' }));
    expect(serviceAsAppFor).not.toHaveBeenCalled();
  });
});

describe('MCP actions', () => {
  it('run as the app for the calling user', async () => {
    await actions.getAssetHistory({ assetId: 'ASSET-1', issueKey: 'FLEET-9' }, { principal: { accountId: 'acc-2' } });
    expect(serviceAsAppFor).toHaveBeenCalledWith('acc-2');
    expect(svc.getAssetHistory).toHaveBeenCalledWith({ assetId: 'ASSET-1', currentKey: 'FLEET-9' });
    await actions.logDiagnosticSignoff({ issueKey: 'FLEET-9', technician: 'Ana', completedSteps: '["a"]', partsNeeded: '' }, { principal: { accountId: 'acc-2' } });
    expect(svc.logDiagnosticSignoff).toHaveBeenCalledWith(expect.objectContaining({ source: 'mcp' }));
    expect(svc.logDiagnosticSignoff.mock.calls[0][0].actorAccountId).toBeUndefined();
  });

  it('refuse calls without a user', async () => {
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
    await expect(safely(async () => { throw new SyntaxError('Unexpected token < in JSON at position 0: <html>secret'); })).resolves.toEqual({
      error: 'Something went wrong talking to Jira or Confluence. Try again.',
    });
    expect(log).toHaveBeenLastCalledWith('FieldOps error: SyntaxError');
    await safely(async () => { throw new Error('Jira search failed with HTTP 500'); });
    expect(log).toHaveBeenLastCalledWith('FieldOps error: Jira search failed with HTTP 500');
    log.mockRestore();
  });
});
