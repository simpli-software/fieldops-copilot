// Wires the service to Forge.
// - Panel: asUser(), so users only see what Jira and Confluence already let them see.
// - MCP: asApp() (remote MCP clients cannot complete asUser consent), with the calling user
//   passed as `actor` so the service checks that user's permissions itself.
import api, { route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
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
