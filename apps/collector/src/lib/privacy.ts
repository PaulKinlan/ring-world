// Privacy reductions applied on arrival (docs/design/32, decision 2026-12-08-obs-record-semantics):
// nothing that identifies a person (emails, unknown/secret query tokens) is stored, while
// exact shareable world links (`/r/<ring>/<sector>/<x>,<y>?t=...&look=...&class=...`) are
// preserved so every error or report opens in one click.

const EMAIL_RE_SOURCE = '[\\w.+-]+@[\\w-]+\\.[\\w.-]+';
const HEX_BYTE_RE = /^[0-9a-f]{2}$/i;
const MAX_JSON_ITEMS = 256;
const MAX_JSON_KEYS = 256;

export function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

export function stripControlChars(s: string): string {
  if (!hasControlChars(s)) return s;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x20 && c !== 0x7f) out += s[i] as string;
  }
  return out;
}

/** Query parameters that belong to a canonical world address (docs/design/07). */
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

export const MAX_ADDRESS_LEN = 2048;

/**
 * Redacts literal and percent-encoded emails without unescaping unrelated percent-encoded
 * bytes (such as `%2F`, `%20`, or UTF-8 sequences) and without throwing on malformed `%`.
 */
function scrubEmailsInEncoded(s: string): string {
  if (!s.includes('@') && !s.includes('%')) return s;
  const emailRe = new RegExp(EMAIL_RE_SOURCE, 'g');
  if (!s.includes('%')) {
    return s.replace(emailRe, '<email>');
  }

  let decoded = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (let i = 0; i < s.length; ) {
    if (s.charCodeAt(i) === 37 && i + 2 < s.length) {
      const hex = s.slice(i + 1, i + 3);
      if (HEX_BYTE_RE.test(hex)) {
        const byte = Number.parseInt(hex, 16);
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

  let out = '';
  let cursor = 0;
  let matched = false;
  for (let m = emailRe.exec(decoded); m !== null; m = emailRe.exec(decoded)) {
    matched = true;
    const start = starts[m.index] as number;
    const end = ends[m.index + m[0].length - 1] as number;
    out += `${s.slice(cursor, start)}<email>`;
    cursor = end;
  }
  return matched ? out + s.slice(cursor) : s;
}

/** Reduces a user agent string to browser and major version, e.g. `Chrome 143`. */
export function userAgentClass(ua: string | null | undefined): string {
  if (typeof ua !== 'string' || ua.length === 0) return 'unknown';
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

function isWorldPathname(pathname: string): boolean {
  return pathname.startsWith('/r/') || pathname.startsWith('/w/');
}

function encodeQueryValue(value: string): string {
  // Re-encode decoded URLSearchParams values so `&`, `=`, `#`, etc. cannot alter query
  // structure, while retaining literal commas used in canonical addresses (`look=270,15`).
  return encodeURIComponent(value).replace(/%2C/gi, ',');
}

/** Keeps only canonical world-address query parameters, scrubbing any emails in values. */
function filterWorldQuery(params: URLSearchParams): string {
  const kept: string[] = [];
  for (const [k, v] of params.entries()) {
    if (!WORLD_QUERY_KEYS.has(k)) continue;
    const cleanVal = scrubEmailsInEncoded(v);
    kept.push(`${k}=${encodeQueryValue(cleanVal)}`);
  }
  return kept.length > 0 ? `?${kept.join('&')}` : '';
}

function scrubPathname(pathname: string): string {
  return pathname.split('/').map(scrubEmailsInEncoded).join('/');
}

/**
 * Makes a page URL from a browser report safe to store: drops fragments and unknown query
 * parameters, while preserving exact shareable world paths (`/r/<ring>...`, `/w/<ring>...`)
 * and their canonical world-address query parameters (decision `2026-12-08-obs-record-semantics`).
 */
export async function scrubPageUrl(raw: unknown): Promise<string | null> {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const pathname = scrubPathname(url.pathname);
  if (isWorldPathname(url.pathname)) {
    const q = filterWorldQuery(url.searchParams);
    return `${url.origin}${pathname}${q}`;
  }
  return `${url.origin}${pathname}`;
}

/**
 * Removes the shapes docs/design/32 asks for from free text: email addresses, URL
 * query strings, and anything past a length limit. Synchronous: use `scrubFreeText` for
 * text that can contain full URLs (messages, stacks, report bodies).
 */
export function scrubText(text: string, max: number): string {
  if (typeof text !== 'string') return '';
  const safeMax = Number.isFinite(max) && max >= 0 ? Math.floor(max) : 0;
  const out = scrubEmailsInEncoded(text.replace(/\?[^\s'")]+/g, '?<query>'));
  return out.length > safeMax ? `${out.slice(0, safeMax)}…` : out;
}

const URL_IN_TEXT_SOURCE = '\\bhttps?:\\/\\/[^\\s\'"()<>]+';

/**
 * Scrubs emails and unknown/sensitive query strings from free text (messages, stacks,
 * report bodies) while preserving exact shareable `/r/...` world links and trailing
 * `:line:column` stack frame positions.
 */
export async function scrubFreeText(text: string, max: number): Promise<string> {
  if (typeof text !== 'string') return '';
  const safeMax = Number.isFinite(max) && max >= 0 ? Math.floor(max) : 0;
  const urlRe = new RegExp(URL_IN_TEXT_SOURCE, 'g');
  const matches = [...new Set(text.match(urlRe) ?? [])];
  const safe = new Map<string, string>();
  for (const raw of matches) {
    const m = /^(.*?)((?::\d+){1,2})?$/.exec(raw);
    const base = m?.[1] ?? raw;
    const position = m?.[2] ?? '';
    safe.set(raw, `${(await scrubPageUrl(base)) ?? '<url>'}${position}`);
  }
  // Scrub non-URL spans directly while splicing scrubbed URLs in a single pass so no
  // placeholder sentinel can ever collide with untrusted text (#1167).
  const scrubSpan = (span: string) =>
    scrubEmailsInEncoded(span.replace(/\?[^\s'")]+/g, '?<query>'));
  urlRe.lastIndex = 0;
  let scrubbed = '';
  let cursor = 0;
  for (let m = urlRe.exec(text); m !== null; m = urlRe.exec(text)) {
    if (m.index > cursor) scrubbed += scrubSpan(text.slice(cursor, m.index));
    scrubbed += safe.get(m[0]) ?? '<url>';
    cursor = m.index + m[0].length;
  }
  if (cursor < text.length) scrubbed += scrubSpan(text.slice(cursor));
  return scrubbed.length > safeMax ? `${scrubbed.slice(0, safeMax)}…` : scrubbed;
}

/**
 * Normalises an obs context address for storage (decision `2026-12-08-obs-record-semantics`):
 * - Exact shareable world links (`/r/<ring>...`, `/w/<ring>...`) keep their ring name,
 *   sector, position, and canonical world-address query parameters, dropping unknown
 *   query parameters (such as `?token=...`) and fragments.
 * - Legacy `seed:<hex>/...` addresses are kept up to query/fragment for older clients.
 * - Unrecognised strings are hashed so arbitrary personal text is never stored raw.
 */
export async function scrubAddress(address: string): Promise<string> {
  if (typeof address !== 'string') return '';
  const trimmed = stripControlChars(address).trim();
  if (trimmed.length === 0) return '';
  const bare = trimmed.replace(/[?#].*$/, '');
  if (/^seed:[0-9a-f]+(\/|$)/i.test(bare)) return bare.slice(0, 256);
  if (isWorldPathname(bare)) {
    try {
      const u = new URL(trimmed, 'https://x.invalid');
      const kept = `${scrubPathname(u.pathname)}${filterWorldQuery(u.searchParams)}`;
      return kept.slice(0, MAX_ADDRESS_LEN);
    } catch {
      return scrubPathname(bare).slice(0, MAX_ADDRESS_LEN);
    }
  }
  return `~${await shortHash(bare)}`;
}

export async function shortHash(text: string, hexChars = 16): Promise<string> {
  const safeText = typeof text === 'string' ? text : '';
  const safeHexChars =
    Number.isFinite(hexChars) && hexChars >= 0 ? Math.min(64, Math.floor(hexChars)) : 16;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(safeText));
  let hex = '';
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, '0');
  return hex.slice(0, safeHexChars);
}

/**
 * Recursively scrubs every string leaf in a structured JSON payload (event data, browser
 * report bodies): URL-shaped keys try `scrubPageUrl` first; all other strings go through
 * `scrubFreeText`. Caps nesting depth so deeply nested payloads never blow the stack.
 */
export async function scrubJsonValue(
  value: unknown,
  key = '',
  depth = 0,
  maxString = 4096,
): Promise<unknown> {
  const safeKey = typeof key === 'string' ? key : '';
  const safeDepth = Number.isFinite(depth) && depth >= 0 ? Math.floor(depth) : 0;
  const safeMaxString = Number.isFinite(maxString) && maxString >= 0 ? Math.floor(maxString) : 4096;
  if (typeof value === 'string') {
    if (/^(?:url|.*url|sourceFile|referrer|scriptSource|src)$/i.test(safeKey)) {
      const trimmedUrl = stripControlChars(value).trim();
      if (trimmedUrl.length === 0) return '';
      const url = await scrubPageUrl(trimmedUrl);
      if (url) return url;
      if (/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/.test(trimmedUrl)) {
        return '<url>';
      }
    }
    return scrubFreeText(value, safeMaxString);
  }
  if (value === null || typeof value !== 'object') return value;
  if (safeDepth >= 8) return '<nested>';
  if (Array.isArray(value)) {
    const capped = value.length > MAX_JSON_ITEMS ? value.slice(0, MAX_JSON_ITEMS) : value;
    return Promise.all(capped.map((v) => scrubJsonValue(v, safeKey, safeDepth + 1, safeMaxString)));
  }
  const out = Object.create(null) as Record<string, unknown>;
  let count = 0;
  for (const [k, v] of Object.entries(value)) {
    if (count >= MAX_JSON_KEYS) break;
    const safePropKey = k.length > 128 ? `${k.slice(0, 128)}…` : k;
    out[safePropKey] = await scrubJsonValue(v, safePropKey, safeDepth + 1, safeMaxString);
    count += 1;
  }
  return out;
}
