// Deterministic matching utilities for Old Hand.
// Pure functions only: no Forge APIs, no clock reads, no randomness.
// Everything here is unit tested in test/matcher.test.js.

import { DEFAULT_CONFIG, LABEL_RE, SPACE_RE } from './config.js';

// Settings (asset prefixes, procedure labels, repeat window and threshold) come in as arguments.
// The defaults here only fill an omitted argument; the service always passes the stored settings.
const assetRe = (prefixes) => new RegExp(`\\b(${prefixes.map(escapeRegex).join('|')})[-_ ]?#?(\\d{1,6})\\b`, 'i');
const ASSET_ID_STRICT_RE = /^[A-Z]{2,10}-\d{1,6}$/;
export const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{1,9}$/;
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{0,254}-\d{1,10}$/;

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
  overheating: ['overheat', 'running hot', 'runs hot', 'high temp', 'coolant temp'],
  'no-start': ["won't start", 'wont start', 'no start', 'no-start', 'fails to start', 'cranks but', 'dead battery'],
  leak: ['leak', 'leakage', 'drip', 'puddle', 'seep'],
  brakes: ['brake', 'brakes', 'air pressure low', 'abs'],
  hydraulics: ['hydraulic', 'mast drift', 'slow lift', 'lift chain'],
  electrical: ['electrical', 'fuse', 'wiring', 'short', 'no power', 'breaker'],
  vibration: ['vibration', 'vibrate', 'vibrating', 'shaking', 'wobble'],
  noise: ['noise', 'grinding', 'squeal', 'knocking', 'rattle'],
  'fault-code': ['fault code', 'dtc', 'check engine', 'error code', 'alarm code'],
  'low-output': ['low pressure', 'not cooling', 'not heating', 'low output', 'weak'],
};

/** First asset ID in the text, normalised to PREFIX-NUMBER, or null. */
export function extractAssetId(prefixes, ...texts) {
  const ASSET_RE = assetRe(prefixes ?? DEFAULT_CONFIG.assetPrefixes);
  for (const text of texts) {
    if (typeof text !== 'string' || !text) continue;
    const m = text.match(ASSET_RE);
    if (m) return `${m[1].toUpperCase()}-${m[2]}`;
  }
  return null;
}

/** Every asset ID in the texts, normalised to PREFIX-NUMBER, without repeats. Same matcher as extractAssetId. */
export function extractAssetIds(prefixes, ...texts) {
  const re = new RegExp(assetRe(prefixes ?? DEFAULT_CONFIG.assetPrefixes).source, 'gi');
  const found = new Set();
  for (const text of texts) {
    if (typeof text !== 'string' || !text) continue;
    for (const m of text.matchAll(re)) found.add(`${m[1].toUpperCase()}-${m[2]}`);
  }
  return [...found];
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

// A term matches as a whole word, allowing plain inflections: leak, leaks, leaked, leaking.
// It never matches inside a longer word, so "bus" does not hit "business".
function termRegex(term, flags = '') {
  // "battery" also matches "batteries", "carry" matches "carrying"; everything else takes the plain endings.
  const body = /[^aeiou]y$/.test(term)
    ? `${escapeRegex(term.slice(0, -1))}(?:y|ies|ied|ying)`
    : `${escapeRegex(term)}(?:s|es|ed|ing)?`;
  return new RegExp(`(^|[^a-z0-9])${body}(?![a-z0-9])`, flags);
}

// Apostrophes are dropped on both sides, so "won't start" and "wont start" are the same.
const noApostrophes = (v) => String(v ?? '').replace(/['\u2019]/g, '');

/** How many times a term appears in lower-case text. */
export function countHits(lowerText, term) {
  return (noApostrophes(lowerText).match(termRegex(noApostrophes(term), 'g')) ?? []).length;
}

function firstKeywordMatch(text, table) {
  if (typeof text !== 'string' || !text) return null;
  const lower = text.toLowerCase();
  let best = null;
  for (const [name, words] of Object.entries(table)) {
    for (const w of words) {
      const m = noApostrophes(lower).match(termRegex(noApostrophes(w)));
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

/**
 * JQL that finds tickets about the asset: the tag must be in the summary or description.
 * A passing mention in a comment on another asset's ticket does not count as a failure.
 *
 * With `projectKey` the search is also limited to that project and to issues without a security
 * level (the automatic triage note, which anyone who can see the new ticket can read).
 */
export function buildAssetJql(assetId, projectKey = null) {
  const id = normaliseAssetId(assetId);
  if (!id) throw new Error('Invalid asset ID');
  const tag = `(summary ~ "\\"${id}\\"" OR description ~ "\\"${id}\\"")`;
  if (projectKey === null) return `${tag} ORDER BY created DESC`;
  if (!PROJECT_KEY_RE.test(projectKey)) throw new Error('Invalid project key');
  return `project = "${projectKey}" AND level is EMPTY AND ${tag} ORDER BY created DESC`;
}

const STOPWORDS = new Set([
  'about', 'after', 'again', 'asset', 'been', 'before', 'broken', 'customer', 'down', 'driver', 'during', 'from', 'have', 'help',
  'into', 'issue', 'morning', 'near', 'need', 'needs', 'night', 'operator', 'over', 'please', 'problem', 'report',
  'reported', 'reports', 'route', 'shift', 'that', 'their', 'then', 'there', 'this', 'today', 'under', 'unit',
  'urgent', 'were', 'when', 'will', 'with', 'working', 'yesterday',
]);

const clean = (v) => noApostrophes(v).toLowerCase().replace(/[^a-z0-9 -]/g, ' ').replace(/\s+/g, ' ').trim();

/** Significant words from free text: no asset tags, issue keys, numbers, short or filler words. */
export function keywords(text, max = 6, prefixes = DEFAULT_CONFIG.assetPrefixes) {
  const out = [];
  const stripped = String(text ?? '').replace(new RegExp(assetRe(prefixes).source, 'gi'), ' ').replace(/\b[A-Z][A-Z0-9_]+-\d+\b/g, ' ');
  for (const raw of clean(stripped).split(/[ -]+/)) {
    // Plain plurals are reduced ("brakes" -> "brake", "batteries" -> "battery") so they match
    // either form on a page.
    let w = raw;
    if (raw.length > 4 && !['series', 'species'].includes(raw)) {
      if (/[^aeiou]ies$/.test(raw)) w = `${raw.slice(0, -3)}y`;
      else if (/[^sui]s$/.test(raw)) w = raw.slice(0, -1);
    }
    if (w.length >= 4 && !/^\d+$/.test(w) && !STOPWORDS.has(w) && !out.includes(w)) out.push(w);
    if (out.length >= max) break;
  }
  return out;
}

// Words a procedure must contain for a symptom, where the canonical name is too loose.
// "start" alone appears in almost every procedure, so no-start needs the whole phrase.
const SYMPTOM_SOP_TERMS = {
  'no-start': ['no start', 'no-start', 'not start', 'wont start', 'fails to start', 'cranks'],
};

/**
 * What to look for in a procedure page.
 * - typeTerms / symptomTerms: from the known tables when the input matches one, otherwise the
 *   significant words of the input, so any industry's wording works.
 * - contextTerms: when only one of type and symptom is known, the rest of the ticket's own
 *   words. The page must mention at least one, so "truck transmission slipping" is never
 *   answered with a truck brake procedure. If the ticket has no other words ("Forklift not
 *   working"), requireContext stays set and nothing is offered: any pick would be a guess.
 * - keywordTerms: when neither is known; taken from the ticket text.
 */
export function sopQuery({ assetType, symptom, text, assetPrefixes } = {}) {
  // Accept a canonical name ("fault-code") as well as free text ("check engine light").
  const canon = (table, v) => (typeof v === 'string' && Object.hasOwn(table, v.trim().toLowerCase()) ? v.trim().toLowerCase() : null);
  const typeKey = canon(ASSET_TYPES, assetType) ?? inferAssetType(assetType);
  const symKey = canon(SYMPTOMS, symptom) ?? inferSymptom(symptom);
  const typeTerms = typeKey ? [typeKey, ...ASSET_TYPES[typeKey].slice(0, 2)] : keywords(assetType, 3, assetPrefixes);
  const symptomTerms = symKey
    ? SYMPTOM_SOP_TERMS[symKey] ?? [symKey.replace(/-/g, ' '), ...SYMPTOMS[symKey].slice(0, 2)]
    : keywords(symptom, 4, assetPrefixes);
  const uniq = (arr) => [...new Set(arr.map(clean).filter((t) => t.length >= 3))];
  const q = { typeTerms: uniq(typeTerms), symptomTerms: uniq(symptomTerms), contextTerms: [], keywordTerms: [], requireContext: false };

  // The ticket's words that the type and symptom terms do not already cover.
  const known = [...q.typeTerms, ...q.symptomTerms, ...(typeKey ? ASSET_TYPES[typeKey] : []), ...(symKey ? SYMPTOMS[symKey] : [])];
  const rest = keywords(text, 8, assetPrefixes).filter((w) => !known.some((t) => countHits(w, t) > 0 || countHits(t, w) > 0)).slice(0, 6);
  const haveType = q.typeTerms.length > 0;
  const haveSymptom = q.symptomTerms.length > 0;
  if (!haveType && !haveSymptom) q.keywordTerms = rest;
  else if (haveType !== haveSymptom && String(text ?? '').trim()) {
    q.contextTerms = rest;
    q.requireContext = true;
  }
  return q;
}

const PROCEDURE_TITLE_WORDS = ['sop', 'procedure', 'runbook', 'manual', 'checklist', 'maintenance', 'repair', 'troubleshooting'];
const PROCEDURE_TITLE_RE = /\b(sop|procedures?|runbook|manual|checklist|maintenance|repair|work instructions?|troubleshooting)\b/i;

/** Only pages that look like procedures can be offered as a repair SOP. */
export function isProcedurePage(page, procedureLabels = DEFAULT_CONFIG.procedureLabels) {
  const labels = (page.labels ?? []).map((l) => String(l).toLowerCase());
  return labels.some((l) => procedureLabels.includes(l)) || PROCEDURE_TITLE_RE.test(page.title ?? '');
}

/**
 * CQL that pulls candidate procedure pages. Final filtering and ranking happen locally.
 * Labels and the space key are validated by normaliseConfig (letters, digits, hyphen, ~), so
 * they cannot break out of the quotes; they are still checked here.
 */
export function buildSopCql(query, { procedureLabels = DEFAULT_CONFIG.procedureLabels, procedureSpaceKey = null } = {}) {
  if (!procedureLabels.every((l) => LABEL_RE.test(l))) throw new Error('Invalid procedure label');
  if (procedureSpaceKey !== null && !SPACE_RE.test(procedureSpaceKey)) throw new Error('Invalid space key');
  const terms = [...query.typeTerms, ...query.symptomTerms, ...query.contextTerms, ...query.keywordTerms].slice(0, 14);
  if (terms.length === 0) throw new Error('Nothing to search for');
  const looksLikeProcedure = [
    `label in (${procedureLabels.map((l) => `"${l}"`).join(', ')})`,
    ...PROCEDURE_TITLE_WORDS.map((w) => `title ~ "${w}"`),
  ].join(' OR ');
  const space = procedureSpaceKey ? ` AND space = "${procedureSpaceKey}"` : '';
  return `type = page${space} AND (${looksLikeProcedure}) AND (${terms.map((t) => `text ~ "${t}"`).join(' OR ')})`;
}

function groupScore(page, terms) {
  let score = 0;
  let distinct = 0;
  let titleHit = false;
  for (const term of terms) {
    const inTitle = countHits(page.title, term) > 0;
    const inLabel = page.labels.some((l) => l === term.replace(/ /g, '-') || countHits(l.replace(/-/g, ' '), term) > 0);
    const inBody = Math.min(countHits(page.body, term), 3);
    const s = (inTitle ? 5 : 0) + (inLabel ? 4 : 0) + inBody;
    if (s > 0) distinct += 1;
    if (inTitle) titleHit = true;
    score += s;
  }
  return { score, distinct, titleHit };
}

/**
 * Deterministic relevance score; 0 means "do not offer this page".
 * Per term: title hit 5, label hit 4, body hits 1 each (max 3).
 * A wrong procedure is worse than none, so:
 * - the page must look like a procedure (label or title);
 * - when the asset type is known, the page must mention it;
 * - when the symptom is known, the page must mention it;
 * - when a ticket gives only one of the two, the page must also mention one of the ticket's
 *   other words, and a ticket with no other words gets nothing;
 * - with only free-text keywords, it needs a title hit or two different keywords.
 */
export function scoreSop(page, query, procedureLabels = DEFAULT_CONFIG.procedureLabels) {
  if (!isProcedurePage(page, procedureLabels)) return 0;
  const p = {
    title: (page.title ?? '').toLowerCase(),
    body: htmlToText(page.body ?? '').toLowerCase(),
    labels: (page.labels ?? []).map((l) => String(l).toLowerCase()),
  };
  const type = groupScore(p, query.typeTerms);
  const symptom = groupScore(p, query.symptomTerms);
  const context = groupScore(p, query.contextTerms);
  const kw = groupScore(p, query.keywordTerms);
  if (query.typeTerms.length && type.score === 0) return 0;
  if (query.symptomTerms.length && symptom.score === 0) return 0;
  if (query.requireContext && context.score === 0) return 0;
  if (query.keywordTerms.length && !(kw.titleHit || kw.distinct >= 2)) return 0;
  return type.score + symptom.score + context.score + kw.score;
}

export function rankSops(pages, query, limit = 3, procedureLabels = DEFAULT_CONFIG.procedureLabels) {
  return pages
    .map((p) => ({ ...p, score: scoreSop(p, query, procedureLabels) }))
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
  // A mention carries its display text (for example "@Ana Lee") in attrs.text.
  if (node.type === 'mention') return typeof node.attrs?.text === 'string' ? node.attrs.text : '';
  const inner = (node.content ?? []).map(adfToText).join('');
  return ['paragraph', 'heading', 'listItem', 'codeBlock'].includes(node.type) ? `${inner}\n` : inner;
}

/**
 * Summarise past tickets for an asset.
 * issues: [{ key, summary, status, created, resolved, comments: [{ author, created, body }] }]
 * nowMs is passed in so the result is deterministic.
 */
export function summariseHistory(issues, nowMs, { currentKey = null, windowDays = DEFAULT_CONFIG.repeatWindowDays, threshold = DEFAULT_CONFIG.repeatThreshold } = {}) {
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
    repeatFailure: recent.length >= threshold,
    tickets: past.slice(0, 10).map(({ key, summary, status, created, resolved }) => ({ key, summary, status, created, resolved: resolved ?? null })),
    lastTechnicianNote: lastNote,
  };
}

/**
 * Mean days between tickets, from ticket created dates in any order. Needs two valid dates;
 * otherwise null. It is the span from the first to the last ticket divided by the gaps, so
 * same-day tickets give a small number (never a division by zero).
 */
export function meanDaysBetween(createdDates) {
  const times = (createdDates ?? []).map((d) => Date.parse(d)).filter(Number.isFinite).sort((a, b) => a - b);
  if (times.length < 2) return null;
  return (times[times.length - 1] - times[0]) / (times.length - 1) / DAY_MS;
}

/**
 * "about N days between tickets (from T tickets)", or null without a figure. Under a day it says
 * so instead of "0 days". The ticket count is added when given, so the figure is not overstated.
 */
export function describeTicketInterval(days, tickets = null) {
  if (days === null || days === undefined || !Number.isFinite(days)) return null;
  const basis = Number.isSafeInteger(tickets) && tickets > 0 ? ` (from ${tickets} ticket${tickets === 1 ? '' : 's'})` : '';
  if (days < 1) return `less than a day between tickets${basis}`;
  const n = Math.round(days);
  return `about ${n} day${n === 1 ? '' : 's'} between tickets${basis}`;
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
