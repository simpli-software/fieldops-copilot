import React, { useEffect, useState } from 'react';
import ForgeReconciler, { DynamicTable, Heading, Link, Lozenge, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

const fmtDate = (iso) => (iso ? new Date(iso).toISOString().slice(0, 10) : '');

// Resolver call that never throws: errors come back as { error }.
async function call(name, payload) {
  try {
    return (await invoke(name, payload)) ?? { error: 'No response' };
  } catch {
    return { error: 'Could not reach FieldOps Copilot. Reload the page and try again.' };
  }
}

const head = {
  cells: ['Asset', 'Tickets in window', 'Repeat failure', 'Latest ticket', 'Time between failures'].map((content) => ({ key: content, content })),
};

const toRow = (a) => ({
  key: a.assetId,
  cells: [
    { key: 'asset', content: a.assetId },
    { key: 'count', content: String(a.ticketsInWindow) },
    { key: 'repeat', content: a.repeatFailure ? <Lozenge appearance="removed" isBold>Repeat failure</Lozenge> : <Text>No</Text> },
    { key: 'latest', content: <Text><Link href={`/browse/${a.latestKey}`}>{a.latestKey}</Link> {fmtDate(a.latestCreated)}</Text> },
    { key: 'mtbf', content: a.mtbfText ?? 'Not enough data' },
  ],
});

function App() {
  const [data, setData] = useState(null);

  useEffect(() => {
    call('getFleet').then(setData);
  }, []);

  if (!data) return <Spinner label="Loading fleet health" />;
  if (data.error) return <SectionMessage appearance="error"><Text>{data.error}</Text></SectionMessage>;
  if (data.assets.length === 0) {
    return (
      <SectionMessage appearance="information" title="No assets found in this project yet">
        <Text>
          No equipment tags were found in this project's tickets. A Jira administrator can load demo data or change the tag prefixes on the FieldOps Copilot settings page (Get started).
        </Text>
      </SectionMessage>
    );
  }

  return (
    <Stack space="space.200">
      <Heading as="h2" size="medium">Fleet health</Heading>
      <Text>Assets in {data.projectKey} ranked by tickets in the last {data.windowDays} days. Repeat failure is {data.threshold} or more.</Text>
      {data.truncated && (
        <SectionMessage appearance="warning"><Text>Only the most recent {data.ticketsScanned} tickets were read, so counts may be too low and a repeat failure may be missed. The time between failures is not shown.</Text></SectionMessage>
      )}
      {data.assetsCapped && (
        <SectionMessage appearance="information"><Text>Showing the top {data.assets.length} of {data.totalAssets} assets.</Text></SectionMessage>
      )}
      <DynamicTable caption="Assets ranked by tickets in the repeat window" head={head} rows={data.assets.map(toRow)} />
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
