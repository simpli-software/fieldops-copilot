// Issue panel resolver. Runs as the viewing user; the issue key always comes from the
// Forge context, never from the client payload.
import Resolver from '@forge/resolver';
import { serviceAs } from '../lib/forge.js';
import { safely } from '../lib/errors.js';

const resolver = new Resolver();
const issueKeyOf = (context) => context?.extension?.issue?.key;

resolver.define('getContext', ({ context }) => safely(() => serviceAs('user').getIssueContext(issueKeyOf(context))));

resolver.define('getAssetHistory', ({ payload, context }) =>
  safely(() => serviceAs('user').getAssetHistory({ assetId: payload?.assetId, currentKey: issueKeyOf(context) })),
);

resolver.define('findRepairSop', ({ payload }) =>
  safely(() => serviceAs('user').findRepairSop({ assetType: payload?.assetType, symptom: payload?.symptom })),
);

resolver.define('getChecklist', ({ context }) => safely(() => serviceAs('user').getChecklist(issueKeyOf(context))));

resolver.define('setChecklistItem', ({ payload, context }) =>
  safely(() => serviceAs('user').setChecklistItem(issueKeyOf(context), payload?.itemId, Boolean(payload?.checked))),
);

resolver.define('signOff', ({ payload, context }) =>
  safely(() =>
    serviceAs('user').logDiagnosticSignoff({
      issueKey: issueKeyOf(context),
      technician: payload?.technician,
      completedSteps: payload?.completedSteps,
      partsNeeded: payload?.partsNeeded,
      assetId: payload?.assetId,
      sopTitle: payload?.sopTitle,
      source: 'panel',
      actorAccountId: context?.accountId ?? null,
    }),
  ),
);

export const handler = resolver.getDefinitions();
