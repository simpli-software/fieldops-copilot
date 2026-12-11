import { describe, expect, it, vi } from 'vitest';
import { createService, InputError } from '../src/lib/service.js';
import { buildSignoffAdf } from '../src/lib/signoff.js';

// Stand-in for @forge/api's route tag: encodes interpolated values like the real one.
const route = (strings, ...vals) => strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '');
const ok = (body, status = 200) => ({ ok: true, status, json: async () => body });
const fail = (status) => ({ ok: false, status, json: async () => ({ secret: 'body' }) });
const memoryStorage = () => {
  const m = new Map();
  return {
    get: async (k) => m.get(k),
    set: async (k, v) => void m.set(k, v),
    delete: async (k) => void m.delete(k),
    listPrefix: async (p) => [...m.entries()].filter(([k]) => k.startsWith(p)).map(([key, value]) => ({ key, value })),
    _m: m,
  };
};
const NOW = Date.parse('2026-12-10T12:00:00Z');
const CALLER = '5b10ac8d82e05b22cc7d4ef5';

function make(overrides = {}) {
  const storage = memoryStorage();
  const requestJira = vi.fn();
  const requestConfluence = vi.fn();
  const svc = createService({ requestJira, requestConfluence, route, storage, now: () => NOW, ...overrides });
  return { svc, storage, requestJira, requestConfluence };
}

// Routes Jira calls by path so tests can describe a site instead of a call order.
// browse/comment: issue ids the caller holds that permission on (null = all).
function jiraSite({ issues = {}, search = [], browse = null, comment = null, commentStatus = 201 }) {
  return vi.fn(async (path, init) => {
    if (path.startsWith('/rest/api/3/permissions/check')) {
      const body = JSON.parse(init.body);
      return ok({
        projectPermissions: body.projectPermissions.map((pp) => {
          const allow = pp.permissions[0] === 'ADD_COMMENTS' ? comment : browse;
          return { permission: pp.permissions[0], issues: pp.issues.filter((id) => allow === null || allow.includes(String(id))) };
        }),
      });
    }
    if (path === '/rest/api/3/search/jql') return ok({ issues: search });
    const m = path.match(/^\/rest\/api\/3\/issue\/([^/?]+)(\/comment)?/);
    if (m && m[2]) return commentStatus < 300 ? ok({ id: '10001' }, commentStatus) : fail(commentStatus);
    if (m) return issues[decodeURIComponent(m[1])] ? ok(issues[decodeURIComponent(m[1])]) : fail(404);
    throw new Error(`unexpected ${path}`);
  });
}

describe('createService', () => {
  it('refuses an app-mode service without a valid caller', () => {
    expect(() => make({ actor: { accountId: '' } })).toThrow(InputError);
    expect(() => make({ actor: { accountId: '<script>' } })).toThrow(InputError);
  });
});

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

describe('getIssueContext as the app', () => {
  const issues = { 'FLEET-9': { id: '10042', key: 'FLEET-9', fields: { summary: 'Forklift ASSET-402 hydraulic leak', description: null } } };
  it('returns the ticket only when the caller can browse it', async () => {
    const ok1 = make({ requestJira: jiraSite({ issues, browse: ['10042'] }), actor: { accountId: CALLER } });
    await expect(ok1.svc.getIssueContext('FLEET-9')).resolves.toMatchObject({ issueKey: 'FLEET-9', assetId: 'ASSET-402' });
    const denied = make({ requestJira: jiraSite({ issues, browse: [] }), actor: { accountId: CALLER } });
    await expect(denied.svc.getIssueContext('FLEET-9')).rejects.toThrow('Issue not found, or you do not have permission to view it');
    const missing = make({ requestJira: jiraSite({ issues: {} }), actor: { accountId: CALLER } });
    await expect(missing.svc.getIssueContext('NOPE-1')).rejects.toThrow('Issue not found, or you do not have permission to view it');
  });
});

describe('triageTicket', () => {
  const issue = (summary) => ({ 'FLEET-9': { id: '9', key: 'FLEET-9', fields: { summary, description: null } } });
  it('returns the ticket, history and best procedure in one call', async () => {
    const requestJira = jiraSite({ issues: issue('Forklift ASSET-402 hydraulic leak'), search: searchHits.slice(0, 2) });
    const requestConfluence = vi.fn(async () => ok({ ...confluenceResults, results: confluenceResults.results.slice(0, 2) }));
    const { svc } = make({ requestJira, requestConfluence });
    const t = await svc.triageTicket({ issueKey: 'FLEET-9' });
    expect(t.issue).toEqual({ key: 'FLEET-9', summary: 'Forklift ASSET-402 hydraulic leak', description: '' });
    expect(t.asset).toEqual({ id: 'ASSET-402', type: 'forklift', symptom: 'hydraulics' });
    expect(t.history).toMatchObject({ repeatFailure: true, failuresInWindow: 2 });
    expect(t.procedure).toMatchObject({ id: '1', parts: ['HC-4471-K'] });
    expect(t.otherProcedures).toEqual([]);
  });
  it('as the app, filters every part of the triage for the caller', async () => {
    const requestJira = jiraSite({ issues: issue('Forklift ASSET-402 hydraulic leak'), search: searchHits, browse: ['9', '7'] });
    const requestConfluence = vi.fn(async (path) => (path.includes('/permission/check') ? ok({ hasPermission: !path.includes('/content/2/') }) : ok(confluenceResults)));
    const { svc } = make({ requestJira, requestConfluence, actor: { accountId: CALLER } });
    const t = await svc.triageTicket({ issueKey: 'FLEET-9' });
    expect(t.history.tickets.map((x) => x.key)).toEqual(['FLEET-7']);
    expect(t.procedure.id).toBe('1');
    expect(JSON.stringify(t)).not.toMatch(/secret HR note|secret step|HR-50/);

    const hidden = make({ requestJira: jiraSite({ issues: issue('Forklift ASSET-402 hydraulic leak'), browse: [] }), requestConfluence, actor: { accountId: CALLER } });
    await expect(hidden.svc.triageTicket({ issueKey: 'FLEET-9' })).rejects.toThrow('Issue not found, or you do not have permission to view it');
  });

  it('copes with a ticket that has no asset tag and nothing searchable', async () => {
    const requestConfluence = vi.fn();
    const { svc } = make({ requestJira: jiraSite({ issues: issue('Help please, urgent') }), requestConfluence });
    const t = await svc.triageTicket({ issueKey: 'FLEET-9' });
    expect(t).toMatchObject({ asset: { id: null, type: null, symptom: null }, history: null, procedure: null });
    expect(requestConfluence).not.toHaveBeenCalled();
  });
  it('searches procedures on the ticket\'s own words for an unknown industry', async () => {
    const requestConfluence = vi.fn(async () => ok({ results: [{ id: '5', title: 'Conveyor belt slip procedure', body: { storage: { value: '<ol><li>Check belt tension</li></ol>' } } }] }));
    const { svc } = make({ requestJira: jiraSite({ issues: issue('Conveyor belt slipping at packing line') }), requestConfluence });
    const t = await svc.triageTicket({ issueKey: 'FLEET-9' });
    expect(decodeURIComponent(requestConfluence.mock.calls[0][0])).toContain('text ~ "conveyor"');
    expect(t.procedure).toMatchObject({ id: '5', title: 'Conveyor belt slip procedure' });
  });
});

const searchHits = [
  { id: '7', key: 'FLEET-7', fields: { summary: 's', status: { name: 'Done' }, created: '2026-11-20T09:00:00Z', comment: { comments: [
    { author: { displayName: 'Ana' }, created: '2026-11-21T08:00:00Z', body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Seal replaced' }] }] } },
    { author: { displayName: 'HR' }, created: '2026-11-22T08:00:00Z', visibility: { type: 'role', value: 'Administrators' }, body: 'restricted note' },
  ] } } },
  { id: '9', key: 'FLEET-9', fields: { summary: 's', status: { name: 'Open' }, created: '2026-12-09T09:00:00Z' } },
  { id: '50', key: 'HR-50', fields: { summary: 'ASSET-402 private', status: { name: 'Open' }, created: '2026-12-01T09:00:00Z', comment: { comments: [
    { author: { displayName: 'HR' }, created: '2026-12-02T08:00:00Z', body: 'secret HR note' },
  ] } } },
];

describe('getAssetHistory', () => {
  it('posts the JQL, summarises and drops restricted comments (panel / asUser)', async () => {
    const { svc, requestJira } = make();
    requestJira.mockResolvedValue(ok({ issues: searchHits.slice(0, 2) }));
    const h = await svc.getAssetHistory({ assetId: 'asset-402', currentKey: 'FLEET-9' });
    const body = JSON.parse(requestJira.mock.calls[0][1].body);
    expect(body.jql).toBe('(summary ~ "\\"ASSET-402\\"" OR description ~ "\\"ASSET-402\\"") ORDER BY created DESC');
    expect(h).toMatchObject({ assetId: 'ASSET-402', failuresInWindow: 2, repeatFailure: true, truncated: false });
    expect(h.lastTechnicianNote.text).toBe('Seal replaced');
    expect(JSON.stringify(h)).not.toContain('restricted note');
    expect(requestJira).toHaveBeenCalledTimes(1); // no permission check as the user
  });

  it('as the app, only returns issues the caller can browse', async () => {
    const requestJira = jiraSite({ search: searchHits, browse: ['7', '9'] });
    const { svc } = make({ requestJira, actor: { accountId: CALLER } });
    const h = await svc.getAssetHistory({ assetId: 'ASSET-402', currentKey: 'FLEET-9' });
    expect(h.tickets.map((t) => t.key)).toEqual(['FLEET-7']);
    expect(h.totalTickets).toBe(2);
    expect(JSON.stringify(h)).not.toContain('secret HR note');
    const check = requestJira.mock.calls.find(([p]) => p === '/rest/api/3/permissions/check');
    expect(JSON.parse(check[1].body)).toEqual({ accountId: CALLER, projectPermissions: [{ permissions: ['BROWSE_PROJECTS'], issues: [7, 9, 50] }] });
  });

  it('as the app, fails closed when the permission check fails', async () => {
    const requestJira = vi.fn(async (path) => (path === '/rest/api/3/search/jql' ? ok({ issues: searchHits }) : fail(403)));
    const { svc } = make({ requestJira, actor: { accountId: CALLER } });
    await expect(svc.getAssetHistory({ assetId: 'ASSET-402' })).rejects.toThrow('Permission check failed with HTTP 403');
  });

  it('flags a truncated search', async () => {
    const { svc, requestJira } = make();
    requestJira.mockResolvedValue(ok({ issues: [], nextPageToken: 'abc' }));
    expect((await svc.getAssetHistory({ assetId: 'ASSET-1' })).truncated).toBe(true);
  });

  it('rejects unsafe asset IDs', async () => {
    const { svc } = make();
    await expect(svc.getAssetHistory({ assetId: 'x" OR 1=1' })).rejects.toBeInstanceOf(InputError);
  });

  it('reports HTTP failure by status only', async () => {
    const { svc, requestJira } = make();
    requestJira.mockResolvedValue(fail(403));
    await expect(svc.getAssetHistory({ assetId: 'ASSET-1' })).rejects.toThrow(/^Jira search failed with HTTP 403$/);
  });
});

const confluenceResults = {
  _links: { base: 'https://acme.atlassian.net/wiki' },
  results: [
    { id: '9', title: 'Holiday rota', body: { storage: { value: '<p>x</p>' } } },
    { id: '1', title: 'SOP: Forklift hydraulic leak', metadata: { labels: { results: [{ name: 'sop' }] } }, _links: { webui: '/spaces/OPS/pages/1' },
      body: { storage: { value: '<ul><li>Lockout the key switch</li><li>Replace seal P/N HC-4471-K</li></ul>' } } },
    { id: '2', title: 'Forklift hydraulic SOP (HR restricted copy)', body: { storage: { value: '<ol><li>secret step</li></ol>' } } },
  ],
};

describe('findRepairSop', () => {
  it('searches Confluence, ranks and parses the best page', async () => {
    const { svc, requestConfluence } = make();
    requestConfluence.mockResolvedValue(ok({ ...confluenceResults, results: confluenceResults.results.slice(0, 2) }));
    const r = await svc.findRepairSop({ assetType: 'forklift', symptom: 'hydraulic leak' });
    expect(requestConfluence.mock.calls[0][0]).toContain('/wiki/rest/api/content/search?cql=type%20%3D%20page');
    expect(r.matches[0]).toMatchObject({ id: '1', url: 'https://acme.atlassian.net/wiki/spaces/OPS/pages/1', parts: ['HC-4471-K'] });
    expect(r.matches[0].safety[0].text).toBe('Lockout the key switch');
  });

  it('as the app, drops pages the caller cannot read', async () => {
    const requestConfluence = vi.fn(async (path, init) => {
      if (path.includes('/permission/check')) {
        expect(JSON.parse(init.body)).toEqual({ subject: { type: 'user', identifier: CALLER }, operation: 'read' });
        return ok({ hasPermission: !path.includes('/content/2/') });
      }
      return ok(confluenceResults);
    });
    const { svc } = make({ requestConfluence, actor: { accountId: CALLER } });
    const r = await svc.findRepairSop({ assetType: 'forklift', symptom: 'hydraulic leak' });
    expect(r.matches.map((m) => m.id)).toEqual(['1']);
    expect(JSON.stringify(r)).not.toContain('secret step');
  });

  it('needs at least one input, but a ticket with nothing searchable just has no procedure', async () => {
    const { svc, requestConfluence } = make();
    await expect(svc.findRepairSop({})).rejects.toBeInstanceOf(InputError);
    await expect(svc.findRepairSop({ assetType: '', symptom: '', text: 'Help please, urgent' })).resolves.toMatchObject({ matches: [] });
    expect(requestConfluence).not.toHaveBeenCalled();
  });
});

describe('checklist', () => {
  it('stores one key per item, scoped to issue and page', async () => {
    const { svc, storage } = make();
    await svc.setChecklistItem('10042', '1', 's-abc', true);
    await svc.setChecklistItem('10042', '1', 'p-def', true);
    await svc.setChecklistItem('10042', '1', 's-abc', false);
    await svc.setChecklistItem('10042', '2', 'p-xyz', true);
    expect(await svc.getChecklist('10042', '1')).toEqual({ pageId: '1', checked: { 'p-def': true } });
    expect(await svc.getChecklist('10042', '2')).toEqual({ pageId: '2', checked: { 'p-xyz': true } });
    expect(await svc.getChecklist('10043', '1')).toEqual({ pageId: '1', checked: {} });
    expect([...storage._m.keys()].sort()).toEqual(['checklist:10042:1:p-def', 'checklist:10042:2:p-xyz']);
  });

  it('keeps both ticks when two saves run at once', async () => {
    const { svc } = make();
    await Promise.all([svc.setChecklistItem('10042', '1', 's-a', true), svc.setChecklistItem('10042', '1', 's-b', true)]);
    expect((await svc.getChecklist('10042', '1')).checked).toEqual({ 's-a': true, 's-b': true });
  });

  it('rejects odd ids', async () => {
    const { svc } = make();
    await expect(svc.setChecklistItem('10042', '1', '__proto__', true)).rejects.toBeInstanceOf(InputError);
    await expect(svc.setChecklistItem('FLEET-9', '1', 's-a', true)).rejects.toBeInstanceOf(InputError);
    await expect(svc.getChecklist('10042', '1:x')).rejects.toBeInstanceOf(InputError);
  });
});

const issue9 = { 'FLEET-9': { id: '10042', key: 'FLEET-9' } };
const signoff = (over = {}) => ({ issueKey: 'FLEET-9', technician: 'Ana', completedSteps: ['a'], ...over });

describe('logDiagnosticSignoff', () => {
  it('posts an internal ADF comment and stores the record (panel)', async () => {
    const requestJira = jiraSite({ issues: issue9 });
    const { svc, storage } = make({ requestJira });
    const r = await svc.logDiagnosticSignoff(signoff({
      technician: ' Ana  Ruiz ', completedSteps: '["Lockout","Replace seal"]', partsNeeded: 'HC-4471-K',
      assetId: 'asset-402', source: 'panel', actorAccountId: CALLER,
    }));
    expect(r).toEqual({ ok: true, issueKey: 'FLEET-9', commentId: '10001', signedAt: '2026-12-10T12:00:00.000Z', stepsRecorded: 2, partsRequested: ['HC-4471-K'], auditCopySaved: true });
    const [path, init] = requestJira.mock.calls.find(([p]) => p.endsWith('/comment'));
    expect(path).toBe('/rest/api/3/issue/10042/comment');
    const body = JSON.parse(init.body);
    expect(body.properties).toEqual([{ key: 'sd.public.comment', value: { internal: true } }]);
    expect(JSON.stringify(body.body)).toContain('Ana Ruiz');
    expect(JSON.stringify(body.body)).toContain(`"id":"${CALLER}"`);
    const stored = await storage.get('signoffs:10042');
    expect(stored[0]).toMatchObject({ technician: 'Ana Ruiz', assetId: 'ASSET-402', commentId: '10001', source: 'panel', actorAccountId: CALLER });
    expect(requestJira.mock.calls.some(([p]) => p.includes('permissions/check'))).toBe(false);
  });

  it('as the app, checks browse + comment for the caller and records the caller', async () => {
    const requestJira = jiraSite({ issues: issue9, browse: ['10042'], comment: ['10042'] });
    const { svc, storage } = make({ requestJira, actor: { accountId: CALLER } });
    await svc.logDiagnosticSignoff(signoff({ actorAccountId: 'someone-else' }));
    const check = requestJira.mock.calls.find(([p]) => p.includes('permissions/check'));
    expect(JSON.parse(check[1].body).projectPermissions).toEqual([
      { permissions: ['BROWSE_PROJECTS'], issues: [10042] },
      { permissions: ['ADD_COMMENTS'], issues: [10042] },
    ]);
    expect((await storage.get('signoffs:10042'))[0].actorAccountId).toBe(CALLER);
  });

  it('as the app, refuses a caller without comment permission, same message as a missing issue', async () => {
    const noComment = jiraSite({ issues: issue9, browse: ['10042'], comment: [] });
    const a = make({ requestJira: noComment, actor: { accountId: CALLER } });
    await expect(a.svc.logDiagnosticSignoff(signoff())).rejects.toThrow('Issue not found, or you do not have permission to comment on it');
    expect(noComment.mock.calls.some(([p]) => p.endsWith('/comment'))).toBe(false);
    expect(a.storage._m.size).toBe(0);

    const missing = make({ requestJira: jiraSite({ issues: {} }), actor: { accountId: CALLER } });
    await expect(missing.svc.logDiagnosticSignoff(signoff({ issueKey: 'NOPE-1' }))).rejects.toThrow('Issue not found, or you do not have permission to comment on it');
  });

  it('validates before calling Jira', async () => {
    const { svc, requestJira, storage } = make();
    await expect(svc.logDiagnosticSignoff(signoff({ technician: '' }))).rejects.toThrow('technician is required');
    await expect(svc.logDiagnosticSignoff(signoff({ completedSteps: [] }))).rejects.toThrow('completedSteps');
    await expect(svc.logDiagnosticSignoff(signoff({ issueKey: 'bad' }))).rejects.toThrow('Invalid issue key');
    expect(requestJira).not.toHaveBeenCalled();
    expect(storage._m.size).toBe(0);
  });

  it('does not store a sign-off when the comment fails', async () => {
    const { svc, storage } = make({ requestJira: jiraSite({ issues: issue9, commentStatus: 500 }) });
    await expect(svc.logDiagnosticSignoff(signoff())).rejects.toThrow('HTTP 500');
    expect(storage._m.size).toBe(0);
  });

  it('still reports success when only the audit copy fails, so nobody retries into a second comment', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const requestJira = jiraSite({ issues: issue9 });
    const storage = { ...memoryStorage(), set: async () => { throw Object.assign(new Error('KVS down'), { status: 401 }); } };
    const { svc } = make({ requestJira, storage });
    await expect(svc.logDiagnosticSignoff(signoff())).resolves.toMatchObject({ ok: true, commentId: '10001', auditCopySaved: false });
    expect(requestJira.mock.calls.filter(([p]) => p.endsWith('/comment'))).toHaveLength(1);
    log.mockRestore();
  });

  it('drops a malformed account id instead of putting it in the comment', async () => {
    const requestJira = jiraSite({ issues: issue9 });
    const { svc } = make({ requestJira });
    await svc.logDiagnosticSignoff(signoff({ actorAccountId: '<script>' }));
    expect(requestJira.mock.calls.find(([p]) => p.endsWith('/comment'))[1].body).not.toContain('mention');
  });

  it('keeps at most 20 sign-offs per issue', async () => {
    const { svc, storage } = make({ requestJira: jiraSite({ issues: issue9 }) });
    for (let i = 0; i < 22; i++) await svc.logDiagnosticSignoff(signoff({ completedSteps: [`s${i}`] }));
    expect(await storage.get('signoffs:10042')).toHaveLength(20);
  });
});

describe('buildSignoffAdf', () => {
  it('shows placeholders for empty lists', () => {
    const s = JSON.stringify(buildSignoffAdf({ technician: 'Ana', signedAt: 't', completedSteps: [], partsNeeded: [], source: 'mcp' }));
    expect(s).toContain('None recorded.');
    expect(s).toContain('No parts requested.');
    expect(s).toContain('via MCP');
  });
});

describe('settings', () => {
  const craneIssue = { 'FLEET-9': { id: '9', key: 'FLEET-9', fields: { summary: 'Crane CR-7 cable fraying', description: null } } };
  const withConfig = (config) => {
    const m = make({ requestJira: jiraSite({ issues: craneIssue }) });
    if (config) m.storage._m.set('config', config);
    return m;
  };
  const apps = { 'panel (as the user)': {}, 'MCP (as the app)': { actor: { accountId: CALLER } } };

  for (const [mode, extra] of Object.entries(apps)) {
    it(`${mode}: detects CR-7 after the CR prefix is added`, async () => {
      const m = make({ requestJira: jiraSite({ issues: craneIssue, browse: ['9'] }), ...extra });
      expect((await m.svc.getIssueContext('FLEET-9')).assetId).toBeNull();
      m.storage._m.set('config', { assetPrefixes: ['ASSET', 'CR'] });
      const fresh = make({ requestJira: jiraSite({ issues: craneIssue, browse: ['9'] }), storage: m.storage, ...extra });
      expect((await fresh.svc.getIssueContext('FLEET-9')).assetId).toBe('CR-7');
    });

    it(`${mode}: triage finds CR-7 and its history, and a removed prefix stops matching`, async () => {
      const storage = memoryStorage();
      storage._m.set('config', { assetPrefixes: ['CR'] });
      const requestJira = jiraSite({ issues: craneIssue, search: [], browse: ['9'] });
      const t = await make({ requestJira, requestConfluence: vi.fn(async () => ok({ results: [] })), storage, ...extra }).svc.triageTicket({ issueKey: 'FLEET-9' });
      expect(t.asset.id).toBe('CR-7');
      expect(t.history).toMatchObject({ assetId: 'CR-7', totalTickets: 0 });
      const search = requestJira.mock.calls.find(([p]) => p === '/rest/api/3/search/jql');
      expect(JSON.parse(search[1].body).jql).toContain('CR-7');

      storage._m.set('config', { assetPrefixes: ['ASSET'] });
      const gone = await make({ requestJira: jiraSite({ issues: craneIssue, browse: ['9'] }), requestConfluence: vi.fn(async () => ok({ results: [] })), storage, ...extra }).svc.triageTicket({ issueKey: 'FLEET-9' });
      expect(gone.asset.id).toBeNull();
      expect(gone.history).toBeNull();
    });
  }

  it('with nothing stored, today\'s prefixes apply', async () => {
    const { svc } = withConfig(null);
    expect((await svc.getIssueContext('FLEET-9')).assetId).toBeNull();
    const m = make({ requestJira: vi.fn().mockResolvedValue(ok({ fields: { summary: 'Bus UNIT-12 overheating', description: null } })) });
    expect((await m.svc.getIssueContext('FLEET-9')).assetId).toBe('UNIT-12');
  });

  it('reads settings once per invocation', async () => {
    const m = make({ requestJira: jiraSite({ issues: craneIssue }), requestConfluence: vi.fn(async () => ok({ results: [] })) });
    const get = vi.spyOn(m.storage, 'get');
    await m.svc.triageTicket({ issueKey: 'FLEET-9' });
    expect(get.mock.calls.filter(([k]) => k === 'config')).toHaveLength(1);
  });

  it('the search CQL carries the configured labels and space key, injection-safe', async () => {
    const storage = memoryStorage();
    storage._m.set('config', { procedureLabels: ['howto'], procedureSpaceKey: 'OPS" OR space = "HR' });
    const { svc, requestConfluence } = make({ storage });
    requestConfluence.mockResolvedValue(ok({ results: [] }));
    await svc.findRepairSop({ assetType: 'forklift', symptom: 'hydraulic leak' });
    const cql = decodeURIComponent(requestConfluence.mock.calls[0][0]);
    // an invalid stored space key is ignored (default: every space), never put in the query
    expect(cql).not.toContain('space =');
    expect(cql).toContain('label in ("howto")');

    storage._m.set('config', { procedureSpaceKey: 'OPS' });
    const ok2 = make({ storage });
    ok2.requestConfluence.mockResolvedValue(ok({ results: [] }));
    await ok2.svc.findRepairSop({ assetType: 'forklift', symptom: 'hydraulic leak' });
    expect(decodeURIComponent(ok2.requestConfluence.mock.calls[0][0])).toContain('type = page AND space = "OPS" AND (label in ("sop"');
  });

  it('a page with a configured label is offered, and one with a removed label is not', async () => {
    const page = { id: '5', title: 'Forklift hydraulic leak', metadata: { labels: { results: [{ name: 'howto' }] } }, body: { storage: { value: '<ol><li>Check the hydraulic leak at the seal</li></ol><p>forklift</p>' } } };
    const storage = memoryStorage();
    const a = make({ storage });
    a.requestConfluence.mockResolvedValue(ok({ results: [page] }));
    expect((await a.svc.findRepairSop({ assetType: 'forklift', symptom: 'hydraulic leak' })).matches).toEqual([]);
    storage._m.set('config', { procedureLabels: ['howto'] });
    const b = make({ storage });
    b.requestConfluence.mockResolvedValue(ok({ results: [page] }));
    expect((await b.svc.findRepairSop({ assetType: 'forklift', symptom: 'hydraulic leak' })).matches.map((m) => m.id)).toEqual(['5']);
  });

  it('a stored threshold of 3 needs 3 tickets in the window, not 2', async () => {
    const storage = memoryStorage();
    storage._m.set('config', { repeatWindowDays: 90, repeatThreshold: 3 });
    const two = make({ storage });
    two.requestJira.mockResolvedValue(ok({ issues: searchHits.slice(0, 2) }));
    // two past tickets inside the window plus none else: below the threshold of 3
    expect(await two.svc.getAssetHistory({ assetId: 'ASSET-402', currentKey: 'FLEET-9' })).toMatchObject({ failuresInWindow: 2, repeatFailure: false });
    const three = make({ storage });
    three.requestJira.mockResolvedValue(ok({ issues: searchHits.slice(0, 3) }));
    expect(await three.svc.getAssetHistory({ assetId: 'ASSET-402', currentKey: 'FLEET-9' })).toMatchObject({ failuresInWindow: 3, repeatFailure: true });
  });

  it('findRepairSop leaves the stored asset prefix out of the search terms', async () => {
    const storage = memoryStorage();
    storage._m.set('config', { assetPrefixes: ['CR'] });
    const { svc, requestConfluence } = make({ storage });
    requestConfluence.mockResolvedValue(ok({ results: [] }));
    await svc.findRepairSop({ text: 'Crane CR-7 fraying' });
    const cql = decodeURIComponent(requestConfluence.mock.calls[0][0]);
    expect(cql).toContain('fraying');
    expect(cql.toLowerCase()).not.toMatch(/"cr"|cr-7|"cr-/);
  });

  it('the repeat window and threshold come from the settings', async () => {
    const storage = memoryStorage();
    storage._m.set('config', { repeatWindowDays: 7, repeatThreshold: 2 });
    const { svc, requestJira } = make({ storage });
    requestJira.mockResolvedValue(ok({ issues: searchHits.slice(0, 2) }));
    // FLEET-7 is 20 days old, FLEET-9 one day: only one is inside 7 days
    expect(await svc.getAssetHistory({ assetId: 'ASSET-402', currentKey: 'FLEET-9' })).toMatchObject({ windowDays: 7, failuresInWindow: 1, repeatFailure: false });
  });
});
