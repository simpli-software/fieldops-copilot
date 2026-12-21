import { describe, expect, it, vi } from 'vitest';
import { CONFIG_KEY, DEFAULT_CONFIG, loadConfig, normaliseConfig, saveConfig } from '../src/lib/config.js';

const store = (initial) => {
  const m = new Map(initial === undefined ? [] : [[CONFIG_KEY, initial]]);
  return { get: vi.fn(async (k) => m.get(k)), set: vi.fn(async (k, v) => void m.set(k, v)), _m: m };
};
const errorsOf = (input) => normaliseConfig(input).errors;

describe('normaliseConfig', () => {
  it('gives the defaults for nothing, and a fresh copy each time', () => {
    const a = normaliseConfig(undefined);
    expect(a).toEqual({ config: DEFAULT_CONFIG, errors: {} });
    a.config.assetPrefixes.push('ZZ');
    expect(normaliseConfig({}).config.assetPrefixes).toEqual(DEFAULT_CONFIG.assetPrefixes);
    expect(DEFAULT_CONFIG).toMatchObject({ procedureSpaceKey: null, repeatWindowDays: 90, repeatThreshold: 2, autoTriage: true });
  });

  it('accepts typed text or arrays, upper-cases prefixes, lower-cases labels and removes duplicates', () => {
    const { config, errors } = normaliseConfig({ assetPrefixes: 'cr, Unit\nCR  lift', procedureLabels: ['SOP', 'work-instruction', 'sop'] });
    expect(errors).toEqual({});
    expect(config.assetPrefixes).toEqual(['CR', 'UNIT', 'LIFT']);
    expect(config.procedureLabels).toEqual(['sop', 'work-instruction']);
  });

  it.each([
    ['assetPrefixes', [], 'Asset prefixes'],
    ['assetPrefixes', ['A'], 'Asset prefixes'],
    ['assetPrefixes', ['TOOLONGPREFIX'], 'Asset prefixes'],
    ['assetPrefixes', ['AB1'], 'Asset prefixes'],
    ['assetPrefixes', Array.from({ length: 31 }, (_, i) => `${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}X`), 'Asset prefixes'],
    ['assetPrefixes', 42, 'Asset prefixes'],
    ['assetPrefixes', [{}], 'Asset prefixes'],
    ['procedureLabels', [], 'Procedure labels'],
    ['procedureLabels', ['a'], 'Procedure labels'],
    ['procedureLabels', ['has space!'], 'Procedure labels'],
    ['procedureLabels', Array.from({ length: 16 }, (_, i) => `label-${i}`), 'Procedure labels'],
    ['procedureSpaceKey', 'OPS" OR space = "HR', 'space key'],
    ['procedureSpaceKey', 'a'.repeat(65), 'space key'],
    ['procedureSpaceKey', 7, 'space key'],
    ['repeatWindowDays', 6, 'Repeat window'],
    ['repeatWindowDays', 366, 'Repeat window'],
    ['repeatWindowDays', 30.5, 'Repeat window'],
    ['repeatWindowDays', 'soon', 'Repeat window'],
    ['repeatWindowDays', null, 'Repeat window'],
    ['repeatThreshold', 1, 'Repeat threshold'],
    ['repeatThreshold', 11, 'Repeat threshold'],
    ['repeatThreshold', NaN, 'Repeat threshold'],
    ['autoTriage', 'yes', 'Automatic triage'],
    ['autoTriage', 1, 'Automatic triage'],
  ])('rejects %s = %j with a message naming the field', (field, value, name) => {
    const { config, errors } = normaliseConfig({ [field]: value });
    expect(Object.keys(errors)).toEqual([field]);
    expect(errors[field]).toContain(name);
    // the usable config falls back to the default for that field
    expect(config[field]).toEqual(DEFAULT_CONFIG[field]);
  });

  it('accepts the bounds and numeric text', () => {
    expect(normaliseConfig({ repeatWindowDays: 7, repeatThreshold: 2 }).errors).toEqual({});
    expect(normaliseConfig({ repeatWindowDays: '365', repeatThreshold: '10' }).config).toMatchObject({ repeatWindowDays: 365, repeatThreshold: 10 });
    expect(normaliseConfig({ procedureSpaceKey: '~abc123' }).config.procedureSpaceKey).toBe('~abc123');
    expect(normaliseConfig({ procedureSpaceKey: '  OPS ' }).config.procedureSpaceKey).toBe('OPS');
    expect(normaliseConfig({ procedureSpaceKey: '' }).config.procedureSpaceKey).toBeNull();
    expect(normaliseConfig({ autoTriage: false }).config.autoTriage).toBe(false);
    expect(normaliseConfig({ assetPrefixes: Array.from({ length: 30 }, (_, i) => `${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`) }).errors).toEqual({});
  });

  it('reports every bad field at once and ignores unknown fields', () => {
    const { config, errors } = normaliseConfig({ assetPrefixes: ['x'], repeatThreshold: 99, evil: 'x' });
    expect(Object.keys(errors).sort()).toEqual(['assetPrefixes', 'repeatThreshold']);
    expect(config).not.toHaveProperty('evil');
  });

  it.each([['text'], [42], [[]], [true]])('treats junk input %j as an error and returns the defaults', (junk) => {
    expect(normaliseConfig(junk)).toEqual({ config: DEFAULT_CONFIG, errors: { config: 'Settings must be an object.' } });
  });
});

describe('loadConfig / saveConfig', () => {
  it('loads the defaults when nothing is stored, or when storage is damaged or fails', async () => {
    expect(await loadConfig(store())).toEqual(DEFAULT_CONFIG);
    expect(await loadConfig(store('garbage'))).toEqual(DEFAULT_CONFIG);
    const failing = { get: vi.fn(async () => { throw new Error('down'); }) };
    expect(await loadConfig(failing)).toEqual(DEFAULT_CONFIG);
  });

  it('keeps valid stored fields and defaults the damaged ones', async () => {
    const c = await loadConfig(store({ assetPrefixes: ['CR'], repeatThreshold: 500 }));
    expect(c.assetPrefixes).toEqual(['CR']);
    expect(c.repeatThreshold).toBe(2);
  });

  it('saves valid settings under the config key and reads them back', async () => {
    const s = store();
    const r = await saveConfig(s, { assetPrefixes: 'cr', procedureLabels: ['sop'], procedureSpaceKey: 'OPS', repeatWindowDays: '30', repeatThreshold: 3, autoTriage: false });
    expect(r.saved).toBe(true);
    expect(s.set).toHaveBeenCalledWith('config', r.config);
    expect(await loadConfig(s)).toEqual({ assetPrefixes: ['CR'], procedureLabels: ['sop'], procedureSpaceKey: 'OPS', repeatWindowDays: 30, repeatThreshold: 3, autoTriage: false });
  });

  it('saves nothing when any field is invalid, even if the others are fine', async () => {
    const s = store({ assetPrefixes: ['CR'] });
    const r = await saveConfig(s, { assetPrefixes: ['VALID'], repeatWindowDays: 1 });
    expect(r.saved).toBe(false);
    expect(Object.keys(r.errors)).toEqual(['repeatWindowDays']);
    expect(s.set).not.toHaveBeenCalled();
    expect(s._m.get('config')).toEqual({ assetPrefixes: ['CR'] });
  });

  it('names a bad entry without stringifying it, even when it is a crafted object', () => {
    const hostile = JSON.parse('[{"toString":1}]');
    const e = errorsOf({ assetPrefixes: hostile, procedureLabels: [{ toString: 1 }] });
    expect(e.assetPrefixes).toContain('an entry is not valid');
    expect(e.procedureLabels).toContain('an entry is not valid');
    expect(errorsOf({ assetPrefixes: [Object.create(null)] }).assetPrefixes).toContain('an entry is not valid');
  });

  it('rejects characters that could break out of a CQL quote, and enforces the length limits', () => {
    expect(errorsOf({ procedureLabels: ['a"b'] }).procedureLabels).toBeDefined();
    expect(errorsOf({ procedureSpaceKey: 'A"B' }).procedureSpaceKey).toBeDefined();
    expect(errorsOf({ procedureSpaceKey: 'OPS)' }).procedureSpaceKey).toBeDefined();
    expect(errorsOf({ assetPrefixes: ['ABCDEFGHIJK'] }).assetPrefixes).toBeDefined();
    expect(errorsOf({ assetPrefixes: ['ABCDEFGHIJ'] })).toEqual({});
    expect(errorsOf({ procedureLabels: ['a'.repeat(41)] }).procedureLabels).toBeDefined();
    expect(errorsOf({ procedureLabels: ['a'.repeat(40)] })).toEqual({});
  });
});
