import { describe, expect, it } from 'vitest';
import {
  adfToText, buildAssetJql, buildSopCql, extractAssetId, htmlToText, inferAssetType, inferSymptom,
  isValidIssueKey, normaliseAssetId, normaliseList, parseSop, rankSops, scoreSop, summariseHistory,
} from '../src/lib/matcher.js';

describe('extractAssetId', () => {
  it.each([
    ['Forklift ASSET-402 leaking hydraulic fluid', 'ASSET-402'],
    ['unit 12 overheating on route 9', 'UNIT-12'],
    ['Bus #BUS-0071 no start', 'BUS-0071'],
    ['Generator gen_3 fault code', 'GEN-3'],
    ['truck#55 brakes', 'TRUCK-55'],
  ])('%s -> %s', (text, id) => expect(extractAssetId(text)).toBe(id));

  it('returns null when nothing matches', () => {
    expect(extractAssetId('Printer jammed on floor 2')).toBeNull();
    expect(extractAssetId(undefined, null, '')).toBeNull();
  });

  it('prefers the first text (summary) over later ones (description)', () => {
    expect(extractAssetId('ASSET-1 down', 'see also UNIT-9')).toBe('ASSET-1');
    expect(extractAssetId('No tag here', 'Reported on UNIT-9')).toBe('UNIT-9');
  });

  it('does not match inside longer words', () => {
    expect(extractAssetId('COMMUNIT-12 note')).toBeNull();
  });
});

describe('normaliseAssetId', () => {
  it('accepts typed overrides', () => {
    expect(normaliseAssetId(' asset-402 ')).toBe('ASSET-402');
    expect(normaliseAssetId('PLANT-7')).toBe('PLANT-7');
    expect(normaliseAssetId('unit 12')).toBe('UNIT-12');
  });
  it('rejects anything unsafe for JQL', () => {
    for (const bad of ['', 'ASSET-402" OR project = X', '402', 'A-1', null, 42, 'TOOLONGPREFIX-1']) {
      expect(normaliseAssetId(bad)).toBeNull();
    }
  });
});

describe('isValidIssueKey', () => {
  it('accepts Jira keys and rejects others', () => {
    expect(isValidIssueKey('FLEET-12')).toBe(true);
    expect(isValidIssueKey('JSM2-1')).toBe(true);
    expect(isValidIssueKey('fleet-12')).toBe(false);
    expect(isValidIssueKey('FLEET-12/../x')).toBe(false);
    expect(isValidIssueKey(undefined)).toBe(false);
  });
});

describe('inferAssetType / inferSymptom', () => {
  it('finds the asset type and symptom', () => {
    expect(inferAssetType('Forklift ASSET-402 mast drift')).toBe('forklift');
    expect(inferAssetType('School bus UNIT-12')).toBe('bus');
    expect(inferAssetType('Standby genset GEN-3')).toBe('generator');
    expect(inferSymptom('Forklift ASSET-402 hydraulic leak under mast')).toBe('hydraulics');
    expect(inferSymptom("UNIT-12 won't start after cold night")).toBe('no-start');
    expect(inferSymptom('Coolant temp climbing, running hot')).toBe('overheating');
  });
  it('uses the earliest keyword in the text', () => {
    expect(inferSymptom('Leak found, then grinding noise')).toBe('leak');
  });
  it('returns null on no match', () => {
    expect(inferAssetType('Something odd')).toBeNull();
    expect(inferSymptom(null)).toBeNull();
  });
});

describe('buildAssetJql', () => {
  it('builds an exact-phrase text search', () => {
    expect(buildAssetJql('asset-402')).toBe('text ~ "\\"ASSET-402\\"" ORDER BY created DESC');
  });
  it('throws on unsafe input', () => {
    expect(() => buildAssetJql('x" OR 1=1')).toThrow('Invalid asset ID');
  });
});

describe('buildSopCql', () => {
  it('ORs the type and symptom terms', () => {
    const cql = buildSopCql('Forklift', 'hydraulic leak');
    expect(cql.startsWith('type = page AND (')).toBe(true);
    expect(cql).toContain('text ~ "forklift"');
    expect(cql).toContain('text ~ "hydraulics"');
  });
  it('strips quotes so input cannot break out of CQL', () => {
    const cql = buildSopCql('pump" OR space = HR', '');
    expect(cql).not.toMatch(/"[^"]*"[^"]*"\s*OR space/);
    expect(cql.match(/"/g).length % 2).toBe(0);
  });
  it('does not crash on prototype property names', () => {
    for (const bad of ['constructor', '__proto__', 'toString']) {
      expect(() => buildSopCql(bad, 'leak')).not.toThrow();
    }
  });
  it('throws when there is nothing to search for', () => {
    expect(() => buildSopCql('', '')).toThrow();
  });
});

const forkliftSop = {
  id: '1',
  title: 'SOP: Forklift hydraulic leak repair',
  labels: ['sop', 'forklift'],
  body: `<h2>Safety</h2><ul><li>Lockout/tagout the key switch</li><li>Wear PPE: gloves and eye protection</li></ul>
<h2>Procedure</h2><ol><li>Lower the forks fully</li><li>Inspect lift cylinder seals</li><li>Replace seal kit P/N HC-4471-K</li></ol>
<p>Hydraulic oil Part Number: HO-AW32-5G</p>`,
};
const busSop = { id: '2', title: 'Bus no-start checklist', labels: ['sop'], body: '<ol><li>Check batteries</li></ol>' };
const unrelated = { id: '3', title: 'Holiday rota', labels: [], body: '<p>Nothing here</p>' };

describe('SOP scoring and ranking', () => {
  it('scores the matching page highest and drops zero scores', () => {
    const ranked = rankSops([unrelated, busSop, forkliftSop], 'forklift', 'hydraulic leak');
    expect(ranked[0].id).toBe('1');
    expect(ranked.find((p) => p.id === '3')).toBeUndefined();
    expect(scoreSop(forkliftSop, 'forklift', 'hydraulic leak')).toBeGreaterThan(scoreSop(busSop, 'forklift', 'hydraulic leak'));
  });
  it('is stable: equal scores order by title then id', () => {
    const a = { id: 'b', title: 'Pump SOP', body: '' };
    const b = { id: 'a', title: 'Pump SOP', body: '' };
    const c = { id: 'c', title: 'Another pump SOP', body: '' };
    expect(rankSops([a, b, c], 'pump', '').map((p) => p.id)).toEqual(['c', 'a', 'b']);
  });
  it('respects the limit', () => {
    expect(rankSops([forkliftSop, busSop], 'forklift bus', 'no start', 1)).toHaveLength(1);
  });
});

describe('parseSop', () => {
  it('splits safety items, steps and part numbers', () => {
    const sop = parseSop(forkliftSop.body);
    expect(sop.safety.map((s) => s.text)).toEqual(['Lockout/tagout the key switch', 'Wear PPE: gloves and eye protection']);
    expect(sop.steps.map((s) => s.text)).toEqual(['Lower the forks fully', 'Inspect lift cylinder seals', 'Replace seal kit P/N HC-4471-K']);
    expect(sop.steps[0].id).toMatch(/^p-[a-z0-9]+$/);
    expect(sop.safety[1].id).toMatch(/^s-[a-z0-9]+$/);
    expect(sop.parts).toEqual(['HC-4471-K', 'HO-AW32-5G']);
  });
  it('keeps a Parts section out of the steps but still reads its part numbers', () => {
    const sop = parseSop('<h2>Steps</h2><ol><li>Drain oil</li></ol><h2>Parts</h2><ul><li>Filter P/N OF-22</li></ul><h2>Finish</h2><ol><li>Test run</li></ol>');
    expect(sop.steps.map((s) => s.text)).toEqual(['Drain oil', 'Test run']);
    expect(sop.parts).toEqual(['OF-22']);
  });
  it('gives each step an id from its text, stable across edits and reordering', () => {
    const a = parseSop('<ol><li>Drain oil</li><li>Replace filter</li></ol>');
    const b = parseSop('<ol><li>Check level</li><li>Replace  filter</li><li>Drain oil</li></ol>');
    const idOf = (sop, t) => sop.steps.find((s) => s.text.replace(/\s+/g, ' ') === t).id;
    expect(idOf(b, 'Drain oil')).toBe(idOf(a, 'Drain oil'));
    expect(idOf(b, 'Replace filter')).toBe(idOf(a, 'Replace filter'));
    expect(new Set(b.steps.map((s) => s.id)).size).toBe(3);
  });
  it('keeps ids unique for repeated step text', () => {
    const ids = parseSop('<ol><li>Test run</li><li>Test run</li></ol>').steps.map((s) => s.id);
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids[1]).toBe(`${ids[0]}-2`);
  });
  it('ignores part-number prose without a digit', () => {
    expect(parseSop('<p>Check the part number before ordering. Part No. listed below. P/N AB-1234</p>').parts).toEqual(['AB-1234']);
  });
  it('handles empty input', () => {
    expect(parseSop('')).toEqual({ safety: [], steps: [], parts: [] });
  });
});

describe('htmlToText / adfToText', () => {
  it('strips tags and decodes entities', () => {
    expect(htmlToText('<p>A &amp; B</p><p>C&nbsp;D</p>')).toBe('A & B\nC D');
  });
  it('flattens ADF', () => {
    const adf = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Replaced ' }, { type: 'text', text: 'seal' }] }] };
    expect(adfToText(adf).trim()).toBe('Replaced seal');
    expect(adfToText(null)).toBe('');
  });
});

describe('summariseHistory', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const issues = [
    { key: 'FLEET-1', summary: 'ASSET-402 leak', status: 'Done', created: '2026-06-01T09:00:00Z', resolved: '2026-06-02T09:00:00Z', comments: [{ author: 'Sam', created: '2026-06-02T08:00:00Z', body: 'Old note' }] },
    { key: 'FLEET-7', summary: 'ASSET-402 mast drift', status: 'Done', created: '2026-11-20T09:00:00Z', resolved: '2026-11-21T09:00:00Z', comments: [
      { author: 'Ana', created: '2026-11-21T08:00:00Z', body: 'Replaced lift cylinder seal, monitor for seep.' },
      { author: 'Bot', created: '2026-11-20T10:00:00Z', body: 'Auto-ack' },
    ] },
    { key: 'FLEET-9', summary: 'ASSET-402 leak again', status: 'Open', created: '2026-12-09T09:00:00Z', comments: [] },
  ];

  it('counts failures in the 90-day window and flags repeats', () => {
    const h = summariseHistory(issues, now, { currentKey: 'FLEET-9' });
    expect(h.totalTickets).toBe(3);
    expect(h.failuresInWindow).toBe(2);
    expect(h.repeatFailure).toBe(true);
  });

  it('excludes the current ticket from past tickets and picks the latest technician note', () => {
    const h = summariseHistory(issues, now, { currentKey: 'FLEET-9' });
    expect(h.tickets.map((t) => t.key)).toEqual(['FLEET-7', 'FLEET-1']);
    expect(h.lastTechnicianNote).toMatchObject({ issueKey: 'FLEET-7', author: 'Ana', text: 'Replaced lift cylinder seal, monitor for seep.' });
  });

  it('does not flag a single failure', () => {
    const h = summariseHistory([issues[2]], now);
    expect(h.repeatFailure).toBe(false);
    expect(h.lastTechnicianNote).toBeNull();
  });

  it('is deterministic regardless of input order', () => {
    const a = summariseHistory(issues, now, { currentKey: 'FLEET-9' });
    const b = summariseHistory([...issues].reverse(), now, { currentKey: 'FLEET-9' });
    expect(b).toEqual(a);
  });
});

describe('normaliseList', () => {
  it('accepts arrays, JSON strings and delimited strings', () => {
    expect(normaliseList(['a', ' b ', 'a', ''])).toEqual(['a', 'b']);
    expect(normaliseList('["Drain oil","Replace filter"]')).toEqual(['Drain oil', 'Replace filter']);
    expect(normaliseList('Drain oil\nReplace filter, Test run')).toEqual(['Drain oil', 'Replace filter', 'Test run']);
    expect(normaliseList('[broken json, still split]')).toEqual(['broken json', 'still split']);
    expect(normaliseList('[a, b')).toEqual(['a', 'b']);
  });
  it('caps count and length', () => {
    expect(normaliseList(Array.from({ length: 80 }, (_, i) => `s${i}`))).toHaveLength(50);
    expect(normaliseList(['x'.repeat(500)])[0]).toHaveLength(200);
  });
  it('returns [] for junk', () => {
    expect(normaliseList(undefined)).toEqual([]);
    expect(normaliseList({ a: 1 })).toEqual([]);
  });
});
