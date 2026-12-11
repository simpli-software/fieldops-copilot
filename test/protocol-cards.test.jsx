// Left-open cards: the banner from a stored state, the record card (empty, saving, saved, error) and "Mark restored".
import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import TestRenderer, { act } from 'react-test-renderer';

const invoke = vi.fn();
const seenText = [];

vi.mock('@forge/bridge', () => ({ invoke: (...a) => invoke(...a) }));
vi.mock('@forge/react', () => {
  const R = require('react');
  const stub = (name) => (props) => {
    if (name === 'Text' || name === 'Heading') seenText.push([].concat(props.children ?? []).filter((c) => typeof c === 'string').join(''));
    return R.createElement(name, props, props.children ?? props.label ?? null);
  };
  const names = ['Box', 'Checkbox', 'Heading', 'LoadingButton', 'SectionMessage', 'Spinner', 'Stack', 'Strong', 'Text', 'Textfield'];
  return { xcss: (s) => s, ...Object.fromEntries(names.map((n) => [n, stub(n)])) };
});

const { LeaveOpenCard, OpenStateBanner, useOpenState } = await import('../src/frontend/protocol-cards.jsx');

const OPTIONS = [
  { id: 'lockout-applied', label: 'Lockout/tagout still applied' },
  { id: 'disassembled', label: 'Asset disassembled or guards removed' },
  { id: 'tagged-out', label: 'Asset tagged out of service' },
  { id: 'stored-energy', label: 'Stored energy not released' },
  { id: 'other', label: 'Other' },
];
const NONE = { status: 'none', text: 'No left-open state is recorded in Old Hand. This is a record, not an inspection.', options: OPTIONS };
const RECORDED = {
  status: 'recorded', options: OPTIONS,
  state: { states: ['lockout-applied'], stateLabels: ['Lockout/tagout still applied'], note: 'Hoist cover off', nextStep: 'Refit the cover', name: 'Ana Reyes', recordedAt: '2026-12-10T09:00:00.000Z' },
};

function Harness() {
  const state = useOpenState();
  return (
    <>
      <OpenStateBanner state={state} />
      <LeaveOpenCard state={state} />
    </>
  );
}

function resolver(overrides = {}) {
  const handlers = { getOpenState: () => NONE, ...overrides };
  invoke.mockImplementation(async (name, payload) => { if (!handlers[name]) throw new Error(`no handler ${name}`); return handlers[name](payload ?? {}); });
}
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const out = (root) => JSON.stringify(root.toJSON());
const byType = (root, type) => root.root.findAll((n) => n.type === type);
const field = (root, name) => byType(root, 'Textfield').find((n) => n.props.name === name);
const type = (root, name, value) => act(async () => field(root, name).props.onChange({ target: { value } }));
const tick = (root, id, on = true) => act(async () => byType(root, 'Checkbox').find((n) => n.props.name === `state-${id}`).props.onChange({ target: { checked: on } }));
const button = (root, label) => byType(root, 'LoadingButton').find((n) => JSON.stringify(n.props.children).includes(label));
async function mount() {
  let root;
  await act(async () => { root = TestRenderer.create(<Harness />); });
  await flush();
  return root;
}

describe('left-open cards', () => {
  beforeEach(() => { invoke.mockReset(); seenText.length = 0; });

  it('with no record, says so and that it is not an inspection, and the card lists the five states', async () => {
    resolver({ getOpenState: () => NONE });
    const root = await mount();
    expect(seenText).toContain('No left-open state is recorded in Old Hand. This is a record, not an inspection.');
    expect(byType(root, 'Checkbox').map((c) => c.props.label)).toEqual(OPTIONS.map((o) => o.label));
    expect(out(root)).not.toContain('Mark restored');
  });

  it('renders the banner from a stored state: states, note, first thing, who and when', async () => {
    resolver({ getOpenState: () => RECORDED });
    const root = await mount();
    const t = out(root);
    expect(t).toContain('Left open on this ticket');
    expect(t).toContain('Lockout/tagout still applied');
    expect(t).toContain('Hoist cover off');
    expect(t).toContain('Refit the cover');
    expect(t).toContain('Ana Reyes');
    expect(t).toContain('2026-12-10');
    expect(t).toContain('This is a record, not an inspection.');
  });

  it('an unreadable record says could not be read and a failed read shows the error, never the none text', async () => {
    resolver({ getOpenState: () => ({ status: 'unreadable', text: 'The left-open record could not be read. Check the ticket.', options: OPTIONS }) });
    expect(out(await mount())).toContain('could not be read');
    expect(seenText).not.toContain(NONE.text);
    resolver({ getOpenState: () => ({ error: 'Something went wrong talking to Jira or Confluence. Try again.' }) });
    const root = await mount();
    expect(out(root)).toContain('Something went wrong');
    expect(byType(root, 'Checkbox')).toHaveLength(0);
  });

  it('empty card: the button is off until a state and a name are given, and long text is refused', async () => {
    resolver({ getOpenState: () => NONE });
    const root = await mount();
    expect(button(root, 'Record what is left open').props.isDisabled).toBe(true);
    await tick(root, 'stored-energy');
    expect(button(root, 'Record what is left open').props.isDisabled).toBe(true);
    await type(root, 'openName', 'Ana');
    expect(button(root, 'Record what is left open').props.isDisabled).toBe(false);
    await type(root, 'openNote', 'x'.repeat(301));
    expect(button(root, 'Record what is left open').props.isDisabled).toBe(true);
    await type(root, 'openNote', 'x'.repeat(300));
    await type(root, 'openNextStep', 'y'.repeat(201));
    expect(button(root, 'Record what is left open').props.isDisabled).toBe(true);
  });

  it('saving, then saved: sends the ticked states and fields, shows the banner from a fresh read', async () => {
    let state = NONE;
    let release;
    resolver({
      getOpenState: () => state,
      recordOpenState: () => new Promise((resolve) => { release = () => { state = RECORDED; resolve({ ok: true, issueKey: 'FLEET-9', state: RECORDED.state, labelChanged: true }); }; }),
    });
    const root = await mount();
    await tick(root, 'lockout-applied');
    await tick(root, 'stored-energy');
    await type(root, 'openNote', 'Hoist cover off');
    await type(root, 'openNextStep', 'Refit the cover');
    await type(root, 'openName', 'Ana Reyes');
    await act(async () => { button(root, 'Record what is left open').props.onClick(); });
    expect(button(root, 'Record what is left open').props.isLoading).toBe(true);
    expect(invoke).toHaveBeenCalledWith('recordOpenState', { states: ['lockout-applied', 'stored-energy'], note: 'Hoist cover off', nextStep: 'Refit the cover', name: 'Ana Reyes' });
    await act(async () => release());
    await flush();
    expect(button(root, 'Record what is left open').props.isLoading).toBe(false);
    const t = out(root);
    expect(t).toContain('Recorded');
    expect(t).toContain('Left open on this ticket');
    expect(t).not.toContain('The label');
  });

  it('shows the label note when the label was not added', async () => {
    resolver({ getOpenState: () => NONE, recordOpenState: () => ({ ok: true, issueKey: 'FLEET-9', labelChanged: false, labelsNote: 'The handover note was posted and the record saved, but you cannot edit this issue, so the label was not added.' }) });
    const root = await mount();
    await tick(root, 'other');
    await type(root, 'openName', 'Ana');
    await act(async () => { await button(root, 'Record what is left open').props.onClick(); });
    await flush();
    expect(out(root)).toContain('you cannot edit this issue');
  });

  it('error: a refused or failed record shows the message, no banner, and the form stays', async () => {
    resolver({ getOpenState: () => NONE, recordOpenState: () => ({ error: 'Issue not found, or you do not have permission to comment on it. Nothing was recorded.' }) });
    const root = await mount();
    await tick(root, 'other');
    await type(root, 'openName', 'Ana');
    await act(async () => { await button(root, 'Record what is left open').props.onClick(); });
    await flush();
    expect(out(root)).toContain('Nothing was recorded');
    expect(out(root)).not.toContain('Left open on this ticket');
    expect(field(root, 'openName').props.value).toBe('Ana');
  });

  it('Mark restored needs a statement, sends it, and the banner goes after the re-read', async () => {
    let state = RECORDED;
    resolver({ getOpenState: () => state, clearOpenState: () => { state = NONE; return { ok: true, cleared: true, labelChanged: true }; } });
    const root = await mount();
    expect(button(root, 'Mark restored').props.isDisabled).toBe(true);
    await type(root, 'restoreReason', '  ');
    expect(button(root, 'Mark restored').props.isDisabled).toBe(true);
    await type(root, 'restoreReason', 'Cover refitted');
    expect(button(root, 'Mark restored').props.isDisabled).toBe(false);
    await act(async () => { await button(root, 'Mark restored').props.onClick(); });
    await flush();
    expect(invoke).toHaveBeenCalledWith('clearOpenState', { reason: 'Cover refitted' });
    expect(out(root)).not.toContain('Left open on this ticket');
    expect(seenText).toContain(NONE.text);
  });

  it('a failed clear keeps the banner and shows the error', async () => {
    resolver({ getOpenState: () => RECORDED, clearOpenState: () => ({ error: 'The restored note was posted on this ticket, but the left-open record could not be cleared, so it is still listed. Mark it restored again.' }) });
    const root = await mount();
    await type(root, 'restoreReason', 'Cover refitted');
    await act(async () => { await button(root, 'Mark restored').props.onClick(); });
    await flush();
    expect(out(root)).toContain('still listed');
    expect(out(root)).toContain('Left open on this ticket');
  });

  it('a resolver that throws is a message, not a crash', async () => {
    invoke.mockImplementation(async () => { throw new Error('bridge down'); });
    expect(out(await mount())).toContain('Could not reach Old Hand');
  });

  it('no rendered text says or implies an asset is safe', async () => {
    resolver({ getOpenState: () => RECORDED });
    const root = await mount();
    for (const t of [...seenText, out(root)]) expect(t).not.toMatch(/\bsafe|all clear|cleared for|ready to use|fit for/i);
  });
});
