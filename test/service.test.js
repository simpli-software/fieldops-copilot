import { describe, expect, it, vi } from 'vitest';
import { createService, InputError } from '../src/lib/service.js';
import { buildSignoffAdf } from '../src/lib/signoff.js';

// Stand-in for @forge/api's route tag: encodes interpolated values like the real one.
const route = (strings, ...vals) => strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '');
const ok = (body, status = 200) => ({ ok: true, status, json: async () => body });
const memoryStorage = () => {
  const m = new Map();
  return { get: async (k) => m.get(k), set: async (k, v) => void m.set(k, v), _m: m };
};
const NOW = Date.parse('2026-12-10T12:00:00Z');

function make(overrides = {}) {
  const storage = memoryStorage();
  const requestJira = vi.fn();
  const requestConfluence = vi.fn();
  const svc = createService({ requestJira, requestConfluence, route, storage, now: () => NOW, ...overrides });
  return { svc, storage, requestJira, requestConfluence };
}

describe('getIssueContext', () => {
  it('detects asset, type and symptom from the issue', async () => {
    const { svc, requestJira } = make();
    requestJira.mockResolvedValue(ok({ fields: { summary: 'Forklift ASSET-402 hydraulic leak', description: null } }));
    await expect(svc.getIssueContext('FLEET-9')).resolves.toMatchObject({ assetId: 'ASSET-402', assetType: 'forklift', symptom: 'hydraulics' });
    expect(requestJira.mock.calls[0][0]).toBe('/rest/api/3/issue/FLEET-9?fields=summary,description');
  });
  it('rejects bad keys before calling Jira', async () => {
    const { svc, requestJira } = make();
    await expect(svc.getIssueContext('../admin')).rejects.toBeInstanceOf(InputError);
    expect(requestJira).not.toHaveBeenCalled();
  });
});

describe('getAssetHistory', () => {
  it('posts the JQL and summarises', async () => {
    const { svc, requestJira } = make();
    requestJira.mockResolvedValue(ok({ issues: [
      { key: 'FLEET-7', fields: { summary: 's', status: { name: 'Done' }, created: '2026-11-20T09:00:00Z', comment: { comments: [
        { author: { displayName: 'Ana' }, created: '2026-11-21T08:00:00Z', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Seal replaced' }] }] } },
      ] } } },
      { key: 'FLEET-9', fields: { summary: 's', status: { name: 'Open' }, created: '2026-12-09T09:00:00Z' } },
    ] }));
    const h = await svc.getAssetHistory({ assetId: 'asset-402', currentKey: 'FLEET-9' });
    const body = JSON.parse(requestJira.mock.calls[0][1].body);
    expect(body.jql).toBe('text ~ "\\"ASSET-402\\"" ORDER BY created DESC');
    expect(h).toMatchObject({ assetId: 'ASSET-402', failuresInWindow: 2, repeatFailure: true });
    expect(h.lastTechnicianNote.text).toBe('Seal replaced');
  });
  it('rejects unsafe asset IDs', async () => {
    const { svc } = make();
    await expect(svc.getAssetHistory({ assetId: 'x" OR 1=1' })).rejects.toBeInstanceOf(InputError);
  });
  it('reports HTTP failure by status only', async () => {
    const { svc, requestJira } = make();
    requestJira.mockResolvedValue({ ok: false, status: 403, json: async () => ({ secret: 'body' }) });
    await expect(svc.getAssetHistory({ assetId: 'ASSET-1' })).rejects.toThrow('Jira search failed with HTTP 403');
  });
});

describe('findRepairSop', () => {
  it('searches Confluence, ranks and parses the best page', async () => {
    const { svc, requestConfluence } = make();
    requestConfluence.mockResolvedValue(ok({
      _links: { base: 'https://acme.atlassian.net/wiki' },
      results: [
        { id: '9', title: 'Holiday rota', body: { storage: { value: '<p>x</p>' } } },
        { id: '1', title: 'SOP: Forklift hydraulic leak', metadata: { labels: { results: [{ name: 'sop' }] } }, _links: { webui: '/spaces/OPS/pages/1' },
          body: { storage: { value: '<ul><li>Lockout the key switch</li><li>Replace seal P/N HC-4471-K</li></ul>' } } },
      ],
    }));
    const r = await svc.findRepairSop({ assetType: 'forklift', symptom: 'hydraulic leak' });
    expect(requestConfluence.mock.calls[0][0]).toContain('/wiki/rest/api/content/search?cql=type%20%3D%20page');
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0]).toMatchObject({ id: '1', url: 'https://acme.atlassian.net/wiki/spaces/OPS/pages/1', parts: ['HC-4471-K'] });
    expect(r.matches[0].safety[0].text).toBe('Lockout the key switch');
  });
  it('needs at least one input', async () => {
    const { svc } = make();
    await expect(svc.findRepairSop({})).rejects.toBeInstanceOf(InputError);
  });
});

describe('checklist', () => {
  it('persists and clears items per issue', async () => {
    const { svc } = make();
    await svc.setChecklistItem('FLEET-9', 's1', true);
    await svc.setChecklistItem('FLEET-9', 'p2', true);
    await svc.setChecklistItem('FLEET-9', 's1', false);
    expect(await svc.getChecklist('FLEET-9')).toEqual({ checked: { p2: true } });
    expect(await svc.getChecklist('FLEET-10')).toEqual({ checked: {} });
  });
  it('rejects odd item ids', async () => {
    const { svc } = make();
    await expect(svc.setChecklistItem('FLEET-9', '__proto__"', true)).rejects.toBeInstanceOf(InputError);
  });
});

describe('logDiagnosticSignoff', () => {
  it('posts an ADF comment and stores the record', async () => {
    const { svc, requestJira, storage } = make();
    requestJira.mockResolvedValue(ok({ id: '10001' }, 201));
    const r = await svc.logDiagnosticSignoff({
      issueKey: 'FLEET-9', technician: ' Ana  Ruiz ', completedSteps: '["Lockout","Replace seal"]', partsNeeded: 'HC-4471-K',
      assetId: 'asset-402', source: 'panel', actorAccountId: '5b10ac8d82e05b22cc7d4ef5',
    });
    expect(r).toEqual({ ok: true, issueKey: 'FLEET-9', commentId: '10001', signedAt: '2026-12-10T12:00:00.000Z', stepsRecorded: 2, partsRequested: ['HC-4471-K'] });
    const [path, init] = requestJira.mock.calls[0];
    expect(path).toBe('/rest/api/3/issue/FLEET-9/comment');
    const adf = JSON.parse(init.body).body;
    expect(adf.type).toBe('doc');
    expect(JSON.stringify(adf)).toContain('Ana Ruiz');
    expect(JSON.stringify(adf)).toContain('"type":"mention"');
    const stored = await storage.get('signoffs:FLEET-9');
    expect(stored[0]).toMatchObject({ technician: 'Ana Ruiz', assetId: 'ASSET-402', commentId: '10001', source: 'panel' });
  });

  it('validates before writing anything', async () => {
    const { svc, requestJira, storage } = make();
    await expect(svc.logDiagnosticSignoff({ issueKey: 'FLEET-9', technician: '', completedSteps: ['a'] })).rejects.toThrow('technician is required');
    await expect(svc.logDiagnosticSignoff({ issueKey: 'FLEET-9', technician: 'Ana', completedSteps: [] })).rejects.toThrow('completedSteps');
    await expect(svc.logDiagnosticSignoff({ issueKey: 'bad', technician: 'Ana', completedSteps: ['a'] })).rejects.toThrow('Invalid issue key');
    expect(requestJira).not.toHaveBeenCalled();
    expect(storage._m.size).toBe(0);
  });

  it('does not store a sign-off when the comment fails', async () => {
    const { svc, requestJira, storage } = make();
    requestJira.mockResolvedValue({ ok: false, status: 404 });
    await expect(svc.logDiagnosticSignoff({ issueKey: 'FLEET-9', technician: 'Ana', completedSteps: ['a'] })).rejects.toThrow('HTTP 404');
    expect(storage._m.size).toBe(0);
  });

  it('drops a malformed account id instead of putting it in the comment', async () => {
    const { svc, requestJira } = make();
    requestJira.mockResolvedValue(ok({ id: '1' }, 201));
    await svc.logDiagnosticSignoff({ issueKey: 'FLEET-9', technician: 'Ana', completedSteps: ['a'], actorAccountId: '<script>' });
    expect(requestJira.mock.calls[0][1].body).not.toContain('mention');
  });

  it('keeps at most 20 sign-offs per issue', async () => {
    const { svc, requestJira, storage } = make();
    requestJira.mockResolvedValue(ok({ id: '1' }, 201));
    for (let i = 0; i < 22; i++) await svc.logDiagnosticSignoff({ issueKey: 'FLEET-9', technician: 'Ana', completedSteps: [`s${i}`] });
    expect(await storage.get('signoffs:FLEET-9')).toHaveLength(20);
  });
});

describe('buildSignoffAdf', () => {
  it('shows placeholders for empty lists', () => {
    const adf = buildSignoffAdf({ technician: 'Ana', signedAt: 't', completedSteps: [], partsNeeded: [], source: 'mcp' });
    const s = JSON.stringify(adf);
    expect(s).toContain('None recorded.');
    expect(s).toContain('No parts requested.');
    expect(s).toContain('via MCP');
  });
});
