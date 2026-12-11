// Settings screen back end. Any frontend of the app can call any function on a resolver it is
// wired to, so every function here first proves the caller is a Jira administrator, as that
// user, and refuses otherwise. A refusal never reaches storage. Any failure of the check is a
// refusal too (fail closed), except Forge's consent error, which is rethrown unchanged so the
// user gets the "Allow access" prompt; it never reaches storage either.
import { loadConfig, saveConfig } from './config.js';
import { isConsentError } from './errors.js';
import { createSeeder } from './seed.js';
import { InputError } from './service.js';

const NOT_ADMIN = 'Only Jira administrators can view or change FieldOps Copilot settings.';
const CHECK_FAILED = 'Could not confirm that you are a Jira administrator, so nothing was changed. Try again.';

/**
 * deps: requestJira / requestConfluence (run as the signed-in user), route, storage.
 */
export function createAdminApi({ requestJira, requestConfluence, route, storage }) {
  async function requireAdmin() {
    let granted = false;
    try {
      const res = await requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
      if (res.ok) granted = (await res.json())?.permissions?.ADMINISTER?.havePermission === true;
    } catch (err) {
      if (isConsentError(err)) throw err; // the platform shows the "Allow access" prompt
      console.error(`FieldOps admin check failed: ${err?.name ?? 'Error'}`);
      throw new InputError(CHECK_FAILED);
    }
    if (!granted) throw new InputError(NOT_ADMIN);
  }

  // Can this user's session search Confluence? Status only; the answer is yes or no.
  async function confluenceReachable() {
    try {
      const res = await requestConfluence(route`/wiki/rest/api/content/search?cql=${'type = page'}&limit=1`);
      return res.ok;
    } catch (err) {
      if (isConsentError(err)) throw err;
      return false;
    }
  }

  async function getSettings() {
    await requireAdmin();
    return { config: await loadConfig(storage), setup: { confluenceReachable: await confluenceReachable() } };
  }

  async function saveSettings(input) {
    await requireAdmin();
    const { saved, config, errors } = await saveConfig(storage, input);
    return saved ? { saved: true, config } : { saved: false, errors };
  }

  // Demo data: creates tickets and pages as the admin. Admin-only, so it is on this API alone.
  const seeder = createSeeder({ requestJira, requestConfluence, route, storage });
  async function seedDemo(input) {
    await requireAdmin();
    return seeder.seedDemo(input);
  }

  return { getSettings, saveSettings, seedDemo };
}
