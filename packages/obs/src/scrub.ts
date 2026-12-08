// Privacy filters from docs/design/32: no query strings, emails or typed ring names
// leave the browser. The collector scrubs again on arrival; this is the first pass.

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const QUERY = /\?[^\s#'"`)]*/g;
/** World address paths carry the ring name the player typed (07). */
const RING_PATH = /\/[rw]\/[^\s?#'"`)]+/g;
const MAX_MSG = 500;
/** In stacks the query ends at the `:line:col` suffix, which is kept. */
const STACK_QUERY = /\?[^\s#'"`):]*/g;

/** Cleans an error message or other free text before it is recorded. */
export function scrubText(s: string): string {
  let out = s.replace(EMAIL, '<email>').replace(RING_PATH, '/r/<ring>').replace(QUERY, '?<q>');
  if (out.length > MAX_MSG) out = `${out.slice(0, MAX_MSG)}…`;
  return out;
}

/**
 * Reduces a URL to origin-relative script path without query, so stacks and report
 * sources keep the file but lose anything a player typed.
 */
export function scrubUrl(url: string): string {
  try {
    const u = new URL(url);
    return scrubText(u.pathname);
  } catch {
    return scrubText(url);
  }
}

/** Stack traces keep file and line; ring names and query strings go. */
export function scrubStack(stack: string): string {
  return stack
    .split('\n')
    .slice(0, 30)
    .map((line) =>
      line.replace(EMAIL, '<email>').replace(RING_PATH, '/r/<ring>').replace(STACK_QUERY, ''),
    )
    .join('\n');
}
