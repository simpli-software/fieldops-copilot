// Automatic triage note: flow, disclosure rules and failure handling, against a fake site.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLAIM_PREFIX, createAutoTriage, hasNoReadRestrictions } from '../src/lib/auto-triage.js';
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
const NONE = { operation: 'read', restrictions: { user: { results: [] }, group: { results: [] } } };
const RESTRICTED = { operation: 'read', restrictions: { user: { results: [{ accountId: 'x' }] }, group: { results: [] } } };

// A fake site. `restrictions` maps a page id to a restriction answer or a function.
function setup({ config, issue = ISSUE, search = [], pages = [], restrictions = {}, hooks = {} } = {}) {
  const store = new Map(config === undefined ? [] : [[CONFIG_KEY, config]]);
  const claims = new Set();
  const comments = [];
  const jiraCalls = [];
  const confCalls = [];
  const requestJira = vi.fn(async (path, init) => {
    jiraCalls.push(path);
    if (hooks.jira) hooks.jira(path);
    if (path.startsWith('/rest/api/3/search/jql')) return ok({ issues: search });
    if (/\/comment$/.test(path)) {
      comments.push(JSON.parse(init.body));
      return ok({ id: '9001' }, 201);
    }
    if (path.startsWith(`/rest/api/3/issue/${issue.id}?`)) return ok(issue);
    return fail(404);
  });
  const requestConfluence = vi.fn(async (path) => {
    confCalls.push(path);
    if (path.startsWith('/wiki/rest/api/content/search')) return ok({ results: pages, _links: { base: 'https://example.atlassian.net/wiki' } });
    const m = path.match(/^\/wiki\/rest\/api\/content\/(\d+)\/restriction\/byOperation\/read/);
    if (m) {
      const r = restrictions[m[1]] ?? NONE;
      if (typeof r === 'function') return r();
      return ok(r);
    }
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
  it('posts one internal note with the repeat alert and the procedure link', async () => {
    const s = setup({ search: [past(10), past(11)], pages: [PAGE] });
    expect(await s.run(EVENT)).toEqual({ posted: true });
    expect(s.comments).toHaveLength(1);
    const text = bodyText(s.comments[0]);
    expect(text).toContain('ASSET-402 has 3 tickets in the last 90 days, including this one.');
    expect(text).toContain('FLEET-10, FLEET-11');
    expect(text).toContain('SOP: Forklift hydraulic leak');
    expect(text).toContain('https://example.atlassian.net/wiki/spaces/OPS/pages/501');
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
    expect(s.confCalls.length).toBeLessThanOrEqual(1 + 5); // one search, at most five restriction checks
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

  it('posts exactly one comment when two deliveries run at the same time', async () => {
    const s = setup({ search: [past(10)] });
    await Promise.all([s.run(EVENT), s.run(EVENT)]);
    expect(s.comments).toHaveLength(1);
  });

  it('claims before any Jira call', async () => {
    let claimedFirst = null;
    const s = setup({ hooks: { jira: () => { claimedFirst ??= s.claim.mock.calls.length > 0; } } });
    await s.run(EVENT);
    expect(claimedFirst).toBe(true);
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
                "text": "FieldOps triage note",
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
                "marks": [
                  {
                    "attrs": {
                      "href": "https://example.atlassian.net/wiki/spaces/OPS/pages/501",
                    },
                    "type": "link",
                  },
                ],
                "text": "SOP: Forklift hydraulic leak",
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
                "text": "Posted automatically by FieldOps Copilot when the ticket was created.",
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

describe('disclosure: restricted procedure pages', () => {
  const noNamingOrLink = (text) => {
    expect(text).toContain('a matching repair procedure exists in Confluence');
    expect(text).not.toContain('SOP: Forklift');
    expect(text).not.toContain('/pages/501');
    expect(text).not.toContain('"link"');
  };

  it('names and links a page with no read restrictions, after checking it', async () => {
    const s = setup({ pages: [PAGE] });
    await s.run(EVENT);
    expect(s.confCalls.filter((p) => p.includes('/restriction/byOperation/read'))).toHaveLength(1);
    expect(bodyText(s.comments[0])).toContain('SOP: Forklift hydraulic leak');
  });

  it('does not name or link a page with a user restriction', async () => {
    const s = setup({ pages: [PAGE], restrictions: { 501: RESTRICTED } });
    await s.run(EVENT);
    noNamingOrLink(bodyText(s.comments[0]));
  });

  it('does not name or link a page with a group restriction', async () => {
    const groupOnly = { operation: 'read', restrictions: { user: { results: [] }, group: { results: [{ name: 'staff' }] } } };
    const s = setup({ pages: [PAGE], restrictions: { 501: groupOnly } });
    await s.run(EVENT);
    noNamingOrLink(bodyText(s.comments[0]));
  });

  it('does not name or link a page below a restricted page', async () => {
    const child = { ...PAGE, ancestors: [{ id: '300' }, { id: '301' }] };
    const s = setup({ pages: [child], restrictions: { 301: RESTRICTED } });
    await s.run(EVENT);
    noNamingOrLink(bodyText(s.comments[0]));
  });

  it('treats a failed restriction check as restricted', async () => {
    for (const answer of [() => fail(403), () => fail(500), () => { throw new Error('network'); }]) {
      const s = setup({ pages: [PAGE], restrictions: { 501: answer } });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await s.run(EVENT);
      noNamingOrLink(bodyText(s.comments[0]));
    }
  });

  it('treats an unexpected restriction answer as restricted', async () => {
    const odd = [null, {}, { operation: 'read' }, { operation: 'update', restrictions: NONE.restrictions },
      { operation: 'read', restrictions: { user: { results: [] } } },
      { operation: 'read', restrictions: { user: {}, group: {} } },
      { operation: 'read', restrictions: { user: { results: 'none' }, group: { results: [] } } }];
    for (const answer of odd) {
      const s = setup({ pages: [PAGE], restrictions: { 501: () => ok(answer) } });
      await s.run(EVENT);
      noNamingOrLink(bodyText(s.comments[0]));
    }
  });

  it('treats a page whose ancestors are unknown or too many as restricted, without more calls', async () => {
    for (const ancestors of [undefined, 'x', [1, 2, 3, 4, 5].map((id) => ({ id: String(300 + id) }))]) {
      const s = setup({ pages: [{ ...PAGE, ancestors }] });
      await s.run(EVENT);
      noNamingOrLink(bodyText(s.comments[0]));
      expect(s.confCalls.filter((p) => p.includes('/restriction/')).length).toBeLessThanOrEqual(5);
    }
  });

  it('only a fully empty, read-operation answer counts as unrestricted', () => {
    expect(hasNoReadRestrictions(NONE)).toBe(true);
    expect(hasNoReadRestrictions(RESTRICTED)).toBe(false);
    expect(hasNoReadRestrictions(undefined)).toBe(false);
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
