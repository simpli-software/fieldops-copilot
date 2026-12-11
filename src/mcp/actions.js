// Rovo actions exposed through the rovo:mcp module.
// Forge calls each handler as (payload, context): tool inputs arrive on payload.
//
// Access: every tool first runs as the calling user (asUser), so Jira and Confluence enforce
// that user's permissions. Remote MCP clients can hit a known Forge issue where asUser has no
// consent yet; only then does the tool run as the app, and the service checks the caller's
// permissions itself (fail closed). Identity always comes from the Forge invocation, never
// from tool inputs.
import { invokerAccountId, serviceAsAppFor, serviceAsUser } from '../lib/forge.js';
import { isConsentError, safely } from '../lib/errors.js';
import { InputError } from '../lib/service.js';
import { isValidIssueKey, PROJECT_KEY_RE } from '../lib/matcher.js';

const GRANT_ACCESS =
  'Old Hand cannot act for you from this client yet. Open the Old Hand panel on any Jira issue once, allow access, then try again.';
const PERMISSION_CHECK = /^(Page permission|Permission) check failed/;
const needsConsent = (err) => isConsentError(err) || err?.status === 401;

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
      // The app was refused when checking this user's permissions: neither route works yet.
      // The one-time consent the issue panel asks for fixes the first route. Any other failure
      // (outage, rate limit) is reported as what it is.
      if (PERMISSION_CHECK.test(err?.message ?? '') && (err.status === 401 || err.status === 403)) {
        throw new InputError(GRANT_ACCESS);
      }
      throw err;
    }
  }, { rethrowConsent: false });
}

// Only own properties count: a key that arrives through a prototype is not a supplied key.
const own = (obj, name) => (obj !== null && typeof obj === 'object' && Object.hasOwn(obj, name) ? obj[name] : undefined);

// The issue key is a choice of which issue to read, never an identity: an explicit input wins, and
// otherwise the issue open in the Rovo chat (payload.context.jira.issueKey) is used. An empty explicit key
// counts as not given. Either way it goes
// through the same key check and the same access enforcement in run().
function triageIssueKey(payload) {
  const explicit = own(payload, 'issueKey');
  const key = explicit === undefined || explicit === null || explicit === '' ? own(own(own(payload, 'context'), 'jira'), 'issueKey') : explicit;
  if (key === undefined || key === null || key === '') {
    throw new InputError('No issue key given and no issue is open. Give an issue key such as FLEET-12.');
  }
  if (!isValidIssueKey(key)) throw new InputError('Invalid issue key');
  return key;
}

// Which project to read, never an identity. Same order as triageIssueKey: an explicit projectKey
// wins (an empty one counts as not given), then the project open in the Rovo chat
// (payload.context.jira.projectKey), then the project of the issue open there. Whatever is chosen
// goes through the format check before any call, and through the same access enforcement in run().
function handoverProjectKey(payload) {
  const jira = own(own(payload, 'context'), 'jira');
  const given = (v) => v !== undefined && v !== null && v !== '';
  let key = own(payload, 'projectKey');
  if (!given(key)) key = own(jira, 'projectKey');
  if (!given(key)) {
    const issueKey = own(jira, 'issueKey');
    if (given(issueKey)) {
      if (!isValidIssueKey(issueKey)) throw new InputError('Invalid project key');
      key = issueKey.slice(0, issueKey.lastIndexOf('-'));
    }
  }
  if (!given(key)) throw new InputError('No project key given and no project or issue is open. Give a project key such as FLEET.');
  if (typeof key !== 'string' || !PROJECT_KEY_RE.test(key)) throw new InputError('Invalid project key');
  return key;
}

export const shiftHandover = (payload, context) =>
  run(context, (svc) => svc.getShiftHandover({ projectKey: handoverProjectKey(payload), sinceHours: own(payload, 'sinceHours') }));

export const triageTicket = (payload, context) => run(context, (svc) => svc.triageTicket({ issueKey: triageIssueKey(payload) }));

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
