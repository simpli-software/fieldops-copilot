// Deterministic matching utilities for FieldOps Copilot.
// Pure functions only: no Forge APIs, no clock reads, no randomness.
// Everything here is unit tested in test/matcher.test.js.

export const ASSET_PREFIXES = [
  'ASSET', 'UNIT', 'TRUCK', 'BUS', 'VEH', 'TRL', 'EQ', 'GEN', 'PUMP', 'FORK', 'HVAC', 'CMP',
];

const ASSET_RE = new RegExp(`\\b(${ASSET_PREFIXES.join('|')})[-_ ]?#?(\\d{1,6})\\b`, 'i');
const ASSET_ID_STRICT_RE = /^[A-Z]{2,10}-\d{1,6}$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{0,254}-\d{1,10}$/;

export const REPEAT_WINDOW_DAYS = 90;
export const REPEAT_THRESHOLD = 2;
const DAY_MS = 24 * 60 * 60 * 1000;

// Asset types: canonical name -> keywords that identify it in free text.
export const ASSET_TYPES = {
  forklift: ['forklift', 'fork lift', 'lift truck', 'reach truck'],
  generator: ['generator', 'genset', 'gen set'],
  pump: ['pump', 'sump'],
  compressor: ['compressor', 'air compressor'],
  hvac: ['hvac', 'rooftop unit', 'rtu', 'air handler', 'chiller', 'furnace', 'heat pump'],
  reefer: ['reefer', 'refrigeration unit', 'refrigerated trailer'],
  bus: ['bus', 'school bus', 'coach'],
  truck: ['truck', 'tractor', 'box truck', 'semi', 'pickup'],
  excavator: ['excavator', 'backhoe', 'loader', 'skid steer'],
};

// Symptoms: canonical name -> keywords. Order matters: first match wins on ties.
export const SYMPTOMS = {
  overheating: ['overheat', 'overheating', 'running hot', 'high temp', 'coolant temp'],
  'no-start': ["won't start", 'wont start', 'no start', 'no-start', 'fails to start', 'cranks but', 'dead battery'],
  leak: ['leak', 'leaking', 'drip', 'puddle'],
  brakes: ['brake', 'brakes', 'air pressure low', 'abs'],
  hydraulics: ['hydraulic', 'mast drift', 'slow lift', 'lift chain'],
  electrical: ['electrical', 'fuse', 'wiring', 'short', 'no power', 'breaker'],
  vibration: ['vibration', 'vibrating', 'shaking', 'wobble'],
  noise: ['noise', 'grinding', 'squeal', 'knocking', 'rattle'],
  'fault-code': ['fault code', 'dtc', 'check engine', 'error code', 'alarm code'],
  'low-output': ['low pressure', 'not cooling', 'not heating', 'low output', 'weak'],
};

/** First asset ID in the text, normalised to PREFIX-NUMBER, or null. */
export function extractAssetId(...texts) {
  for (const text of texts) {
    if (typeof text !== 'string' || !text) continue;
    const m = text.match(ASSET_RE);
    if (m) return `${m[1].toUpperCase()}-${m[2]}`;
  }
  return null;
}

/** Normalise a user-typed asset ID. Returns null if it is not safe to put in JQL. */
export function normaliseAssetId(input) {
  if (typeof input !== 'string') return null;
  // Whole input must be one asset ID ("unit 12", "BUS #71" and "asset_402" are fine).
  const candidate = input.trim().toUpperCase().replace(/[\s_#-]+/g, '-');
  return ASSET_ID_STRICT_RE.test(candidate) ? candidate : null;
}

export function isValidIssueKey(key) {
  return typeof key === 'string' && ISSUE_KEY_RE.test(key);
}

function firstKeywordMatch(text, table) {
  if (typeof text !== 'string' || !text) return null;
  const lower = text.toLowerCase();
  let best = null;
  for (const [name, words] of Object.entries(table)) {
    for (const w of words) {
      const re = new RegExp(`(^|[^a-z])${escapeRegex(w)}([^a-z]|$)`);
      const m = lower.match(re);
      if (m && (best === null || m.index < best.index)) best = { name, index: m.index };
    }
  }
  return best ? best.name : null;
}

export function inferAssetType(...texts) {
  for (const t of texts) {
    const hit = firstKeywordMatch(t, ASSET_TYPES);
    if (hit) return hit;
  }
  return null;
}

export function inferSymptom(...texts) {
  for (const t of texts) {
    const hit = firstKeywordMatch(t, SYMPTOMS);
    if (hit) return hit;
  }
  return null;
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** JQL that finds every ticket mentioning the asset. Asset ID must already be normalised. */
export function buildAssetJql(assetId) {
  const id = normaliseAssetId(assetId);
  if (!id) throw new Error('Invalid asset ID');
  return `text ~ "\\"${id}\\"" ORDER BY created DESC`;
}

/** Search terms for an asset type + symptom: canonical names plus their keywords, safe for CQL. */
export function sopSearchTerms(assetType, symptom) {
  const terms = new Set();
  const add = (v) => {
    const clean = String(v ?? '').toLowerCase().replace(/[^a-z0-9 -]/g, ' ').replace(/\s+/g, ' ').trim();
    if (clean.length >= 3) terms.add(clean);
  };
  const typeKey = inferAssetType(assetType) ?? assetType;
  const symKey = inferSymptom(symptom) ?? symptom;
  add(typeKey);
  (Object.hasOwn(ASSET_TYPES, typeKey) ? ASSET_TYPES[typeKey] : []).slice(0, 2).forEach(add);
  add(symKey === 'no-start' ? 'start' : symKey);
  (Object.hasOwn(SYMPTOMS, symKey) ? SYMPTOMS[symKey] : []).slice(0, 2).forEach(add);
  return [...terms].slice(0, 8);
}

/** CQL that pulls candidate SOP pages. Ranking happens locally in rankSops. */
export function buildSopCql(assetType, symptom) {
  const terms = sopSearchTerms(assetType, symptom);
  if (terms.length === 0) throw new Error('assetType or symptom is required');
  const clauses = terms.map((t) => `text ~ "${t}"`).join(' OR ');
  return `type = page AND (${clauses})`;
}

/**
 * Deterministic SOP score. Title hits count 5, label hits 4, body hits 1 (capped at 3 per term).
 * Pages labelled "sop" or with SOP/manual/procedure in the title get +3.
 */
export function scoreSop(page, assetType, symptom) {
  const title = (page.title ?? '').toLowerCase();
  const body = htmlToText(page.body ?? '').toLowerCase();
  const labels = (page.labels ?? []).map((l) => String(l).toLowerCase());
  let score = 0;
  for (const term of sopSearchTerms(assetType, symptom)) {
    if (title.includes(term)) score += 5;
    if (labels.some((l) => l.includes(term.replace(/ /g, '-')))) score += 4;
    const hits = body.split(term).length - 1;
    score += Math.min(hits, 3);
  }
  if (labels.includes('sop') || /\b(sop|manual|procedure)\b/.test(title)) score += 3;
  return score;
}

export function rankSops(pages, assetType, symptom, limit = 3) {
  return pages
    .map((p) => ({ ...p, score: scoreSop(p, assetType, symptom) }))
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score || String(a.title).localeCompare(String(b.title)) || String(a.id).localeCompare(String(b.id)))
    .slice(0, limit);
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<(br|\/p|\/li|\/h[1-6]|\/tr|\/div)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTITIES[e])
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

// The captured part number must contain a digit, so prose like "Part No. listed" is ignored.
const PART_RE = /\b(?:P\/N|PN|Part\s*(?:No\.?|Number|#))\s*[:#]?\s*((?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,24})/gi;
const SAFETY_RE = /\b(safety|lockout|tagout|loto|ppe|warning|caution|danger|de-?energi[sz]e|chock|isolate)\b/i;

/** Pull steps, safety items and part numbers out of a Confluence storage-format page. */
export function parseSop(storageHtml) {
  const html = String(storageHtml ?? '');
  // List items under a "Parts"/"Materials" heading are a parts list, not steps.
  const items = [];
  let inPartsSection = false;
  for (const m of html.matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>|<li[^>]*>([\s\S]*?)<\/li>/gi)) {
    if (m[1] !== undefined) {
      inPartsSection = /\b(parts?|materials|consumables)\b/i.test(htmlToText(m[1]));
      continue;
    }
    const t = htmlToText(m[2]).replace(/\s+/g, ' ').trim();
    if (t && !inPartsSection) items.push(t);
  }
  const safety = items.filter((t) => SAFETY_RE.test(t));
  const steps = items.filter((t) => !SAFETY_RE.test(t));
  const text = htmlToText(html);
  const parts = [...new Set([...text.matchAll(PART_RE)].map((m) => m[1].toUpperCase()))];
  // Item ids come from the step text, not its position, so editing or reordering a page
  // never moves a saved tick onto a different step.
  const used = new Set();
  const withId = (kind) => (t) => {
    let id = `${kind}-${hash36(t)}`;
    for (let n = 2; used.has(id); n++) id = `${kind}-${hash36(t)}-${n}`;
    used.add(id);
    return { id, text: t };
  };
  return { safety: safety.map(withId('s')), steps: steps.map(withId('p')), parts };
}

/** FNV-1a 32-bit hash of the normalised text, base 36. Deterministic and short. */
export function hash36(text) {
  let h = 0x811c9dc5;
  for (const ch of String(text).toLowerCase().replace(/\s+/g, ' ').trim()) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/** Plain text from Atlassian Document Format (comments, descriptions). */
export function adfToText(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  const inner = (node.content ?? []).map(adfToText).join('');
  return ['paragraph', 'heading', 'listItem', 'codeBlock'].includes(node.type) ? `${inner}\n` : inner;
}

/**
 * Summarise past tickets for an asset.
 * issues: [{ key, summary, status, created, resolved, comments: [{ author, created, body }] }]
 * nowMs is passed in so the result is deterministic.
 */
export function summariseHistory(issues, nowMs, { currentKey = null, windowDays = REPEAT_WINDOW_DAYS } = {}) {
  const sorted = [...issues].sort((a, b) => Date.parse(b.created) - Date.parse(a.created) || String(a.key).localeCompare(String(b.key)));
  const since = nowMs - windowDays * DAY_MS;
  const recent = sorted.filter((i) => Date.parse(i.created) >= since);
  const past = sorted.filter((i) => i.key !== currentKey);

  let lastNote = null;
  for (const issue of past) {
    const comments = [...(issue.comments ?? [])].sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
    const c = comments.find((x) => (x.body ?? '').trim());
    if (c) {
      lastNote = { issueKey: issue.key, author: c.author ?? 'Unknown', created: c.created, text: c.body.trim().slice(0, 500) };
      break;
    }
  }

  return {
    totalTickets: sorted.length,
    failuresInWindow: recent.length,
    windowDays,
    repeatFailure: recent.length >= REPEAT_THRESHOLD,
    tickets: past.slice(0, 10).map(({ key, summary, status, created, resolved }) => ({ key, summary, status, created, resolved: resolved ?? null })),
    lastTechnicianNote: lastNote,
  };
}

/** Accept an array, a JSON array string, or a comma/newline separated string. */
export function normaliseList(input, { max = 50, maxLen = 200 } = {}) {
  let arr = input;
  if (typeof input === 'string') {
    const s = input.trim();
    if (s.startsWith('[')) {
      try {
        arr = JSON.parse(s);
      } catch {
        arr = s.replace(/^\[/, '').replace(/\]$/, '').split(/[,\n]/);
      }
    } else {
      arr = s.split(/[\n,;]/);
    }
  }
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const v of arr) {
    const t = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= max) break;
  }
  return out;
}
