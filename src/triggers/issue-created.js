// Runs when a Jira issue is created (avi:jira:created:issue). Posts the automatic triage note.
// There is no user: it runs as the app, and never throws (a failure must not trigger a retry).
import { autoTriageAsApp } from '../lib/forge.js';

export async function handler(event) {
  try {
    return await autoTriageAsApp()(event);
  } catch (err) {
    console.error(`FieldOps auto-triage stopped: ${err?.name ?? 'Error'}`);
    return { posted: false, reason: 'error' };
  }
}
