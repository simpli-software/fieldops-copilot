// Smoke test for the issue panel: renders with stubbed UI Kit components and a fake resolver,
// then checks the three cards and a sign-off round trip.
import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import TestRenderer, { act } from 'react-test-renderer';

let rendered = null;
const invoke = vi.fn();
// Every Text that was rendered in any frame, so a wrong intermediate frame is caught.
const seenText = [];

vi.mock('@forge/bridge', () => ({ invoke: (...a) => invoke(...a) }));
vi.mock('@forge/react', () => {
  const R = require('react');
  const stub = (name) => (props) => {
    if (name === 'Text') seenText.push([].concat(props.children ?? []).filter((c) => typeof c === 'string').join(''));
    return R.createElement(name, props, props.children ?? props.label ?? null);
  };
  const names = ['Box', 'Button', 'Checkbox', 'Heading', 'Inline', 'Link', 'LoadingButton', 'Lozenge', 'SectionMessage', 'Spinner', 'Stack', 'Strong', 'Text', 'Textfield'];
  return {
    default: { render: (el) => { rendered = el; } },
    xcss: (s) => s,
    ...Object.fromEntries(names.map((n) => [n, stub(n)])),
  };
});

const SOP = {
  matches: [{
    id: '1', title: 'SOP: Forklift hydraulic leak', url: 'https://x/wiki/1',
    safety: [{ id: 's-1a', text: 'Lockout the key switch' }],
    steps: [{ id: 'p-2b', text: 'Replace seal kit' }],
    parts: ['HC-4471-K'],
  }],
};

function fakeResolver(overrides = {}) {
  const store = { checked: { 'p-2b': true } };
  const handlers = {
    getContext: () => ({ issueKey: 'FLEET-9', summary: 'Forklift ASSET-402 leak', assetId: 'ASSET-402', assetType: 'forklift', symptom: 'hydraulics' }),
    getChecklist: ({ pageId }) => ({ pageId, checked: { ...store.checked } }),
    findRepairSop: () => SOP,
    getAssetHistory: ({ assetId }) => ({ assetId, failuresInWindow: 2, windowDays: 90, totalTickets: 3, repeatFailure: true, tickets: [{ key: 'FLEET-7', summary: 'mast drift', status: 'Done', created: '2026-11-20T09:00:00Z', resolved: 'x' }], lastTechnicianNote: { author: 'Sam', issueKey: 'FLEET-7', text: 'Seal replaced' } }),
    setChecklistItem: ({ itemId, checked }) => { if (checked) store.checked[itemId] = true; else delete store.checked[itemId]; return { itemId, checked }; },
    signOff: (p) => ({ ok: true, issueKey: 'FLEET-9', signedAt: '2026-12-10T12:00:00.000Z', partsRequested: p.partsNeeded }),
    ...overrides,
  };
  invoke.mockImplementation(async (name, payload) => { if (!handlers[name]) throw new Error(`no handler ${name}`); return handlers[name](payload ?? {}); });
}

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const texts = (root) => JSON.stringify(root.toJSON());
const byType = (root, type) => root.root.findAll((n) => n.type === type);

async function mount() {
  vi.resetModules();
  rendered = null;
  await import('../src/frontend/index.jsx');
  let root;
  await act(async () => { root = TestRenderer.create(rendered); });
  await flush();
  return root;
}

describe('issue panel', () => {
  beforeEach(() => { invoke.mockReset(); seenText.length = 0; });

  it('shows the asset, repeat-failure alert, SOP checklist and sign-off', async () => {
    fakeResolver();
    const root = await mount();
    const out = texts(root);
    expect(out).toContain('ASSET-402');
    expect(out).toContain('Repeat failure');
    expect(out).toContain('Lockout the key switch');
    expect(out).toContain('HC-4471-K');
    expect(invoke).toHaveBeenCalledWith('findRepairSop', { assetType: 'forklift', symptom: 'hydraulics', text: 'Forklift ASSET-402 leak' });
  });

  it('persists ticks and signs off with the ticked steps and parts', async () => {
    fakeResolver();
    const root = await mount();
    const boxes = byType(root, 'Checkbox');
    expect(boxes.find((b) => b.props.value === 'p-2b').props.isChecked).toBe(true); // loaded from storage
    await act(async () => boxes.find((b) => b.props.value === 'p-2b').props.onChange({ target: { checked: false } }));
    await act(async () => boxes.find((b) => b.props.value === 's-1a').props.onChange({ target: { checked: true } }));
    await act(async () => boxes.find((b) => b.props.value === 'HC-4471-K').props.onChange({ target: { checked: true } }));
    await flush();
    expect(invoke).toHaveBeenCalledWith('getChecklist', { pageId: '1' });
    expect(invoke).toHaveBeenCalledWith('setChecklistItem', { pageId: '1', itemId: 's-1a', checked: true });

    let btn = byType(root, 'LoadingButton')[0];
    expect(btn.props.isDisabled).toBe(true); // no technician yet
    const tech = byType(root, 'Textfield').find((t) => t.props.name === 'technician');
    await act(async () => tech.props.onChange({ target: { value: 'Ana Ruiz' } }));
    btn = byType(root, 'LoadingButton')[0];
    expect(btn.props.isDisabled).toBe(false);
    await act(async () => btn.props.onClick());
    await flush();
    expect(invoke).toHaveBeenCalledWith('signOff', {
      technician: 'Ana Ruiz', completedSteps: ['Lockout the key switch'], partsNeeded: ['HC-4471-K'], assetId: 'ASSET-402', sopTitle: 'SOP: Forklift hydraulic leak',
    });
    expect(texts(root)).toContain('Signed off');
  });

  it('asks for an asset when none is detected, and loads history on override', async () => {
    fakeResolver({ getContext: () => ({ issueKey: 'FLEET-9', summary: 'Leak', assetId: null, assetType: null, symptom: 'leak' }) });
    const root = await mount();
    expect(texts(root)).toContain('No asset tag found');
    expect(invoke).toHaveBeenCalledWith('findRepairSop', { assetType: '', symptom: 'leak', text: 'Leak' });
    expect(invoke).not.toHaveBeenCalledWith('getAssetHistory', expect.anything());
    const field = byType(root, 'Textfield').find((t) => t.props.name === 'assetId');
    await act(async () => field.props.onChange({ target: { value: 'UNIT-12' } }));
    const load = byType(root, 'Button').find((b) => b.props.children === 'Load');
    await act(async () => load.props.onClick());
    await flush();
    expect(invoke).toHaveBeenCalledWith('getAssetHistory', { assetId: 'UNIT-12' });
  });

  it('never shows "No asset tag" on a ticket that has a tag, in any frame', async () => {
    fakeResolver();
    const root = await mount();
    expect(seenText.join('\n')).not.toContain('No asset tag');
    expect(texts(root)).not.toContain('No asset tag');
  });

  it('Change opens the field with the current tag in it', async () => {
    fakeResolver();
    const root = await mount();
    const change = byType(root, 'Button').find((b) => b.props.children === 'Change');
    await act(async () => change.props.onClick());
    const field = byType(root, 'Textfield').find((t) => t.props.name === 'assetId');
    expect(field.props.value).toBe('ASSET-402');
  });

  it('flips a tick back and warns when it fails to save', async () => {
    fakeResolver({ setChecklistItem: () => ({ error: 'Invalid checklist item' }) });
    const root = await mount();
    const box = () => byType(root, 'Checkbox').find((b) => b.props.value === 's-1a');
    await act(async () => box().props.onChange({ target: { checked: true } }));
    await flush();
    expect(box().props.isChecked).toBe(false);
    expect(texts(root)).toContain('Tick not saved');
  });

  it('shows a resolver error instead of crashing', async () => {
    fakeResolver({ getContext: () => ({ error: 'Invalid issue key' }) });
    const root = await mount();
    expect(texts(root)).toContain('Invalid issue key');
  });
});

describe('sign-off consequences in the panel', () => {
  const NEXT = 'No matching procedure was found. Search again with a different equipment type or symptom, or ask an administrator to add a repair procedure page in Confluence.';
  const EMPTY = { assetType: 'forklift', symptom: 'hydraulics', cql: 'x', matches: [], nextStep: NEXT };
  const type = (root, name, value) => act(async () => byType(root, 'Textfield').find((t) => t.props.name === name).props.onChange({ target: { value } }));

  it('shows the time between tickets and the parts requested on the source ticket as plain text with its key', async () => {
    fakeResolver({
      getAssetHistory: ({ assetId }) => ({
        assetId, failuresInWindow: 1, windowDays: 90, totalTickets: 2, repeatFailure: false, tickets: [], lastTechnicianNote: null,
        ticketIntervalText: 'about 12 days between tickets',
        partsLastTime: { parts: ['HC-4471-K', '<b>seal</b>'], signedAt: '2026-11-20T09:00:00.000Z', issueKey: 'FLEET-7' },
      }),
    });
    const out = texts(await mount());
    expect(out).toContain('about 12 days between tickets');
    expect(out).toContain('Parts requested on ","FLEET-7');
    expect(out).not.toContain('last time');
    expect(out).toContain('2026-11-20');
    expect(out).toContain('HC-4471-K, <b>seal</b>'); // a string child, never markup
  });

  it('shows neither line when the history has no figure and no visible parts', async () => {
    fakeResolver({ getAssetHistory: ({ assetId }) => ({ assetId, failuresInWindow: 1, windowDays: 90, totalTickets: 1, repeatFailure: false, tickets: [], lastTechnicianNote: null, ticketIntervalText: null, partsLastTime: null }) });
    const out = texts(await mount());
    expect(out).not.toContain('Parts requested on');
    expect(out).not.toContain('between tickets');
  });

  it('offers a search box with a next step when nothing matched, and searches with the two fields', async () => {
    let calls = 0;
    fakeResolver({ findRepairSop: (p) => (calls++ === 0 ? EMPTY : { ...SOP, assetType: p.assetType, symptom: p.symptom }) });
    const root = await mount();
    expect(texts(root)).toContain(NEXT);
    expect(texts(root)).toContain('Search procedures');
    const search = () => byType(root, 'LoadingButton').find((b) => b.props.children === 'Search');
    expect(search().props.isDisabled).toBe(true); // nothing typed
    await type(root, 'searchType', ' forklift ');
    await type(root, 'searchSymptom', 'hydraulic leak');
    expect(search().props.isDisabled).toBe(false);
    await act(async () => search().props.onClick());
    await flush();
    expect(invoke).toHaveBeenCalledWith('findRepairSop', { assetType: 'forklift', symptom: 'hydraulic leak' });
    expect(texts(root)).toContain('Lockout the key switch');
    expect(texts(root)).not.toContain('Search procedures');
  });

  it('keeps the box and the next step after a search that finds nothing, and shows an error from the search', async () => {
    fakeResolver({ findRepairSop: () => EMPTY });
    const root = await mount();
    await type(root, 'searchSymptom', 'rattle');
    await act(async () => byType(root, 'LoadingButton').find((b) => b.props.children === 'Search').props.onClick());
    await flush();
    expect(invoke).toHaveBeenCalledWith('findRepairSop', { assetType: '', symptom: 'rattle' });
    expect(texts(root)).toContain(NEXT);
    expect(texts(root)).toContain('Search procedures');
  });

  it('does not show the search box while a procedure is matched', async () => {
    fakeResolver();
    expect(texts(await mount())).not.toContain('Search procedures');
  });

  it('falls back to its own wording when a search with no match comes back without a next step', async () => {
    fakeResolver({ findRepairSop: () => ({ assetType: 'forklift', symptom: 'hydraulics', cql: 'x', matches: [] }) });
    const out = texts(await mount());
    expect(out).toContain('Search again below');
    expect(out).toContain('Search procedures');
  });

  it('names each checkbox by its step text, never by an internal id', async () => {
    fakeResolver();
    const root = await mount();
    const boxes = byType(root, 'Checkbox');
    expect(boxes.find((b) => b.props.value === 's-1a').props).toMatchObject({ name: 'Lockout the key switch', label: 'Lockout the key switch' });
    expect(boxes.find((b) => b.props.value === 'p-2b').props).toMatchObject({ name: 'Replace seal kit', label: 'Replace seal kit' });
    expect(boxes.find((b) => b.props.value === 'HC-4471-K').props).toMatchObject({ name: 'HC-4471-K', label: 'HC-4471-K' });
    for (const b of boxes) expect(b.props.name).not.toMatch(/^(s|p)-[0-9a-z]+$/);
  });

  it('shows the sign-off time as a readable UTC time, not a raw ISO string', async () => {
    fakeResolver({ signOff: (p) => ({ ok: true, issueKey: 'FLEET-9', signedAt: '2026-12-20T12:31:17.482Z', partsRequested: p.partsNeeded }) });
    const root = await mount();
    await act(async () => byType(root, 'Checkbox').find((b) => b.props.value === 's-1a').props.onChange({ target: { checked: true } }));
    await act(async () => byType(root, 'Textfield').find((t) => t.props.name === 'technician').props.onChange({ target: { value: 'Ana' } }));
    await act(async () => byType(root, 'LoadingButton')[0].props.onClick());
    await flush();
    const out = texts(root);
    expect(out).toContain('2026-12-20 12:31 UTC');
    expect(out).not.toContain('12:31:17');
    expect(out).not.toContain('T12:31');
  });

  it('says why no asset copy was kept, without calling the sign-off failed', async () => {
    fakeResolver({ signOff: (p) => ({ ok: true, issueKey: 'FLEET-9', signedAt: 'T', partsRequested: p.partsNeeded, assetCopySaved: false, assetCopyNote: 'The sign-off was posted, but this ticket does not name that asset, so its parts are not kept for the asset\'s later tickets.', labelsAdded: true }) });
    const root = await mount();
    await act(async () => byType(root, 'Checkbox').find((b) => b.props.value === 's-1a').props.onChange({ target: { checked: true } }));
    await act(async () => byType(root, 'Textfield').find((t) => t.props.name === 'technician').props.onChange({ target: { value: 'Ana' } }));
    await act(async () => byType(root, 'LoadingButton')[0].props.onClick());
    await flush();
    const out = texts(root);
    expect(out).toContain('Signed off');
    expect(out).toContain('does not name that asset');
  });

  it('warns, without calling the sign-off failed, when the labels were not added', async () => {
    fakeResolver({ signOff: (p) => ({ ok: true, issueKey: 'FLEET-9', signedAt: 'T', partsRequested: p.partsNeeded, labelsAdded: false, labelsNote: 'The sign-off comment was posted, but you cannot edit this issue, so the labels were not added.' }) });
    const root = await mount();
    await act(async () => byType(root, 'Checkbox').find((b) => b.props.value === 's-1a').props.onChange({ target: { checked: true } }));
    await act(async () => byType(root, 'Textfield').find((t) => t.props.name === 'technician').props.onChange({ target: { value: 'Ana' } }));
    await act(async () => byType(root, 'LoadingButton')[0].props.onClick());
    await flush();
    const out = texts(root);
    expect(out).toContain('Signed off');
    expect(out).toContain('the labels were not added');
  });
});
