// Privacy filters from docs/design/32 and decision 2026-12-08-obs-record-semantics (point 5):
// emails and secret query strings never leave the browser, while exact shareable world links
// (/r/<ring>/...) are preserved so error reports open in one click.

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const HEX_BYTE = /^[0-9a-f]{2}$/i;
const QUERY = /\?[^\s#'"`)]*/g;
const MAX_MSG = 500;
/** A query string in a stack frame, up to the end of the location. */
const STACK_QUERY = /\?[^\s#'"`)]*/g;
/** The `:line:col` (or `:line`) a frame ends with. */
const LINE_COL = /(:\d+){1,2}$/;
const ORIGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i;
/** Query keys that belong to a canonical world link (docs/design/07-world-addresses.md). */
const WORLD_QUERY_KEYS = new Set([
  't',
  'look',
  'alt',
  'gen',
  'class',
  'radius',
  'width',
  'light',
  'day',
  'g',
  'ocean',
  'star',
  'ends',
  'bands',
  'flags',
]);

/**
 * Redacts literal and percent-encoded email addresses while preserving every unaffected
 * byte (including valid escapes like `%20` / UTF-8 `%E7%95%8C` and malformed `%` sequences)
 * without throwing.
 */
function scrubEmails(s: string): string {
  if (!s.includes('@') && !s.includes('%')) return s;
  if (!s.includes('%')) return s.replace(EMAIL, '<email>');

  let decoded = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (let i = 0; i < s.length; ) {
    if (s.charCodeAt(i) === 37 && i + 2 < s.length) {
      const hex = s.slice(i + 1, i + 3);
      if (HEX_BYTE.test(hex)) {
        const byte = Number.parseInt(hex, 16);
        // Every character in EMAIL is single-byte ASCII (< 0x80). Map non-ASCII bytes to a
        // non-email delimiter so UTF-8 escapes adjacent to an email are never split.
        decoded += byte < 0x80 ? String.fromCharCode(byte) : '\uFFFD';
        starts.push(i);
        ends.push(i + 3);
        i += 3;
        continue;
      }
    }
    decoded += s[i] as string;
    starts.push(i);
    ends.push(i + 1);
    i += 1;
  }

  EMAIL.lastIndex = 0;
  let out = '';
  let cursor = 0;
  let matched = false;
  for (let m = EMAIL.exec(decoded); m !== null; m = EMAIL.exec(decoded)) {
    matched = true;
    const start = starts[m.index] as number;
    const end = ends[m.index + m[0].length - 1] as number;
    out += `${s.slice(cursor, start)}<email>`;
    cursor = end;
  }
  return matched ? out + s.slice(cursor) : s;
}

const MAX_STACK_LINES = 30;
const MAX_STACK_LINE_CHARS = 512;
const URL_USERINFO = /^([a-z][a-z0-9+.-]*:\/\/)[^/?#@\s]+@/i;
/** `scheme://user:pass@` anywhere in a line: stack frames read `at fn (https://…)` or `fn@https://…`. */
const URL_USERINFO_ANY = /([a-z][a-z0-9+.-]*:\/\/)[^/?#@\s()]+@/gi;
const PROTO_REL_ORIGIN = /^\/\/[^/?#]+/;

/** Truncates `s` to at most `max` UTF-16 code units without splitting a surrogate pair. */
function truncateSafe(s: string, max: number): string {
  if (s.length <= max) return s;
  const end =
    max > 0 && s.charCodeAt(max - 1) >= 0xd800 && s.charCodeAt(max - 1) <= 0xdbff ? max - 1 : max;
  return `${s.slice(0, end)}…`;
}

/** Cleans an error message or other free text before it is recorded. */
export function scrubText(s: string): string {
  if (typeof s !== 'string') return '';
  return truncateSafe(scrubEmails(s.replace(QUERY, '?<q>')), MAX_MSG);
}

/**
 * Reduces a URL to origin-relative path without query, so stacks and report sources keep
 * the script or world path while dropping query secrets.
 */
export function scrubUrl(url: string): string {
  if (typeof url !== 'string') return '';
  try {
    const u = new URL(url);
    return scrubText(u.pathname);
  } catch {
    return scrubText(url.replace(URL_USERINFO, '$1'));
  }
}

/**
 * Preserves an exact shareable world link (`/r/...` or `/w/...`) for `ObsContext.address`,
 * keeping only canonical world-address query parameters (`t`, `look`, `alt`, `gen`,
 * overrides, `flags`) while stripping unknown query secrets, fragments, origins and emails.
 * Canonical world links are not length-sliced here so long percent-encoded Unicode names
 * stay valid; network batches already enforce `OBS_MAX_BATCH_BYTES`.
 */
export function scrubContextAddress(address: string): string {
  if (typeof address !== 'string') return '';
  let input = address.trim();
  if (input.length === 0) return '';
  const origin = ORIGIN.exec(input);
  if (origin) input = input.slice(origin[0].length);
  else {
    const protoRel = PROTO_REL_ORIGIN.exec(input);
    if (protoRel) input = input.slice(protoRel[0].length);
  }
  const hash = input.indexOf('#');
  if (hash >= 0) input = input.slice(0, hash);
  const q = input.indexOf('?');
  const rawPath = q >= 0 ? input.slice(0, q) : input;
  const path = rawPath.split('/').map(scrubEmails).join('/');
  if (path.startsWith('/r/') || path.startsWith('/w/')) {
    const kept: string[] = [];
    if (q >= 0) {
      for (const part of input.slice(q + 1).split('&')) {
        if (!part) continue;
        const eq = part.indexOf('=');
        const key = eq >= 0 ? part.slice(0, eq) : part;
        if (!WORLD_QUERY_KEYS.has(key)) continue;
        const cleanVal = eq >= 0 ? scrubEmails(part.slice(eq + 1).replace(QUERY, '?<q>')) : '';
        kept.push(eq >= 0 ? `${key}=${cleanVal}` : key);
      }
    }
    return kept.length > 0 ? `${path}?${kept.join('&')}` : path;
  }
  if (/^seed:[0-9a-f]+(\/|$)/i.test(path)) {
    return path;
  }
  return scrubText(input.replace(URL_USERINFO, '$1'));
}

/** Drops the whole query and keeps only a trailing line and column. */
function dropQuery(q: string): string {
  return LINE_COL.exec(q)?.[0] ?? '';
}

/** Stack traces keep file, line and world paths; emails and query strings go. */
export function scrubStack(stack: string): string {
  if (typeof stack !== 'string') return '';
  return stack
    .split('\n')
    .slice(0, MAX_STACK_LINES)
    .map((line) => {
      const cleaned = scrubEmails(
        line.replace(URL_USERINFO_ANY, '$1').replace(STACK_QUERY, dropQuery),
      );
      return truncateSafe(cleaned, MAX_STACK_LINE_CHARS);
    })
    .join('\n');
}
