// Issue panel cards for the left-open state (F2): a banner at the top and a card to record one.
// The app shows what a person declared. Nothing here says an asset is in any particular condition.
import React, { useCallback, useEffect, useState } from 'react';
import { Box, Checkbox, Heading, LoadingButton, SectionMessage, Spinner, Stack, Strong, Text, Textfield, xcss } from '@forge/react';
import { invoke } from '@forge/bridge';

const card = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius.200',
  padding: 'space.200',
});

const fmtDate = (iso) => (iso ? new Date(iso).toISOString().slice(0, 10) : '');

// Resolver call that never throws: errors come back as { error }.
async function call(name, payload) {
  try {
    return (await invoke(name, payload)) ?? { error: 'No response' };
  } catch {
    return { error: 'Could not reach Old Hand. Reload the issue and try again.' };
  }
}

// The whole read is one state object, so a render never sees half of it.
const fromRead = (r) => (r.error ? { phase: 'error', error: r.error } : { phase: 'ready', ...r });

/** What Old Hand holds for this ticket, and the two writes. Both writes re-read afterwards. */
export function useOpenState() {
  const [open, setOpen] = useState({ phase: 'loading' });
  useEffect(() => {
    (async () => setOpen(fromRead(await call('getOpenState'))))();
  }, []);
  const write = useCallback(async (name, payload) => {
    const r = await call(name, payload);
    if (!r.error) setOpen(fromRead(await call('getOpenState')));
    return r;
  }, []);
  const record = useCallback((form) => write('recordOpenState', form), [write]);
  const restore = useCallback((reason) => write('clearOpenState', { reason }), [write]);
  return { open, record, restore };
}

function RestoreForm({ restore }) {
  const [reason, setReason] = useState('');
  const [ui, setUi] = useState({ busy: false, result: null });
  const submit = async () => {
    setUi({ busy: true, result: null });
    setUi({ busy: false, result: await restore(reason) });
  };
  return (
    <Stack space="space.100">
      <Textfield name="restoreReason" placeholder="What was done to restore it" value={reason} onChange={(e) => setReason(e.target.value)} />
      <LoadingButton isLoading={ui.busy} isDisabled={!reason.trim()} onClick={submit}>Mark restored</LoadingButton>
      {ui.result?.error && <SectionMessage appearance="error"><Text>{ui.result.error}</Text></SectionMessage>}
      {ui.result?.labelsNote && <SectionMessage appearance="warning"><Text>{ui.result.labelsNote}</Text></SectionMessage>}
    </Stack>
  );
}

export function OpenStateBanner({ state }) {
  const { open, restore } = state;
  if (open.phase === 'loading') return <Spinner size="small" label="Loading left-open state" />;
  if (open.phase === 'error') return <SectionMessage appearance="warning"><Text>{open.error}</Text></SectionMessage>;
  if (open.status === 'unreadable') return <SectionMessage appearance="warning"><Text>{open.text}</Text></SectionMessage>;
  if (open.status === 'none') return <Text>{open.text}</Text>;
  const s = open.state;
  return (
    <SectionMessage appearance="warning" title="Left open on this ticket">
      <Stack space="space.100">
        <Text>{s.stateLabels.join('; ')}</Text>
        {s.note && <Text>Note: {s.note}</Text>}
        {s.nextStep && <Text><Strong>First thing to do:</Strong> {s.nextStep}</Text>}
        <Text>Declared by {s.name} on {fmtDate(s.recordedAt)}. This is a record, not an inspection.</Text>
        <RestoreForm restore={restore} />
      </Stack>
    </SectionMessage>
  );
}

export function LeaveOpenCard({ state }) {
  const { open, record } = state;
  const [ticked, setTicked] = useState({});
  const [note, setNote] = useState('');
  const [nextStep, setNextStep] = useState('');
  const [name, setName] = useState('');
  const [ui, setUi] = useState({ busy: false, result: null });
  if (open.phase !== 'ready') return null;

  const states = (open.options ?? []).filter((o) => ticked[o.id]).map((o) => o.id);
  const tooLong = note.length > 300 || nextStep.length > 200;
  const submit = async () => {
    setUi({ busy: true, result: null });
    setUi({ busy: false, result: await record({ states, note, nextStep, name }) });
  };

  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Heading as="h3" size="small">Leaving this job unfinished</Heading>
        <Text>Tick what is being left open, so the next person hears about it first.</Text>
        {(open.options ?? []).map((o) => (
          <Checkbox key={o.id} name={`state-${o.id}`} value={o.id} label={o.label} isChecked={Boolean(ticked[o.id])} onChange={(e) => setTicked({ ...ticked, [o.id]: e.target.checked })} />
        ))}
        <Textfield name="openNote" placeholder="Short note (300 characters at most)" value={note} onChange={(e) => setNote(e.target.value)} />
        <Textfield name="openNextStep" placeholder="First thing the next person should do (200 at most)" value={nextStep} onChange={(e) => setNextStep(e.target.value)} />
        <Textfield name="openName" placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} />
        {tooLong && <Text>The note is limited to 300 characters and the first thing to do to 200.</Text>}
        <LoadingButton appearance="primary" isLoading={ui.busy} isDisabled={states.length === 0 || !name.trim() || tooLong} onClick={submit}>
          Record what is left open
        </LoadingButton>
        {states.length === 0 && <Text>Tick at least one state first.</Text>}
        {ui.result?.error && <SectionMessage appearance="error"><Text>{ui.result.error}</Text></SectionMessage>}
        {ui.result?.ok && (
          <SectionMessage appearance="success" title="Recorded">
            <Text>Note added to {ui.result.issueKey} and saved for the shift handover.</Text>
          </SectionMessage>
        )}
        {ui.result?.ok && ui.result.labelChanged === false && (
          <SectionMessage appearance="warning"><Text>{ui.result.labelsNote ?? 'The label was not added.'}</Text></SectionMessage>
        )}
      </Stack>
    </Box>
  );
}
