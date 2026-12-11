// Fleet health page: pure ranking, the logic around it, the resolver, the real factory wiring and
// the manifest wiring. The page itself is in test/fleet-page.test.jsx.
import { readFileSync } from 'fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { DEFAULT_CONFIG } from '../src/lib/config.js';
import { createFleetApi, MAX_TICKETS, rankAssets } from '../src/lib/fleet.js';
import { summariseHistory } from '../src/lib/matcher.js';
import { InputError } from '../src/lib/service.js';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (days) => new Date(NOW - days * DAY).toISOString();
const OPTS = { prefixes: DEFAULT_CONFIG.assetPrefixes, windowDays: 90, threshold: 2 };
const t = (key, summary, days, description = '') => ({ key, summary, description, created: ago(days) });
const rank = (issues, o = {}) => rankAssets(issues, NOW, { ...OPTS, ...o });

describe('rankAssets', () => {
  it('counts only tickets inside the window, but keeps older ones in the total and the latest', () => {
    const r = rank([t('F-1', 'ASSET-402 leak', 10), t('F-2', 'ASSET-402 leak', 89), t('F-3', 'ASSET-402 leak', 91), t('F-4', 'ASSET-402 leak', 400)]);
    expect(r.assets[0]).toMatchObject({ assetId: 'ASSET-402', ticketsInWindow: 2, latestKey: 'F-1' });
    const old = rank([t('F-9', 'UNIT-12 hot', 200)]);
    expect(old.assets[0]).toMatchObject({ assetId: 'UNIT-12', ticketsInWindow: 0, repeatFailure: false });
  });

  it('flags a repeat failure at the threshold and not below it', () => {
    const r = rank([t('F-1', 'ASSET-1 a', 1), t('F-2', 'ASSET-1 a', 2), t('F-3', 'UNIT-2 a', 1)], { threshold: 2 });
    expect(r.assets.find((a) => a.assetId === 'ASSET-1').repeatFailure).toBe(true);
    expect(r.assets.find((a) => a.assetId === 'UNIT-2').repeatFailure).toBe(false);
    const three = rank([t('F-1', 'ASSET-1 a', 1), t('F-2', 'ASSET-1 a', 2)], { threshold: 3 });
    expect(three.assets[0].repeatFailure).toBe(false);
  });

  it('counts a ticket that names two assets for both, from summary and description', () => {
    const r = rank([t('F-1', 'ASSET-1 towing UNIT-2', 3), t('F-2', 'other', 4, 'see UNIT-2 and ASSET-1')]);
    expect(r.assets.map((a) => [a.assetId, a.ticketsInWindow])).toEqual([['ASSET-1', 2], ['UNIT-2', 2]]);
  });

  it('orders by count, then most recent ticket, then tag', () => {
    const r = rank([
      t('F-1', 'UNIT-5 a', 5), t('F-2', 'UNIT-5 a', 6),
      t('F-3', 'BUS-1 a', 2), t('F-4', 'BUS-1 a', 7),
      t('F-5', 'PUMP-9 a', 1),
      t('F-6', 'TRL-4 a', 1), t('F-7', 'GEN-3 a', 1),
    ]);
    // BUS-1 and UNIT-5 have 2 each: BUS-1's latest is newer. PUMP-9, TRL-4 and GEN-3 have 1 each and the same date: by tag.
    expect(r.assets.map((a) => a.assetId)).toEqual(['BUS-1', 'UNIT-5', 'GEN-3', 'PUMP-9', 'TRL-4']);
  });

  it('does not flag an asset whose tickets are all older than the window, however many there are', () => {
    const r = rank([t('F-1', 'UNIT-7 a', 200), t('F-2', 'UNIT-7 a', 210), t('F-3', 'UNIT-7 a', 220)], { threshold: 2 });
    expect(r.assets[0]).toMatchObject({ assetId: 'UNIT-7', ticketsInWindow: 0, repeatFailure: false });
  });

  it('ranks an asset with recent tickets before an old-only asset', () => {
    const r = rank([t('F-1', 'AAA-1 a', 300), t('F-2', 'AAA-1 a', 301), t('F-3', 'AAA-1 a', 302), t('F-4', 'UNIT-9 a', 5)], { prefixes: ['AAA', 'UNIT'] });
    expect(r.assets.map((a) => [a.assetId, a.ticketsInWindow])).toEqual([['UNIT-9', 1], ['AAA-1', 0]]);
  });

  it('window boundary matches the history panel: a ticket exactly at the edge counts, one millisecond outside does not', () => {
    const edge = NOW - 90 * DAY;
    const mk = (key, ms) => ({ key, summary: 'UNIT-1 a', description: '', created: new Date(ms).toISOString() });
    expect(rank([mk('F-1', edge)]).assets[0].ticketsInWindow).toBe(1);
    expect(rank([mk('F-2', edge - 1)]).assets[0].ticketsInWindow).toBe(0);
    const panel = summariseHistory([mk('F-1', edge), mk('F-2', edge - 1)], NOW, { windowDays: 90, threshold: 2 });
    expect(rank([mk('F-1', edge), mk('F-2', edge - 1)]).assets[0].ticketsInWindow).toBe(panel.failuresInWindow);
  });

  it('breaks a count tie on the most recent ticket, not on the tag', () => {
    // ZZZ-1 sorts after AAA-1 by tag, but its latest ticket is newer, so it must come first.
    const r = rank([t('F-1', 'AAA-1 a', 20), t('F-2', 'ZZZ-1 a', 3)], { prefixes: ['AAA', 'ZZZ'] });
    expect(r.assets.map((a) => a.assetId)).toEqual(['ZZZ-1', 'AAA-1']);
  });

  it('takes the repeat threshold from settings: 2 tickets under threshold 3 is no flag, 3 tickets is a flag', () => {
    const two = [t('F-1', 'UNIT-1 a', 1), t('F-2', 'UNIT-1 a', 2)];
    expect(rank(two, { threshold: 3 }).assets[0].repeatFailure).toBe(false);
    expect(rank([...two, t('F-3', 'UNIT-1 a', 3)], { threshold: 3 }).assets[0].repeatFailure).toBe(true);
  });

  it('shows at most 50 assets and says how many there are', () => {
    const issues = Array.from({ length: 60 }, (_, i) => t(`F-${i}`, `UNIT-${i + 1} a`, 1 + i / 100));
    const r = rank(issues);
    expect(r.assets).toHaveLength(50);
    expect(r.totalAssets).toBe(60);
    expect(r.assetsCapped).toBe(true);
    expect(rank(issues.slice(0, 50)).assetsCapped).toBe(false);
  });

  it('uses the prefixes from settings: a custom prefix counts, a removed one does not', () => {
    const issues = [t('F-1', 'CR-7 jammed', 1), t('F-2', 'ASSET-402 leak', 1)];
    const r = rank(issues, { prefixes: ['CR'] });
    expect(r.assets.map((a) => a.assetId)).toEqual(['CR-7']);
  });

  it('gives no time-between-failures figure for a single ticket or truncated data', () => {
    const one = rank([t('F-1', 'ASSET-1 a', 5)]);
    expect(one.assets[0].ticketIntervalText).toBeNull();
    const two = [t('F-1', 'ASSET-1 a', 5), t('F-2', 'ASSET-1 a', 15)];
    expect(rank(two).assets[0].ticketIntervalText).toBe('about 10 days between tickets (from 2 tickets)');
    expect(rank(two, { truncated: true }).assets[0].ticketIntervalText).toBeNull();
  });

  it('ignores tickets with no valid created date and tickets with no asset tag', () => {
    const r = rank([{ key: 'F-1', summary: 'ASSET-1 a', description: '', created: 'nope' }, t('F-2', 'no tag here', 1)]);
    expect(r.assets).toEqual([]);
  });
});

// ---- logic around the search ----
const route = (strings, ...vals) => strings.reduce((acc, s, i) => acc + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '');
const issue = (key, summary, days, description = null) => ({ id: key, key, fields: { summary, created: ago(days), description } });
const adf = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const pageOf = (n, from = 0) => Array.from({ length: n }, (_, i) => issue(`F-${from + i}`, `UNIT-${(from + i) % 7} filler`, 1 + (from + i) / 10));

function make(pages, config) {
  const requestJira = vi.fn();
  for (const p of pages) requestJira.mockResolvedValueOnce({ ok: true, status: 200, json: async () => p });
  const storage = { get: vi.fn(async () => config), set: vi.fn(), delete: vi.fn(), listPrefix: vi.fn() };
  return { api: createFleetApi({ requestJira, route, storage, now: () => NOW }), requestJira, storage };
}
const body = (call) => JSON.parse(call[1].body);

describe('createFleetApi', () => {
  it('sends one project-scoped, quoted search asking only for summary, description and created', async () => {
    const { api, requestJira } = make([{ issues: [issue('FLEET-1', 'ASSET-402 leak', 3)] }]);
    await api.getFleet({ projectKey: 'FLEET' });
    expect(requestJira).toHaveBeenCalledTimes(1);
    expect(requestJira.mock.calls[0][0]).toBe('/rest/api/3/search/jql');
    expect(body(requestJira.mock.calls[0])).toMatchObject({ jql: 'project = "FLEET" ORDER BY created DESC', fields: ['summary', 'description', 'created'], maxResults: 100 });
    expect(body(requestJira.mock.calls[0])).not.toHaveProperty('nextPageToken');
  });

  it('reads the description (rich text) as well as the summary', async () => {
    const { api } = make([{ issues: [{ id: '1', key: 'F-1', fields: { summary: 'leak', created: ago(2), description: adf('Forklift ASSET-402 is leaking') } }] }]);
    expect((await api.getFleet({ projectKey: 'FLEET' })).assets[0].assetId).toBe('ASSET-402');
  });

  it.each([undefined, null, '', 'fleet', 'FLEET" OR project = "HR', 'F', 'TOOLONGKEY1', 42, {}])('refuses project %j before any Jira call', async (key) => {
    const { api, requestJira, storage } = make([]);
    await expect(api.getFleet({ projectKey: key })).rejects.toBeInstanceOf(InputError);
    expect(requestJira).not.toHaveBeenCalled();
    expect(storage.get).not.toHaveBeenCalled();
  });

  it('follows the page token once, makes at most two calls, and flags truncation at 200', async () => {
    const { api, requestJira } = make([{ issues: pageOf(100), nextPageToken: 'p2' }, { issues: pageOf(100, 100), nextPageToken: 'p3' }, { issues: pageOf(100, 200) }]);
    const r = await api.getFleet({ projectKey: 'FLEET' });
    expect(requestJira).toHaveBeenCalledTimes(2);
    expect(body(requestJira.mock.calls[1]).nextPageToken).toBe('p2');
    expect(r).toMatchObject({ truncated: true, ticketsScanned: MAX_TICKETS });
    expect(r.assets.every((a) => a.ticketIntervalText === null)).toBe(true);
  });

  it('trims a search that returns more than the cap to 200 and marks it truncated', async () => {
    const { api } = make([{ issues: pageOf(100), nextPageToken: 'p2' }, { issues: pageOf(150, 100) }]);
    expect(await api.getFleet({ projectKey: 'FLEET' })).toMatchObject({ truncated: true, ticketsScanned: MAX_TICKETS });
  });

  it('is not truncated with a short first page, or with exactly 200 and no further token', async () => {
    const one = make([{ issues: pageOf(30) }]);
    expect(await one.api.getFleet({ projectKey: 'FLEET' })).toMatchObject({ truncated: false, ticketsScanned: 30 });
    expect(one.requestJira).toHaveBeenCalledTimes(1);
    const full = make([{ issues: pageOf(100), nextPageToken: 'p2' }, { issues: pageOf(100, 100) }]);
    expect(await full.api.getFleet({ projectKey: 'FLEET' })).toMatchObject({ truncated: false, ticketsScanned: 200 });
  });

  it('uses the window, threshold and prefixes from settings', async () => {
    const config = { ...DEFAULT_CONFIG, assetPrefixes: ['CR'], repeatWindowDays: 7, repeatThreshold: 3 };
    const { api } = make([{ issues: [issue('F-1', 'CR-7 a', 1), issue('F-2', 'CR-7 a', 2), issue('F-3', 'CR-7 a', 3), issue('F-4', 'CR-7 a', 30), issue('F-5', 'UNIT-1 a', 1)] }], config);
    const r = await api.getFleet({ projectKey: 'FLEET' });
    expect(r).toMatchObject({ windowDays: 7, threshold: 3 });
    expect(r.assets).toHaveLength(1);
    expect(r.assets[0]).toMatchObject({ assetId: 'CR-7', ticketsInWindow: 3, repeatFailure: true });
  });

  it('returns only tags, counts, flags, the latest key and date and the time text: no ticket text', async () => {
    const { api } = make([{ issues: [issue('F-1', 'ASSET-402 SECRET-SUMMARY-TEXT', 2, adf('SECRET-DESCRIPTION-TEXT ASSET-402')), issue('F-2', 'ASSET-402 again', 9)] }]);
    const r = await api.getFleet({ projectKey: 'FLEET' });
    const out = JSON.stringify(r);
    expect(out).not.toMatch(/SECRET|again/);
    expect(Object.keys(r.assets[0]).sort()).toEqual(['assetId', 'latestCreated', 'latestKey', 'repeatFailure', 'ticketIntervalText', 'ticketsInWindow']);
  });

  it('only loads settings from storage', async () => {
    const { api, storage } = make([{ issues: [issue('F-1', 'ASSET-1 a', 1)] }]);
    await api.getFleet({ projectKey: 'FLEET' });
    expect(storage.get).toHaveBeenCalledTimes(1);
    expect(storage.set).not.toHaveBeenCalled();
    expect(storage.delete).not.toHaveBeenCalled();
    expect(storage.listPrefix).not.toHaveBeenCalled();
  });
});

// ---- resolver ----
const needsAuth = () => Object.assign(new Error('Authentication Required'), { name: 'NEEDS_AUTHENTICATION_ERR', status: 401 });
const getFleet = vi.fn();
vi.mock('../src/lib/forge.js', () => ({ fleetApiAsUser: () => ({ getFleet }), serviceAsUser: () => ({}), adminApiAsUser: () => ({}) }));
const { handler: fleetHandler } = await import('../src/resolvers/fleet.js');
const callFleet = (payload, context) => fleetHandler({ call: { functionKey: 'getFleet', payload }, context }, {});

describe('fleet resolver', () => {
  beforeEach(() => { getFleet.mockReset(); });

  it('takes the project from the Forge context and ignores a project key in the payload', async () => {
    getFleet.mockResolvedValue({ ok: 1 });
    await callFleet({ projectKey: 'HR', project: { key: 'HR' } }, { extension: { project: { key: 'FLEET', id: '10001' } } });
    expect(getFleet).toHaveBeenCalledWith({ projectKey: 'FLEET' });
  });

  it('passes no project on when the context has none, so the logic refuses it', async () => {
    getFleet.mockImplementation(async () => { throw new InputError('Could not tell which project'); });
    expect(await callFleet({ projectKey: 'HR' }, {})).toEqual({ error: 'Could not tell which project' });
    expect(getFleet).toHaveBeenCalledWith({ projectKey: undefined });
    await callFleet({ projectKey: 'HR' }, undefined);
    expect(getFleet).toHaveBeenLastCalledWith({ projectKey: undefined });
  });

  it('rethrows the consent error and turns anything else into the safe generic result', async () => {
    const context = { extension: { project: { key: 'FLEET' } } };
    getFleet.mockImplementation(async () => { throw needsAuth(); });
    await expect(callFleet({}, context)).rejects.toMatchObject({ name: 'NEEDS_AUTHENTICATION_ERR' });
    getFleet.mockImplementation(async () => { throw new Error('boom with ticket text'); });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await callFleet({}, context)).toEqual({ error: 'Something went wrong talking to Jira or Confluence. Try again.' });
    expect(JSON.stringify(spy.mock.calls)).not.toContain('ticket text');
    spy.mockRestore();
  });
});

// ---- manifest wiring ----
const manifest = parse(readFileSync('manifest.yml', 'utf8'));

describe('manifest wiring', () => {
  it('points the project page at its own resolver and resource', () => {
    const page = manifest.modules['jira:projectPage'].find((p) => p.key === 'oldhand-fleet');
    expect(page).toMatchObject({ title: 'Fleet health', render: 'native', resolver: { function: 'fleet-resolver' }, resource: 'fleet-ui' });
    expect(manifest.modules.function.find((f) => f.key === 'fleet-resolver').handler).toBe('resolvers/fleet.handler');
    expect(manifest.resources.find((r) => r.key === 'fleet-ui').path).toBe('src/frontend/fleet.jsx');
  });

  it('the fleet resolver answers only getFleet, and the panel and admin resolvers do not answer it', async () => {
    const context = { extension: { project: { key: 'FLEET' } } };
    const call = (h, functionKey) => Promise.resolve().then(() => h({ call: { functionKey, payload: {} }, context }, {}));
    getFleet.mockResolvedValue({ ok: true });
    expect(await call(fleetHandler, 'getFleet')).toEqual({ ok: true });
    for (const other of ['getContext', 'getAssetHistory', 'findRepairSop', 'signOff', 'getSettings', 'saveSettings', 'seedDemo']) {
      await expect(call(fleetHandler, other)).rejects.toThrow();
    }
    const panel = (await import('../src/resolvers/index.js')).handler;
    const admin = (await import('../src/resolvers/admin.js')).handler;
    getFleet.mockClear();
    await expect(call(panel, 'getFleet')).rejects.toThrow();
    await expect(call(admin, 'getFleet')).rejects.toThrow();
    expect(getFleet).not.toHaveBeenCalled();
  });
});

describe('a malformed search reply is a failed read, never "no assets found"', () => {
  const bad = [
    ['no issues', {}],
    ['issues null', { issues: null }],
    ['issues an object', { issues: {} }],
    ['issues a string', { issues: 'x' }],
    ['an issue without fields', { issues: [{ id: '1', key: 'F-1' }] }],
    ['an issue without an id', { issues: [{ key: 'F-1', fields: { summary: 's', created: ago(1) } }] }],
    ['an issue with a bad key', { issues: [{ id: '1', key: 'nope', fields: { summary: 's' } }] }],
    ['one good and one keyless issue', { issues: [issue('F-1', 'UNIT-1 a', 1), { id: '2', fields: { summary: 's' } }] }],
  ];

  it.each(bad)('first page with %s rejects as a 502', async (_n, reply) => {
    const { api } = make([reply]);
    await expect(api.getFleet({ projectKey: 'FLEET' })).rejects.toMatchObject({ status: 502, message: 'Jira search failed with HTTP 502' });
  });

  it.each(bad)('second page with %s rejects as a 502', async (_n, reply) => {
    const { api } = make([{ issues: pageOf(100), nextPageToken: 'p2' }, reply]);
    await expect(api.getFleet({ projectKey: 'FLEET' })).rejects.toMatchObject({ status: 502 });
  });

  it('a real empty list is still the normal empty result', async () => {
    const { api } = make([{ issues: [] }]);
    expect(await api.getFleet({ projectKey: 'FLEET' })).toMatchObject({ ticketsScanned: 0, assets: [], truncated: false });
  });
});
