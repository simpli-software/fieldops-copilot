import { InputError } from './service.js';

const SAFE_MESSAGE = /^[\w .:-]+ failed with HTTP \d{3}$/;

/**
 * Forge's "the user has not allowed this app yet" error (thrown by asUser() calls). The platform
 * needs it to leave the function unchanged so it can show the user its "Allow access" prompt.
 */
export const isConsentError = (err) => err?.name === 'NEEDS_AUTHENTICATION_ERR';

// Turn thrown errors into a safe result. Input errors are shown to the caller. Anything else
// is logged without payloads (only our own "X failed with HTTP n" text or the error name)
// and returned as a generic failure. A consent error is rethrown untouched (UI resolvers);
// MCP actions pass { rethrowConsent: false } and handle consent themselves.
export async function safely(fn, { rethrowConsent = true } = {}) {
  try {
    return await fn();
  } catch (err) {
    if (rethrowConsent && isConsentError(err)) throw err;
    if (err instanceof InputError) return { error: err.message };
    const msg = typeof err?.message === 'string' && SAFE_MESSAGE.test(err.message) ? err.message : (err?.name ?? 'Error');
    console.error(`FieldOps error: ${msg}`);
    return { error: 'Something went wrong talking to Jira or Confluence. Try again.' };
  }
}
