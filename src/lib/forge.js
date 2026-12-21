// Wires the service to Forge.
// - serviceAsUser(): asUser(), so Jira and Confluence enforce the caller's permissions. Used by
//   the panel, and by MCP tools first.
// - serviceAsAppFor(accountId): asApp() with the calling user passed as `actor`, so the service
//   checks that user's permissions itself. Used by MCP tools only when asUser has no consent.
import api, { __getRuntime, route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { createAdminApi } from './admin.js';
import { createAutoTriage } from './auto-triage.js';
import { createFleetApi } from './fleet.js';
import { createService } from './service.js';

const PAGE = 100;

export const storage = {
  get: (key) => kvs.get(key),
  set: (key, value) => kvs.set(key, value),
  delete: (key) => kvs.delete(key),
  async listPrefix(prefix) {
    const out = [];
    let cursor;
    do {
      let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(PAGE);
      if (cursor) q = q.cursor(cursor);
      const page = await q.getMany();
      out.push(...page.results);
      cursor = page.nextCursor;
    } while (cursor && out.length < 1000);
    return out;
  },
};

/**
 * Account id of the user who invoked this function, from the Forge invocation itself:
 * the handler's context.principal, or the runtime record that @forge/api's authorize() uses.
 * Returns null when there is no user (for example an automation-triggered call).
 */
export function invokerAccountId(context) {
  let id = context?.principal?.accountId;
  if (!id) {
    try {
      id = __getRuntime().aaid;
    } catch {
      id = null;
    }
  }
  return typeof id === 'string' && id ? id : null;
}

export function serviceAsUser() {
  const client = api.asUser();
  return createService({
    requestJira: (path, init) => client.requestJira(path, init),
    requestConfluence: (path, init) => client.requestConfluence(path, init),
    route,
    storage,
  });
}

export function serviceAsAppFor(accountId) {
  const client = api.asApp();
  return createService({
    requestJira: (path, init) => client.requestJira(path, init),
    requestConfluence: (path, init) => client.requestConfluence(path, init),
    route,
    storage,
    actor: { accountId },
  });
}

export function adminApiAsUser() {
  const client = api.asUser();
  return createAdminApi({
    requestJira: (path, init) => client.requestJira(path, init),
    requestConfluence: (path, init) => client.requestConfluence(path, init),
    route,
    storage,
  });
}

export function fleetApiAsUser() {
  const client = api.asUser();
  return createFleetApi({
    requestJira: (path, init) => client.requestJira(path, init),
    route,
    storage,
  });
}

// Claims live 30 days. A duplicate delivery of a creation event arrives within minutes, so the
// claim only has to outlive the retry window; the expiry keeps storage from growing for ever.
const CLAIM_TTL = { value: 30, unit: 'DAYS' };

// kvs refuses a FAIL_IF_EXISTS write on an existing key with an API error; its exact status or
// code is not documented (UNVERIFIED without a site), so match the likely ones.
const isKeyExists = (err) => err?.responseDetails?.status === 409 || /exist|conflict/i.test(String(err?.code ?? ''));

/** Atomic claim: true for the one caller that created the key, false if it already existed. */
export async function claimOnce(key) {
  try {
    await kvs.set(key, true, { keyPolicy: 'FAIL_IF_EXISTS', ttl: CLAIM_TTL });
    return true;
  } catch (err) {
    if (isKeyExists(err)) return false;
    throw err;
  }
}

/**
 * The automatic triage note. App mode with NO caller (a product event has no user): it applies
 * its own disclosure rules instead of per-caller checks. Only the issue-created trigger imports
 * this; do not use it from a resolver or an MCP action.
 */
export function autoTriageAsApp() {
  const client = api.asApp();
  return createAutoTriage({
    requestJira: (path, init) => client.requestJira(path, init),
    requestConfluence: (path, init) => client.requestConfluence(path, init),
    route,
    storage,
    claim: claimOnce,
  });
}
