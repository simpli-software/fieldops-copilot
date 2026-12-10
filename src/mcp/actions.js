// Rovo actions exposed through the rovo:mcp module.
// Forge calls each handler as (payload, context): tool inputs arrive on payload.
//
// Access: every tool first runs as the calling user (asUser), so Jira and Confluence enforce
// that user's permissions. Remote MCP clients can hit a known Forge issue where asUser has no
// consent yet; only then does the tool run as the app, and the service checks the caller's
// permissions itself (fail closed). Identity always comes from the Forge invocation, never
// from tool inputs.
import { invokerAccountId, serviceAsAppFor, serviceAsUser } from '../lib/forge.js';
import { safely } from '../lib/errors.js';
import { InputError } from '../lib/service.js';

const GRANT_ACCESS =
  'FieldOps Copilot cannot act for you from this client yet. Open the FieldOps Copilot panel on any Jira issue once, allow access, then try again.';
const needsConsent = (err) => err?.name === 'NEEDS_AUTHENTICATION_ERR' || err?.status === 401;

function run(context, fn) {
  return safely(async () => {
    const caller = invokerAccountId(context);
    try {
      return await fn(serviceAsUser(), caller);
    } catch (err) {
      if (!needsConsent(err)) throw err;
    }
    if (!caller) throw new InputError('This tool needs a signed-in Atlassian user');
    try {
      return await fn(serviceAsAppFor(caller), caller);
    } catch (err) {
      if (err instanceof InputError) throw err;
      // Neither route worked. The one-time consent the issue panel asks for fixes the first.
      console.error(`FieldOps MCP fallback failed: ${err?.status ?? err?.name ?? 'Error'}`);
      throw new InputError(GRANT_ACCESS);
    }
  });
}

export const triageTicket = (payload, context) => run(context, (svc) => svc.triageTicket({ issueKey: payload?.issueKey }));

export const getAssetHistory = (payload, context) =>
  run(context, (svc) => svc.getAssetHistory({ assetId: payload?.assetId, currentKey: payload?.issueKey ?? null }));

export const findRepairSop = (payload, context) =>
  run(context, (svc) => svc.findRepairSop({ assetType: payload?.assetType, symptom: payload?.symptom }));

export const logDiagnosticSignoff = (payload, context) =>
  run(context, (svc, caller) =>
    svc.logDiagnosticSignoff({
      issueKey: payload?.issueKey,
      technician: payload?.technician,
      completedSteps: payload?.completedSteps,
      partsNeeded: payload?.partsNeeded,
      source: 'mcp',
      actorAccountId: caller,
    }),
  );
