// Privacy filters from docs/design/32 and decision 2026-12-08-obs-record-semantics (point 5):
// emails and secret query strings never leave the browser, while exact shareable world links
// (/r/<ring>/...) are preserved so error reports open in one click.

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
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
  'flags',
]);

/** Cleans an error message or other free text before it is recorded. */
export function scrubText(s: string): string {
  let out = s.replace(EMAIL, '<email>').replace(QUERY, '?<q>');
  if (out.length > MAX_MSG) out = `${out.slice(0, MAX_MSG)}…`;
  return out;
}

/**
 * Reduces a URL to origin-relative path without query, so stacks and report sources keep
 * the script or world path while dropping query secrets.
 */
export function scrubUrl(url: string): string {
  try {
    const u = new URL(url);
    return scrubText(u.pathname);
  } catch {
    return scrubText(url);
  }
}

/**
 * Preserves an exact shareable world link (`/r/...` or `/w/...`) for `ObsContext.address`,
 * keeping only canonical world-address query parameters (`t`, `look`, `alt`, `gen`,
 * overrides, `flags`) while stripping unknown query secrets, fragments, origins and emails.
 */
export function scrubContextAddress(address: string): string {
  let input = address.trim();
  if (input.length === 0) return '';
  const origin = ORIGIN.exec(input);
  if (origin) input = input.slice(origin[0].length);
  const hash = input.indexOf('#');
  if (hash >= 0) input = input.slice(0, hash);
  const q = input.indexOf('?');
  const path = (q >= 0 ? input.slice(0, q) : input).replace(EMAIL, '<email>');
  if (path.startsWith('/r/') || path.startsWith('/w/')) {
    const kept: string[] = [];
    if (q >= 0) {
      for (const part of input.slice(q + 1).split('&')) {
        if (!part) continue;
        const eq = part.indexOf('=');
        const key = eq >= 0 ? part.slice(0, eq) : part;
        if (!WORLD_QUERY_KEYS.has(key)) continue;
        const cleanVal = eq >= 0 ? part.slice(eq + 1).replace(EMAIL, '<email>') : '';
        kept.push(eq >= 0 ? `${key}=${cleanVal}` : key);
      }
    }
    const out = kept.length > 0 ? `${path}?${kept.join('&')}` : path;
    return out.length > MAX_MSG ? `${out.slice(0, MAX_MSG)}…` : out;
  }
  if (/^seed:[0-9a-f]+(\/|$)/i.test(path)) {
    return path.length > MAX_MSG ? `${path.slice(0, MAX_MSG)}…` : path;
  }
  return scrubText(input);
}

/** Drops the whole query and keeps only a trailing line and column. */
function dropQuery(q: string): string {
  return LINE_COL.exec(q)?.[0] ?? '';
}

/** Stack traces keep file, line and world paths; emails and query strings go. */
export function scrubStack(stack: string): string {
  return stack
    .split('\n')
    .slice(0, 30)
    .map((line) => line.replace(EMAIL, '<email>').replace(STACK_QUERY, dropQuery))
    .join('\n');
}
