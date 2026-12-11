// Wires the service to Forge.
// - serviceAsUser(): asUser(), so Jira and Confluence enforce the caller's permissions. Used by
//   the panel, and by MCP tools first.
// - serviceAsAppFor(accountId): asApp() with the calling user passed as `actor`, so the service
//   checks that user's permissions itself. Used by MCP tools only when asUser has no consent.
import api, { __getRuntime, route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { createAdminApi } from './admin.js';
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
