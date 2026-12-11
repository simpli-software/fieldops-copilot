// Shift handover (F1): the pure part. Nothing here calls Jira or storage; the service reads the
// data as the caller and passes it in. Nothing is stored: a handover is computed from live state.
//
// The result is a brief in a fixed order. Ticket descriptions are read only to find asset tags and
// are never returned; comments and procedure titles are never read. Free text (summaries, parts)
// is returned as data and never used to choose the first thing to do.
import { HttpError } from './http.js';
import { adfToText, extractAssetIds, isValidIssueKey, normaliseList } from './matcher.js';
import { LABEL_LEFT_OPEN, readOpenState } from './open-state.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const ID_RE = /^\d{1,18}$/;

export const LIST_CAP = 20;
export const ASSETS_PER_TICKET = 5;
export const APP_MODE_NOTE = 'Read through the app on your behalf: lists may be incomplete.';
export const SUMMARY_MAX = 120;
export const SINCE_DEFAULT = 12;
export const SINCE_MIN = 1;
export const SINCE_MAX = 72;
export const SIGNOFF_CHECK_MAX = 40;
export const UNREAD = 'could not be read';
export const NOT_CHECKED = 'not checked';
export const NO_PROJECT = 'Project not found, or you do not have permission to view it';
const NOTHING_TRACKED = 'Nothing open that Old Hand tracks.';
const EMPTY_TEXT = (key) =>
  `No open tickets were found in ${key}. To try Old Hand on sample tickets, open the Old Hand settings page in Jira administration and choose Load demo data.`;

const ms = (iso) => Date.parse(iso);
const byCreatedThenKey = (a, b) => ms(a.created) - ms(b.created) || String(a.key).localeCompare(String(b.key));

/** Whole hours from 1 to 72. A number or a digit string; anything else is the default. */
export function normaliseSinceHours(raw) {
  const n = typeof raw === 'string' && /^\s*\d{1,3}\s*$/.test(raw) ? Number(raw) : raw;
  return Number.isInteger(n) && n >= SINCE_MIN && n <= SINCE_MAX ? n : SINCE_DEFAULT;
}

/**
 * One search hit as a plain record. A hit without a numeric id, a valid key, a created date or its
 * fields (with the project) is a failed read and throws 502, never a skipped row. A hit from another project
 * is dropped (null). The description is turned into asset tags here and goes no further.
 */
export function normaliseIssue(raw, projectKey, prefixes) {
  const f = raw?.fields;
  const id = String(raw?.id ?? '');
  if (!ID_RE.test(id) || !isValidIssueKey(raw?.key) || typeof f?.project?.key !== 'string' || !Number.isFinite(ms(f.created))) throw new HttpError('Jira search', 502);
  if (f.project.key !== projectKey) return null;
  const summary = String(f.summary ?? '').replace(/\s+/g, ' ').trim();
  return {
    id,
    key: raw.key,
    summary: summary.slice(0, SUMMARY_MAX),
    assets: extractAssetIds(prefixes, summary, adfToText(f.description)), // full set: the repeat count needs it
    status: f.status?.name ?? 'Unknown',
    assignee: f.assignee?.displayName ?? null,
    created: f.created,
    resolved: f.resolutiondate ?? null,
    labelled: Array.isArray(f.labels) && f.labels.includes(LABEL_LEFT_OPEN),
  };
}

/** The open tickets whose sign-off records are read: the oldest ones, at most 40. */
export function signoffTargets(openIssues) {
  return [...openIssues].sort(byCreatedThenKey).slice(0, SIGNOFF_CHECK_MAX).map((i) => i.id);
}

// entry: undefined (never read), { ok: false } (read failed) or { ok: true, value } (stored value).
// Returns 'yes', 'no', or null when it cannot be told (never read, failed, or a value we do not understand).
function signoffOf(entry) {
  if (!entry?.ok) return null;
  const v = entry.value;
  if (v === undefined || v === null || (Array.isArray(v) && v.length === 0)) return { state: 'no' };
  if (Array.isArray(v) && v[0] && typeof v[0] === 'object') return { state: 'yes', latest: v[0] };
  return null;
}

const LABEL_ONLY = `The ticket has the label ${LABEL_LEFT_OPEN}, but Old Hand holds no record of which states were declared. Check the ticket.`;
const LEFT_OPEN_TITLE = 'Left open';

/**
 * Rows for the "Left open" section. leftOpen: {
 *   issues: every issue the caller may see that a record could belong to (the two lists plus the confirmed ones)
 *   records: Map(issueId -> { ok, value })   what storage held (value undefined: nothing stored)
 *   incomplete: true when a read that could hide a state failed
 * }
 * A record counts only for an issue in `issues`, so one on an issue the caller cannot see is dropped
 * here, whatever storage returned. The live key is shown, never the stored one. A record that is
 * there but cannot be read is a row saying so, never dropped. A ticket closed without clearing its
 * state is listed like any other.
 */
function leftOpenRows({ issues, records }) {
  const rows = [];
  for (const i of issues) {
    const rec = records.get(i.id);
    const has = rec && (!rec.ok || (rec.value !== undefined && rec.value !== null));
    if (!has && !i.labelled) continue;
    const base = { key: i.key, status: i.status, closed: Boolean(i.resolved) };
    if (!has) rows.push({ ...base, recorded: false, text: LABEL_ONLY });
    else {
      const state = rec.ok ? readOpenState(rec.value) : null;
      if (!state) rows.push({ ...base, recorded: false, unreadable: true, text: UNREAD });
      else rows.push({ ...base, recorded: true, states: state.stateLabels, note: state.note, nextStep: state.nextStep, recordedBy: state.name, recordedAt: state.recordedAt });
    }
  }
  return rows.sort((a, b) => String(a.recordedAt ?? '').localeCompare(String(b.recordedAt ?? '')) || a.key.localeCompare(b.key));
}

const section = (title, items, extra = {}) => ({ title, items: items.slice(0, LIST_CAP), more: Math.max(0, items.length - LIST_CAP), ...extra });
const unreadSection = (title) => ({ title, error: UNREAD });

/**
 * input: {
 *   projectKey, nowMs, sinceHours (already normalised),
 *   config: { repeatWindowDays, repeatThreshold },
 *   open: { issues, truncated }      open tickets, the caller's list
 *   window: { issues, truncated }    tickets created in the repeat window, the caller's list
 *   appMode: true when read as the app: a fixed "may be incomplete" note replaces the cut-off flags,
 *            which would count tickets the caller cannot see
 *   signoffs: Map(issueId -> entry)  see signoffOf; only for ids from signoffTargets
 * }
 */
export function buildHandover({ projectKey, nowMs, sinceHours, config, open, window, signoffs, appMode = false, leftOpen = { issues: [], records: new Map(), incomplete: false } }) {
  const computedAt = new Date(nowMs).toISOString();
  const head = {
    projectKey,
    computedAt,
    notice: `This is the record as of ${computedAt}. Check the machine and the ticket before acting.`,
    ...(appMode && { note: APP_MODE_NOTE }),
  };
  const leftRows = leftOpenRows(leftOpen);
  if (open.issues.length === 0 && window.issues.length === 0 && leftRows.length === 0 && !leftOpen.incomplete) return { ...head, empty: true, text: EMPTY_TEXT(projectKey) };

  const leftNote = leftOpen.incomplete ? 'Some records could not be read, so this list may be incomplete.' : null;
  const leftOpenSection = leftRows.length === 0 && leftOpen.incomplete
    ? unreadSection(LEFT_OPEN_TITLE)
    : section(LEFT_OPEN_TITLE, leftRows, {
      rule: 'Each is what a person declared when they recorded it. This is a record, not an inspection.',
      ...(leftNote && { note: leftNote }),
      ...(leftRows.length === 0 && { text: 'No left-open state is recorded in Old Hand. This is a record, not an inspection.' }),
    });

  // As the app these flags would count tickets the caller cannot see: never shown.
  const cutO = !appMode && Boolean(open.truncated);
  const cutW = !appMode && Boolean(window.truncated);
  const openIssues = [...open.issues].sort(byCreatedThenKey);
  const signoff = new Map(openIssues.map((i) => [i.id, signoffOf(signoffs.get(i.id))]));
  const stateOf = (i) => signoff.get(i.id)?.state ?? NOT_CHECKED;

  // Repeat failures: tickets in the window per asset tag, only for assets that have an open ticket.
  const since = nowMs - config.repeatWindowDays * DAY_MS;
  const inWindow = new Map();
  for (const t of window.issues) {
    if (!(ms(t.created) >= since)) continue;
    for (const tag of t.assets) inWindow.set(tag, (inWindow.get(tag) ?? 0) + 1);
  }
  const repeatRows = [...inWindow]
    .filter(([tag, n]) => n >= config.repeatThreshold && openIssues.some((i) => i.assets.includes(tag)))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([assetId, ticketsInWindow]) => {
      const keys = openIssues.filter((i) => i.assets.includes(assetId)).map((i) => i.key);
      return { assetId, ticketsInWindow, openKeys: keys.slice(0, LIST_CAP), openKeysMore: Math.max(0, keys.length - LIST_CAP) };
    });
  const repeatFailures = section('Repeat failures (the two-strike rule)', repeatRows, {
    rule: `An asset with ${config.repeatThreshold} or more tickets in the last ${config.repeatWindowDays} days that still has an open ticket.`,
    ...(cutW && { note: 'Only the newest 100 tickets in that window were read, so a repeat failure may be missing.' }),
  });

  // Waiting on parts: the latest sign-off on an open ticket asked for parts.
  const targets = signoffTargets(openIssues);
  const readFailed = targets.some((id) => signoff.get(id) === null);
  const partRows = readFailed
    ? []
    : openIssues
        .filter((i) => signoff.get(i.id)?.state === 'yes')
        .map((i) => {
          const { latest } = signoff.get(i.id);
          const parts = normaliseList(latest.partsNeeded, { max: 10, maxLen: 100 });
          const at = ms(latest.signedAt);
          return parts.length && Number.isFinite(at) ? { key: i.key, parts, signedAt: new Date(at).toISOString() } : null;
        })
        .filter(Boolean);
  const waitingOnParts = readFailed
    ? unreadSection('Waiting on parts')
    : section('Waiting on parts', partRows, openIssues.length > SIGNOFF_CHECK_MAX ? { note: `Sign-offs were checked on the ${SIGNOFF_CHECK_MAX} oldest open tickets only.` } : {});

  const inFlight = section('In flight', openIssues.map((i) => ({
    key: i.key, summary: i.summary, assets: i.assets.slice(0, ASSETS_PER_TICKET), assetsMore: Math.max(0, i.assets.length - ASSETS_PER_TICKET), status: i.status, assignee: i.assignee, signedOff: stateOf(i),
  })), cutO ? { note: 'Only the newest 100 open tickets were read.' } : {});

  // Since last shift: created or resolved inside the window, from both lists.
  const cutoff = nowMs - sinceHours * HOUR_MS;
  const seen = new Map([...open.issues, ...window.issues].map((i) => [i.id, i]));
  const recent = [...seen.values()]
    .map((i) => {
      const happened = [];
      if (ms(i.created) >= cutoff) happened.push('created');
      if (i.resolved && ms(i.resolved) >= cutoff) happened.push('resolved');
      if (!happened.length) return null;
      const at = Math.max(...[i.created, i.resolved].filter((d) => d && ms(d) >= cutoff).map(ms));
      return { key: i.key, summary: i.summary, happened, at: new Date(at).toISOString() };
    })
    .filter(Boolean)
    .sort((a, b) => ms(b.at) - ms(a.at) || a.key.localeCompare(b.key));
  const sinceLastShift = section(`Since last shift (${sinceHours} hours)`, recent, cutO || cutW ? { note: 'Some tickets were not read, so this list may be incomplete.' } : {});

  return {
    ...head,
    sinceHours,
    leftOpen: leftOpenSection,
    repeatFailures,
    waitingOnParts,
    inFlight,
    sinceLastShift,
    firstThing: firstThing({ leftRows, leftUnread: Boolean(leftOpenSection.error), repeatRows, openIssues, stateOf, windowDays: config.repeatWindowDays }),
    ...(!appMode && { truncated: { open: cutO, window: cutW } }),
  };
}

// One ticket and one reason, from counts, dates and sign-off state only. Never from text.
function firstThing({ leftRows, leftUnread, repeatRows, openIssues, stateOf, windowDays }) {
  if (leftRows.length) {
    const { key, recordedAt } = leftRows[0];
    return { key, reason: `${key} has a left-open state that is not marked restored${recordedAt ? ` (recorded ${recordedAt.slice(0, 10)})` : ''}. Read the ticket first.` };
  }
  if (repeatRows.length) {
    const { assetId, ticketsInWindow, openKeys } = repeatRows[0];
    return { key: openKeys[0], reason: `${openKeys[0]} is open on ${assetId}, which has ${ticketsInWindow} tickets in the last ${windowDays} days.` };
  }
  // Oldest first, and stop at the first ticket whose sign-off is unknown: a newer ticket must not be
  // named "the oldest with no sign-off" when an older one could not be checked.
  for (const i of openIssues) {
    const state = stateOf(i);
    if (state === 'no') return { key: i.key, reason: `${i.key} is the oldest open ticket with no sign-off recorded.` };
    if (state === NOT_CHECKED) {
      const unknown = openIssues.filter((t) => stateOf(t) === NOT_CHECKED).length;
      return { key: null, reason: `Nothing could be chosen: the sign-off record was not checked on ${unknown} open ticket${unknown === 1 ? '' : 's'}.` };
    }
  }
  if (leftUnread) return { key: null, reason: 'Nothing could be chosen: the left-open records could not be read.' };
  return { key: null, reason: NOTHING_TRACKED };
}
