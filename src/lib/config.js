// FieldOps Copilot settings: defaults, validation and storage. normaliseConfig is pure.
// The matcher and the service take these values as arguments; nothing else holds settings.

export const CONFIG_KEY = 'config';

export const DEFAULT_CONFIG = Object.freeze({
  assetPrefixes: Object.freeze(['ASSET', 'UNIT', 'TRUCK', 'BUS', 'VEH', 'TRL', 'EQ', 'GEN', 'PUMP', 'FORK', 'HVAC', 'CMP']),
  procedureLabels: Object.freeze(['sop', 'procedure', 'runbook', 'manual', 'checklist', 'maintenance', 'repair', 'work-instruction', 'troubleshooting']),
  procedureSpaceKey: null,
  repeatWindowDays: 90,
  repeatThreshold: 2,
  autoTriage: true,
});

const PREFIX_RE = /^[A-Z]{2,10}$/;
export const LABEL_RE = /^[a-z0-9-]{2,40}$/;
export const SPACE_RE = /^~?[A-Za-z0-9]{1,64}$/;

const copyDefaults = () => ({
  ...DEFAULT_CONFIG,
  assetPrefixes: [...DEFAULT_CONFIG.assetPrefixes],
  procedureLabels: [...DEFAULT_CONFIG.procedureLabels],
});

// A list may arrive as an array (stored) or as typed text separated by commas, spaces or lines.
function toList(v) {
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x.trim() : x));
  if (typeof v === 'string') return v.split(/[\s,;]+/).filter(Boolean);
  return null;
}

function listField(raw, { label, re, min, max, fix, hint }, errors, key) {
  const list = toList(raw);
  if (!list) {
    errors[key] = `${label} must be a list.`;
    return null;
  }
  const items = [...new Set(list.map((x) => (typeof x === 'string' ? fix(x) : x)))];
  const bad = items.find((x) => typeof x !== 'string' || !re.test(x));
  if (bad !== undefined) {
    // Never stringify a non-string entry: its toString may throw.
    errors[key] = `${label}: ${typeof bad === 'string' ? `"${bad.slice(0, 40)}"` : 'an entry'} is not valid. ${hint}`;
    return null;
  }
  if (items.length < min || items.length > max) {
    errors[key] = `${label}: enter ${min} to ${max} entries (you have ${items.length}).`;
    return null;
  }
  return items;
}

function intField(raw, { label, min, max }, errors, key) {
  const n = typeof raw === 'string' && /^\s*\d{1,6}\s*$/.test(raw) ? Number(raw) : raw;
  if (!Number.isInteger(n) || n < min || n > max) {
    errors[key] = `${label} must be a whole number from ${min} to ${max}.`;
    return null;
  }
  return n;
}

/**
 * Validate settings. Pure. Returns { config, errors }: `config` is always complete and safe to
 * use (a missing field takes its default; an invalid one also takes its default and is named in
 * `errors`, keyed by field). Callers that save must refuse when `errors` is not empty.
 */
export function normaliseConfig(input) {
  const out = copyDefaults();
  const errors = {};
  if (input === undefined || input === null) return { config: out, errors };
  if (typeof input !== 'object' || Array.isArray(input)) return { config: out, errors: { config: 'Settings must be an object.' } };
  const has = (k) => input[k] !== undefined;

  if (has('assetPrefixes')) {
    const v = listField(input.assetPrefixes, {
      label: 'Asset prefixes', re: PREFIX_RE, min: 1, max: 30, fix: (s) => s.toUpperCase(),
      hint: 'Use 2 to 10 letters A-Z, for example UNIT.',
    }, errors, 'assetPrefixes');
    if (v) out.assetPrefixes = v;
  }
  if (has('procedureLabels')) {
    const v = listField(input.procedureLabels, {
      label: 'Procedure labels', re: LABEL_RE, min: 1, max: 15, fix: (s) => s.toLowerCase(),
      hint: 'Use 2 to 40 lower-case letters, digits or hyphens, for example work-instruction.',
    }, errors, 'procedureLabels');
    if (v) out.procedureLabels = v;
  }
  if (has('procedureSpaceKey')) {
    const k = input.procedureSpaceKey;
    if (k === null || (typeof k === 'string' && k.trim() === '')) out.procedureSpaceKey = null;
    else if (typeof k === 'string' && SPACE_RE.test(k.trim())) out.procedureSpaceKey = k.trim();
    else errors.procedureSpaceKey = 'Confluence space key must be letters and digits only (up to 64), or empty to search every space.';
  }
  if (has('repeatWindowDays')) {
    const v = intField(input.repeatWindowDays, { label: 'Repeat window (days)', min: 7, max: 365 }, errors, 'repeatWindowDays');
    if (v !== null) out.repeatWindowDays = v;
  }
  if (has('repeatThreshold')) {
    const v = intField(input.repeatThreshold, { label: 'Repeat threshold (tickets)', min: 2, max: 10 }, errors, 'repeatThreshold');
    if (v !== null) out.repeatThreshold = v;
  }
  if (has('autoTriage')) {
    if (typeof input.autoTriage === 'boolean') out.autoTriage = input.autoTriage;
    else errors.autoTriage = 'Automatic triage must be on or off.';
  }
  return { config: out, errors };
}

/** Settings for this invocation. Missing, damaged or unreadable storage gives the defaults. */
export async function loadConfig(storage) {
  try {
    return normaliseConfig(await storage.get(CONFIG_KEY)).config;
  } catch (err) {
    console.error(`FieldOps settings not read: ${err?.name ?? 'Error'}`);
    return normaliseConfig(undefined).config;
  }
}

/** Validate then store. Nothing is written unless every field is valid. */
export async function saveConfig(storage, input) {
  // normaliseConfig(undefined) means "no settings yet"; a save must carry an object.
  const { config, errors } = normaliseConfig(input ?? 'missing');
  if (Object.keys(errors).length > 0) return { saved: false, config, errors };
  await storage.set(CONFIG_KEY, config);
  return { saved: true, config, errors: {} };
}
