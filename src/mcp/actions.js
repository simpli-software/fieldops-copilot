// Rovo actions exposed through the rovo:mcp module.
// Forge calls each handler as (payload, context): inputs arrive on payload, and
// context.principal.accountId is the user who invoked the tool. Calls with no user are refused.
import { serviceAsAppFor } from '../lib/forge.js';
import { safely } from '../lib/errors.js';
import { InputError } from '../lib/service.js';

function callerOf(context) {
  const id = context?.principal?.accountId;
  if (typeof id !== 'string' || !id) throw new InputError('This tool needs a signed-in Atlassian user');
  return id;
}

export const getAssetHistory = (payload, context) =>
  safely(() => serviceAsAppFor(callerOf(context)).getAssetHistory({ assetId: payload?.assetId, currentKey: payload?.issueKey ?? null }));

export const findRepairSop = (payload, context) =>
  safely(() => serviceAsAppFor(callerOf(context)).findRepairSop({ assetType: payload?.assetType, symptom: payload?.symptom }));

export const logDiagnosticSignoff = (payload, context) =>
  safely(() =>
    serviceAsAppFor(callerOf(context)).logDiagnosticSignoff({
      issueKey: payload?.issueKey,
      technician: payload?.technician,
      completedSteps: payload?.completedSteps,
      partsNeeded: payload?.partsNeeded,
      source: 'mcp',
    }),
  );
