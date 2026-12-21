// Fleet health page resolver. Its own resolver on purpose: a resolver answers any function key its
// frontend sends, so this page must not be able to reach the panel's or the settings page's
// functions. The project comes from the Forge context of the project page, never from the payload.
import Resolver from '@forge/resolver';
import { fleetApiAsUser } from '../lib/forge.js';
import { safely } from '../lib/errors.js';

const resolver = new Resolver();

resolver.define('getFleet', ({ context }) =>
  safely(() => fleetApiAsUser().getFleet({ projectKey: context?.extension?.project?.key })));

export const handler = resolver.getDefinitions();
