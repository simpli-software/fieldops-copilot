// Smoke test for the settings page: stubbed UI Kit components and a fake resolver.
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TestRenderer, { act } from 'react-test-renderer';

let rendered = null;
const invoke = vi.fn();

vi.mock('@forge/bridge', () => ({ invoke: (...a) => invoke(...a) }));
vi.mock('@forge/react', () => {
  const R = require('react');
  const stub = (name) => (props) => R.createElement(name, props, props.children ?? props.label ?? null);
  const names = ['Checkbox', 'ErrorMessage', 'Heading', 'HelperMessage', 'Inline', 'Label', 'Link', 'LoadingButton', 'Lozenge', 'SectionMessage', 'Spinner', 'Stack', 'Text', 'Textfield'];
  return { default: { render: (el) => { rendered = el; } }, ...Object.fromEntries(names.map((n) => [n, stub(n)])) };
});

const CONFIG = { assetPrefixes: ['ASSET', 'UNIT'], procedureLabels: ['sop'], procedureSpaceKey: null, repeatWindowDays: 90, repeatThreshold: 2, autoTriage: true };
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const text = (root) => JSON.stringify(root.toJSON());
const button = (root, i) => root.root.findAll((n) => n.type === 'LoadingButton')[i];
const field = (root, id) => root.root.findAll((n) => n.type === 'Textfield' && n.props.id === id)[0];

async function mount(handlers) {
  invoke.mockImplementation(async (name, payload) => handlers[name](payload));
  vi.resetModules();
  rendered = null;
  await import('../src/frontend/admin.jsx');
  let root;
  await act(async () => { root = TestRenderer.create(rendered); });
  await flush();
  return root;
}

describe('settings page', () => {
  beforeEach(() => { invoke.mockReset(); });

  it('shows the checklist and the current settings', async () => {
    const root = await mount({ getSettings: () => ({ config: CONFIG, setup: { confluenceReachable: false } }) });
    expect(text(root)).toContain('Confluence reachable');
    expect(text(root)).toContain('Install the app on Confluence');
    expect(text(root)).toContain('MCP tools in Atlassian Administration');
    expect(field(root, 'assetPrefixes').props.value).toBe('ASSET, UNIT');
    expect(field(root, 'repeatWindowDays').props.value).toBe('90');
  });

  it('has the triage note toggle with a line on what is posted and who can read it', async () => {
    const saveSettings = vi.fn(() => ({ saved: true, config: { ...CONFIG, autoTriage: false } }));
    const root = await mount({ getSettings: () => ({ config: CONFIG, setup: { confluenceReachable: true } }), saveSettings });
    const box = root.root.findAll((n) => n.type === 'Checkbox' && n.props.name === 'autoTriage')[0];
    expect(box.props.label).toBe('Post a triage note on new tickets');
    expect(box.props.isChecked).toBe(true);
    expect(text(root)).toContain('Everyone who can see the ticket can read it.');
    act(() => box.props.onChange({ target: { checked: false } }));
    await act(async () => button(root, 0).props.onClick());
    expect(saveSettings).toHaveBeenCalledWith({ config: expect.objectContaining({ autoTriage: false }) });
  });

  it('shows a refusal instead of the form for a non-admin', async () => {
    const root = await mount({ getSettings: () => ({ error: 'Only Jira administrators can view or change FieldOps Copilot settings.' }) });
    expect(text(root)).toContain('Only Jira administrators');
    expect(field(root, 'assetPrefixes')).toBeUndefined();
  });

  it('marks the invalid field with its message, then saves once fixed', async () => {
    const saveSettings = vi.fn()
      .mockReturnValueOnce({ saved: false, errors: { repeatWindowDays: 'Repeat window (days) must be a whole number from 7 to 365.' } })
      .mockReturnValueOnce({ saved: true, config: { ...CONFIG, repeatWindowDays: 30 } });
    const root = await mount({ getSettings: () => ({ config: CONFIG, setup: { confluenceReachable: true } }), saveSettings });
    act(() => field(root, 'repeatWindowDays').props.onChange({ target: { value: '2' } }));
    await act(async () => button(root, 0).props.onClick());
    await flush();
    expect(saveSettings).toHaveBeenCalledWith({ config: expect.objectContaining({ repeatWindowDays: '2', assetPrefixes: 'ASSET, UNIT' }) });
    expect(field(root, 'repeatWindowDays').props.isInvalid).toBe(true);
    expect(text(root)).toContain('must be a whole number from 7 to 365');
    expect(text(root)).toContain('Settings were not saved');

    act(() => field(root, 'repeatWindowDays').props.onChange({ target: { value: '30' } }));
    await act(async () => button(root, 0).props.onClick());
    await flush();
    expect(field(root, 'repeatWindowDays').props.isInvalid).toBe(false);
    expect(text(root)).toContain('Settings saved.');
  });

  it('sends one save for a double click and disables the button while saving', async () => {
    let finish;
    const saveSettings = vi.fn(() => new Promise((r) => { finish = r; }));
    const root = await mount({ getSettings: () => ({ config: CONFIG, setup: { confluenceReachable: true } }), saveSettings });
    const click = () => button(root, 0).props.onClick();
    await act(async () => { click(); click(); });
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(button(root, 0).props.isDisabled).toBe(true);
    await act(async () => finish({ saved: true, config: CONFIG }));
    await flush();
    expect(button(root, 0).props.isDisabled).toBe(false);
  });
  describe('demo data section', () => {
    const base = { getSettings: () => ({ config: CONFIG, setup: { confluenceReachable: true } }) };
    const RESULT = {
      items: [
        { kind: 'ticket', ref: 'demo-forklift', title: 'Forklift ticket', status: 'created', key: 'FLEET-3', link: '/browse/FLEET-3' },
        { kind: 'page', ref: 'SOP: A', title: 'SOP: A', status: 'skipped', link: '/wiki/spaces/OPS/pages/9/A' },
        { kind: 'ticket', ref: 'demo-bus', title: 'Bus ticket', status: 'failed', reason: 'HTTP 500' },
      ],
      failed: 1,
      demoTickets: { forklift: 'FLEET-3', bus: null },
    };
    const type = (root) => {
      act(() => field(root, 'demoProjectKey').props.onChange({ target: { value: 'FLEET' } }));
      act(() => field(root, 'demoSpaceKey').props.onChange({ target: { value: 'OPS' } }));
    };

    it('sends both keys, then lists each item with a relative link and how to remove the data', async () => {
      const seedDemo = vi.fn(() => RESULT);
      const root = await mount({ ...base, seedDemo });
      expect(text(root)).toContain('fieldops-demo');
      type(root);
      await act(async () => button(root, 1).props.onClick());
      await flush();
      expect(seedDemo).toHaveBeenCalledWith({ projectKey: 'FLEET', spaceKey: 'OPS' });
      const hrefs = root.root.findAll((n) => n.type === 'Link').map((n) => n.props.href);
      expect(hrefs).toEqual(['/browse/FLEET-3', '/wiki/spaces/OPS/pages/9/A']);
      expect(text(root)).toContain('1 item could not be created');
      expect(text(root)).toContain('Open the forklift ticket FLEET-3');
    });

    it('shows a page the app left unchanged with its own label and message', async () => {
      const seedDemo = vi.fn(() => ({
        items: [{ kind: 'page', ref: 'SOP: A', title: 'SOP: A', status: 'untouched', reason: 'A page with this title already exists in this space and was not created by FieldOps Copilot. It was left unchanged. If this page came from an earlier demo load, add the label fieldops-demo to it and run again.' }],
        failed: 0,
        demoTickets: { forklift: null, bus: null },
      }));
      const root = await mount({ ...base, seedDemo });
      type(root);
      await act(async () => button(root, 1).props.onClick());
      await flush();
      expect(text(root)).toContain('Left unchanged');
      expect(text(root)).toContain('was left unchanged');
      expect(text(root)).toContain('add the label fieldops-demo to it and run again');
      expect(text(root)).toContain('except for a page that already existed');
      expect(text(root)).not.toContain('Demo data is ready.');
    });

    it('sends one request for a double click and disables the button while loading', async () => {
      let finish;
      const seedDemo = vi.fn(() => new Promise((r) => { finish = r; }));
      const root = await mount({ ...base, seedDemo });
      type(root);
      await act(async () => { button(root, 1).props.onClick(); button(root, 1).props.onClick(); });
      expect(seedDemo).toHaveBeenCalledTimes(1);
      expect(button(root, 1).props.isDisabled).toBe(true);
      await act(async () => finish({ ...RESULT, failed: 0 }));
      await flush();
      expect(button(root, 1).props.isDisabled).toBe(false);
      expect(text(root)).toContain('Demo data is ready.');
    });

    it('shows an error from the back end and no result list', async () => {
      const seedDemo = vi.fn(() => ({ error: 'Enter the Jira project key, for example FLEET: capital letters, digits and underscores.' }));
      const root = await mount({ ...base, seedDemo });
      await act(async () => button(root, 1).props.onClick());
      await flush();
      expect(text(root)).toContain('Enter the Jira project key');
      expect(root.root.findAll((n) => n.type === 'Link')).toHaveLength(0);
    });
  });
});
