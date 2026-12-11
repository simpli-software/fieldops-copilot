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
  const names = ['Checkbox', 'ErrorMessage', 'Heading', 'HelperMessage', 'Label', 'LoadingButton', 'Lozenge', 'SectionMessage', 'Spinner', 'Stack', 'Text', 'Textfield'];
  return { default: { render: (el) => { rendered = el; } }, ...Object.fromEntries(names.map((n) => [n, stub(n)])) };
});

const CONFIG = { assetPrefixes: ['ASSET', 'UNIT'], procedureLabels: ['sop'], procedureSpaceKey: null, repeatWindowDays: 90, repeatThreshold: 2, autoTriage: true };
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const text = (root) => JSON.stringify(root.toJSON());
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
    await act(async () => root.root.findByType('LoadingButton').props.onClick());
    await flush();
    expect(saveSettings).toHaveBeenCalledWith({ config: expect.objectContaining({ repeatWindowDays: '2', assetPrefixes: 'ASSET, UNIT' }) });
    expect(field(root, 'repeatWindowDays').props.isInvalid).toBe(true);
    expect(text(root)).toContain('must be a whole number from 7 to 365');
    expect(text(root)).toContain('Settings were not saved');

    act(() => field(root, 'repeatWindowDays').props.onChange({ target: { value: '30' } }));
    await act(async () => root.root.findByType('LoadingButton').props.onClick());
    await flush();
    expect(field(root, 'repeatWindowDays').props.isInvalid).toBe(false);
    expect(text(root)).toContain('Settings saved.');
  });

  it('sends one save for a double click and disables the button while saving', async () => {
    let finish;
    const saveSettings = vi.fn(() => new Promise((r) => { finish = r; }));
    const root = await mount({ getSettings: () => ({ config: CONFIG, setup: { confluenceReachable: true } }), saveSettings });
    const click = () => root.root.findByType('LoadingButton').props.onClick();
    await act(async () => { click(); click(); });
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(root.root.findByType('LoadingButton').props.isDisabled).toBe(true);
    await act(async () => finish({ saved: true, config: CONFIG }));
    await flush();
    expect(root.root.findByType('LoadingButton').props.isDisabled).toBe(false);
  });
});
