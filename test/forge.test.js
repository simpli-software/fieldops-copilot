// The real Forge wiring, with @forge/api and @forge/kvs stubbed.
import { beforeEach, describe, expect, it, vi } from 'vitest';

let runtime;
const pages = [];
vi.mock('@forge/api', () => ({
  default: { asUser: () => ({}), asApp: () => ({}) },
  route: (s) => s.join(''),
  __getRuntime: () => {
    if (!runtime) throw new Error('Forge runtime not found.');
    return runtime;
  },
}));
vi.mock('@forge/kvs', () => {
  const builder = (state) => ({
    where: (field, cond) => builder({ ...state, cond }),
    limit: (n) => builder({ ...state, n }),
    cursor: (c) => builder({ ...state, c }),
    getMany: async () => pages[state.c ? Number(state.c) : 0],
  });
  return { kvs: { query: () => builder({}) }, WhereConditions: { beginsWith: (v) => ({ beginsWith: v }) } };
});

const { invokerAccountId, storage } = await import('../src/lib/forge.js');

beforeEach(() => {
  runtime = undefined;
  pages.length = 0;
});

describe('invokerAccountId', () => {
  it('prefers the handler context, then the Forge runtime record', () => {
    runtime = { aaid: 'from-runtime' };
    expect(invokerAccountId({ principal: { accountId: 'from-context' } })).toBe('from-context');
    expect(invokerAccountId({})).toBe('from-runtime');
    expect(invokerAccountId(undefined)).toBe('from-runtime');
  });
  it('returns null when there is no user or no runtime', () => {
    expect(invokerAccountId({ principal: {} })).toBeNull();
    runtime = {};
    expect(invokerAccountId({ principal: { accountId: '' } })).toBeNull();
    runtime = { aaid: 42 };
    expect(invokerAccountId({})).toBeNull();
  });
});

describe('storage.listPrefix', () => {
  it('follows cursors until the last page', async () => {
    pages.push({ results: [{ key: 'a', value: true }], nextCursor: '1' }, { results: [{ key: 'b', value: true }] });
    expect(await storage.listPrefix('checklist:1:2:')).toEqual([{ key: 'a', value: true }, { key: 'b', value: true }]);
  });
});
