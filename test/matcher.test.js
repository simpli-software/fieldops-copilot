import { describe, expect, it } from 'vitest';
import {
  adfToText, buildAssetJql, buildSopCql, countHits, describeTicketInterval, extractAssetId, extractAssetIds, htmlToText, inferAssetType, inferSymptom,
  isProcedurePage, isValidIssueKey, keywords, meanDaysBetween, normaliseAssetId, normaliseList, parseSop, rankSops, scoreSop,
  sopQuery, summariseHistory,
} from '../src/lib/matcher.js';

describe('extractAssetIds', () => {
  it('finds every tag in every text, normalised, once each, with the same matcher and prefixes', () => {
    expect(extractAssetIds(undefined, 'Forklift asset 402 towing unit-12', 'also UNIT 12 and bus #7')).toEqual(['ASSET-402', 'UNIT-12', 'BUS-7']);
    expect(extractAssetIds(['UNIT'], 'ASSET-402 and UNIT-12')).toEqual(['UNIT-12']);
    expect(extractAssetIds(undefined, null, undefined, 'nothing here')).toEqual([]);
  });
});

describe('extractAssetId', () => {
  it.each([
    ['Forklift ASSET-402 leaking hydraulic fluid', 'ASSET-402'],
    ['unit 12 overheating on route 9', 'UNIT-12'],
    ['Bus #BUS-0071 no start', 'BUS-0071'],
    ['Generator gen_3 fault code', 'GEN-3'],
    ['truck#55 brakes', 'TRUCK-55'],
  ])('%s -> %s', (text, id) => expect(extractAssetId(undefined, text)).toBe(id));

  it('returns null when nothing matches', () => {
    expect(extractAssetId(undefined, 'Printer jammed on floor 2')).toBeNull();
    expect(extractAssetId(undefined, undefined, null, '')).toBeNull();
  });

  it('prefers the first text (summary) over later ones (description)', () => {
    expect(extractAssetId(undefined, 'ASSET-1 down', 'see also UNIT-9')).toBe('ASSET-1');
    expect(extractAssetId(undefined, 'No tag here', 'Reported on UNIT-9')).toBe('UNIT-9');
  });

  it('does not match inside longer words', () => {
    expect(extractAssetId(undefined, 'COMMUNIT-12 note')).toBeNull();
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
  it('accepts plain inflections but never matches inside a longer word', () => {
    expect(inferSymptom('Forklift leaks oil')).toBe('leak');
    expect(inferSymptom('Pump leaked overnight')).toBe('leak');
    expect(inferAssetType('Two buses down')).toBe('bus');
    expect(inferAssetType('Business review')).toBeNull();
    expect(inferSymptom('Parts shortage')).toBeNull();
    expect(countHits('the bus and the buses, not business', 'bus')).toBe(2);
  });
  it('returns null on no match', () => {
    expect(inferAssetType('Something odd')).toBeNull();
    expect(inferSymptom(null)).toBeNull();
  });
});

describe('buildAssetJql', () => {
  it('searches summary and description only, as an exact phrase', () => {
    expect(buildAssetJql('asset-402')).toBe('(summary ~ "\\"ASSET-402\\"" OR description ~ "\\"ASSET-402\\"") ORDER BY created DESC');
  });
  it('throws on unsafe input', () => {
    expect(() => buildAssetJql('x" OR 1=1')).toThrow('Invalid asset ID');
  });
});

describe('keywords / sopQuery', () => {
  it('keeps significant words and drops tags, keys, numbers and filler', () => {
    expect(keywords('Conveyor belt slipping at packing line 3 CNV-7 again, reported by operator')).toEqual(['conveyor', 'belt', 'slipping', 'packing', 'line']);
    expect(keywords('UNIT-12 FLEET-9 12345')).toEqual([]);
  });
  it('uses the known tables for known types and symptoms, including canonical names', () => {
    expect(sopQuery({ assetType: 'forklift', symptom: 'hydraulics' })).toEqual({
      typeTerms: ['forklift', 'fork lift'], symptomTerms: ['hydraulics', 'hydraulic', 'mast drift'], contextTerms: [], keywordTerms: [], requireContext: false,
    });
    expect(sopQuery({ symptom: 'fault-code' }).symptomTerms).toEqual(['fault code', 'dtc']);
    expect(sopQuery({ symptom: 'check engine light is on' }).symptomTerms).toEqual(['fault code', 'dtc']);
  });
  it('falls back to the caller\'s own words for unknown types and symptoms', () => {
    expect(sopQuery({ assetType: 'Tower crane', symptom: 'cable fraying near hook' })).toEqual({
      typeTerms: ['tower', 'crane'], symptomTerms: ['cable', 'fraying', 'hook'], contextTerms: [], keywordTerms: [], requireContext: false,
    });
  });
  it('uses ticket text only when neither type nor symptom is known', () => {
    expect(sopQuery({ text: 'Conveyor belt slipping' }).keywordTerms).toEqual(['conveyor', 'belt', 'slipping']);
    expect(sopQuery({ assetType: 'pump', text: 'Conveyor belt slipping' }).keywordTerms).toEqual([]);
  });
  it('needs the whole phrase for no-start, never the bare word "start"', () => {
    const terms = sopQuery({ symptom: 'no-start' }).symptomTerms;
    expect(terms).toContain('no start');
    expect(terms).not.toContain('start');
    expect(sopQuery({ symptom: "won't start" }).symptomTerms).toEqual(terms);
  });
  it('treats "won\'t start", "won’t start" and "wont start" as the same on tickets and pages', () => {
    for (const t of ["Forklift won't start", 'Forklift won’t start', 'Forklift wont start']) expect(inferSymptom(t)).toBe('no-start');
    expect(countHits("forklift won't start troubleshooting", 'wont start')).toBe(1);
    expect(countHits('two batteries and one battery', 'battery')).toBe(2);
    expect(countHits('carrying, carried, carries', 'carry')).toBe(3);
  });
  it('keeps the ticket\'s other words as required context when only type or only symptom is known', () => {
    expect(sopQuery({ assetType: 'truck', text: 'Truck TRUCK-55 transmission slipping' })).toMatchObject({ symptomTerms: [], contextTerms: ['transmission', 'slipping'] });
    expect(sopQuery({ symptom: 'overheating', text: 'Crane CR-7 overheating on hot days' }).contextTerms).toEqual(['crane', 'days']);
    expect(sopQuery({ assetType: 'bus', symptom: 'overheating', text: 'School bus overheating on hill' }).contextTerms).toEqual([]);
  });
  it('reduces plain plurals in free-text keywords', () => {
    expect(keywords('Rollers and tracks worn, chassis fine')).toEqual(['roller', 'track', 'worn', 'chassis', 'fine']);
    expect(keywords('Batteries flat, series wiring')).toEqual(['battery', 'flat', 'series', 'wiring']);
  });
  it('does not crash on prototype property names', () => {
    for (const bad of ['constructor', '__proto__', 'toString']) {
      expect(() => sopQuery({ assetType: bad, symptom: bad })).not.toThrow();
    }
  });
});

describe('buildSopCql', () => {
  it('restricts to procedure-like pages and ORs the terms', () => {
    const cql = buildSopCql(sopQuery({ assetType: 'Forklift', symptom: 'hydraulic leak' }));
    expect(cql.startsWith('type = page AND (label in ("sop", ')).toBe(true);
    expect(cql).toContain('title ~ "procedure"');
    expect(cql).toContain('text ~ "forklift"');
    expect(cql).toContain('text ~ "hydraulics"');
  });
  it('strips quotes so input cannot break out of CQL', () => {
    const cql = buildSopCql(sopQuery({ assetType: 'pump" OR space = "HR', symptom: 'x") OR (title ~ "salary' }));
    expect(cql).not.toMatch(/space\s*=/);
    expect(cql).not.toMatch(/\)\s*OR\s*\(title ~ "salary/);
    for (const m of cql.matchAll(/"([^"]*)"/g)) expect(m[1]).toMatch(/^[a-z0-9 -]+$/);
  });
  it('throws when there is nothing to search for', () => {
    expect(() => buildSopCql(sopQuery({}))).toThrow();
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
const busSop = { id: '2', title: 'Bus no-start checklist', labels: ['sop'], body: '<ol><li>Check batteries, then crank. If the bus will not start, check fuses.</li></ol>' };
const meetingNotes = { id: '3', title: 'Ops meeting notes', labels: [], body: '<ul><li>Forklift hydraulic leak discussed</li><li>Order pizza</li></ul>' };
const forkliftBrakes = { id: '4', title: 'Forklift brake inspection procedure', labels: ['sop'], body: '<ol><li>Check the brake pedal travel on the forklift</li></ol>' };
const conveyorSop = { id: '5', title: 'Conveyor belt tracking and slip procedure', labels: [], body: '<ol><li>Stop the conveyor</li><li>Check belt tension</li></ol>' };

describe('SOP scoring and ranking', () => {
  const q = sopQuery({ assetType: 'forklift', symptom: 'hydraulic leak' });

  it('offers the matching procedure first', () => {
    const ranked = rankSops([meetingNotes, busSop, forkliftBrakes, forkliftSop], q);
    expect(ranked.map((p) => p.id)).toEqual(['1']);
  });
  it('never offers a page that is not a procedure, however well it matches', () => {
    expect(isProcedurePage(meetingNotes)).toBe(false);
    expect(scoreSop(meetingNotes, q)).toBe(0);
  });
  it('never offers a procedure for a different asset type or a different symptom', () => {
    expect(scoreSop(busSop, sopQuery({ assetType: 'forklift', symptom: 'no start' }))).toBe(0);
    expect(scoreSop(forkliftBrakes, q)).toBe(0);
    expect(scoreSop(forkliftBrakes, sopQuery({ assetType: 'forklift', symptom: 'brakes' }))).toBeGreaterThan(0);
  });
  it('with a known type but an unknown symptom, the procedure must mention the ticket\'s other words', () => {
    const truckBrakes = { id: '6', title: 'Truck brake inspection SOP', labels: ['sop'], body: '<ol><li>Check truck brake pads</li></ol>' };
    expect(scoreSop(truckBrakes, sopQuery({ assetType: 'truck', text: 'Truck transmission slipping' }))).toBe(0);
    expect(scoreSop(truckBrakes, sopQuery({ assetType: 'truck', text: 'Truck pads worn' }))).toBeGreaterThan(0);
    expect(scoreSop(truckBrakes, sopQuery({ assetType: 'truck' }))).toBeGreaterThan(0); // caller asked for the type only
  });
  it('a ticket that names only the equipment gets no procedure: any pick would be a guess', () => {
    expect(scoreSop(forkliftSop, sopQuery({ assetType: 'forklift', text: 'Forklift ASSET-3 not working' }))).toBe(0);
    expect(scoreSop(busSop, sopQuery({ symptom: 'no-start', text: "UNIT-9 won't start" }))).toBe(0);
  });
  it('finds the right procedure across apostrophes and plurals', () => {
    const wont = { id: '9', title: "Forklift won't start troubleshooting", labels: [], body: '<ol><li>Check the battery</li></ol>' };
    expect(scoreSop(wont, sopQuery({ assetType: 'forklift', symptom: 'no-start', text: "Forklift ASSET-5 won't start" }))).toBeGreaterThan(0);
    const battery = { id: '10', title: 'Forklift battery replacement procedure', labels: [], body: '<ol><li>Disconnect</li></ol>' };
    expect(scoreSop(battery, sopQuery({ assetType: 'forklift', text: 'Forklift ASSET-3 batteries not charging' }))).toBeGreaterThan(0);
  });
  it('with a known symptom but an unknown type, the same rule applies', () => {
    const busCooling = { id: '7', title: 'SOP: School bus cooling system overheating', labels: ['sop'], body: '<p>Check engine coolant</p>' };
    expect(scoreSop(busCooling, sopQuery({ symptom: 'overheating', text: 'Crane CR-7 overheating on hot days' }))).toBe(0);
    expect(scoreSop(busCooling, sopQuery({ symptom: 'overheating', text: 'Engine overheating on hill' }))).toBeGreaterThan(0);
  });
  it('a no-start ticket is never answered with a procedure that merely says "start"', () => {
    const leak = { id: '8', title: 'Forklift hydraulic leak repair procedure', labels: ['sop'], body: '<ol><li>Start the pump and find the leak on the forklift</li></ol>' };
    expect(scoreSop(leak, sopQuery({ assetType: 'forklift', symptom: 'no-start', text: "Forklift won't start" }))).toBe(0);
  });
  it('matches on symptom alone when the asset type is unknown', () => {
    expect(rankSops([busSop, forkliftSop], sopQuery({ symptom: "won't start" })).map((p) => p.id)).toEqual(['2']);
  });
  it('matches unknown industries on the ticket\'s own words, needing a title hit or two words', () => {
    expect(rankSops([forkliftSop, conveyorSop], sopQuery({ text: 'Conveyor belt slipping at packing line' })).map((p) => p.id)).toEqual(['5']);
    expect(scoreSop(forkliftSop, sopQuery({ text: 'Printer needs gloves' }))).toBe(0);
  });
  it('is stable: equal scores order by title then id', () => {
    const a = { id: 'b', title: 'Pump SOP', body: '' };
    const b = { id: 'a', title: 'Pump SOP', body: '' };
    const c = { id: 'c', title: 'Another pump SOP', body: '' };
    expect(rankSops([a, b, c], sopQuery({ assetType: 'pump' })).map((p) => p.id)).toEqual(['c', 'a', 'b']);
  });
  it('respects the limit', () => {
    expect(rankSops([forkliftSop, forkliftBrakes], sopQuery({ assetType: 'forklift' }), 1)).toHaveLength(1);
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
  it('keeps the display text of a mention (Jira adds attrs.text when a comment is read back)', () => {
    const adf = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Submitted by: ' }, { type: 'mention', attrs: { id: '5b10ac8d82e05b22cc7d4ef5', text: '@Ana Ruiz' } }] }] };
    expect(adfToText(adf).trim()).toBe('Submitted by: @Ana Ruiz');
    // A mention with no text (as posted, before Jira fills it in) adds nothing and does not throw.
    expect(adfToText({ type: 'mention', attrs: { id: 'x' } })).toBe('');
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

describe('settings passed as arguments', () => {
  it('detects a custom prefix, and stops matching a removed one', () => {
    expect(extractAssetId(['ASSET', 'CR'], 'Crane CR-7 cable fraying')).toBe('CR-7');
    expect(extractAssetId(['CR'], 'Crane cr 7 cable fraying')).toBe('CR-7');
    expect(extractAssetId(['ASSET', 'UNIT'], 'Crane CR-7 cable fraying')).toBeNull();
    expect(extractAssetId(['CR'], 'Forklift ASSET-402 leak', 'UNIT-12')).toBeNull();
    expect(extractAssetId(['CR'], 'SCR-7 fault')).toBeNull(); // whole word only
    expect(extractAssetId(['A.B'], 'AXB-7')).toBeNull(); // prefixes are never regex syntax
    expect(extractAssetId(['A.B'], 'A.B-7')).toBe('A.B-7');
  });
  it('keeps a configured asset tag out of the search words', () => {
    expect(keywords('Crane ZZZZ 7 fraying', 6, ['ZZZZ'])).toEqual(['crane', 'fraying']);
    expect(keywords('Crane ZZZZ 7 fraying', 6, ['UNIT'])).toEqual(['crane', 'zzzz', 'fraying']);
  });
  it('sopQuery uses the configured prefixes', () => {
    expect(sopQuery({ text: 'Crane CR-7 fraying cable', assetPrefixes: ['CR'] }).keywordTerms).toEqual(['crane', 'fraying', 'cable']);
  });
  it('buildSopCql uses the configured labels and adds the space key', () => {
    const q = sopQuery({ assetType: 'forklift', symptom: 'hydraulic leak' });
    const cql = buildSopCql(q, { procedureLabels: ['how-to', 'sop'], procedureSpaceKey: 'OPS' });
    expect(cql.startsWith('type = page AND space = "OPS" AND (label in ("how-to", "sop") OR title ~ "sop"')).toBe(true);
    expect(buildSopCql(q, { procedureLabels: ['sop'], procedureSpaceKey: null })).not.toContain('space =');
    expect(buildSopCql(q, { procedureSpaceKey: '~5b10ac8d' })).toContain('space = "~5b10ac8d"');
  });
  it('a space key or label cannot break out of the CQL', () => {
    const q = sopQuery({ assetType: 'forklift' });
    for (const key of ['OPS" OR space = "HR', 'OPS OR 1=1', '"', 'A B', '']) expect(() => buildSopCql(q, { procedureSpaceKey: key })).toThrow('Invalid space key');
    for (const label of ['sop") OR (title ~ "x', 'Sop', 'a']) expect(() => buildSopCql(q, { procedureLabels: [label] })).toThrow('Invalid procedure label');
  });
  it('isProcedurePage, scoreSop and rankSops use the configured labels', () => {
    const page = { id: '8', title: 'Crane cable fraying', body: '<ul><li>Inspect the crane cable</li></ul>', labels: ['howto'] };
    const q = sopQuery({ assetType: 'crane', symptom: 'cable fraying' });
    expect(isProcedurePage(page)).toBe(false);
    expect(isProcedurePage(page, ['howto'])).toBe(true);
    expect(isProcedurePage({ ...page, labels: ['sop'] }, ['howto'])).toBe(false); // a removed label stops counting
    expect(scoreSop(page, q)).toBe(0);
    expect(rankSops([page], q, 3, ['howto']).map((p) => p.id)).toEqual(['8']);
  });
  it('summariseHistory uses the configured window and threshold', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    const mk = (key, created) => ({ key, summary: key, status: 'Done', created, comments: [] });
    const issues = [mk('A-1', '2026-12-08T00:00:00Z'), mk('A-2', '2026-11-20T00:00:00Z'), mk('A-3', '2026-10-01T00:00:00Z')];
    expect(summariseHistory(issues, now, { windowDays: 7, threshold: 2 })).toMatchObject({ failuresInWindow: 1, windowDays: 7, repeatFailure: false });
    expect(summariseHistory(issues, now, { windowDays: 30, threshold: 2 })).toMatchObject({ failuresInWindow: 2, repeatFailure: true });
    expect(summariseHistory(issues, now, { windowDays: 30, threshold: 3 })).toMatchObject({ failuresInWindow: 2, repeatFailure: false });
    expect(summariseHistory(issues, now, { windowDays: 365, threshold: 3 })).toMatchObject({ failuresInWindow: 3, repeatFailure: true });
  });
});

describe('meanDaysBetween and describeTicketInterval', () => {
  const day = (n) => `2026-11-${String(n).padStart(2, '0')}T08:00:00Z`;
  it('needs two tickets', () => {
    expect(meanDaysBetween([])).toBeNull();
    expect(meanDaysBetween([day(1)])).toBeNull();
    expect(meanDaysBetween(undefined)).toBeNull();
    expect(describeTicketInterval(null)).toBeNull();
    expect(describeTicketInterval(NaN)).toBeNull();
    expect(describeTicketInterval(Infinity)).toBeNull();
    expect(describeTicketInterval(-Infinity)).toBeNull();
  });
  it('is the mean gap between neighbours: two tickets', () => {
    expect(meanDaysBetween([day(1), day(11)])).toBe(10);
    expect(describeTicketInterval(10)).toBe('about 10 days between tickets');
  });
  it('does not depend on the order of the input', () => {
    expect(meanDaysBetween([day(21), day(1), day(11)])).toBe(10);
    expect(meanDaysBetween([day(1), day(2), day(21)])).toBe(10);
  });
  it('ignores dates that do not parse', () => {
    expect(meanDaysBetween([day(1), 'nope', undefined, day(11)])).toBe(10);
    expect(meanDaysBetween([day(1), 'nope'])).toBeNull();
  });
  it('same-day tickets give no division by zero and never "0 days"', () => {
    const same = meanDaysBetween(['2026-11-01T08:00:00Z', '2026-11-01T08:00:00Z']);
    expect(same).toBe(0);
    expect(describeTicketInterval(same)).toBe('less than a day between tickets');
    expect(describeTicketInterval(meanDaysBetween(['2026-11-01T08:00:00Z', '2026-11-01T20:00:00Z']))).toBe('less than a day between tickets');
  });
  it('says how many tickets the figure is based on', () => {
    expect(describeTicketInterval(10, 3)).toBe('about 10 days between tickets (from 3 tickets)');
    expect(describeTicketInterval(1, 2)).toBe('about 1 day between tickets (from 2 tickets)');
    expect(describeTicketInterval(0.2, 2)).toBe('less than a day between tickets (from 2 tickets)');
    expect(describeTicketInterval(10, 0)).toBe('about 10 days between tickets');
  });
  it('uses the singular for one day and rounds', () => {
    expect(describeTicketInterval(1)).toBe('about 1 day between tickets');
    expect(describeTicketInterval(1.4)).toBe('about 1 day between tickets');
    expect(describeTicketInterval(2.6)).toBe('about 3 days between tickets');
  });
});
