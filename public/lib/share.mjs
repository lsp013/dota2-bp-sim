/* AUTO-GENERATED from src/ by scripts/sync-lib.mjs — do not edit here. */
/**
 * Draft <-> URL hash encoding.
 *
 * A draft is small (at most 5 + 5 picks plus bans) and entirely representable
 * as ids, so a shareable link is just the hash. Keeping the encoding in a pure
 * module makes it testable without a browser, and lets the app treat malformed
 * or hand-edited links as "ignore" rather than throwing.
 *
 * Format (short keys keep the URL readable):
 *   #o=1.2&e=3.4&b=5.6&m=counter
 *
 *   o  our picks
 *   e  enemy picks
 *   b  banned heroes (uncapped in the UI; the parser caps at a sane number)
 *   m  ranking mode; omitted when it is the default
 */

import { MODE_KEYS, DEFAULT_MODE } from './recommend.mjs';

const MAX_TEAM = 5;
/** Far above anything a person will ban by hand, low enough to reject junk. */
const MAX_BAN = 200;

const toIdList = (ids) => (Array.isArray(ids) ? ids : []).filter(Number.isSafeInteger);

/** Encode a draft state into a `#...` fragment (empty string when nothing is set). */
export function encodeDraft({ our = [], enemy = [], ban = [], mode = DEFAULT_MODE } = {}) {
  const parts = [];
  const ids = (list) => toIdList(list).join('.');
  const o = ids(our);
  const e = ids(enemy);
  const b = ids(ban);
  if (o) parts.push(`o=${o}`);
  if (e) parts.push(`e=${e}`);
  if (b) parts.push(`b=${b}`);
  const m = MODE_KEYS.includes(mode) ? mode : DEFAULT_MODE;
  if (m !== DEFAULT_MODE) parts.push(`m=${m}`);
  return parts.length ? `#${parts.join('&')}` : '';
}

function readIds(params, key, max) {
  const raw = params.get(key);
  if (!raw) return [];
  const out = [];
  for (const token of raw.split('.')) {
    if (!/^\d+$/.test(token)) continue;
    const id = Number(token);
    if (!Number.isSafeInteger(id) || id <= 0 || out.includes(id)) continue;
    out.push(id);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Parse a `#...` hash into a draft.
 *
 * Returns null when the hash contains none of the draft keys, so ordinary
 * anchors (or a stale `#section` from somewhere else) are ignored. Invalid ids,
 * duplicate heroes and oversized lists are dropped rather than rejected: a
 * link with one bad token should still restore the rest.
 */
export function parseDraftHash(hash) {
  const raw = String(hash ?? '').replace(/^#/, '');
  if (!raw) return null;

  let params;
  try {
    params = new URLSearchParams(raw);
  } catch {
    return null;
  }
  if (!['o', 'e', 'b', 'm'].some((k) => params.has(k))) return null;

  const ourRaw = readIds(params, 'o', MAX_TEAM);
  const enemyRaw = readIds(params, 'e', MAX_TEAM);
  const banRaw = readIds(params, 'b', MAX_BAN);

  // A hero may live in only one bucket. Picks win over bans, our picks win
  // over enemy picks, matching the order the buckets are displayed.
  const seen = new Set();
  const unique = (list) => list.filter((id) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });

  const our = unique(ourRaw);
  const enemy = unique(enemyRaw);
  const ban = unique(banRaw);

  const requestedMode = params.get('m');
  const mode = MODE_KEYS.includes(requestedMode) ? requestedMode : DEFAULT_MODE;
  return { our, enemy, ban, mode };
}
