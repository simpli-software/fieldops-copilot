import React, { useCallback, useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, Checkbox, Heading, Inline, Link, LoadingButton, Lozenge, SectionMessage, Spinner,
  Stack, Strong, Text, Textfield, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const card = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius.200',
  padding: 'space.200',
});

const fmtDate = (iso) => (iso ? new Date(iso).toISOString().slice(0, 10) : '');
// "2026-12-20 12:31 UTC". An unreadable value is shown as it came rather than throwing.
const fmtDateTime = (iso) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC` : String(iso ?? '');
};

// Resolver call that never throws: errors come back as { error }.
async function call(name, payload) {
  try {
    return (await invoke(name, payload)) ?? { error: 'No response' };
  } catch {
    return { error: 'Could not reach Old Hand. Reload the issue and try again.' };
  }
}

function AssetBar({ ctx, assetId, onSetAsset }) {
  const [editing, setEditing] = useState(!assetId);
  const [draft, setDraft] = useState(assetId ?? '');
  useEffect(() => setEditing(!assetId), [assetId]);
  const apply = () => {
    onSetAsset(draft.trim().toUpperCase());
    setEditing(false);
  };

  if (!editing) {
    return (
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Text>Asset</Text>
        <Lozenge appearance="inprogress" isBold>{assetId}</Lozenge>
        {ctx.assetType && <Lozenge>{ctx.assetType}</Lozenge>}
        {ctx.symptom && <Lozenge appearance="moved">{ctx.symptom}</Lozenge>}
        <Button appearance="subtle" spacing="compact" onClick={() => { setDraft(assetId ?? ''); setEditing(true); }}>Change</Button>
      </Inline>
    );
  }
  return (
    <Stack space="space.100">
      {!assetId && <Text>No asset tag found in this ticket. Enter one to load its history.</Text>}
      <Inline space="space.100" alignBlock="center">
        <Textfield
          name="assetId"
          placeholder="ASSET-402 or UNIT-12"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <Button appearance="primary" isDisabled={!draft.trim()} onClick={apply}>Load</Button>
      </Inline>
    </Stack>
  );
}

function HistoryCard({ history }) {
  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Heading as="h3" size="small">Asset history</Heading>
        {!history && <Spinner size="small" label="Loading history" />}
        {history?.error && <SectionMessage appearance="warning"><Text>{history.error}</Text></SectionMessage>}
        {history && !history.error && (
          <>
            {history.repeatFailure ? (
              <SectionMessage appearance="error" title="Repeat failure">
                <Text>
                  {history.assetId} has {history.failuresInWindow} tickets in the last {history.windowDays} days. Check root cause, not just the symptom.
                </Text>
              </SectionMessage>
            ) : (
              <Text>
                {history.failuresInWindow} ticket{history.failuresInWindow === 1 ? '' : 's'} in the last {history.windowDays} days, {history.totalTickets}{history.truncated ? '+' : ''} in total.
              </Text>
            )}
            {history.ticketIntervalText && <Text>This asset: {history.ticketIntervalText}.</Text>}
            {history.partsLastTime && (
              <Text>
                <Strong>Parts requested on {history.partsLastTime.issueKey}</Strong> ({fmtDate(history.partsLastTime.signedAt)}): {history.partsLastTime.parts.join(', ')}
              </Text>
            )}
            {history.tickets.slice(0, 3).map((t) => (
              <Inline key={t.key} space="space.100" alignBlock="center" shouldWrap>
                <Link href={`/browse/${t.key}`}>{t.key}</Link>
                <Text>{t.summary}</Text>
                <Lozenge appearance={t.resolved ? 'success' : 'default'}>{t.status}</Lozenge>
                <Text>{fmtDate(t.created)}</Text>
              </Inline>
            ))}
            {history.lastTechnicianNote && (
              <Text>
                <Strong>Last note</Strong> ({history.lastTechnicianNote.author}, {history.lastTechnicianNote.issueKey}): {history.lastTechnicianNote.text}
              </Text>
            )}
          </>
        )}
      </Stack>
    </Box>
  );
}

// Shown when nothing matched. The two fields go through the same search as the automatic one.
function SopSearch({ onSearch }) {
  const [assetType, setAssetType] = useState('');
  const [symptom, setSymptom] = useState('');
  const [busy, setBusy] = useState(false);
  const search = async () => {
    setBusy(true);
    await onSearch({ assetType: assetType.trim(), symptom: symptom.trim() });
    setBusy(false);
  };
  return (
    <Stack space="space.100">
      <Text><Strong>Search procedures</Strong></Text>
      <Textfield name="searchType" placeholder="Equipment type, e.g. forklift" value={assetType} onChange={(e) => setAssetType(e.target.value)} />
      <Textfield name="searchSymptom" placeholder="Symptom, e.g. hydraulic leak" value={symptom} onChange={(e) => setSymptom(e.target.value)} />
      <Inline space="space.100" alignBlock="center">
        <LoadingButton isLoading={busy} isDisabled={!assetType.trim() && !symptom.trim()} onClick={search}>Search</LoadingButton>
      </Inline>
    </Stack>
  );
}

function SopCard({ sop, checked, onToggle, onSearch }) {
  const top = sop?.matches?.[0];
  const item = (i) => (
    <Checkbox key={i.id} name={i.text} value={i.id} label={i.text} isChecked={Boolean(checked[i.id])} onChange={(e) => onToggle(i.id, e.target.checked)} />
  );
  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Heading as="h3" size="small">Repair procedure</Heading>
        {!sop && <Spinner size="small" label="Finding procedure" />}
        {sop?.error && <SectionMessage appearance="warning"><Text>{sop.error}</Text></SectionMessage>}
        {sop && !sop.error && !top && (
          <Text>{sop.nextStep ?? 'No matching procedure in Confluence for this asset type and symptom. Search again below.'}</Text>
        )}
        {sop && !top && <SopSearch onSearch={onSearch} />}
        {top && (
          <>
            {top.url ? <Link href={top.url} openNewTab>{top.title}</Link> : <Text>{top.title}</Text>}
            {top.safety.length > 0 && (
              <Stack space="space.050">
                <Text><Strong>Safety first</Strong></Text>
                {top.safety.map(item)}
              </Stack>
            )}
            {top.steps.length > 0 && (
              <Stack space="space.050">
                <Text><Strong>Steps</Strong></Text>
                {top.steps.map(item)}
              </Stack>
            )}
          </>
        )}
      </Stack>
    </Box>
  );
}

function SignoffCard({ ctxAsset, sop, checked }) {
  const top = sop?.matches?.[0];
  const [technician, setTechnician] = useState('');
  const [parts, setParts] = useState({});
  const [extraParts, setExtraParts] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  const allItems = top ? [...top.safety, ...top.steps] : [];
  const completed = allItems.filter((i) => checked[i.id]).map((i) => i.text);
  const partsNeeded = [
    ...Object.keys(parts).filter((p) => parts[p]),
    ...extraParts.split(',').map((p) => p.trim()).filter(Boolean),
  ];

  const submit = async () => {
    setBusy(true);
    setResult(await call('signOff', { technician, completedSteps: completed, partsNeeded, assetId: ctxAsset, sopTitle: top?.title ?? null }));
    setBusy(false);
  };

  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Heading as="h3" size="small">Sign off and request parts</Heading>
        {top?.parts?.length > 0 && (
          <Stack space="space.050">
            <Text><Strong>Parts from the procedure</Strong></Text>
            {top.parts.map((p) => (
              <Checkbox key={p} name={p} value={p} label={p} isChecked={Boolean(parts[p])} onChange={(e) => setParts({ ...parts, [p]: e.target.checked })} />
            ))}
          </Stack>
        )}
        <Textfield name="extraParts" placeholder="Other parts, comma separated" value={extraParts} onChange={(e) => setExtraParts(e.target.value)} />
        <Textfield name="technician" placeholder="Technician name" value={technician} onChange={(e) => setTechnician(e.target.value)} />
        <Inline space="space.100" alignBlock="center">
          <LoadingButton appearance="primary" isLoading={busy} isDisabled={!technician.trim() || completed.length === 0} onClick={submit}>
            Sign off {completed.length} step{completed.length === 1 ? '' : 's'}
          </LoadingButton>
          {completed.length === 0 && <Text>Tick the steps you completed first.</Text>}
        </Inline>
        {result?.error && <SectionMessage appearance="error"><Text>{result.error}</Text></SectionMessage>}
        {result?.ok && (
          <SectionMessage appearance="success" title="Signed off">
            <Text>Comment added to {result.issueKey} at {fmtDateTime(result.signedAt)}. {result.partsRequested.length} part(s) requested.</Text>
          </SectionMessage>
        )}
        {result?.ok && result.assetCopyNote && (
          <SectionMessage appearance="warning"><Text>{result.assetCopyNote}</Text></SectionMessage>
        )}
        {result?.ok && result.labelsAdded === false && (
          <SectionMessage appearance="warning"><Text>{result.labelsNote ?? 'The labels were not added.'}</Text></SectionMessage>
        )}
      </Stack>
    </Box>
  );
}

function App() {
  const [ctx, setCtx] = useState(null);
  const [assetId, setAssetId] = useState(null);
  const [history, setHistory] = useState(null);
  const [sop, setSop] = useState(null);
  const [checked, setChecked] = useState({});
  const [tickError, setTickError] = useState(null);
  const pageId = sop?.matches?.[0]?.id ?? null;

  useEffect(() => {
    (async () => {
      const c = await call('getContext');
      // The tag first: each setter after an await renders on its own, and the bar reads both.
      if (!c.error) setAssetId(c.assetId);
      setCtx(c);
      if (c.error) return;
      // Type and symptom when recognised; otherwise the service searches on the summary's own words.
      setSop(await call('findRepairSop', { assetType: c.assetType ?? '', symptom: c.symptom ?? '', text: c.summary ?? '' }));
    })();
  }, []);

  // Ticks belong to the SOP page shown, so load them once that page is known.
  useEffect(() => {
    if (!pageId) return;
    call('getChecklist', { pageId }).then((list) => {
      // Merge, so a tick made while this was loading is kept.
      if (!list.error && list.pageId === pageId) setChecked((prev) => ({ ...(list.checked ?? {}), ...prev }));
    });
  }, [pageId]);

  // Ignore a history response that arrives after the asset has changed again.
  useEffect(() => {
    if (!assetId) return undefined;
    let current = true;
    setHistory(null);
    call('getAssetHistory', { assetId }).then((h) => { if (current) setHistory(h); });
    return () => { current = false; };
  }, [assetId]);

  const searchProcedures = useCallback(async (fields) => { setSop(await call('findRepairSop', fields)); }, []);

  // Optimistic: the box flips at once and is only flipped back if that item failed to save.
  const toggle = useCallback(async (itemId, isOn) => {
    const flip = (on) => setChecked((prev) => {
      const next = { ...prev };
      if (on) next[itemId] = true; else delete next[itemId];
      return next;
    });
    flip(isOn);
    setTickError(null);
    const saved = await call('setChecklistItem', { pageId, itemId, checked: isOn });
    if (saved.error) {
      flip(!isOn);
      setTickError(saved.error);
    }
  }, [pageId]);

  if (!ctx) return <Spinner label="Loading Old Hand" />;
  if (ctx.error) return <SectionMessage appearance="error"><Text>{ctx.error}</Text></SectionMessage>;

  return (
    <Stack space="space.200">
      <AssetBar ctx={ctx} assetId={assetId} onSetAsset={setAssetId} />
      {assetId && <HistoryCard history={history} />}
      <SopCard sop={sop} checked={checked} onToggle={toggle} onSearch={searchProcedures} />
      {tickError && <SectionMessage appearance="warning"><Text>Tick not saved: {tickError}</Text></SectionMessage>}
      <SignoffCard ctxAsset={assetId} sop={sop} checked={checked} />
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
