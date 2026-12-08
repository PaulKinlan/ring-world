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
 * query strings, and anything past a length limit. Synchronous and does not touch ring
 * names in URLs: use `scrubFreeText` for text that can contain page URLs (messages,
 * stacks, report bodies).
 */
export function scrubText(text: string, max: number): string {
  const out = text
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>')
    .replace(/\?[^\s'")]+/g, '?<query>');
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

const URL_IN_TEXT = /\bhttps?:\/\/[^\s'"()<>]+/g;

/**
 * `scrubText` plus the ring-name reduction of `scrubPageUrl` for every URL in the text,
 * keeping a trailing `:line:column` (stack frames such as
 * `at loop (https://host/r/PrivateRing:1:20)`).
 */
export async function scrubFreeText(text: string, max: number): Promise<string> {
  const matches = [...new Set(text.match(URL_IN_TEXT) ?? [])];
  const safe = new Map<string, string>();
  for (const raw of matches) {
    const m = /^(.*?)((?::\d+){1,2})?$/.exec(raw);
    const base = m?.[1] ?? raw;
    const position = m?.[2] ?? '';
    safe.set(raw, `${(await scrubPageUrl(base)) ?? '<url>'}${position}`);
  }
  // One pass over the original text, so a URL that is a prefix of another cannot leave
  // part of the longer one behind.
  const out = text.replace(URL_IN_TEXT, (raw) => safe.get(raw) ?? '<url>');
  return scrubText(out, max);
}

/**
 * Reduces an obs world address to a storable form. `seed:<hex>/...` addresses
 * (obs-client, docs/design/32 P1) are kept up to any query or fragment. A path address
 * (`/r/<ring>/...`, `/w/<ring>`) has its ring name hashed as in `scrubPageUrl`. Anything
 * else becomes a hash.
 */
export async function scrubAddress(address: string): Promise<string> {
  const bare = address.replace(/[?#].*$/, '');
  if (/^seed:[0-9a-f]+(\/|$)/i.test(bare)) return bare.slice(0, 256);
  if (/^\/(r|w)\//.test(bare)) {
    const scrubbed = await scrubPageUrl(`https://x.invalid${bare}`);
    if (scrubbed) return scrubbed.slice('https://x.invalid'.length);
  }
  return bare.length === 0 ? '' : `~${await shortHash(bare)}`;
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
