// Issue panel resolver. Runs as the viewing user. The issue key and id always come from the
// Forge context, never from the client payload.
import Resolver from '@forge/resolver';
import { serviceAsUser } from '../lib/forge.js';
import { safely } from '../lib/errors.js';

const resolver = new Resolver();
const issueOf = (context) => context?.extension?.issue ?? {};

resolver.define('getContext', ({ context }) => safely(() => serviceAsUser().getIssueContext(issueOf(context).key)));

resolver.define('getAssetHistory', ({ payload, context }) =>
  safely(() => serviceAsUser().getAssetHistory({ assetId: payload?.assetId, currentKey: issueOf(context).key })),
);

resolver.define('findRepairSop', ({ payload }) =>
  safely(() => serviceAsUser().findRepairSop({ assetType: payload?.assetType, symptom: payload?.symptom, text: payload?.text })),
);

resolver.define('getChecklist', ({ payload, context }) =>
  safely(() => serviceAsUser().getChecklist(issueOf(context).id, payload?.pageId)),
);

resolver.define('setChecklistItem', ({ payload, context }) =>
  safely(() => serviceAsUser().setChecklistItem(issueOf(context).id, payload?.pageId, payload?.itemId, Boolean(payload?.checked))),
);

resolver.define('signOff', ({ payload, context }) =>
  safely(() =>
    serviceAsUser().logDiagnosticSignoff({
      issueKey: issueOf(context).key,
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
