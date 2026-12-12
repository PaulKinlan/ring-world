// Validated localhost "Replay Locally" URL builder and trace extractor for `/admin` (#5454).
// Keeps query parameters bounded, prevents open-redirect / XSS / prototype pollution, and
// omits unsafe or oversized payloads in favor of Copy Trace fallback.

/** Maximum length accepted in the `?replay=` URL query parameter before falling back to Copy Trace. */
export const MAX_REPLAY_URL_PARAM_CHARS = 8192;

const MAX_REPLAY_EXTRACT_CHARS = 262_144;
const DEFAULT_LOCAL_ORIGIN = 'http://localhost:5173';
const DEFAULT_REPLAY_ADDRESS = '/r/amber-hollow';
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

function hasControlOrSpace(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || code === 0x5c) return true;
  }
  return false;
}

interface LocalReplayUrlOptions {
  readonly address?: string | null;
  readonly encodedReplay: string;
  readonly localOrigin?: string;
}

interface LocalReplayUrlResult {
  readonly url: string;
  readonly truncated: boolean;
  readonly targetOrigin: string;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function sanitizeEncodedReplay(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  if (v.length === 0 || v.length > MAX_REPLAY_EXTRACT_CHARS) return null;
  return BASE64URL_RE.test(v) ? v : null;
}

function parseJsonSafe(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function extractFromValue(value: unknown, depth: number): string | null {
  if (depth > 4 || value == null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{')) {
      return extractFromValue(parseJsonSafe(trimmed), depth + 1);
    }
    return sanitizeEncodedReplay(value);
  }
  if (!isPlainRecord(value)) return null;

  for (const key of ['replay', 'crashReplay', 'encoded'] as const) {
    if (!Object.hasOwn(value, key) || FORBIDDEN_KEYS.has(key)) continue;
    const raw = value[key];
    const direct = sanitizeEncodedReplay(raw);
    if (direct) return direct;
    if (isPlainRecord(raw)) {
      const nested = extractFromValue(raw, depth + 1);
      if (nested) return nested;
    }
  }

  for (const container of [
    'data_json',
    'data',
    'd',
    'body_json',
    'body',
    'crash_report_api',
    'crash_report',
  ] as const) {
    if (!Object.hasOwn(value, container) || FORBIDDEN_KEYS.has(container)) continue;
    const found = extractFromValue(value[container], depth + 1);
    if (found) return found;
  }
  return null;
}

/**
 * Safely extracts a base64url crash-replay trace from `/admin/api/errors` or `/admin/api/reports`
 * records without traversing prototype properties or accepting control/invalid characters.
 */
export function extractReplayTraceFromRecord(record: Record<string, unknown>): string | null {
  if (!isPlainRecord(record)) return null;
  return extractFromValue(record, 0);
}

function validateLocalOrigin(localOrigin: string | undefined): string | null {
  if (localOrigin === undefined) return DEFAULT_LOCAL_ORIGIN;
  const trimmed = localOrigin.trim();
  if (trimmed === '') return '';
  if (hasControlOrSpace(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:') return null;
  if (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') return null;
  if (trimmed !== parsed.origin && trimmed !== `${parsed.origin}/`) return null;
  return parsed.origin;
}

function validateReplayAddress(address: string | null | undefined): URL | null {
  const raw = address == null || address.trim() === '' ? DEFAULT_REPLAY_ADDRESS : address.trim();
  if (hasControlOrSpace(raw) || raw.startsWith('//') || raw.includes('..')) return null;
  if (!raw.startsWith('/r/') && !raw.startsWith('/w/')) return null;
  if (raw.includes('#')) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw, DEFAULT_LOCAL_ORIGIN);
  } catch {
    return null;
  }
  if (parsed.origin !== DEFAULT_LOCAL_ORIGIN) return null;
  if (parsed.pathname.includes('..') || parsed.pathname.includes('\\')) return null;
  if (!/^\/(?:r|w)\/[^?#\s]+$/.test(parsed.pathname)) return null;
  return parsed;
}

/**
 * Validates `address`, `encodedReplay`, and `localOrigin` and returns a safe local replay launch
 * descriptor (`truncated: true` with `replay=` omitted when exceeding `MAX_REPLAY_URL_PARAM_CHARS`),
 * or `null` if any parameter fails validation.
 */
export function buildLocalReplayUrl(opts: LocalReplayUrlOptions): LocalReplayUrlResult | null {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) return null;
  const replay = sanitizeEncodedReplay(opts.encodedReplay);
  if (!replay) return null;

  const targetOrigin = validateLocalOrigin(opts.localOrigin);
  if (targetOrigin === null) return null;

  const parsed = validateReplayAddress(opts.address);
  if (!parsed) return null;

  const flags: string[] = [];
  for (const rawList of parsed.searchParams.getAll('flags')) {
    for (const item of rawList.split(',')) {
      const f = item.trim();
      if (f && !flags.some((x) => x.toLowerCase() === f.toLowerCase())) flags.push(f);
    }
  }
  if (!flags.some((x) => x.toLowerCase() === 'crash-replay')) {
    flags.push('crash-replay');
  }
  parsed.searchParams.set('flags', flags.join(','));

  const truncated = replay.length > MAX_REPLAY_URL_PARAM_CHARS;
  if (truncated) {
    parsed.searchParams.delete('replay');
  } else {
    parsed.searchParams.set('replay', replay);
  }

  return {
    url: `${targetOrigin}${parsed.pathname}${parsed.search}`,
    truncated,
    targetOrigin,
  };
}

/**
 * Emits self-contained pure-DOM client helpers for `/admin` Errors and Reports rows.
 * Zero `innerHTML`; relies on `el(...)` in `admin-page.ts`.
 */
export function buildAdminReplayClientScript(): string {
  return `
const REPLAY_MAX_URL_CHARS = ${MAX_REPLAY_URL_PARAM_CHARS};
const REPLAY_B64U_RE = /^[A-Za-z0-9_-]+$/;
const REPLAY_FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function sanitizeReplayStr(v) {
  return typeof v === 'string' && v.length > 0 && v.length <= ${MAX_REPLAY_EXTRACT_CHARS} && REPLAY_B64U_RE.test(v) ? v : null;
}
function extractReplayFromVal(val, depth) {
  if (depth > 4 || val == null) return null;
  if (typeof val === 'string') {
    const t = val.trim();
    if (t.startsWith('{')) { try { return extractReplayFromVal(JSON.parse(t), depth + 1); } catch { return null; } }
    return sanitizeReplayStr(val);
  }
  if (typeof val !== 'object' || Array.isArray(val)) return null;
  for (const k of ['replay', 'crashReplay', 'encoded']) {
    if (!Object.hasOwn(val, k) || REPLAY_FORBIDDEN_KEYS.has(k)) continue;
    const d = sanitizeReplayStr(val[k]);
    if (d) return d;
    if (val[k] && typeof val[k] === 'object') { const n = extractReplayFromVal(val[k], depth + 1); if (n) return n; }
  }
  for (const c of ['data_json', 'data', 'd', 'body_json', 'body', 'crash_report_api', 'crash_report']) {
    if (!Object.hasOwn(val, c) || REPLAY_FORBIDDEN_KEYS.has(c)) continue;
    const n = extractReplayFromVal(val[c], depth + 1);
    if (n) return n;
  }
  return null;
}
function extractReplayTraceFromRecord(r) { return r && typeof r === 'object' ? extractReplayFromVal(r, 0) : null; }
function addressFromRow(r) {
  if (typeof r.address === 'string' && /^\\/(r|w)\\//.test(r.address.trim())) return r.address.trim();
  if (typeof r.url === 'string' && r.url) {
    try { const u = new URL(r.url); if (/^\\/(r|w)\\//.test(u.pathname)) return u.pathname + u.search; } catch {}
  }
  return '${DEFAULT_REPLAY_ADDRESS}';
}
function buildLocalReplayUrl({ address, encodedReplay, localOrigin }) {
  const trace = sanitizeReplayStr(encodedReplay);
  if (!trace) return null;
  const origin = localOrigin === undefined ? '${DEFAULT_LOCAL_ORIGIN}' : String(localOrigin).trim();
  if (origin && !/^http:\\/\\/(?:localhost|127\\.0\\.0\\.1)(?::\\d{1,5})?$/.test(origin)) return null;
  const raw = address == null || String(address).trim() === '' ? '${DEFAULT_REPLAY_ADDRESS}' : String(address).trim();
  if (/[\\u0000-\\u0020\\u007f\\\\#]/.test(raw) || raw.startsWith('//') || raw.includes('..') || !/^\\/(r|w)\\//.test(raw)) return null;
  let u; try { u = new URL(raw, '${DEFAULT_LOCAL_ORIGIN}'); } catch { return null; }
  if (u.origin !== '${DEFAULT_LOCAL_ORIGIN}' || !/^\\/(r|w)\\/[^?#\\s]+$/.test(u.pathname) || u.pathname.includes('..')) return null;
  const flags = [];
  for (const list of u.searchParams.getAll('flags')) {
    for (const part of list.split(',')) { const f = part.trim(); if (f && !flags.some((x) => x.toLowerCase() === f.toLowerCase())) flags.push(f); }
  }
  if (!flags.some((x) => x.toLowerCase() === 'crash-replay')) flags.push('crash-replay');
  u.searchParams.set('flags', flags.join(','));
  const truncated = trace.length > REPLAY_MAX_URL_CHARS;
  if (truncated) u.searchParams.delete('replay'); else u.searchParams.set('replay', trace);
  return { url: origin + u.pathname + u.search, truncated, targetOrigin: origin };
}
function replayCell(r) {
  const trace = extractReplayTraceFromRecord(r);
  if (!trace) return '';
  const built = buildLocalReplayUrl({ address: addressFromRow(r), encodedReplay: trace });
  if (!built) return '';
  const copyBtn = el('button', { type: 'button', title: 'Copy encoded crash replay trace' }, built.truncated ? 'Copy Trace' : 'Copy');
  copyBtn.onclick = async () => {
    try { await navigator.clipboard?.writeText(trace); copyBtn.textContent = 'Copied'; setTimeout(() => { copyBtn.textContent = built.truncated ? 'Copy Trace' : 'Copy'; }, 1500); }
    catch { copyBtn.textContent = 'Copy failed'; }
  };
  return el('span', { style: 'display:inline-flex;gap:6px;align-items:center;flex-wrap:wrap' },
    el('a', { href: built.url, target: '_blank', rel: 'noopener noreferrer' }, built.truncated ? 'Open Ring' : 'Replay Locally'),
    copyBtn);
}`;
}
