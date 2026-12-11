// Left-open state (F2): the pure part. Validation, the stored record, the two comments and the
// reading of a stored value. Nothing here calls Jira or storage.
//
// The app records what a person declared. No text produced here says or implies that an asset is
// in any particular condition beyond that declaration.

export const LABEL_LEFT_OPEN = 'oldhand-left-open';
export const OPEN_STATE_PREFIX = 'open-state:';
export const openStateKey = (issueId) => `${OPEN_STATE_PREFIX}${issueId}`;

export const STATES = [
  { id: 'lockout-applied', label: 'Lockout/tagout still applied' },
  { id: 'disassembled', label: 'Asset disassembled or guards removed' },
  { id: 'tagged-out', label: 'Asset tagged out of service' },
  { id: 'stored-energy', label: 'Stored energy not released' },
  { id: 'other', label: 'Other' },
];
const LABEL_OF = new Map(STATES.map((s) => [s.id, s.label]));

export const NOTE_MAX = 300;
export const NEXT_STEP_MAX = 200;
export const NAME_MAX = 100;
export const REASON_MAX = 300;

export const NO_RECORD_TEXT = 'No left-open state is recorded in Old Hand. This is a record, not an inspection.';
export const UNREAD_TEXT = 'The left-open record could not be read. Check the ticket.';
export const RECORD_AGAIN =
  'The handover note was posted on this ticket, but it could not be saved for the shift handover. Record it again. A second comment is fine; a state missing from the handover is not.';
export const CLEAR_AGAIN =
  'The restored note was posted on this ticket, but the left-open record could not be cleared, so it is still listed. Mark it restored again.';
export const COMMENT_REFUSED = 'Issue not found, or you do not have permission to comment on it. Nothing was recorded.';
export const RECORD_NOTE = 'This is a record of what a person declared, not an inspection.';
export const LABEL_NOTE_ADD = {
  noEdit: 'The handover note was posted and the record saved, but you cannot edit this issue, so the label was not added.',
  refused: 'The handover note was posted and the record saved, but Jira would not accept the label (the Labels field may be missing from this issue\'s screen).',
  failed: 'The handover note was posted and the record saved, but the label could not be added.',
};
export const LABEL_NOTE_REMOVE = {
  noEdit: 'The restored note was posted and the record cleared, but you cannot edit this issue, so the label was not removed.',
  refused: 'The restored note was posted and the record cleared, but Jira would not accept the label change (the Labels field may be missing from this issue\'s screen).',
  failed: 'The restored note was posted and the record cleared, but the label could not be removed.',
};

const squash = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

/** Returns { error } or the cleaned { states, note, nextStep, name }. Over-long text is refused, never cut. */
export function validateOpenState(input) {
  const raw = Array.isArray(input?.states) ? input.states : [];
  const states = [...new Set(raw)];
  if (states.length === 0) return { error: 'Tick at least one state that is being left open' };
  if (!states.every((s) => typeof s === 'string' && LABEL_OF.has(s))) return { error: 'Unknown state' };
  const note = squash(input?.note);
  const nextStep = squash(input?.nextStep);
  const name = squash(input?.name);
  if (!name) return { error: 'Your name is required' };
  if (name.length > NAME_MAX) return { error: `Your name must be at most ${NAME_MAX} characters` };
  if (note.length > NOTE_MAX) return { error: `The note must be at most ${NOTE_MAX} characters` };
  if (nextStep.length > NEXT_STEP_MAX) return { error: `The first thing to do must be at most ${NEXT_STEP_MAX} characters` };
  return { states, note, nextStep, name };
}

/** Returns { error } or { reason }. */
export function validateRestore(input) {
  const reason = squash(input?.reason);
  if (!reason) return { error: 'Say what was done to restore it' };
  if (reason.length > REASON_MAX) return { error: `What was done must be at most ${REASON_MAX} characters` };
  return { reason };
}

export function buildOpenStateRecord({ issueId, issueKey, states, note, nextStep, name, accountId, at }) {
  return { issueId, issueKey, states, note, nextStep, name, accountId, recordedAt: at };
}

/**
 * A stored value as a plain record, or null when it is not one we wrote (so it is reported as
 * could not be read, never as none). Only known states survive.
 */
export function readOpenState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const states = Array.isArray(value.states) ? value.states.filter((s) => LABEL_OF.has(s)) : [];
  const at = Date.parse(value.recordedAt);
  if (states.length === 0 || !Number.isFinite(at) || typeof value.name !== 'string') return null;
  return {
    states,
    stateLabels: states.map((s) => LABEL_OF.get(s)),
    note: typeof value.note === 'string' ? value.note : '',
    nextStep: typeof value.nextStep === 'string' ? value.nextStep : '',
    name: value.name,
    recordedAt: new Date(at).toISOString(),
  };
}

const text = (t, marks) => (marks ? { type: 'text', text: t, marks } : { type: 'text', text: t });
const para = (...content) => ({ type: 'paragraph', content });
const strong = [{ type: 'strong' }];
const heading = () => ({ type: 'heading', attrs: { level: 3 }, content: [text('Old Hand handover note')] });
const footer = () => para(text(`Recorded by Old Hand via issue panel. ${RECORD_NOTE}`, [{ type: 'em' }]));
const by = (accountId) => (accountId ? [para(text('Submitted by: ', strong), { type: 'mention', attrs: { id: accountId } })] : []);

/** The internal comment posted when a state is recorded. record: buildOpenStateRecord(). */
export function buildOpenStateAdf(record) {
  return {
    type: 'doc',
    version: 1,
    content: [
      heading(),
      para(text('Left open', strong)),
      { type: 'bulletList', content: record.states.map((s) => ({ type: 'listItem', content: [para(text(LABEL_OF.get(s)))] })) },
      ...(record.note ? [para(text('Note: ', strong), text(record.note))] : []),
      ...(record.nextStep ? [para(text('First thing to do: ', strong), text(record.nextStep))] : []),
      para(text('Name given: ', strong), text(record.name)),
      para(text('Recorded at (UTC): ', strong), text(record.recordedAt)),
      ...by(record.accountId),
      footer(),
    ],
  };
}

/** The internal comment posted when a state is marked restored. */
export function buildRestoredAdf({ reason, accountId, at }) {
  return {
    type: 'doc',
    version: 1,
    content: [
      heading(),
      para(text('Marked restored', strong)),
      para(text('What was done: ', strong), text(reason)),
      para(text('Recorded at (UTC): ', strong), text(at)),
      ...by(accountId),
      footer(),
    ],
  };
}
