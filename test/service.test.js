import { describe, expect, it, vi } from 'vitest';
import { createService, InputError } from '../src/lib/service.js';
import { buildSignoffAdf } from '../src/lib/signoff.js';
import { safely } from '../src/lib/errors.js';
import { adf as demoAdf, tickets as demoTickets } from '../src/lib/demo-data.js';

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
// browse/comment/edit: issue ids the caller holds that permission on (null = all).
// labelStatus: the answer to the label update (PUT on the issue).
function jiraSite({ issues = {}, search = [], browse = null, comment = null, edit = null, commentStatus = 201, labelStatus = 204 }) {
  return vi.fn(async (path, init) => {
    if (path.startsWith('/rest/api/3/permissions/check')) {
      const body = JSON.parse(init.body);
      return ok({
        projectPermissions: body.projectPermissions.map((pp) => {
          const allow = { ADD_COMMENTS: comment, EDIT_ISSUES: edit }[pp.permissions[0]] ?? browse;
          return { permission: pp.permissions[0], issues: pp.issues.filter((id) => allow === null || allow.includes(String(id))) };
        }),
      });
    }
    if (path === '/rest/api/3/search/jql') return ok({ issues: search });
    const m = path.match(/^\/rest\/api\/3\/issue\/([^/?]+)(\/comment)?/);
    if (m && init?.method === 'PUT') return labelStatus < 300 ? ok(null, labelStatus) : fail(labelStatus);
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

const issue9 = { 'FLEET-9': { id: '10042', key: 'FLEET-9', fields: { summary: 'Forklift ASSET-402 hydraulic leak', description: null } } };
const signoff = (over = {}) => ({ issueKey: 'FLEET-9', technician: 'Ana', completedSteps: ['a'], ...over });

describe('logDiagnosticSignoff', () => {
  it('posts an internal ADF comment and stores the record (panel)', async () => {
    const requestJira = jiraSite({ issues: issue9 });
    const { svc, storage } = make({ requestJira });
    const r = await svc.logDiagnosticSignoff(signoff({
      technician: ' Ana  Ruiz ', completedSteps: '["Lockout","Replace seal"]', partsNeeded: 'HC-4471-K',
      assetId: 'asset-402', source: 'panel', actorAccountId: CALLER,
    }));
    expect(r).toEqual({ ok: true, issueKey: 'FLEET-9', commentId: '10001', signedAt: '2026-12-10T12:00:00.000Z', stepsRecorded: 2, partsRequested: ['HC-4471-K'], auditCopySaved: true, assetCopySaved: true, labelsAdded: true });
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

// ---- Sign-off consequences: labels, asset copy, parts used last time, between-failure figure ----

const labelCalls = (requestJira) => requestJira.mock.calls.filter(([, init]) => init?.method === 'PUT');
const commentCalls = (requestJira) => requestJira.mock.calls.filter(([p]) => p.endsWith('/comment'));

describe('sign-off labels', () => {
  it('adds both labels in one additive update when parts were requested', async () => {
    const requestJira = jiraSite({ issues: issue9 });
    const { svc } = make({ requestJira });
    const r = await svc.logDiagnosticSignoff(signoff({ partsNeeded: ['HC-4471-K'] }));
    expect(r).toMatchObject({ ok: true, labelsAdded: true });
    expect(r.labelsNote).toBeUndefined();
    const puts = labelCalls(requestJira);
    expect(puts).toHaveLength(1);
    expect(puts[0][0]).toBe('/rest/api/3/issue/10042');
    expect(JSON.parse(puts[0][1].body)).toEqual({ update: { labels: [{ add: 'oldhand-signed-off' }, { add: 'parts-needed' }] } });
    expect(puts[0][1].body).not.toContain('"fields"'); // never overwrites the labels field
  });

  it('adds only the sign-off label when no parts were requested', async () => {
    const requestJira = jiraSite({ issues: issue9 });
    const { svc } = make({ requestJira });
    await svc.logDiagnosticSignoff(signoff());
    expect(JSON.parse(labelCalls(requestJira)[0][1].body).update.labels).toEqual([{ add: 'oldhand-signed-off' }]);
  });

  it.each([
    [403, /cannot edit this issue/],
    [401, /cannot edit this issue/],
    [400, /Labels field/],
    [500, /could not be added/],
  ])('a %i on the label update never fails the sign-off or repeats the comment', async (status, note) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const requestJira = jiraSite({ issues: issue9, labelStatus: status });
    const { svc, storage } = make({ requestJira });
    const r = await svc.logDiagnosticSignoff(signoff({ partsNeeded: ['x'], assetId: 'ASSET-402' }));
    expect(r).toMatchObject({ ok: true, commentId: '10001', labelsAdded: false, auditCopySaved: true, assetCopySaved: true });
    expect(r.labelsNote).toMatch(note);
    expect(commentCalls(requestJira)).toHaveLength(1);
    expect(await storage.get('signoffs:10042')).toHaveLength(1);
    expect(log.mock.calls.join(' ')).not.toContain('secret'); // status only, never the body
    log.mockRestore();
  });

  it('a thrown error on the label update is reported as labelsAdded: false', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const site = jiraSite({ issues: issue9 });
    const requestJira = vi.fn(async (path, init) => {
      if (init?.method === 'PUT') throw new Error('socket hang up');
      return site(path, init);
    });
    const { svc } = make({ requestJira });
    await expect(svc.logDiagnosticSignoff(signoff())).resolves.toMatchObject({ ok: true, labelsAdded: false });
    log.mockRestore();
  });

  it('as the app, makes no update when the caller cannot edit the issue', async () => {
    const requestJira = jiraSite({ issues: issue9, browse: ['10042'], comment: ['10042'], edit: [] });
    const { svc } = make({ requestJira, actor: { accountId: CALLER } });
    const r = await svc.logDiagnosticSignoff(signoff({ partsNeeded: ['x'] }));
    expect(r).toMatchObject({ ok: true, labelsAdded: false });
    expect(r.labelsNote).toMatch(/cannot edit this issue/);
    expect(labelCalls(requestJira)).toHaveLength(0);
    expect(commentCalls(requestJira)).toHaveLength(1);
  });

  it('as the app, checks EDIT_ISSUES for the caller and then adds the labels', async () => {
    const requestJira = jiraSite({ issues: issue9, browse: ['10042'], comment: ['10042'], edit: ['10042'] });
    const { svc } = make({ requestJira, actor: { accountId: CALLER } });
    await expect(svc.logDiagnosticSignoff(signoff())).resolves.toMatchObject({ labelsAdded: true });
    const edit = requestJira.mock.calls
      .filter(([p]) => p.includes('permissions/check'))
      .map(([, init]) => JSON.parse(init.body))
      .find((b) => b.projectPermissions[0].permissions[0] === 'EDIT_ISSUES');
    expect(edit).toEqual({ accountId: CALLER, projectPermissions: [{ permissions: ['EDIT_ISSUES'], issues: [10042] }] });
    expect(labelCalls(requestJira)).toHaveLength(1);
  });

  it('as the app, fails closed when the edit check itself fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const site = jiraSite({ issues: issue9, browse: ['10042'], comment: ['10042'], edit: ['10042'] });
    const requestJira = vi.fn(async (path, init) => {
      if (path.includes('permissions/check') && JSON.parse(init.body).projectPermissions[0].permissions[0] === 'EDIT_ISSUES') return fail(500);
      return site(path, init);
    });
    const { svc } = make({ requestJira, actor: { accountId: CALLER } });
    await expect(svc.logDiagnosticSignoff(signoff())).resolves.toMatchObject({ ok: true, labelsAdded: false });
    expect(requestJira.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0);
    log.mockRestore();
  });
});

describe('asset copy of sign-offs', () => {
  const taggedIn = (fields) => ({ 'FLEET-9': { id: '10042', key: 'FLEET-9', fields } });
  const adf = (t) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });
  const assetKeys = (storage) => [...storage._m.keys()].filter((k) => k.startsWith('asset-signoffs:'));

  it('keeps the last 10, newest first, under the normalised asset id, with no procedure title', async () => {
    const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`FLEET-${i + 1}`, { id: String(10000 + i), key: `FLEET-${i + 1}`, fields: { summary: 'Forklift ASSET-402 leak', description: null } }]));
    const { svc, storage } = make({ requestJira: jiraSite({ issues: many }) });
    for (let i = 0; i < 12; i++) {
      await svc.logDiagnosticSignoff(signoff({ issueKey: `FLEET-${i + 1}`, assetId: 'asset_402', partsNeeded: [`part-${i}`], sopTitle: 'SOP: Forklift' }));
    }
    const kept = await storage.get('asset-signoffs:ASSET-402');
    expect(kept).toHaveLength(10);
    expect(kept.map((e) => e.partsNeeded[0])).toEqual(Array.from({ length: 10 }, (_, i) => `part-${11 - i}`));
    expect(kept[0]).toEqual({ issueId: '10011', issueKey: 'FLEET-12', signedAt: '2026-12-10T12:00:00.000Z', partsNeeded: ['part-11'] });
    expect(JSON.stringify([...storage._m.entries()].filter(([k]) => k.startsWith('asset-signoffs:')))).not.toContain('sopTitle');
    expect(assetKeys(storage)).toEqual(['asset-signoffs:ASSET-402']);
    // The per-issue audit copy and the comment still carry the procedure title.
    expect((await storage.get('signoffs:10011'))[0].sopTitle).toBe('SOP: Forklift');
  });

  it('holds one slot per ticket: ten sign-offs on one ticket leave other tickets entries in place', async () => {
    const { svc, storage } = make({ requestJira: jiraSite({ issues: issue9 }) });
    const others = [7, 8, 6].map((n) => ({ issueId: String(n), issueKey: `FLEET-${n}`, signedAt: '2026-11-17T09:00:00.000Z', partsNeeded: [`P-${n}`] }));
    storage._m.set('asset-signoffs:ASSET-402', others);
    for (let i = 0; i < 10; i++) await svc.logDiagnosticSignoff(signoff({ assetId: 'ASSET-402', partsNeeded: [`part-${i}`] }));
    const kept = await storage.get('asset-signoffs:ASSET-402');
    expect(kept.map((e) => e.issueKey)).toEqual(['FLEET-9', 'FLEET-7', 'FLEET-8', 'FLEET-6']);
    expect(kept[0].partsNeeded).toEqual(['part-9']);
  });

  it('writes the copy when the asset tag is in the summary', async () => {
    const { svc, storage } = make({ requestJira: jiraSite({ issues: taggedIn({ summary: 'Forklift ASSET-402 leak', description: null }) }) });
    const r = await svc.logDiagnosticSignoff(signoff({ assetId: 'ASSET-402', partsNeeded: ['P-1'] }));
    expect(r.assetCopySaved).toBe(true);
    expect(r.assetCopyNote).toBeUndefined();
    expect(assetKeys(storage)).toEqual(['asset-signoffs:ASSET-402']);
  });

  it('writes the copy when the asset tag is only in the description', async () => {
    const { svc, storage } = make({ requestJira: jiraSite({ issues: taggedIn({ summary: 'Hydraulic leak', description: adf('Unit is Asset 402 in bay 3') }) }) });
    const r = await svc.logDiagnosticSignoff(signoff({ assetId: 'ASSET-402', partsNeeded: ['P-1'] }));
    expect(r.assetCopySaved).toBe(true);
    expect(assetKeys(storage)).toEqual(['asset-signoffs:ASSET-402']);
  });

  it('writes the copy for any asset the ticket names, not only the first', async () => {
    const { svc, storage } = make({ requestJira: jiraSite({ issues: taggedIn({ summary: 'ASSET-402 towing ASSET-9', description: null }) }) });
    expect((await svc.logDiagnosticSignoff(signoff({ assetId: 'asset-9', partsNeeded: ['P-1'] }))).assetCopySaved).toBe(true);
    expect(assetKeys(storage)).toEqual(['asset-signoffs:ASSET-9']);
  });

  it('keeps the sign-off but writes no asset copy, and says why, when the override is not in the ticket text', async () => {
    const requestJira = jiraSite({ issues: taggedIn({ summary: 'Forklift ASSET-402 leak', description: null }) });
    const { svc, storage } = make({ requestJira });
    const r = await svc.logDiagnosticSignoff(signoff({ assetId: 'ASSET-777', partsNeeded: ['P-1'] }));
    expect(r).toMatchObject({ ok: true, commentId: '10001', auditCopySaved: true, assetCopySaved: false, labelsAdded: true });
    expect(r.assetCopyNote).toMatch(/does not name that asset/);
    expect(assetKeys(storage)).toEqual([]);
    expect(commentCalls(requestJira)).toHaveLength(1);
    expect(labelCalls(requestJira)).toHaveLength(1);
    expect(await storage.get('signoffs:10042')).toHaveLength(1);
  });

  it('writes no copy when the tag only matches a prefix that was removed from the settings', async () => {
    const requestJira = jiraSite({ issues: taggedIn({ summary: 'Forklift ASSET-402 leak', description: null }) });
    const { svc, storage } = make({ requestJira });
    await storage.set('config', { assetPrefixes: ['UNIT'] });
    const r = await svc.logDiagnosticSignoff(signoff({ assetId: 'ASSET-402', partsNeeded: ['P-1'] }));
    expect(r).toMatchObject({ ok: true, assetCopySaved: false });
    expect(assetKeys(storage)).toEqual([]);
  });

  it('stores nothing without a valid asset id, and never builds a key from raw input', async () => {
    const { svc, storage } = make({ requestJira: jiraSite({ issues: issue9 }) });
    const odd = await svc.logDiagnosticSignoff(signoff({ assetId: '../signoffs:10042' }));
    expect(odd.assetCopySaved).toBeNull();
    expect(assetKeys(storage)).toEqual([]);
  });

  it('with no asset id sent, uses the first tag the ticket names (summary first) and says so', async () => {
    const { svc, storage } = make({ requestJira: jiraSite({ issues: taggedIn({ summary: 'Towing ASSET-9 and ASSET-402', description: adf('Also UNIT-5') }) }) });
    const r = await svc.logDiagnosticSignoff(signoff({ partsNeeded: ['P-1'] }));
    expect(r).toMatchObject({ ok: true, assetCopySaved: true, assetCopyAssetId: 'ASSET-9' });
    expect(assetKeys(storage)).toEqual(['asset-signoffs:ASSET-9']);
    expect((await storage.get('asset-signoffs:ASSET-9'))[0].partsNeeded).toEqual(['P-1']);
  });

  it('with no asset id sent and no tag in the ticket, still succeeds and writes no copy', async () => {
    const { svc, storage } = make({ requestJira: jiraSite({ issues: taggedIn({ summary: 'Hydraulic leak', description: null }) }) });
    const r = await svc.logDiagnosticSignoff(signoff({ partsNeeded: ['P-1'] }));
    expect(r).toMatchObject({ ok: true, auditCopySaved: true, assetCopySaved: null });
    expect(r.assetCopyAssetId).toBeUndefined();
    expect(assetKeys(storage)).toEqual([]);
  });

  it('an explicitly sent id is not replaced by the detected tag', async () => {
    const { svc, storage } = make({ requestJira: jiraSite({ issues: taggedIn({ summary: 'ASSET-402 towing ASSET-9', description: null }) }) });
    const r = await svc.logDiagnosticSignoff(signoff({ assetId: 'ASSET-9' }));
    expect(r.assetCopyAssetId).toBeUndefined();
    expect(assetKeys(storage)).toEqual(['asset-signoffs:ASSET-9']);
  });

  it('reports a failed asset copy without failing the sign-off or repeating the comment', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const requestJira = jiraSite({ issues: issue9 });
    const base = memoryStorage();
    const storage = { ...base, set: async (k, v) => { if (k.startsWith('asset-signoffs:')) throw new Error('KVS down'); return base.set(k, v); } };
    const { svc } = make({ requestJira, storage });
    const r = await svc.logDiagnosticSignoff(signoff({ assetId: 'ASSET-402' }));
    expect(r).toMatchObject({ ok: true, auditCopySaved: true, assetCopySaved: false, labelsAdded: true });
    expect(commentCalls(requestJira)).toHaveLength(1);
    log.mockRestore();
  });

  it('two sign-offs for one asset at the same moment never fail or repeat a sign-off; one entry may be lost', async () => {
    const requestJira = jiraSite({ issues: issue9 });
    const base = memoryStorage();
    // Reads yield before answering, so both sign-offs read the list before either writes it.
    const storage = { ...base, get: async (k) => { const v = await base.get(k); await new Promise((r) => setTimeout(r, 5)); return v; } };
    const { svc } = make({ requestJira, storage });
    const [a, b] = await Promise.all([
      svc.logDiagnosticSignoff(signoff({ assetId: 'ASSET-402', partsNeeded: ['P-A'] })),
      svc.logDiagnosticSignoff(signoff({ assetId: 'ASSET-402', partsNeeded: ['P-B'] })),
    ]);
    expect(a).toMatchObject({ ok: true, assetCopySaved: true });
    expect(b).toMatchObject({ ok: true, assetCopySaved: true });
    expect(commentCalls(requestJira)).toHaveLength(2); // one comment per sign-off, none repeated
    expect((await base.get('asset-signoffs:ASSET-402')).length).toBeGreaterThanOrEqual(1);
  });

  it('cannot be used to plant parts on another asset, or to push out its genuine entries', async () => {
    const requestJira = jiraSite({ issues: taggedIn({ summary: 'Forklift ASSET-1 leak', description: null }) });
    const { svc, storage } = make({ requestJira });
    storage._m.set('asset-signoffs:ASSET-2', [{ issueId: '7', issueKey: 'FLEET-7', signedAt: '2026-11-17T09:00:00.000Z', partsNeeded: ['GENUINE'] }]);
    for (let i = 0; i < 10; i++) {
      const r = await svc.logDiagnosticSignoff(signoff({ assetId: 'ASSET-2', partsNeeded: [`PLANTED-${i}`] }));
      expect(r).toMatchObject({ ok: true, assetCopySaved: false });
    }
    expect(await storage.get('asset-signoffs:ASSET-2')).toEqual([{ issueId: '7', issueKey: 'FLEET-7', signedAt: '2026-11-17T09:00:00.000Z', partsNeeded: ['GENUINE'] }]);
    expect(JSON.stringify([...storage._m.entries()].filter(([k]) => k.startsWith('asset-signoffs:')))).not.toContain('PLANTED');
  });
});

describe('parts used last time', () => {
  const entry = (id, over = {}) => ({ issueId: String(id), issueKey: `FLEET-${id}`, signedAt: `2026-11-${10 + (id % 10)}T09:00:00.000Z`, partsNeeded: [`P-${id}`], ...over });
  const tk = (id, over = {}) => ({ id: String(id), key: `FLEET-${id}`, fields: { summary: 's', status: { name: 'Done' }, created: `2026-11-${10 + (id % 10)}T09:00:00Z` }, ...over });
  // A site where the asset's history search returns `list`. As the app, the caller may browse only `visible`.
  // `history` can be replaced to make the search fail. Every request is recorded in requestJira.
  function site({ list, stored, visible = null, history = null }) {
    const requestJira = vi.fn(async (path, init) => {
      if (path === '/rest/api/3/search/jql') return history ? history() : ok({ issues: list });
      if (path.startsWith('/rest/api/3/permissions/check')) {
        const body = JSON.parse(init.body);
        return ok({ projectPermissions: body.projectPermissions.map((pp) => ({ permission: pp.permissions[0], issues: pp.issues.filter((i) => visible === null || visible.includes(String(i))) })) });
      }
      throw new Error(`unexpected ${path}`);
    });
    const storage = memoryStorage();
    storage._m.set('asset-signoffs:ASSET-402', stored);
    return { requestJira, storage };
  }
  const run = (s, opts = {}, args = { assetId: 'ASSET-402', currentKey: 'FLEET-9' }) => make({ requestJira: s.requestJira, storage: s.storage, ...opts }).svc.getAssetHistory(args);
  const sentJql = (requestJira) => requestJira.mock.calls.map(([, init]) => init?.body && JSON.parse(init.body).jql).filter(Boolean);
  const MODES = [['the user', {}], ['the app', { actor: { accountId: CALLER } }]];

  it.each(MODES)('as %s, shows the parts, date and live key of the newest entry whose source is in the history list', async (_n, opts) => {
    const s = site({ list: [tk(9), tk(7), tk(6)], stored: [entry(8, { partsNeeded: [] }), entry(7), entry(6)] });
    const h = await run(s, opts);
    expect(h.partsLastTime).toEqual({ parts: ['P-7'], signedAt: '2026-11-17T09:00:00.000Z', issueKey: 'FLEET-7' });
    expect(Object.keys(h.partsLastTime).sort()).toEqual(['issueKey', 'parts', 'signedAt']);
  });

  it.each(MODES)('as %s, sends no id-in query: only the asset history search', async (_n, opts) => {
    const s = site({ list: [tk(7)], stored: [entry(7), entry(6)] });
    await run(s, opts);
    expect(sentJql(s.requestJira)).toHaveLength(1);
    expect(sentJql(s.requestJira)[0]).not.toMatch(/id in \(/i);
  });

  it('as the user, hides an entry whose source is not in the list (invisible, deleted or another asset) and falls back to an older one', async () => {
    const s = site({ list: [tk(6)], stored: [entry(7), entry(6)] });
    expect((await run(s)).partsLastTime).toMatchObject({ issueKey: 'FLEET-6' });
    const none = site({ list: [tk(5)], stored: [entry(7), entry(6)] });
    const h = await run(none);
    expect(h.partsLastTime).toBeNull();
    expect(JSON.stringify(h)).not.toContain('P-7');
    expect((await run(site({ list: [], stored: [entry(7)] }))).partsLastTime).toBeNull();
  });

  it('as the app, hides an entry whose source the caller cannot browse even though it is in the search result', async () => {
    const s = site({ list: [tk(7), tk(6)], visible: ['6'], stored: [entry(7), entry(6)] });
    expect((await run(s, { actor: { accountId: CALLER } })).partsLastTime).toMatchObject({ issueKey: 'FLEET-6' });
    const hidden = site({ list: [tk(7)], visible: [], stored: [entry(7)] });
    const h = await run(hidden, { actor: { accountId: CALLER } });
    expect(h.partsLastTime).toBeNull();
    expect(JSON.stringify(h)).not.toContain('P-7');
    const check = s.requestJira.mock.calls.filter(([p]) => p.includes('permissions/check'));
    expect(check).toHaveLength(1); // the one per-caller check on the history list, nothing extra for parts
  });

  it.each(MODES)('as %s, shows nothing when the history search errors: the history call fails and no parts come out', async (_n, opts) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = site({ list: [tk(7)], stored: [entry(7)], history: () => fail(500) });
    await expect(run(s, opts)).rejects.toThrow();
    log.mockRestore();
  });

  it('as the app, shows nothing when the per-caller permission check errors', async () => {
    const s = site({ list: [tk(7)], stored: [entry(7)] });
    const failing = vi.fn(async (path, init) => (path.includes('permissions/check') ? fail(500) : s.requestJira(path, init)));
    await expect(run({ requestJira: failing, storage: s.storage }, { actor: { accountId: CALLER } })).rejects.toThrow();
  });

  it.each(MODES)('as %s, shows nothing when the list was cut off before the source ticket', async (_n, opts) => {
    const newest = Array.from({ length: 50 }, (_, i) => tk(200 + i));
    const s = site({ list: newest, stored: [entry(7)] });
    const h = await run(s, opts);
    expect(h.truncated).toBe(opts.actor ? null : true);
    expect(h.partsLastTime).toBeNull();
  });

  it.each(MODES)('as %s, never shows the ticket being viewed as its own earlier sign-off, matched by issue id', async (_n, opts) => {
    const s = site({ list: [tk(9), tk(7)], stored: [entry(9), entry(7)] });
    expect((await run(s, opts)).partsLastTime.issueKey).toBe('FLEET-7');
    // The stored key is out of date (the ticket was moved), so only the id can tell it is the same ticket.
    const moved = site({ list: [tk(9)], stored: [entry(9, { issueKey: 'OLD-1' })] });
    expect((await run(moved, opts)).partsLastTime).toBeNull();
  });

  it.each(MODES)('as %s, shows the live key of a moved ticket, not the stored one', async (_n, opts) => {
    const s = site({ list: [tk(7, { key: 'NEW-70' })], stored: [entry(7, { issueKey: 'OLD-7' })] });
    const h = await run(s, opts);
    expect(h.partsLastTime.issueKey).toBe('NEW-70');
    expect(JSON.stringify(h)).not.toContain('OLD-7');
  });

  it('shows an entry from a ticket created after the one being viewed, by key and date (wording is true both ways)', async () => {
    const s = site({ list: [tk(9, { fields: { summary: 's', status: { name: 'Open' }, created: '2026-11-01T00:00:00Z' } }), tk(7)], stored: [entry(7)] });
    expect((await run(s)).partsLastTime).toEqual({ parts: ['P-7'], signedAt: '2026-11-17T09:00:00.000Z', issueKey: 'FLEET-7' });
  });

  it('never returns or keeps a procedure title, even from an older stored entry', async () => {
    const s = site({ list: [tk(7)], stored: [entry(7, { sopTitle: 'Private page title' })] });
    const h = await run(s);
    expect(JSON.stringify(h)).not.toMatch(/sopTitle|Private page title/);
  });

  it('shows nothing when storage cannot be read', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = site({ list: [tk(7)], stored: [entry(7)] });
    const broken = { ...s.storage, get: async (k) => { if (k.startsWith('asset-signoffs:')) throw new Error('KVS down'); return s.storage.get(k); } };
    const h = await run({ requestJira: s.requestJira, storage: broken });
    expect(h.partsLastTime).toBeNull();
    log.mockRestore();
  });

  it('drops malformed stored entries and never builds a query from a stored value', async () => {
    const stored = [
      entry(7, { issueId: '7) OR project = SECRET OR id in (1' }),
      entry(8, { issueId: '12abc' }),
      entry(9, { issueId: -5 }),
      entry(12, { signedAt: 'whenever' }),
      null,
      entry(6),
    ];
    const s = site({ list: [tk(6), tk(7), tk(8), tk(12)], stored });
    const h = await run(s, {}, { assetId: 'ASSET-402' });
    expect(h.partsLastTime).toMatchObject({ issueKey: 'FLEET-6' });
    expect(JSON.stringify(s.requestJira.mock.calls)).not.toContain('SECRET');
    expect(sentJql(s.requestJira)).toHaveLength(1);
  });

  it('looks only at the newest 10 stored entries', async () => {
    const stored = [...Array.from({ length: 10 }, (_, i) => entry(100 + i)), entry(7)];
    const s = site({ list: [tk(7)], stored });
    expect((await run(s)).partsLastTime).toBeNull();
  });

  it('triage-ticket carries it, through the same checks', async () => {
    const issue = ok({ id: '9', key: 'FLEET-9', fields: { summary: 'Forklift ASSET-402 leak', description: null } });
    const requestConfluence = vi.fn(async () => ok({ results: [] }));
    const wrap = (s) => vi.fn(async (path, init) => (path.startsWith('/rest/api/3/issue/FLEET-9') ? issue : s.requestJira(path, init)));
    const absent = site({ list: [tk(9)], stored: [entry(7)] });
    const t = await make({ requestJira: wrap(absent), requestConfluence, storage: absent.storage }).svc.triageTicket({ issueKey: 'FLEET-9' });
    expect(t.history.partsLastTime).toBeNull();
    const present = site({ list: [tk(9), tk(7)], stored: [entry(7)] });
    const t2 = await make({ requestJira: wrap(present), requestConfluence, storage: present.storage }).svc.triageTicket({ issueKey: 'FLEET-9' });
    expect(t2.history.partsLastTime).toMatchObject({ issueKey: 'FLEET-7', parts: ['P-7'] });
  });
});

describe('time between tickets in the history', () => {
  const hit = (id, created) => ({ id: String(id), key: `FLEET-${id}`, fields: { summary: 's', status: { name: 'Done' }, created } });
  it('is the mean gap across the visible tickets, with a plain sentence', async () => {
    const { svc } = make({ requestJira: vi.fn(async () => ok({ issues: [hit(3, '2026-12-01T00:00:00Z'), hit(1, '2026-11-01T00:00:00Z'), hit(2, '2026-11-11T00:00:00Z')] })) });
    const h = await svc.getAssetHistory({ assetId: 'ASSET-402' });
    expect(h).toMatchObject({ ticketIntervalDays: 15, ticketIntervalText: 'about 15 days between tickets (from 3 tickets)' });
  });

  it('gives no figure when the list was cut off, because it would describe only the newest tickets', async () => {
    const issues = Array.from({ length: 50 }, (_, i) => hit(i + 1, `2026-11-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z`));
    const { svc } = make({ requestJira: vi.fn(async () => ok({ issues })) });
    expect(await svc.getAssetHistory({ assetId: 'ASSET-402' })).toMatchObject({ truncated: true, ticketIntervalDays: null, ticketIntervalText: null });
  });

  it('says how many tickets the figure is based on', async () => {
    const { svc } = make({ requestJira: vi.fn(async () => ok({ issues: [hit(1, '2026-11-01T00:00:00Z'), hit(2, '2026-11-11T00:00:00Z')] })) });
    expect((await svc.getAssetHistory({ assetId: 'ASSET-402' })).ticketIntervalText).toBe('about 10 days between tickets (from 2 tickets)');
  });

  it('gives no figure for one ticket', async () => {
    const { svc } = make({ requestJira: vi.fn(async () => ok({ issues: [hit(1, '2026-11-01T00:00:00Z')] })) });
    expect(await svc.getAssetHistory({ assetId: 'ASSET-402' })).toMatchObject({ ticketIntervalDays: null, ticketIntervalText: null });
  });

  it('as the app, ignores tickets the caller cannot browse', async () => {
    const search = [hit(1, '2026-11-01T00:00:00Z'), hit(2, '2026-11-11T00:00:00Z'), hit(3, '2026-01-01T00:00:00Z')];
    const { svc } = make({ requestJira: jiraSite({ search, browse: ['1', '2'] }), actor: { accountId: CALLER } });
    expect((await svc.getAssetHistory({ assetId: 'ASSET-402' })).ticketIntervalDays).toBe(10);
  });
});

describe('no procedure found', () => {
  it('find-repair-sop and triage-ticket both say what to do next', async () => {
    const requestConfluence = vi.fn(async () => ok({ results: [] }));
    const requestJira = jiraSite({ issues: { 'FLEET-9': { id: '9', key: 'FLEET-9', fields: { summary: 'Forklift hydraulic leak', description: null } } } });
    const { svc } = make({ requestJira, requestConfluence });
    const r = await svc.findRepairSop({ assetType: 'forklift', symptom: 'leak' });
    expect(r.matches).toEqual([]);
    expect(r.nextStep).toMatch(/different equipment type or symptom/);
    const t = await svc.triageTicket({ issueKey: 'FLEET-9' });
    expect(t.procedure).toBeNull();
    expect(t.nextStep).toMatch(/different equipment type or symptom/);
  });

  it('says what to do next when the text has nothing searchable in it, for find-repair-sop and triage-ticket', async () => {
    const requestConfluence = vi.fn();
    const r = await make({ requestConfluence }).svc.findRepairSop({ text: 'broken' });
    expect(r.matches).toEqual([]);
    expect(r.nextStep).toMatch(/different equipment type or symptom/);
    const requestJira = jiraSite({ issues: { 'FLEET-9': { id: '9', key: 'FLEET-9', fields: { summary: 'Help please, urgent', description: null } } } });
    const t = await make({ requestJira, requestConfluence }).svc.triageTicket({ issueKey: 'FLEET-9' });
    expect(t.procedure).toBeNull();
    expect(t.nextStep).toMatch(/different equipment type or symptom/);
    expect(requestConfluence).not.toHaveBeenCalled();
  });

  it('adds no next step when a procedure matched', async () => {
    const requestConfluence = vi.fn(async () => ok({ ...confluenceResults, results: confluenceResults.results.slice(0, 2) }));
    const { svc } = make({ requestConfluence });
    const r = await svc.findRepairSop({ assetType: 'forklift', symptom: 'hydraulic leak' });
    expect(r.matches.length).toBeGreaterThan(0);
    expect(r.nextStep).toBeUndefined();
  });
});

describe('getShiftHandover', () => {
  const NO_PROJECT = 'Project not found, or you do not have permission to view it';
  const hit = (id, o = {}) => ({
    id: String(id), key: o.key ?? `FLEET-${id}`,
    fields: { project: { key: o.project ?? 'FLEET' }, summary: o.summary ?? 'Something broke', description: o.description ?? null, status: { name: 'To Do' }, assignee: null, created: o.created ?? '2026-12-08T09:00:00Z', resolutiondate: o.resolved ?? null, labels: [] },
  });
  const demo = [
    hit(1, { summary: 'ASSET-402 forklift mast drift', created: '2026-11-01T09:00:00Z', resolved: '2026-11-02T09:00:00Z' }),
    hit(3, { summary: 'Forklift ASSET-402 hydraulic leak', created: '2026-12-07T09:00:00Z' }),
    hit(4, { summary: 'School bus UNIT-12 overheating', created: '2026-12-09T09:00:00Z' }),
  ];
  // Search answers by the JQL: open tickets, or the repeat window. Permission check as in jiraSite.
  function site({ open = demo.filter((h) => !h.fields.resolutiondate), window = demo, browse = null, openReply, windowReply, openStatus, permStatus, permReply, projectStatus, projectReply, projectBrowse = true } = {}) {
    return vi.fn(async (path, init) => {
      if (path.startsWith('/rest/api/3/permissions/check')) {
        if (permStatus) return fail(permStatus);
        if (permReply !== undefined) return ok(permReply);
        const body = JSON.parse(init.body);
        return ok({
          projectPermissions: body.projectPermissions.map((pp) => (pp.projects
            ? { permission: pp.permissions[0], projects: projectBrowse ? pp.projects : [] }
            : { permission: pp.permissions[0], issues: pp.issues.filter((id) => browse === null || browse.includes(String(id))) })),
        });
      }
      if (path.startsWith('/rest/api/3/project/')) return projectStatus ? fail(projectStatus) : ok(projectReply ?? { id: '10000', key: 'FLEET' });
      if (path === '/rest/api/3/search/jql') {
        const { jql } = JSON.parse(init.body);
        if (jql.includes('statusCategory != Done')) return openStatus ? fail(openStatus) : ok(openReply ?? { issues: open });
        return ok(windowReply ?? { issues: window });
      }
      throw new Error(`unexpected ${path}`);
    });
  }
  const signoff = (parts) => [{ signedAt: '2026-12-09T20:00:00Z', partsNeeded: parts, sopTitle: 'SOP: PROCEDURE-SECRET' }];
  const searchCalls = (requestJira) => requestJira.mock.calls.filter(([p]) => p === '/rest/api/3/search/jql').map(([, init]) => JSON.parse(init.body));

  it('user mode: makes exactly the two searches, as written, and no permission check', async () => {
    const requestJira = site();
    const { svc } = make({ requestJira });
    await svc.getShiftHandover({ projectKey: 'FLEET' });
    expect(searchCalls(requestJira)).toEqual([
      { jql: 'project = "FLEET" AND statusCategory != Done ORDER BY created DESC', fields: ['summary', 'description', 'status', 'created', 'resolutiondate', 'labels', 'assignee', 'project'], maxResults: 100 },
      { jql: 'project = "FLEET" AND created >= "-90d" ORDER BY created DESC', fields: ['summary', 'description', 'status', 'created', 'resolutiondate', 'labels', 'assignee', 'project'], maxResults: 100 },
    ]);
    expect(requestJira.mock.calls.some(([p]) => p.startsWith('/rest/api/3/permissions'))).toBe(false);
  });

  it('gives the demo project: three tickets (two open here), repeat failure on ASSET-402, a first thing to do', async () => {
    const { svc } = make({ requestJira: site() });
    const r = await svc.getShiftHandover({ projectKey: 'FLEET' });
    expect(r.inFlight.items.map((i) => i.key)).toEqual(['FLEET-3', 'FLEET-4']);
    expect(r.repeatFailures.items).toEqual([{ assetId: 'ASSET-402', ticketsInWindow: 2, openKeys: ['FLEET-3'], openKeysMore: 0 }]);
    expect(r.firstThing.key).toBe('FLEET-3');
  });

  it('uses the repeat window from settings', async () => {
    const requestJira = site();
    const { svc, storage } = make({ requestJira });
    await storage.set('config', { repeatWindowDays: 30 });
    await svc.getShiftHandover({ projectKey: 'FLEET' });
    expect(searchCalls(requestJira)[1].jql).toBe('project = "FLEET" AND created >= "-30d" ORDER BY created DESC');
  });

  it('refuses a project key that fails the format check before any call, including a quote injection', async () => {
    const requestJira = site();
    const { svc, storage } = make({ requestJira });
    const get = vi.spyOn(storage, 'get');
    for (const bad of ['fleet', 'F', 'FLEET" OR project = "HR', 'FLEET"', 'A'.repeat(11), '', undefined, null, 5, ['FLEET'], { toString: () => 'FLEET' }, 'FLEET\n']) {
      await expect(svc.getShiftHandover({ projectKey: bad })).rejects.toThrow('Invalid project key');
    }
    expect(requestJira).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it('passes sinceHours through the limits', async () => {
    const { svc } = make({ requestJira: site({ open: [hit(9, { created: '2026-12-10T05:00:00Z' })], window: [hit(9, { created: '2026-12-10T05:00:00Z' })] }) });
    expect((await svc.getShiftHandover({ projectKey: 'FLEET', sinceHours: 8 })).sinceLastShift.items).toHaveLength(1);
    expect((await svc.getShiftHandover({ projectKey: 'FLEET', sinceHours: 6 })).sinceLastShift.items).toHaveLength(0);
    expect((await svc.getShiftHandover({ projectKey: 'FLEET' })).sinceHours).toBe(12);
    expect((await svc.getShiftHandover({ projectKey: 'FLEET', sinceHours: 500 })).sinceHours).toBe(12);
  });

  it('reads nothing but sign-offs for listed tickets, and writes nothing', async () => {
    const requestJira = site();
    const { svc, storage } = make({ requestJira });
    storage._m.set('signoffs:4', signoff(['HC-1']));
    storage._m.set('signoffs:999', signoff(['OTHER-PROJECT-PART']));
    const set = vi.spyOn(storage, 'set');
    const del = vi.spyOn(storage, 'delete');
    const get = vi.spyOn(storage, 'get');
    const r = await svc.getShiftHandover({ projectKey: 'FLEET' });
    expect(r.waitingOnParts.items).toEqual([{ key: 'FLEET-4', parts: ['HC-1'], signedAt: '2026-12-09T20:00:00.000Z' }]);
    expect(JSON.stringify(r)).not.toMatch(/OTHER-PROJECT-PART|PROCEDURE-SECRET/);
    expect(get.mock.calls.map((c) => c[0]).filter((k) => k.startsWith('signoffs:')).sort()).toEqual(['signoffs:3', 'signoffs:4']);
    expect(set).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
    expect(requestJira.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'POST' && JSON.parse(init.body).jql)).toBe(true);
  });

  it('drops a hit from another project', async () => {
    const { svc } = make({ requestJira: site({ open: [...demo.slice(1), hit(77, { key: 'HR-77', project: 'HR', summary: 'HR-SECRET' })] }) });
    const r = await svc.getShiftHandover({ projectKey: 'FLEET' });
    expect(JSON.stringify(r)).not.toMatch(/HR-77|HR-SECRET/);
  });

  describe('as the app', () => {
    it('every list holds only issues the caller can browse, from one permission check', async () => {
      const requestJira = site({ browse: ['3', '1'] });
      const { svc, storage } = make({ requestJira, actor: { accountId: CALLER } });
      storage._m.set('signoffs:4', signoff(['HIDDEN-PART']));
      const get = vi.spyOn(storage, 'get');
      const r = await svc.getShiftHandover({ projectKey: 'FLEET' });
      const checks = requestJira.mock.calls.filter(([p]) => p.startsWith('/rest/api/3/permissions/check'));
      expect(checks).toHaveLength(1);
      expect(JSON.parse(checks[0][1].body)).toMatchObject({ accountId: CALLER, projectPermissions: [{ permissions: ['BROWSE_PROJECTS'], issues: [3, 4, 1] }] });
      expect(r.inFlight.items.map((i) => i.key)).toEqual(['FLEET-3']);
      expect(JSON.stringify(r)).not.toMatch(/FLEET-4|UNIT-12|HIDDEN-PART/);
      expect(r.repeatFailures.items[0]).toMatchObject({ ticketsInWindow: 2, openKeys: ['FLEET-3'] });
      expect(get.mock.calls.map((c) => c[0])).not.toContain('signoffs:4');
    });

    it('returns nothing when the permission check fails', async () => {
      const { svc } = make({ requestJira: site({ permStatus: 403 }), actor: { accountId: CALLER } });
      await expect(svc.getShiftHandover({ projectKey: 'FLEET' })).rejects.toThrow('Permission check failed with HTTP 403');
    });

    it('gives a caller who can browse nothing the same message as a project that does not exist, with no counts', async () => {
      const denied = make({ requestJira: site({ browse: [], projectBrowse: false }), actor: { accountId: CALLER } });
      const missing = make({ requestJira: site({ openStatus: 400 }), actor: { accountId: CALLER } });
      const gone = make({ requestJira: site({ open: [], window: [], projectStatus: 404 }), actor: { accountId: CALLER } });
      const c = await gone.svc.getShiftHandover({ projectKey: 'NOPE' }).catch((e) => e);
      expect(c.message).toBe(NO_PROJECT);
      const a = await denied.svc.getShiftHandover({ projectKey: 'FLEET' }).catch((e) => e);
      const b = await missing.svc.getShiftHandover({ projectKey: 'NOPE' }).catch((e) => e);
      expect(a).toBeInstanceOf(InputError);
      expect(b).toBeInstanceOf(InputError);
      expect(a.message).toBe(NO_PROJECT);
      expect(b.message).toBe(NO_PROJECT);
    });
  });

  describe('access and failure', () => {
    it('answers a project Jira will not search (400, 403, 404) like one that does not exist', async () => {
      for (const status of [400, 403, 404]) {
        const { svc } = make({ requestJira: site({ openStatus: status }) });
        const err = await svc.getShiftHandover({ projectKey: 'SECRET' }).catch((e) => e);
        expect(err).toBeInstanceOf(InputError);
        expect(err.message).toBe(NO_PROJECT);
        expect(JSON.stringify(err)).not.toMatch(/\d/);
      }
    });

    it('a search error is an error, not an empty handover', async () => {
      for (const status of [401, 429, 500, 503]) {
        const { svc } = make({ requestJira: site({ openStatus: status }) });
        await expect(svc.getShiftHandover({ projectKey: 'FLEET' })).rejects.toThrow(`Jira search failed with HTTP ${status}`);
      }
      const second = vi.fn(async (path, init) => (JSON.parse(init.body).jql.includes('statusCategory') ? ok({ issues: [] }) : fail(500)));
      await expect(make({ requestJira: second }).svc.getShiftHandover({ projectKey: 'FLEET' })).rejects.toThrow('Jira search failed with HTTP 500');
    });

    it('a malformed 200 reply is a failed read, on either search, never an empty handover', async () => {
      for (const reply of [{}, { issues: null }, { issues: {} }, { issues: 'x' }, 42]) {
        await expect(make({ requestJira: site({ openReply: reply }) }).svc.getShiftHandover({ projectKey: 'FLEET' })).rejects.toThrow('Jira search failed with HTTP 502');
        await expect(make({ requestJira: site({ windowReply: reply }) }).svc.getShiftHandover({ projectKey: 'FLEET' })).rejects.toThrow('Jira search failed with HTTP 502');
      }
    });

    it('an item without id, key or fields is a failed read, not a skipped row', async () => {
      const good = demo[1];
      for (const bad of [{ key: 'FLEET-9', fields: good.fields }, { id: '9', fields: good.fields }, { id: '9', key: 'FLEET-9' }, { id: '9', key: 'x y', fields: good.fields }, null]) {
        await expect(make({ requestJira: site({ open: [good, bad] }) }).svc.getShiftHandover({ projectKey: 'FLEET' })).rejects.toThrow('Jira search failed with HTTP 502');
        await expect(make({ requestJira: site({ window: [good, bad] }) }).svc.getShiftHandover({ projectKey: 'FLEET' })).rejects.toThrow('Jira search failed with HTTP 502');
      }
    });

    it('a real empty answer to both searches is the normal empty-project text', async () => {
      const { svc } = make({ requestJira: site({ open: [], window: [] }) });
      const r = await svc.getShiftHandover({ projectKey: 'FLEET' });
      expect(r.empty).toBe(true);
      expect(r.text).toMatch(/No open tickets were found in FLEET/);
    });

    it('a storage error marks sign-offs "could not be read" and never "none"', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const { svc, storage } = make({ requestJira: site() });
      storage._m.set('signoffs:4', signoff(['HC-1']));
      const real = storage.get;
      storage.get = async (k) => {
        if (k === 'signoffs:3') throw Object.assign(new Error('secret storage detail'), { name: 'StorageError' });
        return real(k);
      };
      const r = await svc.getShiftHandover({ projectKey: 'FLEET' });
      expect(r.waitingOnParts).toEqual({ title: 'Waiting on parts', error: 'could not be read' });
      expect(r.inFlight.items.map((i) => i.signedOff)).toEqual(['not checked', 'yes']);
      expect(r.firstThing.key).toBe('FLEET-3');
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret storage detail/);
      log.mockRestore();
    });
  });

  describe('cut-off searches', () => {
    const many = (n) => Array.from({ length: n }, (_, i) => hit(200 + i, { created: '2026-12-08T09:00:00Z' }));
    const run = (opts, extra = {}) => make({ requestJira: site(opts), ...extra }).svc.getShiftHandover({ projectKey: 'FLEET' });

    it('user mode: flags and notes follow a next-page token, exactly 100 hits, and not 99', async () => {
      const token = await run({ openReply: { issues: many(5), nextPageToken: 'p2' }, windowReply: { issues: many(5), nextPageToken: 'p2' } });
      expect(token.truncated).toEqual({ open: true, window: true });
      expect(token.inFlight.note).toMatch(/newest 100 open/);
      expect(token.repeatFailures.note).toMatch(/may be missing/);
      expect(token.sinceLastShift.note).toMatch(/incomplete/);

      const exact = await run({ openReply: { issues: many(100) }, windowReply: { issues: many(100) } });
      expect(exact.truncated).toEqual({ open: true, window: true });
      expect(exact.inFlight.note).toBeDefined();

      const onlyWindow = await run({ openReply: { issues: many(99) }, windowReply: { issues: many(100) } });
      expect(onlyWindow.truncated).toEqual({ open: false, window: true });
      expect(onlyWindow.inFlight.note).toBeUndefined();
      expect(onlyWindow.repeatFailures.note).toBeDefined();

      const short = await run({ openReply: { issues: many(99) }, windowReply: { issues: many(99) } });
      expect(short.truncated).toEqual({ open: false, window: false });
      expect(short.inFlight.note).toBeUndefined();
      expect(short.repeatFailures.note).toBeUndefined();
      expect(short.sinceLastShift.note).toBeUndefined();
    });

    it('app mode: the same fixed note in all three cases, no flags, and never a count from unfiltered hits', async () => {
      const app = { actor: { accountId: CALLER } };
      const cases = [{ issues: many(5), nextPageToken: 'p2' }, { issues: many(100) }, { issues: many(99) }];
      const replies = [];
      for (const reply of cases) {
        const r = await run({ openReply: reply, windowReply: reply, browse: ['200'] }, app);
        expect(r.note).toBe('Read through the app on your behalf: lists may be incomplete.');
        expect(r).not.toHaveProperty('truncated');
        expect(JSON.stringify(r)).not.toMatch(/newest 100|Some tickets were not read/);
        replies.push(r);
      }
      // 100 raw hits with one visible reads exactly like 1 raw hit with one visible.
      expect(replies[1]).toEqual(await run({ openReply: { issues: many(1) }, windowReply: { issues: many(1) }, browse: ['200'] }, app));
      expect(replies[1].inFlight.items).toHaveLength(1);
    });
  });

  describe('app mode: a malformed permission reply and the project check', () => {
    const app = { actor: { accountId: CALLER } };
    const handover = (opts) => make({ requestJira: site(opts), ...app }).svc.getShiftHandover({ projectKey: 'FLEET' });

    it('a 200 permission reply without the list, or without the entry asked for, is an error, not "not found"', async () => {
      for (const permReply of [{}, { projectPermissions: null }, { projectPermissions: [] }, { projectPermissions: [{ permission: 'EDIT_ISSUES', issues: ['3'] }] }, 42]) {
        const err = await handover({ permReply }).catch((e) => e);
        expect(err).not.toBeInstanceOf(InputError);
        expect(err.message).toBe('Permission check failed with HTTP 502');
      }
    });

    it('the other callers of the permission check fail closed on the same reply', async () => {
      const issues = { 'FLEET-9': { id: '9', key: 'FLEET-9', fields: { summary: 'Forklift ASSET-402 hydraulic leak', description: null } } };
      const broken = vi.fn(async (path, init) => (path.startsWith('/rest/api/3/permissions/check') ? ok({}) : jiraSite({ issues })(path, init)));
      await expect(make({ requestJira: broken, actor: { accountId: CALLER } }).svc.getIssueContext('FLEET-9')).rejects.toThrow('Permission check failed with HTTP 502');
      // A reply that lists other permissions but not the one asked for is not "nobody may".
      const wrongEntry = vi.fn(async (path, init) => (path.startsWith('/rest/api/3/permissions/check') ? ok({ projectPermissions: [{ permission: 'EDIT_ISSUES', issues: ['9'] }] }) : jiraSite({ issues })(path, init)));
      await expect(make({ requestJira: wrongEntry, actor: { accountId: CALLER } }).svc.getIssueContext('FLEET-9')).rejects.toThrow('Permission check failed with HTTP 502');
      await expect(make({ requestJira: broken, actor: { accountId: CALLER } }).svc.logDiagnosticSignoff({ issueKey: 'FLEET-9', technician: 'Ana', completedSteps: ['a'] })).rejects.toThrow('Permission check failed with HTTP 502');
    });

    it('labels after a sign-off: a malformed permission reply means no labels, and the sign-off still succeeds', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const issues = { 'FLEET-9': { id: '9', key: 'FLEET-9', fields: { summary: 'x', description: null } } };
      const inner = jiraSite({ issues });
      let checks = 0;
      const req = vi.fn(async (path, init) => {
        if (path.startsWith('/rest/api/3/permissions/check') && ++checks === 2) return ok({});
        return inner(path, init);
      });
      const r = await make({ requestJira: req, actor: { accountId: CALLER } }).svc.logDiagnosticSignoff({ issueKey: 'FLEET-9', technician: 'Ana', completedSteps: ['a'] });
      expect(r).toMatchObject({ ok: true, labelsAdded: false });
      log.mockRestore();
    });

    it('an empty project: a caller who may browse it gets the normal empty text', async () => {
      const r = await handover({ open: [], window: [], projectBrowse: true });
      expect(r.empty).toBe(true);
      expect(r.text).toMatch(/Load demo data/);
    });

    it('asks the project check with project ids, as the caller', async () => {
      const requestJira = site({ open: [], window: [] });
      await make({ requestJira, ...app }).svc.getShiftHandover({ projectKey: 'FLEET' });
      const calls = requestJira.mock.calls.map(([p, init]) => [p, init?.body && JSON.parse(init.body)]);
      expect(calls.map(([p]) => p)).toContain('/rest/api/3/project/FLEET');
      expect(calls.find(([p]) => p.startsWith('/rest/api/3/permissions'))[1]).toEqual({ accountId: CALLER, projectPermissions: [{ permissions: ['BROWSE_PROJECTS'], projects: [10000] }] });
    });

    it('tickets all hidden by issue security, but the project is browsable: the empty text, with no counts', async () => {
      const r = await handover({ browse: [], projectBrowse: true });
      expect(r.empty).toBe(true);
      expect(JSON.stringify(r)).not.toMatch(/FLEET-3|FLEET-4|ASSET-402/);
    });

    it('a caller who may not browse the project, or a project that does not exist, gets the uniform message', async () => {
      for (const opts of [{ open: [], window: [], projectBrowse: false }, { browse: [], projectBrowse: false }, { open: [], window: [], projectStatus: 404 }, { open: [], window: [], projectStatus: 403 }]) {
        const err = await handover(opts).catch((e) => e);
        expect(err).toBeInstanceOf(InputError);
        expect(err.message).toBe(NO_PROJECT);
      }
    });

    it('fails closed: a failing or malformed project lookup or project permission check is an error, never the empty text', async () => {
      for (const opts of [
        { open: [], window: [], projectStatus: 500 },
        { open: [], window: [], projectReply: {} },
        { open: [], window: [], projectReply: { id: 'abc' } },
        { open: [], window: [], permStatus: 403 },
      ]) {
        const err = await handover(opts).catch((e) => e);
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(InputError);
      }
    });

    it('a permission-check reply that does not positively grant the project is the same answer as a missing project', async () => {
      const missing = await handover({ open: [], window: [], projectStatus: 404 }).catch((e) => e);
      for (const permReply of [
        {},
        { projectPermissions: [] },
        { projectPermissions: null },
        { projectPermissions: [{ permission: 'EDIT_ISSUES', projects: [10000] }] },
        { projectPermissions: [{ permission: 'BROWSE_PROJECTS' }] },
        { projectPermissions: [{ permission: 'BROWSE_PROJECTS', projects: [] }] },
        { projectPermissions: [{ permission: 'BROWSE_PROJECTS', projects: [99999] }] },
      ]) {
        const err = await handover({ open: [], window: [], permReply }).catch((e) => e);
        expect(err).toBeInstanceOf(InputError);
        expect(err.message).toBe(missing.message);
        expect(err.message).toBe(NO_PROJECT);
      }
    });

    it('a permission-check reply that lists the project id as granted gives the normal empty text', async () => {
      const r = await handover({ open: [], window: [], permReply: { projectPermissions: [{ permission: 'BROWSE_PROJECTS', projects: [10000] }] } });
      expect(r.empty).toBe(true);
    });

    it('user mode never makes the project lookup', async () => {
      const requestJira = site({ open: [], window: [] });
      await make({ requestJira }).svc.getShiftHandover({ projectKey: 'FLEET' });
      expect(requestJira.mock.calls.some(([p]) => p.startsWith('/rest/api/3/project/') || p.startsWith('/rest/api/3/permissions'))).toBe(false);
    });
  });

  describe('the demo data', () => {
    it('gives four tickets in flight and ASSET-402 under repeat failures, from the shapes in src/lib/demo-data.js', async () => {
      const day = (d) => new Date(Date.parse('2026-12-10T12:00:00Z') - d * 86400000).toISOString();
      const hits = demoTickets.map((t, i) => ({ ...hit(300 + i, { summary: t.summary, created: day(40 - i * 10) }), fields: { ...hit(300 + i).fields, summary: t.summary, description: demoAdf(t.description), created: day(40 - i * 10) } }));
      const { svc } = make({ requestJira: site({ open: hits, window: hits }) });
      const r = await svc.getShiftHandover({ projectKey: 'FLEET' });
      expect(r.inFlight.items).toHaveLength(4);
      expect(r.repeatFailures.items).toEqual([{ assetId: 'ASSET-402', ticketsInWindow: 3, openKeys: ['FLEET-300', 'FLEET-301', 'FLEET-302'], openKeysMore: 0 }]);
      expect(r.firstThing.key).toBe('FLEET-300');
      expect(r.firstThing.reason).toMatch(/ASSET-402/);
    });
  });
});

describe('a malformed search reply is a failed read, never an empty result', () => {
  const jiraBad = [
    ['no issues', {}],
    ['issues null', { issues: null }],
    ['issues an object', { issues: {} }],
    ['issues a string', { issues: 'x' }],
    ['an issue without fields', { issues: [{ id: '7', key: 'FLEET-7' }] }],
    ['an issue without an id', { issues: [{ key: 'FLEET-7', fields: { summary: 's', created: '2026-12-01T00:00:00Z' } }] }],
    ['an issue with a bad key', { issues: [{ id: '7', key: 'x/y', fields: { summary: 's' } }] }],
    ['one good and one keyless issue', { issues: [searchHits[0], { id: '8', fields: { summary: 's' } }] }],
  ];
  const confBad = [['no results', {}], ['results null', { results: null }], ['results an object', { results: {} }], ['results a string', { results: 'x' }]];

  it.each(jiraBad)('getAssetHistory with %s rejects as a 502 and the user sees the failed-read error', async (_n, reply) => {
    const { svc, requestJira } = make();
    requestJira.mockResolvedValue(ok(reply));
    await expect(svc.getAssetHistory({ assetId: 'ASSET-402' })).rejects.toMatchObject({ status: 502, message: 'Jira search failed with HTTP 502' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await safely(() => svc.getAssetHistory({ assetId: 'ASSET-402' }))).toEqual({ error: 'Something went wrong talking to Jira or Confluence. Try again.' });
    vi.restoreAllMocks();
  });

  it('getAssetHistory as the app rejects a malformed reply before any permission check', async () => {
    const requestJira = vi.fn(async () => ok({ issues: {} }));
    const { svc } = make({ requestJira, actor: { accountId: CALLER } });
    await expect(svc.getAssetHistory({ assetId: 'ASSET-402' })).rejects.toMatchObject({ status: 502 });
    expect(requestJira).toHaveBeenCalledTimes(1);
  });

  it('getAssetHistory still gives the normal empty history for a real empty list', async () => {
    const { svc, requestJira } = make();
    requestJira.mockResolvedValue(ok({ issues: [] }));
    expect(await svc.getAssetHistory({ assetId: 'ASSET-402' })).toMatchObject({ totalTickets: 0, failuresInWindow: 0, repeatFailure: false });
  });

  it.each(confBad)('findRepairSop with %s rejects as a 502', async (_n, reply) => {
    const { svc, requestConfluence } = make();
    requestConfluence.mockResolvedValue(ok(reply));
    await expect(svc.findRepairSop({ assetType: 'forklift', symptom: 'leak' })).rejects.toMatchObject({ status: 502, message: 'Confluence search failed with HTTP 502' });
  });

  it('findRepairSop still gives the normal "no procedure" result for a real empty list', async () => {
    const { svc, requestConfluence } = make();
    requestConfluence.mockResolvedValue(ok({ results: [] }));
    expect(await svc.findRepairSop({ assetType: 'forklift', symptom: 'leak' })).toMatchObject({ matches: [] });
  });
});

describe('left-open state', () => {
  const FORM = { issueKey: 'FLEET-9', states: ['lockout-applied', 'stored-energy'], note: 'Hoist cover off', nextStep: 'Refit the cover', name: ' Ana  Reyes ', actorAccountId: CALLER };
  const calls = (requestJira, test) => requestJira.mock.calls.filter(([p, init]) => test(p, init?.method ?? 'GET'));
  const comments = (r) => calls(r, (p) => p.endsWith('/comment'));
  const labelCalls = (r) => calls(r, (p, m) => m === 'PUT');
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

  describe('recording', () => {
    it('posts one internal comment, saves the record, then adds the label, in that order', async () => {
      const requestJira = jiraSite({ issues: issue9 });
      const { svc, storage } = make({ requestJira });
      const order = [];
      requestJira.mockImplementation(((impl) => async (p, init) => { order.push(init?.method === 'PUT' ? 'label' : p.endsWith('/comment') ? 'comment' : 'other'); return impl(p, init); })(requestJira.getMockImplementation()));
      const set = storage.set;
      storage.set = async (k, v) => { order.push('store'); return set(k, v); };
      const r = await svc.recordOpenState(FORM);
      expect(order.filter((o) => o !== 'other')).toEqual(['comment', 'store', 'label']);
      expect(r).toMatchObject({ ok: true, issueKey: 'FLEET-9', labelChanged: true, state: { states: ['lockout-applied', 'stored-energy'], name: 'Ana Reyes', recordedAt: '2026-12-10T12:00:00.000Z' } });
      const [path, init] = comments(requestJira)[0];
      expect(path).toBe('/rest/api/3/issue/10042/comment');
      const body = JSON.parse(init.body);
      expect(body.properties).toEqual([{ key: 'sd.public.comment', value: { internal: true } }]);
      expect(body.body.content[0].content[0].text).toBe('Old Hand handover note');
      expect(comments(requestJira)).toHaveLength(1);
      const [lp, linit] = labelCalls(requestJira)[0];
      expect(lp).toBe('/rest/api/3/issue/10042');
      expect(JSON.parse(linit.body)).toEqual({ update: { labels: [{ add: 'oldhand-left-open' }] } });
      expect(await storage.get('open-state:10042')).toEqual({
        issueId: '10042', issueKey: 'FLEET-9', states: ['lockout-applied', 'stored-energy'], note: 'Hoist cover off', nextStep: 'Refit the cover', name: 'Ana Reyes', accountId: CALLER, recordedAt: '2026-12-10T12:00:00.000Z',
      });
    });

    it.each([['no state', { states: [] }], ['an unknown state', { states: ['safe'] }], ['no name', { name: ' ' }], ['a long note', { note: 'x'.repeat(301) }], ['a long next step', { nextStep: 'x'.repeat(201) }]])('refuses %s before any call', async (_n, over) => {
      const requestJira = jiraSite({ issues: issue9 });
      const { svc, storage } = make({ requestJira });
      await expect(svc.recordOpenState({ ...FORM, ...over })).rejects.toBeInstanceOf(InputError);
      expect(requestJira).not.toHaveBeenCalled();
      expect(storage._m.size).toBe(0);
    });
    it('refuses a bad issue key before any call', async () => {
      const { svc, requestJira } = make();
      await expect(svc.recordOpenState({ ...FORM, issueKey: '../x' })).rejects.toThrow('Invalid issue key');
      expect(requestJira).not.toHaveBeenCalled();
    });

    it.each([401, 403, 404])('a refused comment (%i) stores nothing and makes no label call', async (status) => {
      const requestJira = jiraSite({ issues: issue9, commentStatus: status });
      const { svc, storage } = make({ requestJira });
      await expect(svc.recordOpenState(FORM)).rejects.toThrow('you do not have permission to comment on it. Nothing was recorded');
      expect(storage._m.size).toBe(0);
      expect(labelCalls(requestJira)).toHaveLength(0);
    });
    it('a server error on the comment stores nothing and makes no label call', async () => {
      const requestJira = jiraSite({ issues: issue9, commentStatus: 500 });
      const { svc, storage } = make({ requestJira });
      await expect(svc.recordOpenState(FORM)).rejects.toThrow('Posting comment failed with HTTP 500');
      expect(storage._m.size).toBe(0);
      expect(labelCalls(requestJira)).toHaveLength(0);
    });

    it('storage failing after the comment says to record it again, with no label call and no free text in the log', async () => {
      const log = quiet();
      const requestJira = jiraSite({ issues: issue9 });
      const { svc, storage } = make({ requestJira });
      storage.set = async () => { throw Object.assign(new Error('disk said Ana Reyes Hoist cover off'), { name: 'KvsError' }); };
      const err = await svc.recordOpenState(FORM).catch((e) => e);
      expect(err).toBeInstanceOf(InputError);
      expect(err.message).toMatch(/could not be saved for the shift handover\. Record it again/);
      expect(comments(requestJira)).toHaveLength(1);
      expect(labelCalls(requestJira)).toHaveLength(0);
      expect(await safely(() => svc.recordOpenState(FORM))).toEqual({ error: err.message });
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/Ana|Hoist|Refit|disk said/);
      log.mockRestore();
    });

    it.each([[403, /cannot edit this issue, so the label was not added/], [400, /Jira would not accept the label/], [500, /label could not be added/]])('a label failure (%i) still succeeds with the label note', async (labelStatus, note) => {
      const log = quiet();
      const { svc, storage } = make({ requestJira: jiraSite({ issues: issue9, labelStatus }) });
      const r = await svc.recordOpenState(FORM);
      expect(r).toMatchObject({ ok: true, labelChanged: false });
      expect(r.labelsNote).toMatch(note);
      expect(await storage.get('open-state:10042')).toBeDefined();
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/Ana|Hoist|Refit/);
      log.mockRestore();
    });

    it('as the app: needs browse and comment for the caller, and edit for the label', async () => {
      const requestJira = jiraSite({ issues: issue9, browse: ['10042'], comment: ['10042'], edit: [] });
      const { svc, storage } = make({ requestJira, actor: { accountId: CALLER } });
      const r = await svc.recordOpenState({ ...FORM, actorAccountId: 'someone-else' });
      expect(r).toMatchObject({ ok: true, labelChanged: false });
      expect(r.labelsNote).toMatch(/cannot edit this issue/);
      expect(labelCalls(requestJira)).toHaveLength(0);
      expect((await storage.get('open-state:10042')).accountId).toBe(CALLER);
      const denied = jiraSite({ issues: issue9, browse: ['10042'], comment: [] });
      const d = make({ requestJira: denied, actor: { accountId: CALLER } });
      await expect(d.svc.recordOpenState(FORM)).rejects.toThrow('Issue not found, or you do not have permission to comment on it');
      expect(comments(denied)).toHaveLength(0);
      expect(d.storage._m.size).toBe(0);
    });

    it('keeps a second record on the same ticket as one record (the newest)', async () => {
      const { svc, storage } = make({ requestJira: jiraSite({ issues: issue9 }) });
      await svc.recordOpenState(FORM);
      await svc.recordOpenState({ ...FORM, states: ['other'], note: 'Second' });
      expect([...storage._m.keys()]).toEqual(['open-state:10042']);
      expect((await storage.get('open-state:10042')).note).toBe('Second');
    });
  });

  describe('clearing', () => {
    const seeded = async (opts = {}) => {
      const requestJira = jiraSite({ issues: issue9, ...opts });
      const m = make({ requestJira });
      await m.svc.recordOpenState(FORM);
      requestJira.mockClear();
      return { ...m, requestJira };
    };
    it('needs a statement of what was done and makes no call without it', async () => {
      const { svc, requestJira, storage } = await seeded();
      await expect(svc.clearOpenState({ issueKey: 'FLEET-9', reason: '  ' })).rejects.toThrow(/what was done/i);
      expect(requestJira).not.toHaveBeenCalled();
      expect(await storage.get('open-state:10042')).toBeDefined();
    });
    it('posts a second comment, deletes the record, then removes the label, in that order', async () => {
      const { svc, requestJira, storage } = await seeded();
      const order = [];
      requestJira.mockImplementation(((impl) => async (p, init) => { order.push(init?.method === 'PUT' ? 'label' : p.endsWith('/comment') ? 'comment' : 'other'); return impl(p, init); })(requestJira.getMockImplementation()));
      const del = storage.delete;
      storage.delete = async (k) => { order.push('delete'); return del(k); };
      const r = await svc.clearOpenState({ issueKey: 'FLEET-9', reason: ' Cover refitted ', actorAccountId: CALLER });
      expect(order.filter((o) => o !== 'other')).toEqual(['comment', 'delete', 'label']);
      expect(r).toMatchObject({ ok: true, cleared: true, labelChanged: true });
      expect(JSON.stringify(JSON.parse(comments(requestJira)[0][1].body).body)).toContain('Cover refitted');
      expect(JSON.parse(labelCalls(requestJira)[0][1].body)).toEqual({ update: { labels: [{ remove: 'oldhand-left-open' }] } });
      expect(storage._m.size).toBe(0);
    });
    it('a refused comment leaves the record and makes no label call', async () => {
      const requestJira = jiraSite({ issues: issue9 });
      const { svc, storage } = make({ requestJira });
      await svc.recordOpenState(FORM);
      requestJira.mockClear();
      const denied = make({ requestJira: jiraSite({ issues: issue9, commentStatus: 403 }), storage });
      await expect(denied.svc.clearOpenState({ issueKey: 'FLEET-9', reason: 'Done' })).rejects.toThrow('Nothing was recorded');
      expect(await storage.get('open-state:10042')).toBeDefined();
      expect(labelCalls(denied.requestJira)).toHaveLength(0);
    });
    it('a failed clear leaves the record, says so, and leaves the label', async () => {
      const log = quiet();
      const { svc, requestJira, storage } = await seeded();
      storage.delete = async () => { throw new Error('nope'); };
      const err = await svc.clearOpenState({ issueKey: 'FLEET-9', reason: 'Cover refitted' }).catch((e) => e);
      expect(err).toBeInstanceOf(InputError);
      expect(err.message).toMatch(/still listed/);
      expect(await storage.get('open-state:10042')).toBeDefined();
      expect(labelCalls(requestJira)).toHaveLength(0);
      log.mockRestore();
    });
    it('a label failure still clears, with the label note', async () => {
      const log = quiet();
      const { svc, storage } = make({ requestJira: jiraSite({ issues: issue9, labelStatus: 403 }) });
      await svc.recordOpenState(FORM);
      const r = await svc.clearOpenState({ issueKey: 'FLEET-9', reason: 'Cover refitted' });
      expect(r).toMatchObject({ ok: true, cleared: true, labelChanged: false });
      expect(r.labelsNote).toMatch(/label was not removed/);
      expect(storage._m.size).toBe(0);
      log.mockRestore();
    });
  });

  describe('getOpenState', () => {
    it('is none, recorded or unreadable, never none for a record it could not read', async () => {
      const log = quiet();
      const { svc, storage } = make();
      expect(await svc.getOpenState('10042')).toMatchObject({ status: 'none', text: 'No left-open state is recorded in Old Hand. This is a record, not an inspection.' });
      storage._m.set('open-state:10042', { issueId: '10042', states: ['other'], note: '', nextStep: '', name: 'Ana', accountId: CALLER, recordedAt: '2026-12-10T09:00:00Z' });
      const rec = await svc.getOpenState('10042');
      expect(rec).toMatchObject({ status: 'recorded', state: { name: 'Ana', stateLabels: ['Other'] } });
      expect(JSON.stringify(rec)).not.toContain(CALLER);
      storage._m.set('open-state:10042', 'garbage');
      expect(await svc.getOpenState('10042')).toMatchObject({ status: 'unreadable' });
      storage.get = async () => { throw new Error('x'); };
      expect(await svc.getOpenState('10042')).toMatchObject({ status: 'unreadable' });
      log.mockRestore();
    });
    it('refuses a bad id, and as the app a caller who cannot browse the issue', async () => {
      await expect(make().svc.getOpenState('abc')).rejects.toThrow('Invalid issue');
      const m = make({ requestJira: jiraSite({ browse: [] }), actor: { accountId: CALLER } });
      m.storage._m.set('open-state:10042', { states: ['other'], name: 'Ana', recordedAt: '2026-12-10T09:00:00Z' });
      await expect(m.svc.getOpenState('10042')).rejects.toThrow('Issue not found, or you do not have permission to view it');
    });
  });

  describe('in the shift handover', () => {
    const hit = (id, o = {}) => ({
      id: String(id), key: `FLEET-${id}`,
      fields: { project: { key: o.project ?? 'FLEET' }, summary: 'Something broke', description: null, status: { name: 'To Do' }, assignee: null, created: o.created ?? '2026-12-08T09:00:00Z', resolutiondate: o.resolved ?? null, labels: o.labels ?? [] },
    });
    const stored = (o = {}) => ({ issueId: '1', issueKey: 'STALE-1', states: ['tagged-out'], note: 'Seal off', nextStep: 'Refit', name: 'Ana', accountId: CALLER, recordedAt: '2026-12-09T09:00:00Z', ...o });
    // open: the open-ticket search; window: the repeat window; byId: every issue Jira would return for an id search.
    function site({ open = [], window = open, byId = [], browse = null, idSearchStatus = null, projectBrowse = true } = {}) {
      return vi.fn(async (path, init) => {
        if (path.startsWith('/rest/api/3/permissions/check')) {
          const body = JSON.parse(init.body);
          return ok({ projectPermissions: body.projectPermissions.map((pp) => (pp.projects
            ? { permission: pp.permissions[0], projects: projectBrowse ? pp.projects : [] }
            : { permission: pp.permissions[0], issues: pp.issues.filter((id) => browse === null || browse.includes(String(id))) })) });
        }
        if (path.startsWith('/rest/api/3/project/')) return ok({ id: '10000', key: 'FLEET' });
        if (path === '/rest/api/3/search/jql') {
          const { jql } = JSON.parse(init.body);
          if (jql.includes(' id in (')) {
            if (idSearchStatus) return fail(idSearchStatus);
            const ids = jql.match(/id in \(([^)]*)\)/)[1].split(',');
            return ok({ issues: byId.filter((h) => ids.includes(h.id)) });
          }
          return ok({ issues: jql.includes('statusCategory != Done') ? open : window });
        }
        throw new Error(`unexpected ${path}`);
      });
    }
    const run = async (requestJira, records = {}, extra = {}) => {
      const m = make({ requestJira, ...extra });
      for (const [id, v] of Object.entries(records)) m.storage._m.set(`open-state:${id}`, v);
      return { ...m, r: await m.svc.getShiftHandover({ projectKey: 'FLEET' }) };
    };

    it('lists a state first, with the live key, and makes only the two searches when nothing else is needed', async () => {
      const requestJira = site({ open: [hit(1), hit(2)] });
      const { r } = await run(requestJira, { 1: stored() });
      expect(Object.keys(r).slice(3, 6)).toEqual(['sinceHours', 'leftOpen', 'repeatFailures']);
      expect(r.leftOpen.items).toEqual([expect.objectContaining({ key: 'FLEET-1', states: ['Asset tagged out of service'], note: 'Seal off', recordedBy: 'Ana' })]);
      expect(JSON.stringify(r)).not.toMatch(/STALE-1/);
      expect(r.firstThing.key).toBe('FLEET-1');
      expect(requestJira.mock.calls.filter(([p]) => p === '/rest/api/3/search/jql')).toHaveLength(2);
    });
    it('lists a closed ticket with an uncleared state, confirmed by one more search in the same project', async () => {
      const closed = hit(5, { resolved: '2026-12-09T09:00:00Z', created: '2026-06-01T09:00:00Z' });
      const requestJira = site({ open: [hit(1)], byId: [closed] });
      const { r } = await run(requestJira, { 5: stored() });
      expect(r.leftOpen.items).toEqual([expect.objectContaining({ key: 'FLEET-5', closed: true })]);
      const searches = requestJira.mock.calls.filter(([p]) => p === '/rest/api/3/search/jql').map(([, i]) => JSON.parse(i.body).jql);
      expect(searches).toHaveLength(3);
      expect(searches[2]).toBe('project = "FLEET" AND id in (5) ORDER BY created DESC');
    });
    it('lists a state on a project with no open or recent tickets, not the empty text', async () => {
      const { r } = await run(site({ open: [], window: [], byId: [hit(5, { resolved: '2026-06-01T09:00:00Z', created: '2026-01-01T09:00:00Z' })] }), { 5: stored() });
      expect(r.empty).toBeUndefined();
      expect(r.leftOpen.items).toHaveLength(1);
    });
    it('never lists a state on an issue outside the caller list, in user mode', async () => {
      const { r } = await run(site({ open: [hit(1)], byId: [] }), { 1: stored(), 99: stored({ note: 'SECRET NOTE', issueKey: 'HR-9' }) });
      expect(r.leftOpen.items.map((i) => i.key)).toEqual(['FLEET-1']);
      expect(JSON.stringify(r)).not.toMatch(/SECRET NOTE|HR-9|FLEET-99/);
    });
    it('never lists a state on an issue from another project that an id search returns', async () => {
      const { r } = await run(site({ open: [hit(1)], byId: [hit(99, { project: 'HR' })] }), { 99: stored({ note: 'SECRET NOTE' }) });
      expect(r.leftOpen.items).toEqual([]);
      expect(JSON.stringify(r)).not.toMatch(/SECRET NOTE|HR/);
    });
    it('as the app: a state on an issue the caller cannot browse never appears, listed or confirmed', async () => {
      const closed = hit(5, { resolved: '2026-12-09T09:00:00Z', created: '2026-06-01T09:00:00Z' });
      const requestJira = site({ open: [hit(1), hit(2)], byId: [closed, hit(6, { resolved: '2026-12-09T09:00:00Z' })], browse: ['1', '5'] });
      const { r } = await run(requestJira, { 1: stored(), 2: stored({ note: 'HIDDEN-2' }), 5: stored(), 6: stored({ note: 'HIDDEN-6' }) }, { actor: { accountId: CALLER } });
      expect(r.leftOpen.items.map((i) => i.key).sort()).toEqual(['FLEET-1', 'FLEET-5']);
      expect(JSON.stringify(r)).not.toMatch(/HIDDEN|FLEET-2|FLEET-6/);
      const checks = requestJira.mock.calls.filter(([p]) => p.startsWith('/rest/api/3/permissions/check')).map(([, i]) => JSON.parse(i.body).projectPermissions[0].issues);
      expect(checks).toEqual([[1, 2], [5, 6]]);
    });
    it('as the app, a caller who may browse the project sees a state on an old closed ticket when nothing else is listed', async () => {
      const old = hit(5, { resolved: '2026-06-01T09:00:00Z', created: '2026-01-01T09:00:00Z' });
      const { r } = await run(site({ open: [], window: [], byId: [old], browse: ['5'] }), { 5: stored() }, { actor: { accountId: CALLER } });
      expect(r.empty).toBeUndefined();
      expect(r.leftOpen.items).toEqual([expect.objectContaining({ key: 'FLEET-5', closed: true })]);
      expect(r.note).toMatch(/may be incomplete/);
      expect(r).not.toHaveProperty('truncated');
    });
    it('as the app, a caller who may not browse the project gets the uniform not-found, not the state', async () => {
      const old = hit(5, { resolved: '2026-06-01T09:00:00Z', created: '2026-01-01T09:00:00Z' });
      const m = make({ requestJira: site({ open: [], window: [], byId: [old], browse: ['5'], projectBrowse: false }), actor: { accountId: CALLER } });
      m.storage._m.set('open-state:5', stored({ note: 'HIDDEN NOTE' }));
      await expect(m.svc.getShiftHandover({ projectKey: 'FLEET' })).rejects.toThrow('Project not found, or you do not have permission to view it');
    });
    it('as the app, no flag or note is derived from records of tickets the caller cannot see', async () => {
      const m = make({ requestJira: site({ open: [hit(1)], byId: [], browse: ['1'] }), actor: { accountId: CALLER } });
      for (let i = 0; i < 150; i++) m.storage._m.set(`open-state:${500 + i}`, stored({ note: 'HIDDEN' }));
      const r = await m.svc.getShiftHandover({ projectKey: 'FLEET' });
      expect(r.leftOpen.note).toBeUndefined();
      expect(r.leftOpen.error).toBeUndefined();
      expect(JSON.stringify(r)).not.toMatch(/HIDDEN|FLEET-500/);
    });
    it('as the user, more than 100 unconfirmed records marks the section could not be read when none is found', async () => {
      const m = make({ requestJira: site({ open: [hit(1)], byId: [] }) });
      for (let i = 0; i < 150; i++) m.storage._m.set(`open-state:${500 + i}`, stored());
      const r = await m.svc.getShiftHandover({ projectKey: 'FLEET' });
      expect(r.leftOpen).toEqual({ title: 'Left open', error: 'could not be read' });
    });
    it('finds a record by the prefix query alone (no label) and by the label alone (no index)', async () => {
      const a = await run(site({ open: [hit(1)] }), { 1: stored() });
      expect(a.r.leftOpen.items).toHaveLength(1);
      const labelled = site({ open: [hit(1, { labels: ['oldhand-left-open'] })] });
      const m = make({ requestJira: labelled });
      m.storage._m.set('open-state:1', stored());
      m.storage.listPrefix = async () => []; // a slow index: nothing listed yet
      const r = await m.svc.getShiftHandover({ projectKey: 'FLEET' });
      expect(r.leftOpen.items).toEqual([expect.objectContaining({ key: 'FLEET-1', recorded: true, recordedBy: 'Ana' })]);
    });
    it('lists a labelled ticket with no record as a label only, and a ticket without either as nothing', async () => {
      const { r } = await run(site({ open: [hit(1, { labels: ['oldhand-left-open'] }), hit(2)] }));
      expect(r.leftOpen.items).toEqual([expect.objectContaining({ key: 'FLEET-1', recorded: false })]);
    });
    it('says no state is recorded when there is none', async () => {
      const { r } = await run(site({ open: [hit(1)] }));
      expect(r.leftOpen).toMatchObject({ items: [], text: 'No left-open state is recorded in Old Hand. This is a record, not an inspection.' });
    });
    it('a record that cannot be read says could not be read, never none', async () => {
      const log = quiet();
      const bad = await run(site({ open: [hit(1)] }), { 1: 'garbage' });
      expect(bad.r.leftOpen.items).toEqual([expect.objectContaining({ key: 'FLEET-1', unreadable: true, text: 'could not be read' })]);
      const m = make({ requestJira: site({ open: [hit(1, { labels: ['oldhand-left-open'] })] }) });
      m.storage.listPrefix = async () => [];
      m.storage.get = async () => { throw new Error('storage down'); };
      const r = await m.svc.getShiftHandover({ projectKey: 'FLEET' });
      expect(r.leftOpen.items).toEqual([expect.objectContaining({ key: 'FLEET-1', unreadable: true })]);
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/storage down/);
      log.mockRestore();
    });
    it('a failed prefix query with nothing found marks the section could not be read; the rest still comes', async () => {
      const log = quiet();
      const m = make({ requestJira: site({ open: [hit(1)] }) });
      m.storage.listPrefix = async () => { throw new Error('index down'); };
      const r = await m.svc.getShiftHandover({ projectKey: 'FLEET' });
      expect(r.leftOpen).toEqual({ title: 'Left open', error: 'could not be read' });
      expect(r.inFlight.items).toHaveLength(1);
      log.mockRestore();
    });
    it('a failed confirming search marks the list incomplete instead of dropping the state silently', async () => {
      const log = quiet();
      const { r } = await run(site({ open: [hit(1)], idSearchStatus: 500 }), { 1: stored(), 5: stored() });
      expect(r.leftOpen.items.map((i) => i.key)).toEqual(['FLEET-1']);
      expect(r.leftOpen.note).toMatch(/may be incomplete/);
      const only = await run(site({ open: [hit(2)], idSearchStatus: 500 }), { 5: stored() });
      expect(only.r.leftOpen.error).toBe('could not be read');
      log.mockRestore();
    });
    it('a malformed confirming reply is a failed read, not an empty list', async () => {
      const log = quiet();
      const bad = vi.fn(async (path, init) => {
        const { jql } = JSON.parse(init?.body ?? '{}');
        if (jql?.includes(' id in (')) return ok({ issues: [{ id: '5' }] });
        return ok({ issues: [hit(1)] });
      });
      const { r } = await run(bad, { 5: stored() });
      expect(r.leftOpen).toEqual({ title: 'Left open', error: 'could not be read' });
      log.mockRestore();
    });
    it('writes nothing and logs no free text', async () => {
      const log = quiet();
      const requestJira = site({ open: [hit(1)] });
      const m = make({ requestJira });
      m.storage._m.set('open-state:1', stored({ note: 'PRIVATE NOTE' }));
      const set = vi.spyOn(m.storage, 'set');
      const del = vi.spyOn(m.storage, 'delete');
      await m.svc.getShiftHandover({ projectKey: 'FLEET' });
      expect(set).not.toHaveBeenCalled();
      expect(del).not.toHaveBeenCalled();
      expect(JSON.stringify(log.mock.calls)).not.toMatch(/PRIVATE NOTE/);
      log.mockRestore();
    });
  });
});

describe('triageTicket when the procedure search cannot be read', () => {
  const issue = { 'FLEET-9': { id: '9', key: 'FLEET-9', fields: { summary: 'Forklift ASSET-402 hydraulic leak', description: null } } };
  const triage = (requestConfluence) => make({ requestJira: jiraSite({ issues: issue, search: searchHits.slice(0, 2) }), requestConfluence }).svc.triageTicket({ issueKey: 'FLEET-9' });

  it.each([
    ['a malformed reply', async () => ok({})],
    ['a 403 (no Confluence access)', async () => fail(403)],
    ['a 404', async () => fail(404)],
    ['a 500', async () => fail(500)],
  ])('%s keeps the ticket, asset and history and says the search failed, not "no procedure"', async (_n, reply) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = await triage(vi.fn(reply));
    vi.restoreAllMocks();
    expect(t.history).toMatchObject({ repeatFailure: true, failuresInWindow: 2 });
    expect(t.asset.id).toBe('ASSET-402');
    expect(t).toMatchObject({ procedure: null, procedureSearchFailed: true, otherProcedures: [] });
    expect(t.nextStep).toMatch(/search failed/);
    expect(t.nextStep).not.toMatch(/No matching procedure/);
  });

  it('a real empty reply stays "no procedure", without the failed flag', async () => {
    const t = await triage(vi.fn(async () => ok({ results: [] })));
    expect(t).not.toHaveProperty('procedureSearchFailed');
    expect(t.nextStep).toMatch(/No matching procedure/);
  });

  it('a consent error is still rethrown for the platform', async () => {
    const consent = Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR' });
    await expect(triage(vi.fn(async () => { throw consent; }))).rejects.toBe(consent);
  });
});

describe('getAssetHistory as the app does not reveal tickets the caller cannot see', () => {
  const hit = (n) => ({ id: String(1000 + n), key: `HR-${n}`, fields: { summary: 'ASSET-402 x', status: { name: 'Done' }, created: `2026-1${n % 2}-0${1 + (n % 8)}T09:00:00Z` } });
  const visible = [searchHits[0], searchHits[1]];
  const read = (hidden, extra = {}) => {
    const search = [...visible, ...Array.from({ length: hidden }, (_, i) => hit(i))];
    const requestJira = vi.fn(async (path, init) => {
      if (path === '/rest/api/3/search/jql') return ok({ issues: search, ...extra });
      const body = JSON.parse(init.body);
      return ok({ projectPermissions: body.projectPermissions.map((pp) => ({ permission: pp.permissions[0], issues: pp.issues.filter((id) => ['7', '9'].includes(String(id))) })) });
    });
    return make({ requestJira, actor: { accountId: CALLER } }).svc.getAssetHistory({ assetId: 'ASSET-402', currentKey: 'FLEET-9' });
  };

  it('the answer is the same whether the caller cannot see none or many tickets, even past the search cap', async () => {
    const none = await read(0);
    const many = await read(60);
    expect(many).toEqual(none);
    expect(many).toMatchObject({ totalTickets: 2, truncated: null });
    expect(many.note).toMatch(/may be incomplete/);
  });

  it('a next-page token does not change the answer either', async () => {
    expect(await read(0, { nextPageToken: 'p2' })).toEqual(await read(0));
  });

  it('as the user the cut-off flag and figure are unchanged', async () => {
    const { svc, requestJira } = make();
    requestJira.mockResolvedValue(ok({ issues: searchHits.slice(0, 2), nextPageToken: 'p2' }));
    const h = await svc.getAssetHistory({ assetId: 'ASSET-402' });
    expect(h.truncated).toBe(true);
    expect(h).not.toHaveProperty('note');
  });
});
