// Guards the demo: the seeded content must produce what DEMO_SCRIPT.md shows on screen.
import { describe, expect, it } from 'vitest';
import { sops, tickets } from '../scripts/demo-data.mjs';
import { extractAssetId, inferAssetType, inferSymptom, parseSop, rankSops, sopQuery, summariseHistory } from '../src/lib/matcher.js';

const byRef = Object.fromEntries(tickets.map((t) => [t.ref, t]));
const pages = sops.map((s, i) => ({ id: String(i + 1), ...s }));

describe('demo data', () => {
  it('has 4 tickets and 2 SOPs', () => {
    expect(tickets).toHaveLength(4);
    expect(sops).toHaveLength(2);
  });

  it('forklift demo ticket detects ASSET-402, forklift, hydraulics and gets the forklift SOP', () => {
    const t = byRef['demo-forklift'];
    expect(extractAssetId(undefined, t.summary, t.description)).toBe('ASSET-402');
    const type = inferAssetType(t.summary);
    const sym = inferSymptom(t.summary);
    expect([type, sym]).toEqual(['forklift', 'hydraulics']);
    const ranked = rankSops(pages, sopQuery({ assetType: type, symptom: sym }));
    expect(ranked).toHaveLength(1); // the bus SOP is never offered for a forklift
    const top = ranked[0];
    expect(top.title).toBe('SOP: Forklift hydraulic leak repair');
    const parsed = parseSop(top.body);
    expect(parsed.safety).toHaveLength(3);
    expect(parsed.steps).toHaveLength(5);
    expect(parsed.parts).toEqual(['HC-4471-K', 'HO-AW32-5G']);
  });

  it('ASSET-402 trips the repeat-failure alert with the latest technician note', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    const issues = tickets
      .filter((t) => extractAssetId(undefined, t.summary, t.description) === 'ASSET-402')
      .map((t, i) => ({
        key: `FLEET-${i + 1}`,
        summary: t.summary,
        status: 'Open',
        created: new Date(now - (10 - i) * 60_000).toISOString(),
        comments: t.techNote ? [{ author: 'Tech', created: new Date(now - (10 - i) * 60_000 + 1000).toISOString(), body: t.techNote }] : [],
      }));
    const h = summariseHistory(issues, now, { currentKey: 'FLEET-3' });
    expect(h.failuresInWindow).toBe(3);
    expect(h.repeatFailure).toBe(true);
    expect(h.lastTechnicianNote.text).toContain('Seal looks worn again');
  });

  it('bus demo ticket detects UNIT-12, bus, overheating and gets the bus SOP', () => {
    const t = byRef['demo-bus'];
    expect(extractAssetId(undefined, t.summary)).toBe('UNIT-12');
    expect(inferAssetType(t.summary)).toBe('bus');
    expect(inferSymptom(t.summary)).toBe('overheating');
    expect(rankSops(pages, sopQuery({ assetType: 'bus', symptom: 'overheating' })).map((p) => p.title)).toEqual(['SOP: School bus cooling system overheating']);
    expect(parseSop(sops[1].body).parts).toEqual(['TS-195-BUS', 'FB-8PK-1540']);
  });
});
