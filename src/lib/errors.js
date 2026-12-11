import { InputError } from './service.js';

// Turn thrown errors into a safe result. Input errors are shown; anything else is logged
// by status/message only (no payloads) and returned as a generic failure.
export async function safely(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof InputError) return { error: err.message };
    console.error(`FieldOps error: ${err?.message ?? 'unknown'}`);
    return { error: 'Something went wrong talking to Jira or Confluence. Try again.' };
  }
}
