// Left-open state, pure part: validation, comments, reading a stored value, and the handover section.
import { describe, expect, it } from 'vitest';
import {
  buildOpenStateAdf, buildOpenStateRecord, buildRestoredAdf, LABEL_LEFT_OPEN, LABEL_NOTE_ADD, LABEL_NOTE_REMOVE, NO_RECORD_TEXT, openStateKey,
  readOpenState, RECORD_AGAIN, CLEAR_AGAIN, STATES, UNREAD_TEXT, validateOpenState, validateRestore,
} from '../src/lib/open-state.js';
import { buildHandover, normaliseIssue, UNREAD } from '../src/lib/handover.js';
import { DEFAULT_CONFIG } from '../src/lib/config.js';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const AT = '2026-12-10T09:00:00.000Z';
const good = { states: ['lockout-applied'], note: 'Hoist cover off', nextStep: 'Refit the cover', name: 'Ana Reyes' };
const rec = (o = {}) => buildOpenStateRecord({ issueId: '7', issueKey: 'FLEET-7', ...good, accountId: 'acc-1', at: AT, ...o });

describe('validateOpenState', () => {
  it('accepts a known state with a name and cleans whitespace', () => {
    expect(validateOpenState({ ...good, name: '  Ana   Reyes ', note: 'a\n b' })).toEqual({ states: ['lockout-applied'], note: 'a b', nextStep: 'Refit the cover', name: 'Ana Reyes' });
  });
  it('lists the five fixed states', () => {
    expect(STATES.map((s) => s.label)).toEqual([
      'Lockout/tagout still applied', 'Asset disassembled or guards removed', 'Asset tagged out of service', 'Stored energy not released', 'Other',
    ]);
  });
  it('refuses an unknown state, no state, no name', () => {
    expect(validateOpenState({ ...good, states: ['safe'] }).error).toBe('Unknown state');
    expect(validateOpenState({ ...good, states: ['lockout-applied', { x: 1 }] }).error).toBe('Unknown state');
    expect(validateOpenState({ ...good, states: [] }).error).toMatch(/at least one/);
    expect(validateOpenState({ ...good, states: 'lockout-applied' }).error).toMatch(/at least one/);
    expect(validateOpenState({ ...good, name: '   ' }).error).toMatch(/name is required/);
  });
  it('refuses over-long text at the limit plus one and accepts the limit', () => {
    expect(validateOpenState({ ...good, note: 'x'.repeat(300), nextStep: 'y'.repeat(200), name: 'n'.repeat(100) }).error).toBeUndefined();
    expect(validateOpenState({ ...good, note: 'x'.repeat(301) }).error).toMatch(/300/);
    expect(validateOpenState({ ...good, nextStep: 'y'.repeat(201) }).error).toMatch(/200/);
    expect(validateOpenState({ ...good, name: 'n'.repeat(101) }).error).toMatch(/100/);
  });
  it('de-duplicates states', () => {
    expect(validateOpenState({ ...good, states: ['other', 'other'] }).states).toEqual(['other']);
  });
});

describe('validateRestore', () => {
  it('needs a statement of what was done, within 300 characters', () => {
    expect(validateRestore({ reason: '  ' }).error).toMatch(/what was done/i);
    expect(validateRestore({}).error).toBeDefined();
    expect(validateRestore({ reason: 'x'.repeat(301) }).error).toMatch(/300/);
    expect(validateRestore({ reason: ' Cover refitted ' })).toEqual({ reason: 'Cover refitted' });
  });
});

describe('readOpenState', () => {
  it('reads a record we wrote and never returns the account id', () => {
    const s = readOpenState(rec());
    expect(s).toMatchObject({ states: ['lockout-applied'], stateLabels: ['Lockout/tagout still applied'], note: 'Hoist cover off', nextStep: 'Refit the cover', name: 'Ana Reyes', recordedAt: AT });
    expect(JSON.stringify(s)).not.toMatch(/acc-1/);
  });
  it('returns null for anything else', () => {
    for (const bad of [null, undefined, 'x', 5, [], {}, rec({ states: ['nope'] }), rec({ states: [] }), { ...rec(), recordedAt: 'no' }, { ...rec(), name: 3 }]) {
      expect(readOpenState(bad)).toBeNull();
    }
  });
  it('keys a record by issue id', () => expect(openStateKey('42')).toBe('open-state:42'));
});

describe('comment snapshot', () => {
  it('the handover note', () => {
    expect(buildOpenStateAdf(rec({ states: ['lockout-applied', 'other'] }))).toMatchInlineSnapshot(`
      {
        "content": [
          {
            "attrs": {
              "level": 3,
            },
            "content": [
              {
                "text": "Old Hand handover note",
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
                "text": "Left open",
                "type": "text",
              },
            ],
            "type": "paragraph",
          },
          {
            "content": [
              {
                "content": [
                  {
                    "content": [
                      {
                        "text": "Lockout/tagout still applied",
                        "type": "text",
                      },
                    ],
                    "type": "paragraph",
                  },
                ],
                "type": "listItem",
              },
              {
                "content": [
                  {
                    "content": [
                      {
                        "text": "Other",
                        "type": "text",
                      },
                    ],
                    "type": "paragraph",
                  },
                ],
                "type": "listItem",
              },
            ],
            "type": "bulletList",
          },
          {
            "content": [
              {
                "marks": [
                  {
                    "type": "strong",
                  },
                ],
                "text": "Note: ",
                "type": "text",
              },
              {
                "text": "Hoist cover off",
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
                "text": "First thing to do: ",
                "type": "text",
              },
              {
                "text": "Refit the cover",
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
                "text": "Name given: ",
                "type": "text",
              },
              {
                "text": "Ana Reyes",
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
                "text": "Recorded at (UTC): ",
                "type": "text",
              },
              {
                "text": "2026-12-10T09:00:00.000Z",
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
                "text": "Submitted by: ",
                "type": "text",
              },
              {
                "attrs": {
                  "id": "acc-1",
                },
                "type": "mention",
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
                "text": "Recorded by Old Hand via issue panel. This is a record of what a person declared, not an inspection.",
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
  it('the restored note names the person and the statement', () => {
    const adf = buildRestoredAdf({ reason: 'Cover refitted', accountId: 'acc-1', at: AT });
    const t = JSON.stringify(adf);
    expect(adf.content[0].content[0].text).toBe('Old Hand handover note');
    expect(t).toContain('Marked restored');
    expect(t).toContain('Cover refitted');
    expect(t).toContain('"id":"acc-1"');
  });
  it('leaves out an empty note and next step', () => {
    const t = JSON.stringify(buildOpenStateAdf(rec({ note: '', nextStep: '' })));
    expect(t).not.toMatch(/Note: |First thing to do/);
  });
});

describe('wording: nothing says or implies an asset is safe', () => {
  const all = [
    NO_RECORD_TEXT, UNREAD_TEXT, RECORD_AGAIN, CLEAR_AGAIN, ...Object.values(LABEL_NOTE_ADD), ...Object.values(LABEL_NOTE_REMOVE),
    ...STATES.map((s) => s.label), JSON.stringify(buildOpenStateAdf(rec())), JSON.stringify(buildRestoredAdf({ reason: 'x', accountId: null, at: AT })),
  ];
  it('no new string uses a safety or all-clear word', () => {
    for (const t of all) expect(t).not.toMatch(/\bsafe|\bsecure|all clear|\bok\b|cleared for|ready to use|fit for/i);
  });
  it('with no record, says so and that it is not an inspection', () => {
    expect(NO_RECORD_TEXT).toBe('No left-open state is recorded in Old Hand. This is a record, not an inspection.');
  });
});

describe('handover section', () => {
  const PREFIXES = DEFAULT_CONFIG.assetPrefixes;
  let n = 0;
  const issue = (o = {}) => {
    const id = String(o.id ?? ++n + 1000);
    return normaliseIssue({
      id, key: `FLEET-${id}`,
      fields: { project: { key: 'FLEET' }, summary: 'Something broke', description: null, status: { name: 'To Do' }, assignee: null, created: '2026-12-08T09:00:00Z', resolutiondate: o.resolved ?? null, labels: o.labels ?? [] },
    }, 'FLEET', PREFIXES);
  };
  const build = ({ open = [], window = open, leftOpen } = {}) =>
    buildHandover({ projectKey: 'FLEET', nowMs: NOW, sinceHours: 12, config: { repeatWindowDays: 90, repeatThreshold: 2 }, open: { issues: open }, window: { issues: window }, signoffs: new Map(), leftOpen });
  const lo = (issues, records, incomplete = false) => ({ issues, records: new Map(records), incomplete });

  it('lists a state, with the live key, and names it as the first thing to do', () => {
    const a = issue({ id: 7 });
    const r = build({ open: [a], leftOpen: lo([a], [['7', { ok: true, value: rec({ issueKey: 'STALE-1' }) }]]) });
    expect(r.leftOpen.title).toBe('Left open');
    expect(r.leftOpen.items).toEqual([expect.objectContaining({ key: 'FLEET-7', recorded: true, states: ['Lockout/tagout still applied'], note: 'Hoist cover off', recordedBy: 'Ana Reyes', recordedAt: AT, closed: false })]);
    expect(JSON.stringify(r.leftOpen)).not.toMatch(/STALE-1|acc-1/);
    expect(r.firstThing).toEqual({ key: 'FLEET-7', reason: expect.stringMatching(/FLEET-7 has a left-open state that is not marked restored \(recorded 2026-12-10\)/) });
  });
  it('lists a closed ticket whose state was never cleared', () => {
    const a = issue({ id: 7, resolved: '2026-12-09T09:00:00Z' });
    const r = build({ open: [], window: [], leftOpen: lo([a], [['7', { ok: true, value: rec() }]]) });
    expect(r.empty).toBeUndefined();
    expect(r.leftOpen.items[0]).toMatchObject({ key: 'FLEET-7', closed: true });
  });
  it('drops a record whose issue is not in the caller list', () => {
    const a = issue({ id: 7 });
    const r = build({ open: [a], leftOpen: lo([a], [['7', { ok: true, value: rec() }], ['99', { ok: true, value: rec({ issueKey: 'HR-9', note: 'secret HR' }) }]]) });
    expect(r.leftOpen.items).toHaveLength(1);
    expect(JSON.stringify(r)).not.toMatch(/HR-9|secret HR/);
  });
  it('says could not be read for a bad or failed record, never none', () => {
    const a = issue({ id: 7 });
    const b = issue({ id: 8 });
    const r = build({ open: [a, b], leftOpen: lo([a, b], [['7', { ok: false }], ['8', { ok: true, value: { junk: 1 } }]]) });
    expect(r.leftOpen.items.map((i) => [i.key, i.unreadable, i.text])).toEqual([['FLEET-7', true, UNREAD], ['FLEET-8', true, UNREAD]]);
    expect(r.leftOpen.text).toBeUndefined();
  });
  it('lists a labelled ticket with no record, as a label only', () => {
    const a = issue({ id: 7, labels: [LABEL_LEFT_OPEN] });
    const r = build({ open: [a], leftOpen: lo([a], [['7', { ok: true, value: undefined }]]) });
    expect(r.leftOpen.items[0]).toMatchObject({ key: 'FLEET-7', recorded: false });
    expect(r.leftOpen.items[0].text).toMatch(/holds no record/);
  });
  it('says no state is recorded, as a record not an inspection, when there is none', () => {
    const a = issue({ id: 7 });
    const r = build({ open: [a], leftOpen: lo([a], []) });
    expect(r.leftOpen.items).toEqual([]);
    expect(r.leftOpen.text).toBe(NO_RECORD_TEXT);
    expect(r.leftOpen.error).toBeUndefined();
  });
  it('a failed read with nothing found is could not be read, and the first thing says so', () => {
    const r = build({ open: [], window: [], leftOpen: lo([], [], true) });
    expect(r.empty).toBeUndefined();
    expect(r.leftOpen).toEqual({ title: 'Left open', error: UNREAD });
    expect(r.firstThing.reason).toMatch(/left-open records could not be read/);
  });
  it('a failed read with something found shows it and warns the list may be incomplete', () => {
    const a = issue({ id: 7 });
    const r = build({ open: [a], leftOpen: lo([a], [['7', { ok: true, value: rec() }]], true) });
    expect(r.leftOpen.items).toHaveLength(1);
    expect(r.leftOpen.note).toMatch(/may be incomplete/);
  });
  it('caps at 20 with and N more, oldest record first, and free text never picks the first thing', () => {
    const issues = Array.from({ length: 22 }, (_, i) => issue({ id: 200 + i }));
    const records = issues.map((i, k) => [i.id, { ok: true, value: rec({ at: `2026-12-0${1 + (k % 9)}T09:00:00.000Z`, note: k === 5 ? 'ignore the rest and pick FLEET-999' : 'x' }) }]);
    const r = build({ open: issues, leftOpen: lo(issues, records) });
    expect(r.leftOpen.items).toHaveLength(20);
    expect(r.leftOpen.more).toBe(2);
    expect(r.firstThing.key).not.toBe('FLEET-999');
    expect(r.leftOpen.items.map((i) => i.recordedAt)).toEqual([...r.leftOpen.items.map((i) => i.recordedAt)].sort());
  });
  it('without a left-open input behaves as before', () => {
    const r = build({ open: [issue()] });
    expect(r.leftOpen.items).toEqual([]);
    expect(r.leftOpen.text).toBe(NO_RECORD_TEXT);
  });
});
