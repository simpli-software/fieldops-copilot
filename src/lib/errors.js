import { InputError } from './service.js';

const SAFE_MESSAGE = /^[\w .:-]+ failed with HTTP \d{3}$/;

// Turn thrown errors into a safe result. Input errors are shown to the caller. Anything else
// is logged without payloads (only our own "X failed with HTTP n" text or the error name)
// and returned as a generic failure.
export async function safely(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof InputError) return { error: err.message };
    const msg = typeof err?.message === 'string' && SAFE_MESSAGE.test(err.message) ? err.message : (err?.name ?? 'Error');
    console.error(`FieldOps error: ${msg}`);
    return { error: 'Something went wrong talking to Jira or Confluence. Try again.' };
  }
}
