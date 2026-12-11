// Smoke test for the Fleet health page: stubbed UI Kit components and a fake resolver.
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TestRenderer, { act } from 'react-test-renderer';

let rendered = null;
const invoke = vi.fn();

vi.mock('@forge/bridge', () => ({ invoke: (...a) => invoke(...a) }));
vi.mock('@forge/react', () => {
  const R = require('react');
  const stub = (name) => (props) => R.createElement(name, props, props.children ?? props.label ?? null);
  const names = ['DynamicTable', 'Heading', 'Link', 'Lozenge', 'SectionMessage', 'Spinner', 'Stack', 'Text'];
  return { default: { render: (el) => { rendered = el; } }, ...Object.fromEntries(names.map((n) => [n, stub(n)])) };
});

const asset = (o) => ({ assetId: 'ASSET-402', ticketsInWindow: 3, repeatFailure: true, latestKey: 'FLEET-9', latestCreated: '2026-12-01T09:00:00.000Z', ticketIntervalText: 'about 20 days between tickets (from 3 tickets)', ...o });
const data = (o = {}) => ({ projectKey: 'FLEET', windowDays: 90, threshold: 2, ticketsScanned: 4, truncated: false, totalAssets: 2, assetsCapped: false, assets: [asset(), asset({ assetId: 'UNIT-12', ticketsInWindow: 1, repeatFailure: false, latestKey: 'FLEET-4', ticketIntervalText: null })], ...o });

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const flat = (n) => (n == null ? [] : typeof n === 'string' ? [n] : [n.props?.title, n.props?.caption, ...(n.children ?? []).flatMap(flat)].filter(Boolean));
const text = (root) => flat(root.toJSON()).join('').replace(/\s+/g, ' ');
const table = (root) => root.root.findAll((n) => n.type === 'DynamicTable')[0];

async function mount(result) {
  invoke.mockImplementation(async () => (typeof result === 'function' ? result() : result));
  vi.resetModules();
  rendered = null;
  await import('../src/frontend/fleet.jsx');
  let root;
  await act(async () => { root = TestRenderer.create(rendered); });
  await flush();
  return root;
}

describe('fleet health page', () => {
  beforeEach(() => { invoke.mockReset(); });

  it('shows a spinner while loading', async () => {
    invoke.mockImplementation(() => new Promise(() => {}));
    vi.resetModules();
    await import('../src/frontend/fleet.jsx');
    let root;
    await act(async () => { root = TestRenderer.create(rendered); });
    expect(root.root.findAll((n) => n.type === 'Spinner')).toHaveLength(1);
    expect(table(root)).toBeUndefined();
  });

  it('asks the resolver for getFleet with no project in the payload', async () => {
    await mount(data());
    expect(invoke).toHaveBeenCalledWith('getFleet', undefined);
  });

  it('shows the ranked table: tag, count, flag, latest ticket link and date, time between tickets', async () => {
    const root = await mount(data());
    const rows = table(root).props.rows;
    expect(rows.map((r) => r.key)).toEqual(['ASSET-402', 'UNIT-12']);
    expect(table(root).props.head.cells.map((c) => c.content)).toEqual(['Asset', 'Tickets in window', 'Repeat failure', 'Latest ticket', 'Time between tickets']);
    const first = JSON.stringify(rows[0].cells, (k, v) => (k === '_owner' ? undefined : v));
    expect(first).toContain('ASSET-402');
    expect(first).toContain('"3"');
    expect(first).toContain('Repeat failure');
    expect(first).toContain('/browse/FLEET-9');
    expect(first).toContain('2026-12-01');
    expect(first).toContain('about 20 days between tickets');
    expect(JSON.stringify(rows[1].cells, (k, v) => (k === '_owner' ? undefined : v))).not.toContain('Repeat failure');
    expect(JSON.stringify(rows[1].cells, (k, v) => (k === '_owner' ? undefined : v))).toContain('Not enough data');
    expect(text(root)).not.toContain('Showing');
  });

  it('shows an empty state that works for everyone and names the administrator step', async () => {
    const root = await mount(data({ assets: [], totalAssets: 0, ticketsScanned: 5 }));
    expect(table(root)).toBeUndefined();
    expect(text(root)).toContain('No assets found in this project yet');
    expect(text(root)).toContain("No equipment tags were found in this project's tickets");
    expect(text(root)).toContain('A Jira administrator can load demo data or change the tag prefixes');
    expect(text(root)).toContain('Old Hand settings page (Get started)');
  });

  it('shows the error from the resolver, and an error when the call fails', async () => {
    expect(text(await mount({ error: 'Could not tell which project this page is open in.' }))).toContain('Could not tell which project');
    invoke.mockReset();
    invoke.mockRejectedValue(new Error('x'));
    vi.resetModules();
    await import('../src/frontend/fleet.jsx');
    let root;
    await act(async () => { root = TestRenderer.create(rendered); });
    await flush();
    expect(text(root)).toContain('Could not reach Old Hand');
  });

  it('says when only the most recent tickets were counted', async () => {
    const root = await mount(data({ truncated: true, ticketsScanned: 200 }));
    expect(text(root)).toContain('Only the most recent 200 tickets were read, so counts may be too low');
    expect(table(root)).toBeDefined();
  });

  it('says when only the top assets are shown', async () => {
    const root = await mount(data({ assetsCapped: true, totalAssets: 61 }));
    expect(text(root)).toContain('Showing the top 2 of 61 assets');
  });
});
