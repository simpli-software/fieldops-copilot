// How the automatic triage path is wired: the atomic claim, the trigger entry point, the
// manifest, and that no other entry point (panel, admin page, MCP actions) can reach it.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

const kvsSet = vi.hoisted(() => vi.fn());
const asApp = vi.hoisted(() => vi.fn());
vi.mock('@forge/api', () => ({
  default: { asUser: vi.fn(), asApp },
  route: (s, ...v) => s.reduce((a, x, i) => a + x + (i < v.length ? v[i] : ''), ''),
  __getRuntime: () => { throw new Error('no runtime'); },
}));
vi.mock('@forge/kvs', () => ({ kvs: { set: kvsSet, get: vi.fn(async () => undefined) }, WhereConditions: {} }));
const { ForgeKvsAPIError } = await vi.importActual('@forge/kvs');
// Built with the installed package's own class. The status and code values are assumptions: the
// package does not say what a FAIL_IF_EXISTS conflict returns.
const conflict = (details, forge) => new ForgeKvsAPIError({ status: 409, statusText: 'Conflict', ...details }, { code: 'KEY_ALREADY_EXISTS', message: 'key exists', ...forge });

const { claimOnce, autoTriageAsApp } = await import('../src/lib/forge.js');
const { handler: triggerHandler } = await import('../src/triggers/issue-created.js');

const root = new URL('..', import.meta.url).pathname;
const manifest = parse(readFileSync(path.join(root, 'manifest.yml'), 'utf8'));
const walk = (dir) => readdirSync(dir).flatMap((f) => {
  const p = path.join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : [p];
});

beforeEach(() => vi.clearAllMocks());

describe('claimOnce', () => {
  it('writes the key only if it does not exist yet, and lets it expire', async () => {
    kvsSet.mockResolvedValue(undefined);
    expect(await claimOnce('autotriage:1')).toBe(true);
    expect(kvsSet).toHaveBeenCalledWith('autotriage:1', true, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 30, unit: 'DAYS' } });
  });

  it('returns false when the key already exists', async () => {
    kvsSet.mockRejectedValue(conflict({ status: 409 }, { code: 'SOMETHING_ELSE' }));
    expect(await claimOnce('autotriage:1')).toBe(false);
    kvsSet.mockRejectedValue(conflict({ status: 400 }, { code: 'KEY_ALREADY_EXISTS' }));
    expect(await claimOnce('autotriage:1')).toBe(false);
  });

  it('rethrows any other storage failure, so nothing is posted', async () => {
    kvsSet.mockRejectedValue(conflict({ status: 500 }, { code: 'INTERNAL', message: 'down' }));
    await expect(claimOnce('autotriage:1')).rejects.toThrow('down');
    // An unknown error is never read as "already claimed": it fails closed (nothing is posted).
    kvsSet.mockRejectedValue(conflict({ status: 400 }, { code: 'INVALID_ARGUMENT', message: 'bad' }));
    await expect(claimOnce('autotriage:1')).rejects.toThrow('bad');
  });
});

describe('trigger entry point', () => {
  it('runs as the app and never throws', async () => {
    const client = { requestJira: vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })), requestConfluence: vi.fn() };
    asApp.mockReturnValue(client);
    kvsSet.mockResolvedValue(undefined);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(triggerHandler({ issue: { id: '10050' } })).resolves.toEqual({ posted: false, reason: 'error' });
    expect(asApp).toHaveBeenCalled();
    expect(client.requestJira).toHaveBeenCalledTimes(1); // the issue fetch; nothing is retried
  });

  it('swallows a failure to even build the app client', async () => {
    asApp.mockImplementation(() => { throw Object.assign(new Error('SECRET'), { name: 'RuntimeError' }); });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(triggerHandler({ issue: { id: '10050' } })).resolves.toEqual({ posted: false, reason: 'error' });
    expect(log.mock.calls.join(' ')).toContain('RuntimeError');
    expect(log.mock.calls.join(' ')).not.toContain('SECRET');
  });

  it('exposes the app-mode path without a caller parameter', () => {
    expect(autoTriageAsApp.length).toBe(0);
  });
});

describe('manifest', () => {
  const trigger = manifest.modules.trigger;
  const fn = (key) => manifest.modules.function.find((f) => f.key === key);

  it('has one trigger, on issue creation only, ignoring the app\'s own events', () => {
    expect(trigger).toHaveLength(1);
    expect(trigger[0].events).toEqual(['avi:jira:created:issue']);
    expect(trigger[0].filter).toEqual({ ignoreSelf: true });
    expect(fn(trigger[0].function).handler).toBe('triggers/issue-created.handler');
  });

  it('wires the trigger function to nothing else', () => {
    const key = trigger[0].function;
    const users = JSON.stringify({ ...manifest.modules, trigger: undefined, function: undefined });
    expect(users).not.toContain(key);
    expect(manifest.modules.function.filter((f) => f.handler.startsWith('triggers/'))).toHaveLength(1);
  });

  it('does not react to comments, so its own note cannot start another run', () => {
    expect(JSON.stringify(trigger)).not.toMatch(/comment|updated/);
  });
});

describe('only the trigger can reach the automatic triage path', () => {
  const importers = (needle) =>
    walk(path.join(root, 'src'))
      .filter((f) => /\.(js|jsx)$/.test(f))
      .filter((f) => readFileSync(f, 'utf8').includes(needle))
      .map((f) => path.relative(root, f))
      .sort();

  it('is imported only by forge.js and the trigger', () => {
    expect(importers("from './auto-triage.js'")).toEqual(['src/lib/forge.js']);
    expect(importers('autoTriageAsApp')).toEqual(['src/lib/forge.js', 'src/triggers/issue-created.js']);
    expect(importers('claimOnce')).toEqual(['src/lib/forge.js']);
  });

  it('is not imported by the panel resolver, the admin resolver, the MCP actions or the screens', () => {
    for (const dir of ['resolvers', 'mcp', 'frontend']) {
      for (const f of walk(path.join(root, 'src', dir))) {
        const src = readFileSync(f, 'utf8');
        expect(src, f).not.toMatch(/auto-triage\.js|autoTriageAsApp|triggers\/|claimOnce/);
      }
    }
  });

  it('is not a function any resolver defines', async () => {
    const { handler: panel } = await import('../src/resolvers/index.js');
    const { handler: admin } = await import('../src/resolvers/admin.js');
    const actions = await import('../src/mcp/actions.js');
    for (const fnName of ['autoTriage', 'onIssueCreated', 'issueCreated', 'autoTriageAsApp']) {
      for (const h of [panel, admin]) {
        const res = await h({ call: { functionKey: fnName, payload: {} }, context: {} }, {}).catch((e) => e);
        expect(res?.posted).toBeUndefined();
      }
      expect(actions[fnName]).toBeUndefined();
    }
    // The MCP tools the manifest lists are exactly the four actions; none is the trigger.
    expect(manifest.modules['rovo:mcp'][0].tools).not.toContain('issue-created-fn');
  });
});

describe('parts used last time is not wired into the trigger path', () => {
  it('the automatic triage code does not mention the by-asset copy or parts', () => {
    const src = readFileSync(path.join(root, 'src/lib/auto-triage.js'), 'utf8');
    expect(src).not.toMatch(/asset-signoffs|partsLastTime|partsNeeded/);
    expect(readFileSync(path.join(root, 'src/triggers/issue-created.js'), 'utf8')).not.toMatch(/asset-signoffs|partsLastTime/);
  });
});
