// Smoke test for the issue panel: renders with stubbed UI Kit components and a fake resolver,
// then checks the three cards and a sign-off round trip.
import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import TestRenderer, { act } from 'react-test-renderer';

let rendered = null;
const invoke = vi.fn();

vi.mock('@forge/bridge', () => ({ invoke: (...a) => invoke(...a) }));
vi.mock('@forge/react', () => {
  const R = require('react');
  const stub = (name) => (props) => R.createElement(name, props, props.children ?? props.label ?? null);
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
  beforeEach(() => { invoke.mockReset(); });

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
    expect(boxes.find((b) => b.props.name === 'p-2b').props.isChecked).toBe(true); // loaded from storage
    await act(async () => boxes.find((b) => b.props.name === 'p-2b').props.onChange({ target: { checked: false } }));
    await act(async () => boxes.find((b) => b.props.name === 's-1a').props.onChange({ target: { checked: true } }));
    await act(async () => boxes.find((b) => b.props.name === 'part-HC-4471-K').props.onChange({ target: { checked: true } }));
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

  it('flips a tick back and warns when it fails to save', async () => {
    fakeResolver({ setChecklistItem: () => ({ error: 'Invalid checklist item' }) });
    const root = await mount();
    const box = () => byType(root, 'Checkbox').find((b) => b.props.name === 's-1a');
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
