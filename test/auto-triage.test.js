// Automatic triage note: flow, disclosure rules and failure handling, against a fake site.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLAIM_PREFIX, createAutoTriage } from '../src/lib/auto-triage.js';
import { CONFIG_KEY } from '../src/lib/config.js';
import { buildAssetJql } from '../src/lib/matcher.js';

const route = (strings, ...vals) => strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '');
const ok = (body, status = 200) => ({ ok: true, status, json: async () => body });
const fail = (status) => ({ ok: false, status, json: async () => ({ secret: 'RESPONSE-BODY-SECRET' }) });
const NOW = Date.parse('2026-12-10T12:00:00Z');
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString();
const EVENT = { issue: { id: '10050', key: 'FLEET-50' } };

const ISSUE = {
  id: '10050',
  key: 'FLEET-50',
  fields: {
    summary: 'Forklift ASSET-402 leaking again',
    description: null,
    project: { id: '10001', key: 'FLEET' },
    created: daysAgo(0),
  },
};
const past = (id, over = {}) => ({
  id: String(id),
  key: `FLEET-${id}`,
  fields: { created: daysAgo(10), project: { id: '10001', key: 'FLEET' }, security: null, ...over },
});
const PAGE = {
  id: '501',
  title: 'SOP: Forklift hydraulic leak',
  body: { storage: { value: '<p>Forklift hydraulic leak at the mast cylinder. Replace the seal kit.</p>' } },
  metadata: { labels: { results: [{ name: 'sop' }] } },
  ancestors: [],
  _links: { webui: '/spaces/OPS/pages/501' },
};

// A fake site.
function setup({ config, issue = ISSUE, search = [], pages = [], hooks = {}, searchReply, pagesReply } = {}) {
  const store = new Map(config === undefined ? [] : [[CONFIG_KEY, config]]);
  const claims = new Set();
  const comments = [];
  const jiraCalls = [];
  const confCalls = [];
  const requestJira = vi.fn(async (path, init) => {
    jiraCalls.push(path);
    if (hooks.jira) hooks.jira(path);
    if (path.startsWith('/rest/api/3/search/jql')) return ok(searchReply ?? { issues: search });
    if (/\/comment$/.test(path)) {
      comments.push(JSON.parse(init.body));
      return ok({ id: '9001' }, 201);
    }
    if (path.startsWith(`/rest/api/3/issue/${issue.id}?`)) return ok(issue);
    return fail(404);
  });
  const requestConfluence = vi.fn(async (path) => {
    confCalls.push(path);
    if (path.startsWith('/wiki/rest/api/content/search')) return ok(pagesReply ?? { results: pages, _links: { base: 'https://example.atlassian.net/wiki' } });
    return fail(404);
  });
  const storage = { get: vi.fn(async (k) => (hooks.storageGet ? hooks.storageGet(k) : store.get(k))) };
  const claim = vi.fn(async (k) => {
    if (hooks.claim) return hooks.claim(k);
    if (claims.has(k)) return false;
    claims.add(k);
    return true;
  });
  const run = createAutoTriage({ requestJira, requestConfluence, route, storage, claim, now: () => NOW });
  return { run, comments, jiraCalls, confCalls, claim, storage, requestJira, requestConfluence, claims };
}

const bodyText = (comment) => JSON.stringify(comment.body);
const errorLogs = () => console.error.mock.calls.map((c) => c.join(' ')).join('\n');

afterEach(() => vi.restoreAllMocks());

describe('flow', () => {
  it('posts one internal note with the repeat alert and a pointer to the panel', async () => {
    const s = setup({ search: [past(10), past(11)], pages: [PAGE] });
    expect(await s.run(EVENT)).toEqual({ posted: true });
    expect(s.comments).toHaveLength(1);
    const text = bodyText(s.comments[0]);
    expect(text).toContain('ASSET-402 has 3 tickets in the last 90 days, including this one.');
    expect(text).toContain('FLEET-10, FLEET-11');
    expect(text).toContain('a matching repair procedure is available in the Old Hand panel on this ticket');
  });

  it('posts the note on the new issue, with the same internal property as the sign-off comment', async () => {
    const s = setup({ search: [past(10), past(11)] });
    await s.run(EVENT);
    expect(s.jiraCalls.filter((p) => /\/comment$/.test(p))).toEqual(['/rest/api/3/issue/10050/comment']);
    expect(s.comments[0].properties).toEqual([{ key: 'sd.public.comment', value: { internal: true } }]);
  });

  it('posts a procedure-only note when there is no repeat failure', async () => {
    const s = setup({ search: [], pages: [PAGE] });
    await s.run(EVENT);
    expect(s.comments).toHaveLength(1);
    expect(bodyText(s.comments[0])).not.toContain('Repeat failure');
  });

  it('posts a repeat-only note when no procedure matches', async () => {
    const s = setup({ search: [past(10)], pages: [] });
    await s.run(EVENT);
    expect(bodyText(s.comments[0])).toContain('Repeat failure');
    expect(bodyText(s.comments[0])).not.toContain('Procedure');
  });

  it('keeps the repeat note when the procedure search fails', async () => {
    const s = setup({ search: [past(10)] });
    s.requestConfluence.mockImplementation(async () => fail(500));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await s.run(EVENT);
    expect(s.comments).toHaveLength(1);
    expect(bodyText(s.comments[0])).toContain('Repeat failure');
  });

  it('does a bounded number of calls: no loops over pages of results', async () => {
    const many = Array.from({ length: 50 }, (_, i) => past(100 + i));
    const s = setup({ search: many, pages: [PAGE] });
    await s.run(EVENT);
    expect(s.jiraCalls).toHaveLength(3); // issue, history search, comment
    expect(s.confCalls).toHaveLength(1); // one procedure search, nothing else
    expect(s.storage.get).toHaveBeenCalledTimes(1);
  });
});

describe('stops quietly', () => {
  it('does nothing when the switch is off, beyond reading settings', async () => {
    const s = setup({ config: { autoTriage: false }, search: [past(10)], pages: [PAGE] });
    expect(await s.run(EVENT)).toEqual({ posted: false, reason: 'off' });
    expect(s.storage.get).toHaveBeenCalledWith(CONFIG_KEY);
    expect(s.claim).not.toHaveBeenCalled();
    expect(s.requestJira).not.toHaveBeenCalled();
    expect(s.requestConfluence).not.toHaveBeenCalled();
  });

  it('is on by default when nothing is saved', async () => {
    const s = setup({ search: [past(10)] });
    expect((await s.run(EVENT)).posted).toBe(true);
  });

  it('does nothing when the ticket names no asset', async () => {
    const issue = { ...ISSUE, fields: { ...ISSUE.fields, summary: 'Printer jam on floor two' } };
    const s = setup({ issue, search: [past(10)], pages: [PAGE] });
    expect(await s.run(EVENT)).toEqual({ posted: false, reason: 'no-asset' });
    expect(s.comments).toHaveLength(0);
    expect(s.jiraCalls.some((p) => p.startsWith('/rest/api/3/search'))).toBe(false);
  });

  it('writes no comment when there is nothing useful to say', async () => {
    const s = setup({ search: [], pages: [] });
    expect(await s.run(EVENT)).toEqual({ posted: false, reason: 'nothing-to-say' });
    expect(s.comments).toHaveLength(0);
  });

  it('writes no comment when the only earlier tickets are outside the window', async () => {
    const s = setup({ search: [past(10, { created: daysAgo(200) })], pages: [] });
    expect((await s.run(EVENT)).posted).toBe(false);
  });

  it('posts nothing when the issue project cannot be determined', async () => {
    for (const project of [undefined, { id: '10001' }, { key: 'FLEET' }, { id: '10001', key: 'bad key' }]) {
      const issue = { ...ISSUE, fields: { ...ISSUE.fields, project } };
      const s = setup({ issue, search: [past(10)], pages: [PAGE] });
      expect(await s.run(EVENT)).toEqual({ posted: false, reason: 'no-project' });
      expect(s.comments).toHaveLength(0);
    }
  });

  it('ignores an event without a usable issue id', async () => {
    const s = setup();
    for (const e of [undefined, {}, { issue: {} }, { issue: { id: '1; DROP' } }]) expect((await s.run(e)).posted).toBe(false);
    expect(s.requestJira).not.toHaveBeenCalled();
  });
});

describe('duplicate delivery', () => {
  it('posts exactly one comment when the same event arrives twice', async () => {
    const s = setup({ search: [past(10)] });
    expect(await s.run(EVENT)).toEqual({ posted: true });
    expect(await s.run(EVENT)).toEqual({ posted: false, reason: 'duplicate' });
    expect(s.comments).toHaveLength(1);
    expect(s.claims).toEqual(new Set([`${CLAIM_PREFIX}10050`]));
  });

  // This proves ordering only: the fake claim is a synchronous Set check. Atomicity of the real
  // claim is the storage layer's (FAIL_IF_EXISTS) and is UNVERIFIED without a site.
  it('posts exactly one comment when two deliveries run at the same time', async () => {
    const s = setup({ search: [past(10)] });
    await Promise.all([s.run(EVENT), s.run(EVENT)]);
    expect(s.comments).toHaveLength(1);
  });
});

describe('disclosure: same project, no security level', () => {
  it('limits the search to the project, to issues without a security level, and to three fields', async () => {
    const s = setup({ search: [past(10)] });
    await s.run(EVENT);
    const call = s.requestJira.mock.calls.find(([p]) => p === '/rest/api/3/search/jql');
    const body = JSON.parse(call[1].body);
    expect(body.jql).toContain('project = "FLEET" AND level is EMPTY AND ');
    expect(body.fields).toEqual(['created', 'project', 'security']);
    expect(body.maxResults).toBe(50);
  });

  it('never counts or names an issue from another project, even if the search returns it', async () => {
    const other = past(77, { project: { id: '20002', key: 'OTHER' } });
    const sameKeyOtherId = past(78, { project: { id: '20003', key: 'FLEET' } });
    const sameIdOtherKey = past(79, { project: { id: '10001', key: 'OTHER' } });
    const s = setup({ search: [other, sameKeyOtherId, sameIdOtherKey, past(10)] });
    await s.run(EVENT);
    const text = bodyText(s.comments[0]);
    expect(text).toContain('has 2 tickets');
    expect(text).toContain('FLEET-10');
    for (const k of ['FLEET-77', 'FLEET-78', 'FLEET-79']) expect(text).not.toContain(k);
  });

  it('says nothing when every returned issue is from another project', async () => {
    const s = setup({ search: [past(77, { project: { id: '2', key: 'OTHER' } })] });
    expect((await s.run(EVENT)).posted).toBe(false);
  });

  it('never counts or names an issue with a security level, even if the search returns it', async () => {
    const s = setup({ search: [past(88, { security: { id: '10200', name: 'Staff only' } }), past(89, { security: undefined }), past(90, { project: undefined }), past(10)] });
    await s.run(EVENT);
    const text = bodyText(s.comments[0]);
    expect(text).toContain('has 2 tickets');
    for (const k of ['FLEET-88', 'FLEET-89', 'FLEET-90', 'Staff only']) expect(text).not.toContain(k);
  });

  it('does not count the new issue twice if the search already returns it', async () => {
    const s = setup({ search: [{ ...past(10050), key: 'FLEET-50' }, past(10)] });
    await s.run(EVENT);
    expect(bodyText(s.comments[0])).toContain('has 2 tickets');
  });

  it('refuses a project key that could break out of the query', () => {
    expect(() => buildAssetJql('ASSET-402', 'FLEET" OR 1=1')).toThrow('Invalid project key');
    expect(buildAssetJql('ASSET-402', 'FLEET')).toMatch(/^project = "FLEET" AND level is EMPTY AND \(/);
    expect(buildAssetJql('ASSET-402')).not.toContain('project');
  });
});

describe('disclosure: no text from other issues', () => {
  it('puts no summary, description or comment text from another issue in the note, or even requests it', async () => {
    const leaky = past(10, {
      summary: 'LEAKY-SUMMARY paid cash to the supplier',
      description: 'LEAKY-DESCRIPTION',
      comment: { comments: [{ body: 'LEAKY-COMMENT technician says the seal is cracked' }] },
    });
    const s = setup({ search: [leaky, past(11)], pages: [PAGE] });
    await s.run(EVENT);
    const text = bodyText(s.comments[0]);
    expect(text).not.toMatch(/LEAKY|supplier|cracked/);
    const body = JSON.parse(s.requestJira.mock.calls.find(([p]) => p === '/rest/api/3/search/jql')[1].body);
    expect(body.fields).not.toEqual(expect.arrayContaining(['summary']));
    expect(body.fields).not.toContain('comment');
    expect(body.fields).not.toContain('description');
  });

  it('matches the exact note body', async () => {
    const s = setup({ search: [past(10), past(11)], pages: [PAGE] });
    await s.run(EVENT);
    expect(s.comments[0].body).toMatchInlineSnapshot(`
      {
        "content": [
          {
            "attrs": {
              "level": 3,
            },
            "content": [
              {
                "text": "Old Hand triage note",
                "type": "text",
              },
            ],
            "type": "heading",
          },
          {
            "content": [
              {
                "marks": [
                  {
                    "type": "strong",
                  },
                ],
                "text": "Repeat failure: ",
                "type": "text",
              },
              {
                "text": "ASSET-402 has 3 tickets in the last 90 days, including this one.",
                "type": "text",
              },
            ],
            "type": "paragraph",
          },
          {
            "content": [
              {
                "marks": [
                  {
                    "type": "strong",
                  },
                ],
                "text": "Earlier tickets: ",
                "type": "text",
              },
              {
                "text": "FLEET-10, FLEET-11",
                "type": "text",
              },
            ],
            "type": "paragraph",
          },
          {
            "content": [
              {
                "marks": [
                  {
                    "type": "strong",
                  },
                ],
                "text": "Procedure: ",
                "type": "text",
              },
              {
                "text": "a matching repair procedure is available in the Old Hand panel on this ticket.",
                "type": "text",
              },
            ],
            "type": "paragraph",
          },
          {
            "content": [
              {
                "marks": [
                  {
                    "type": "em",
                  },
                ],
                "text": "Posted automatically by Old Hand when the ticket was created.",
                "type": "text",
              },
            ],
            "type": "paragraph",
          },
        ],
        "type": "doc",
        "version": 1,
      }
    `);
  });
});

describe('disclosure: a Confluence procedure is never named or linked', () => {
  const MARK = { id: '777123', title: 'TITLE-MARK-Quarterly boiler lockout', excerpt: 'EXCERPT-MARK', label: 'label-mark', url: '/spaces/SECRET/pages/777123/URL-MARK' };
  const marked = {
    id: MARK.id,
    title: MARK.title,
    body: { storage: { value: `<p>Forklift hydraulic leak at the mast cylinder. Replace the seal kit. ${MARK.excerpt}</p>` } },
    metadata: { labels: { results: [{ name: 'sop' }, { name: MARK.label }] } },
    ancestors: [{ id: '300' }],
    _links: { webui: MARK.url },
  };
  const everything = (s) => [...s.comments.map(bodyText), errorLogs(), JSON.stringify(console.log.mock.calls), JSON.stringify(console.warn.mock.calls)].join('\n');
  const forbidden = [MARK.id, MARK.title, MARK.excerpt, MARK.label, 'URL-MARK', '/wiki/', 'SECRET', '"link"', 'href'];

  it('says only that a procedure is available in the panel, with no page field anywhere in the note or logs', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setup({ search: [past(10), past(11)], pages: [marked] });
    await s.run(EVENT);
    expect(bodyText(s.comments[0])).toContain('a matching repair procedure is available in the Old Hand panel on this ticket');
    for (const f of forbidden) expect(everything(s)).not.toContain(f);
  });

  it('keeps every page field out of the logs when the search or the comment fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = setup({ search: [past(10)], pages: [marked] });
    const base = s.requestJira.getMockImplementation();
    s.requestJira.mockImplementation(async (path, init) => (/\/comment$/.test(path) ? fail(500) : base(path, init)));
    await s.run(EVENT);
    for (const f of forbidden) expect(everything(s)).not.toContain(f);
  });

  it('makes one procedure search and no restriction or ancestor call', async () => {
    const s = setup({ pages: [marked] });
    await s.run(EVENT);
    expect(s.confCalls).toHaveLength(1);
    expect(s.confCalls[0]).toContain('/wiki/rest/api/content/search');
    expect(s.confCalls[0]).not.toContain('ancestors');
    expect(s.confCalls.some((p) => p.includes('/restriction'))).toBe(false);
  });

  it('posts a procedure-only note, and none when nothing matches', async () => {
    const withPage = setup({ pages: [marked] });
    expect(await withPage.run(EVENT)).toEqual({ posted: true });
    const without = setup({ pages: [] });
    expect(await without.run(EVENT)).toEqual({ posted: false, reason: 'nothing-to-say' });
  });
});

describe('settings, ordering and note content', () => {
  it('stops without any call when stored settings fail validation, instead of turning the note on', async () => {
    for (const config of [{ autoTriage: 'yes' }, { repeatThreshold: 'many' }, 'nonsense', ['x']]) {
      const s = setup({ config, search: [past(10)], pages: [PAGE] });
      expect(await s.run(EVENT)).toEqual({ posted: false, reason: 'bad-settings' });
      expect(s.claim).not.toHaveBeenCalled();
      expect(s.requestJira).not.toHaveBeenCalled();
      expect(s.requestConfluence).not.toHaveBeenCalled();
    }
  });

  it('lists only earlier tickets inside the repeat window, so the keys match the count', async () => {
    const s = setup({ config: { repeatWindowDays: 30, repeatThreshold: 2 }, search: [past(10, { created: daysAgo(10) }), past(11, { created: daysAgo(100) })] });
    await s.run(EVENT);
    const text = bodyText(s.comments[0]);
    expect(text).toContain('has 2 tickets in the last 30 days');
    expect(text).toContain('FLEET-10');
    expect(text).not.toContain('FLEET-11');
  });

  it('lists at most three earlier tickets, newest first', async () => {
    const s = setup({ search: [1, 2, 3, 4, 5].map((n) => past(10 + n, { created: daysAgo(n) })) });
    await s.run(EVENT);
    const text = bodyText(s.comments[0]);
    expect(text).toContain('has 6 tickets');
    expect(text).toContain('FLEET-11, FLEET-12, FLEET-13');
    expect(text).not.toContain('FLEET-14');
    expect(text).not.toContain('FLEET-15');
  });

  it('posts nothing when the issue lookup returns a different issue id', async () => {
    const s = setup({ issue: { ...ISSUE, id: '10050' }, search: [past(10)] });
    s.requestJira.mockImplementation(async (path) => (path.startsWith('/rest/api/3/issue/10050?') ? ok({ ...ISSUE, id: '99999' }) : ok({ issues: [] })));
    expect(await s.run(EVENT)).toEqual({ posted: false, reason: 'no-project' });
    expect(s.requestJira).toHaveBeenCalledTimes(1);
    expect(s.comments).toHaveLength(0);
  });

  it('claims after the issue fetch and asset check, before the history search and the comment', async () => {
    const order = [];
    const s = setup({ search: [past(10)], hooks: { jira: (p) => order.push(p.startsWith('/rest/api/3/search') ? 'search' : /\/comment$/.test(p) ? 'comment' : 'issue'), claim: (k) => { order.push('claim'); return true; } } });
    await s.run(EVENT);
    expect(order).toEqual(['issue', 'claim', 'search', 'comment']);
  });

  it('writes nothing to storage for a ticket with no asset tag', async () => {
    const issue = { ...ISSUE, fields: { ...ISSUE.fields, summary: 'Printer jam on floor two' } };
    const s = setup({ issue, search: [past(10)], pages: [PAGE] });
    await s.run(EVENT);
    expect(s.claim).not.toHaveBeenCalled();
    expect(s.claims.size).toBe(0);
  });

  it('logs one status-only line when the search omits the security field, and still counts nothing', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const noField = (id) => ({ id: String(id), key: `FLEET-${id}`, fields: { created: daysAgo(10), project: { id: '10001', key: 'FLEET' } } });
    const s = setup({ search: [noField(10), noField(11)] });
    expect(await s.run(EVENT)).toEqual({ posted: false, reason: 'nothing-to-say' });
    const lines = log.mock.calls.map((c) => c.join(' ')).filter((l) => l.includes('no security field'));
    expect(lines).toEqual(['Old Hand auto-triage: a search result had no security field, so earlier tickets were not counted']);
    expect(lines[0]).not.toMatch(/FLEET|ASSET/);
  });
});

describe('failures are swallowed and logged without payload', () => {
  const consent = () => Object.assign(new Error('CONSENT-MESSAGE-SECRET'), { name: 'NEEDS_AUTHENTICATION_ERR', status: 401 });

  it('never rethrows a consent-type error', async () => {
    const s = setup({ search: [past(10)] });
    s.requestJira.mockImplementation(async () => { throw consent(); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(s.run(EVENT)).resolves.toEqual({ posted: false, reason: 'error' });
    expect(errorLogs()).toContain('HTTP 401');
    expect(errorLogs()).not.toContain('CONSENT-MESSAGE-SECRET');
  });

  it('never rethrows a storage failure when reading settings, and posts nothing', async () => {
    const s = setup({ search: [past(10)], hooks: { storageGet: () => { throw Object.assign(new Error('STORAGE-SECRET'), { name: 'ForgeKvsError' }); } } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(s.run(EVENT)).resolves.toEqual({ posted: false, reason: 'error' });
    expect(s.comments).toHaveLength(0);
    expect(s.requestJira).not.toHaveBeenCalled();
    expect(errorLogs()).toContain('ForgeKvsError');
    expect(errorLogs()).not.toContain('STORAGE-SECRET');
  });

  it('never rethrows a claim failure, and posts nothing', async () => {
    const s = setup({ search: [past(10)], hooks: { claim: () => { throw Object.assign(new Error('CLAIM-SECRET'), { name: 'ForgeKvsAPIError', responseDetails: { status: 500 } }); } } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(s.run(EVENT)).resolves.toEqual({ posted: false, reason: 'error' });
    expect(s.comments).toHaveLength(0);
    expect(errorLogs()).toContain('HTTP 500');
    expect(errorLogs()).not.toContain('CLAIM-SECRET');
  });

  it('logs the status of a failed Jira call and never the response body', async () => {
    const s = setup({ search: [past(10)] });
    s.requestJira.mockImplementation(async () => fail(503));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(s.run(EVENT)).resolves.toEqual({ posted: false, reason: 'error' });
    expect(errorLogs()).toContain('HTTP 503');
    expect(errorLogs()).not.toContain('RESPONSE-BODY-SECRET');
  });

  it('does not retry a failed comment', async () => {
    const s = setup({ search: [past(10)] });
    const base = s.requestJira.getMockImplementation();
    s.requestJira.mockImplementation(async (path, init) => (/\/comment$/.test(path) ? fail(500) : base(path, init)));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await s.run(EVENT);
    expect(s.requestJira.mock.calls.filter(([p]) => /\/comment$/.test(p))).toHaveLength(1);
  });
});

describe('parts used last time stays out of the automatic note', () => {
  it('never reads the by-asset sign-off copy and never writes parts into the note', async () => {
    const stored = [{ issueId: '10010', issueKey: 'FLEET-10', signedAt: daysAgo(5), partsNeeded: ['SECRET-PART-7'], sopTitle: 'Private title' }];
    const s = setup({
      search: [past(10), past(11)],
      pages: [PAGE],
      hooks: { storageGet: (k) => (k.startsWith('asset-signoffs:') ? stored : undefined) },
    });
    await s.run(EVENT);
    expect(s.comments).toHaveLength(1);
    expect(bodyText(s.comments[0])).not.toContain('SECRET-PART-7');
    expect(bodyText(s.comments[0])).not.toMatch(/parts used|Private title/i);
    expect(s.storage.get.mock.calls.map(([k]) => k).filter((k) => String(k).startsWith('asset-signoffs'))).toEqual([]);
  });
});

describe('a malformed search reply is a failed read, never "nothing found"', () => {
  it.each([
    ['no issues', {}],
    ['issues null', { issues: null }],
    ['issues an object', { issues: {} }],
    ['issues a string', { issues: 'x' }],
  ])('history search with %s: logged, no note', async (_n, searchReply) => {
    const s = setup({ searchReply, pages: [PAGE] });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await s.run(EVENT)).toEqual({ posted: false, reason: 'error' });
    expect(s.comments).toEqual([]);
    expect(errorLogs()).toContain('Old Hand auto-triage stopped: HTTP 502');
  });

  it.each([
    ['no results', {}],
    ['results null', { results: null }],
    ['results an object', { results: {} }],
    ['results a string', { results: 'x' }],
  ])('procedure search with %s: logged, no note when nothing else to say', async (_n, pagesReply) => {
    const s = setup({ search: [], pagesReply });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await s.run(EVENT)).toEqual({ posted: false, reason: 'nothing-to-say' });
    expect(s.comments).toEqual([]);
    expect(errorLogs()).toContain('Old Hand auto-triage stopped: HTTP 502');
  });

  it('a real empty reply is still the normal "nothing to say"', async () => {
    const s = setup({ searchReply: { issues: [] }, pagesReply: { results: [] } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await s.run(EVENT)).toEqual({ posted: false, reason: 'nothing-to-say' });
    expect(errorLogs()).toBe('');
  });
});
