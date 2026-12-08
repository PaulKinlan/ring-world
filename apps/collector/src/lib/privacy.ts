// Privacy reductions applied on arrival (docs/design/32): nothing that identifies a
// person is stored.

/** Reduces a user agent string to browser and major version, e.g. `Chrome 143`. */
export function userAgentClass(ua: string | null | undefined): string {
  if (!ua) return 'unknown';
  const rules: [RegExp, string][] = [
    [/\bEdg\/(\d+)/, 'Edge'],
    [/\bOPR\/(\d+)/, 'Opera'],
    [/\bSamsungBrowser\/(\d+)/, 'Samsung'],
    [/\bFirefox\/(\d+)/, 'Firefox'],
    [/(?:\b|Headless)Chrom(?:e|ium)\/(\d+)/, 'Chrome'],
    [/\bVersion\/(\d+)[.\d]* (?:Mobile\/\S+ )?Safari\//, 'Safari'],
  ];
  for (const [re, name] of rules) {
    const m = re.exec(ua);
    if (m) return `${name} ${m[1]}`;
  }
  return 'other';
}

/**
 * Makes a page URL from a browser report safe to store: drops the query and fragment
 * and replaces the ring name in `/r/<ring>...` and `/w/<ring>` with a short hash, as
 * ring names are typed by players and may be personal. When `@arcward/ringspec` is
 * available to the collector this should become the ring seed.
 */
export async function scrubPageUrl(raw: unknown): Promise<string | null> {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const parts = url.pathname.split('/');
  if ((parts[1] === 'r' || parts[1] === 'w') && parts[2]) {
    parts[2] = `~${await shortHash(decodeURIComponentSafe(parts[2]).toLowerCase())}`;
  }
  return `${url.origin}${parts.join('/')}`;
}

/**
 * Removes the shapes docs/design/32 asks for from free text: email addresses, URL
 * query strings, and anything past a length limit.
 */
export function scrubText(text: string, max: number): string {
  const out = text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
    .replace(/\?[^\s'")]+/g, '?<query>');
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

export async function shortHash(text: string, hexChars = 16): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  let hex = '';
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, '0');
  return hex.slice(0, hexChars);
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
