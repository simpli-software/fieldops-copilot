// Settings page resolver. Separate from the issue panel resolver on purpose: a resolver
// answers any function key its frontend sends, so admin functions must not live on the panel's.
// Each function runs as the signed-in user and checks for Jira administrator rights first.
import Resolver from '@forge/resolver';
import { adminApiAsUser } from '../lib/forge.js';
import { safely } from '../lib/errors.js';

const resolver = new Resolver();

resolver.define('getSettings', () => safely(() => adminApiAsUser().getSettings()));

resolver.define('saveSettings', ({ payload }) => safely(() => adminApiAsUser().saveSettings(payload?.config)));

resolver.define('seedDemo', ({ payload }) =>
  safely(() => adminApiAsUser().seedDemo({ projectKey: payload?.projectKey, spaceKey: payload?.spaceKey })));

export const handler = resolver.getDefinitions();
