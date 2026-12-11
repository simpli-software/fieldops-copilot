import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Checkbox, ErrorMessage, Heading, HelperMessage, Inline, Label, Link, LoadingButton, Lozenge, SectionMessage, Spinner,
  Stack, Text, Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// Resolver call that never throws: errors come back as { error }.
async function call(name, payload) {
  try {
    return (await invoke(name, payload)) ?? { error: 'No response' };
  } catch {
    return { error: 'Could not reach FieldOps Copilot. Reload the page and try again.' };
  }
}

const toForm = (c) => ({
  assetPrefixes: c.assetPrefixes.join(', '),
  procedureLabels: c.procedureLabels.join(', '),
  procedureSpaceKey: c.procedureSpaceKey ?? '',
  repeatWindowDays: String(c.repeatWindowDays),
  repeatThreshold: String(c.repeatThreshold),
  autoTriage: c.autoTriage,
});

function Field({ id, label, help, error, value, onChange }) {
  return (
    <Stack space="space.050">
      <Label labelFor={id}>{label}</Label>
      <Textfield id={id} name={id} value={value} isInvalid={Boolean(error)} onChange={(e) => onChange(e.target.value)} />
      {error ? <ErrorMessage>{error}</ErrorMessage> : <HelperMessage>{help}</HelperMessage>}
    </Stack>
  );
}

function Checklist({ setup }) {
  return (
    <Stack space="space.100">
      <Heading as="h3" size="small">Setup checklist</Heading>
      <Text>
        {setup.confluenceReachable ? <Lozenge appearance="success">Yes</Lozenge> : <Lozenge appearance="removed">No</Lozenge>} Confluence reachable
      </Text>
      {!setup.confluenceReachable && (
        <SectionMessage appearance="warning">
          <Text>
            FieldOps Copilot could not reach Confluence. Install the app on Confluence as well as Jira, and make sure you can open Confluence, so it can find repair procedures.
          </Text>
        </SectionMessage>
      )}
      <Text>
        <Lozenge>Check</Lozenge> Enable the FieldOps Copilot MCP tools in Atlassian Administration so Rovo and other MCP clients can use them.
      </Text>
    </Stack>
  );
}

const STATUS_LOZENGE = {
  created: { appearance: 'success', text: 'Created' },
  completed: { appearance: 'success', text: 'Completed' },
  skipped: { appearance: 'default', text: 'Already there' },
  failed: { appearance: 'removed', text: 'Failed' },
  untouched: { appearance: 'moved', text: 'Left unchanged' },
};

function DemoData() {
  const [projectKey, setProjectKey] = useState('');
  const [spaceKey, setSpaceKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const running = useRef(false);

  const load = async () => {
    if (running.current) return; // a second click before the page re-renders
    running.current = true;
    setBusy(true);
    setError(null);
    const r = await call('seedDemo', { projectKey, spaceKey });
    running.current = false;
    setBusy(false);
    if (r.error) {
      setResult(null);
      setError(r.error);
    } else {
      setResult(r);
    }
  };

  return (
    <Stack space="space.200">
      <Heading as="h3" size="small">Demo data</Heading>
      <Text>Creates 4 sample tickets and 2 repair procedure pages so you can try FieldOps Copilot straight away. Running it again only adds what is missing.</Text>
      <Field id="demoProjectKey" label="Jira project key" help="The project that will get the sample tickets, for example FLEET." value={projectKey} onChange={setProjectKey} />
      <Field id="demoSpaceKey" label="Confluence space key" help="The space that will get the sample pages, for example OPS." value={spaceKey} onChange={setSpaceKey} />
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      <LoadingButton appearance="primary" isLoading={busy} isDisabled={busy} onClick={load}>Load demo data</LoadingButton>
      {result && (
        <Stack space="space.100">
          <SectionMessage appearance={result.failed > 0 || result.items.some((i) => i.status === 'untouched') ? 'warning' : 'success'}>
            <Text>
              {result.failed > 0
                ? `${result.failed} item${result.failed === 1 ? '' : 's'} could not be created. Click Load demo data again to finish.`
                : result.items.some((i) => i.status === 'untouched')
                  ? 'Demo data is ready, except for a page that already existed and was left unchanged. If it came from an earlier demo load, add the label fieldops-demo to it and run again.'
                  : 'Demo data is ready.'}
              {result.demoTickets.forklift ? ` Open the forklift ticket ${result.demoTickets.forklift} to see the panel.` : ''}
            </Text>
          </SectionMessage>
          {result.items.map((i) => (
            <Inline key={`${i.kind}-${i.ref}`} space="space.100" alignBlock="center" shouldWrap>
              <Lozenge appearance={STATUS_LOZENGE[i.status].appearance}>{STATUS_LOZENGE[i.status].text}</Lozenge>
              {i.link ? <Link href={i.link}>{i.key ?? i.title}</Link> : <Text>{i.title}</Text>}
              {i.key && <Text>{i.title}</Text>}
              {i.reason && <Text>{i.reason}</Text>}
            </Inline>
          ))}
        </Stack>
      )}
      <HelperMessage>To remove the demo data later, search Jira for the label fieldops-demo and delete those tickets, then search your Confluence space for the label fieldops-demo and delete those two pages.</HelperMessage>
    </Stack>
  );
}

function App() {
  const [loaded, setLoaded] = useState(null);
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const saving = useRef(false);

  useEffect(() => {
    call('getSettings').then((r) => {
      // Form first: the page renders as soon as `loaded` is set, and needs the form then.
      if (r.config) setForm(toForm(r.config));
      setLoaded(r);
    });
  }, []);

  if (!loaded) return <Spinner label="Loading settings" />;
  if (loaded.error) return <SectionMessage appearance="error"><Text>{loaded.error}</Text></SectionMessage>;

  const set = (key) => (value) => {
    setForm((f) => ({ ...f, [key]: value }));
    setMessage(null);
  };

  const save = async () => {
    if (saving.current) return; // a second click before the page re-renders
    saving.current = true;
    setBusy(true);
    setMessage(null);
    const r = await call('saveSettings', { config: form });
    saving.current = false;
    setBusy(false);
    if (r.error) {
      setErrors({});
      setMessage({ appearance: 'error', text: r.error });
    } else if (r.errors) {
      setErrors(r.errors);
      setMessage({ appearance: 'error', text: 'Settings were not saved. Fix the fields marked below.' });
    } else {
      setErrors({});
      setForm(toForm(r.config));
      setMessage({ appearance: 'success', text: 'Settings saved.' });
    }
  };

  return (
    <Stack space="space.300">
      <Checklist setup={loaded.setup} />
      <Stack space="space.200">
        <Heading as="h3" size="small">Settings</Heading>
        <Field id="assetPrefixes" label="Asset prefixes" help="Letters before the number in an asset tag, separated by commas. For example UNIT, CR gives UNIT-12 and CR-7." error={errors.assetPrefixes} value={form.assetPrefixes} onChange={set('assetPrefixes')} />
        <Field id="procedureLabels" label="Procedure labels" help="Confluence pages with one of these labels count as repair procedures. Lower case, separated by commas." error={errors.procedureLabels} value={form.procedureLabels} onChange={set('procedureLabels')} />
        <Field id="procedureSpaceKey" label="Procedure space key (optional)" help="Only search this Confluence space. Leave empty to search every space." error={errors.procedureSpaceKey} value={form.procedureSpaceKey} onChange={set('procedureSpaceKey')} />
        <Field id="repeatWindowDays" label="Repeat window (days)" help="How far back to look for earlier breakdowns, 7 to 365." error={errors.repeatWindowDays} value={form.repeatWindowDays} onChange={set('repeatWindowDays')} />
        <Field id="repeatThreshold" label="Repeat threshold (tickets)" help="Flag a repeat failure at this many tickets in the window, including the current one, 2 to 10." error={errors.repeatThreshold} value={form.repeatThreshold} onChange={set('repeatThreshold')} />
        <Stack space="space.050">
          <Checkbox name="autoTriage" value="autoTriage" label="Post a triage note on new tickets" isChecked={form.autoTriage} onChange={(e) => set('autoTriage')(e.target.checked)} />
          <HelperMessage>When a new ticket names an asset that has failed before or has a repair procedure, one internal comment is added with the repeat-failure count, earlier ticket keys from the same project and, if one matches, a line saying a repair procedure is available in the panel. Everyone who can see the ticket can read it.</HelperMessage>
          {errors.autoTriage && <ErrorMessage>{errors.autoTriage}</ErrorMessage>}
        </Stack>
        {message && <SectionMessage appearance={message.appearance}><Text>{message.text}</Text></SectionMessage>}
        <LoadingButton appearance="primary" isLoading={busy} isDisabled={busy} onClick={save}>Save</LoadingButton>
      </Stack>
      <DemoData />
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
