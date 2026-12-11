// Wires the service to Forge. asApp() for MCP (no per-user consent prompt for remote MCP
// clients), asUser() for the issue panel so users only see what Jira already lets them see.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { createService } from './service.js';

export function serviceAs(mode) {
  const client = mode === 'user' ? api.asUser() : api.asApp();
  return createService({
    requestJira: (path, init) => client.requestJira(path, init),
    requestConfluence: (path, init) => client.requestConfluence(path, init),
    route,
    storage: kvs,
  });
}
