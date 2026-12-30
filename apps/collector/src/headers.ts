import { REPORTS_ENDPOINT } from '@arcward/core';
import { isDayAtlasPath } from './day-atlas/path.ts';
import type { Env } from './env.ts';
import { FABRIC_LINK, isFabricPath } from './fabric/path.ts';
import { OG_CARD_ENDPOINT } from './og/route.ts';
import { isRingRepairsPath } from './ring-repairs/path.ts';
import { isSignalFiresPath } from './signal-fires/validate.ts';

export const TELEMETRY_COOKIE = 'arcward_telemetry';

// Only trusted templates request a nonce. Never scan rendered markup for scripts to
// authorize: that would bless an injected script too. The original Request survives
// response cloning (OG tags, early hints) until withHeaders runs.
const scriptNonces = new WeakMap<Request, string>();

export function scriptNonce(request: Request): string {
  const nonce = scriptNonces.get(request) ?? crypto.randomUUID().replaceAll('-', '');
  scriptNonces.set(request, nonce);
  return nonce;
}

// SHA-256 of buildSpeculationRulesJson() in apps/web/src/skeleton/speculation-rules.ts.
// Chromium ignores 'inline-speculation-rules' alongside a nonce (day links). The
// deploy-build browser smoke checks this grant against the actual injected bytes.
const SPECULATION_RULES = "'sha256-UwZZXLHG1gzOSFdALWdS26nrDNUdQir8ao/sD5ofKHc='";

// SHA-256 of the static copy-button inline script in apps/web/public/help/webgpu.html.
export const HELP_WEBGPU_COPY_SCRIPT = "'sha256-dbT01vregLfCh/LbATv8+lQBJ0ameIFCbNRQoKWy4dI='";

/**
 * Powerful features the game uses, granted to this origin only (docs/ops/security-headers.md
 * says where each is used). Only features Chromium recognizes are listed: an unknown name
 * logs a console warning on every navigation. `web-share`, `writer` and `rewriter` are left
 * out for that reason; their default allowlist is already `self`.
 */
export const GRANTED_FEATURES: readonly string[] = [
  'accelerometer', // magic window (device orientation look)
  'autoplay', // ambient audio and the postcard capture video
  'clipboard-write', // copy links, coordinates and field notes
  'compute-pressure', // automatic quality governor (#5316)
  'cross-origin-isolated', // SharedArrayBuffer between workers
  'fullscreen', // mobile shell and phone bench
  'gamepad', // controllers and flight sticks (Gamepad API)
  'gyroscope', // magic window
  'keyboard-map', // key labels on non-QWERTY layouts
  'language-detector', // built-in AI field guide
  'language-model', // on-device sidekick brain (Prompt API)
  'microphone', // sidekick push-to-talk (on-device speech recognition)
  'midi', // MIDI instruments
  'on-device-speech-recognition', // sidekick voice, local packs only
  'picture-in-picture', // document picture-in-picture panels
  'screen-wake-lock', // keep the screen on while playing
  'speaker-selection', // audio output device picker
  'summarizer', // built-in AI expedition journal
  'translator', // built-in AI field guide translator
];

/** Powerful features nothing in the game uses, denied to every frame. */
export const DENIED_FEATURES: readonly string[] = [
  'browsing-topics',
  'camera',
  'captured-surface-control',
  'clipboard-read',
  'digital-credentials-create',
  'digital-credentials-get',
  'display-capture',
  'encrypted-media',
  'geolocation',
  'hid',
  'identity-credentials-get',
  'idle-detection',
  'interest-cohort',
  'local-fonts',
  'local-network-access',
  'magnetometer',
  'otp-credentials',
  'payment',
  'private-state-token-issuance',
  'private-state-token-redemption',
  'publickey-credentials-create',
  'publickey-credentials-get',
  'serial',
  'storage-access',
  'usb',
  'window-management',
  'xr-spatial-tracking',
];

/** The document Permissions-Policy header value. */
export const PERMISSIONS_POLICY = [
  ...GRANTED_FEATURES.map((f) => `${f}=(self)`),
  ...DENIED_FEATURES.map((f) => `${f}=()`),
].join(', ');

/**
 * Enforced Trusted Types directives (#5918, #6628): every DOM script/worker/worklet sink
 * routes through the single shared `'arcward'` policy (no `'default'` policy exists).
 * Included directly in `documentPolicy` (enforced on prod/preview, report-only in dev).
 */
export const TRUSTED_TYPES_DIRECTIVES = "require-trusted-types-for 'script'; trusted-types arcward";

function documentPolicy(request: Request, optedOut: boolean, pathname: string): string {
  const nonce = scriptNonces.get(request);
  const helpHash =
    pathname === '/help' || pathname.startsWith('/help/') ? ` ${HELP_WEBGPU_COPY_SCRIPT}` : '';
  return [
    "default-src 'self'",
    // WebAssembly and speculation rules do not require JS eval or inline JS.
    `script-src 'self' 'wasm-unsafe-eval' ${SPECULATION_RULES}${helpHash}${nonce ? ` 'nonce-${nonce}'` : ''}`,
    "worker-src 'self'",
    "connect-src 'self'",
    // Game HUD and admin styles are inline; postcard previews use object URLs.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    TRUSTED_TYPES_DIRECTIVES,
    ...(optedOut ? [] : ['report-to default']),
  ].join('; ');
}

/**
 * True when this request has opted out of telemetry: the first-party cookie
 * `arcward_telemetry=off`, or Global Privacy Control (`Sec-GPC: 1`). docs/design/32.
 */
export function hasOptedOut(request: Request): boolean {
  if (!request?.headers) return false;
  if (request.headers.get('Sec-GPC')?.trim() === '1') return true;
  return hasCookieValue(request.headers.get('Cookie'), TELEMETRY_COOKIE, 'off');
}

function hasCookieValue(header: string | null, name: string, expectedLower: string): boolean {
  if (!header) return false;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (
      part.slice(0, eq).trim() === name &&
      part
        .slice(eq + 1)
        .trim()
        .toLowerCase() === expectedLower
    ) {
      return true;
    }
  }
  return false;
}

function sanitizeHeaderOrigin(origin: string): string {
  if (typeof origin !== 'string') return '';
  let out = '';
  for (let i = 0; i < origin.length; i++) {
    const c = origin.charCodeAt(i);
    if (c < 0x20 || c === 0x7f || c === 0x22) continue;
    out += origin[i] as string;
  }
  return out;
}

export interface HeaderOptions {
  /** Origin the reports endpoint lives on, e.g. `https://arcward.example`. */
  origin: string;
  mode: Env['ISOLATION_MODE'];
  optedOut: boolean;
}

/** The headers of plan section 10, as name/value pairs, for one request. */
export function securityHeaders(opts: HeaderOptions): [string, string][] {
  const reportTo = opts.optedOut ? '' : '; report-to="default"';
  const suffix = opts.mode === 'report-only' ? '-Report-Only' : '';
  const out: [string, string][] = [
    [`Cross-Origin-Opener-Policy${suffix}`, `same-origin${reportTo}`],
    [`Cross-Origin-Embedder-Policy${suffix}`, `require-corp${reportTo}`],
    ['Cross-Origin-Resource-Policy', 'same-origin'],
    // The headers depend on the opt-out cookie and GPC, so caches must key on them.
    ['Vary', 'Cookie, Sec-GPC'],
    ['Permissions-Policy', PERMISSIONS_POLICY],
  ];
  if (!opts.optedOut) {
    const safeOrigin = sanitizeHeaderOrigin(opts.origin);
    out.push(['Reporting-Endpoints', `default="${safeOrigin}${REPORTS_ENDPOINT}"`]);
    // JS call stacks in crash reports from unresponsive pages (WICG Crash Reporting).
    out.push(['Document-Policy', 'include-js-call-stacks-in-crash-reports']);
  }
  return out;
}

const STATIC_EXACT_PATHS = new Set(['/icon.svg', '/manifest.webmanifest', '/sw.js']);

const PUBLIC_PNG_ICON_PATHS = new Set([
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/favicon-32.png',
]);
const PUBLIC_FEED_PATHS = new Set(['/changelog.xml', '/changelog.json']);
const PUBLIC_SAME_ORIGIN_JSON_PATHS = new Set(['/benchmarks/data.json', '/_/benchmarks/summary']);

/**
 * True when `pathname` is a public social-preview image or PNG app icon that crawlers and
 * cross-origin unfurlers fetch without credentials: `/_/og/card.png`, `/og/*`, or PNG icons.
 */
export function isPublicSocialAssetPath(pathname: string): boolean {
  if (typeof pathname !== 'string') return false;
  if (pathname === OG_CARD_ENDPOINT || PUBLIC_PNG_ICON_PATHS.has(pathname)) return true;
  return pathname.startsWith('/og/') && !pathname.includes('..') && !pathname.includes('\\');
}

/**
 * True when `pathname` is a public cookie-independent syndication feed (`/changelog.xml`,
 * `/changelog.json`) served with `CORP: cross-origin` and without `Vary: Cookie, Sec-GPC`.
 */
export function isPublicFeedPath(pathname: string): boolean {
  return typeof pathname === 'string' && PUBLIC_FEED_PATHS.has(pathname);
}

/**
 * True when `pathname` is a public cookie-independent same-origin JSON endpoint
 * (`/benchmarks/data.json`, `/_/benchmarks/summary`) cached cleanly without `Vary: Cookie, Sec-GPC`.
 */
export function isPublicSameOriginJsonPath(pathname: string): boolean {
  return typeof pathname === 'string' && PUBLIC_SAME_ORIGIN_JSON_PATHS.has(pathname);
}

// Immutable hashed `/assets/<prefix>-<hash>.(js|wasm)` patterns for RFC 9842 Compression
// Dictionary Transport (`Use-As-Dictionary`). Checked strictly against top-level `/assets/*`
// filenames (no nested slashes, no `..`, bounded prefix length) so URLPattern `match` strings
// stay safe and valid RFC 9651 structured-field strings.
const HASHED_HEX_ASSET_RE = /^\/assets\/([A-Za-z0-9][A-Za-z0-9._-]*)-([0-9a-f]{9,64})\.(js|wasm)$/;
const HASHED_VITE_ASSET_RE =
  /^\/assets\/([A-Za-z0-9][A-Za-z0-9._-]*)-([A-Za-z0-9_-]{8})\.(js|wasm)$/;
const WORKLET_PREFIX_RE = /(?:^|[-_.])worklet(?:$|[-_.])/i;
const MAX_DICTIONARY_PREFIX_LEN = 128;

interface ParsedDictionaryAsset {
  readonly prefix: string;
  readonly ext: 'js' | 'wasm';
}

function parseHashedDictionaryAsset(pathname: string): ParsedDictionaryAsset | null {
  if (typeof pathname !== 'string' || !pathname.startsWith('/assets/')) return null;
  const match = HASHED_HEX_ASSET_RE.exec(pathname) ?? HASHED_VITE_ASSET_RE.exec(pathname);
  if (!match) return null;
  const prefix = match[1] as string;
  const hash = match[2] as string;
  const ext = match[3] as 'js' | 'wasm';
  if (
    prefix.length === 0 ||
    prefix.length > MAX_DICTIONARY_PREFIX_LEN ||
    prefix.includes('..') ||
    prefix.endsWith('-') ||
    prefix.endsWith('.') ||
    !/[A-Za-z0-9]/.test(hash)
  ) {
    return null;
  }
  return { prefix, ext };
}

function formatCompressionDictionaryHeader(parsed: ParsedDictionaryAsset): string {
  const pattern = `/assets/${parsed.prefix}-*.${parsed.ext}`;
  if (parsed.ext === 'wasm') {
    return `match="${pattern}"`;
  }
  const dests = WORKLET_PREFIX_RE.test(parsed.prefix)
    ? '("script" "worker" "audioworklet")'
    : '("script" "worker")';
  return `match="${pattern}", match-dest=${dests}`;
}

/**
 * Computes an RFC 9842 / Chrome 130+ `Use-As-Dictionary` header value for immutable hashed
 * top-level `/assets/<prefix>-<hash>.(js|wasm)` chunks, or `null` for all other paths.
 *
 * - `.js` chunks emit `match="/assets/<prefix>-*.js", match-dest=("script" "worker")`
 *   (plus `"audioworklet"` for AudioWorklet chunks) so browsers only offer JS dictionaries
 *   for script/worker/worklet destinations.
 * - `.wasm` chunks emit `match="/assets/<prefix>-*.wasm"` without `match-dest` because
 *   `fetch()` / `WebAssembly.instantiateStreaming()` uses the empty Fetch destination `""`,
 *   which RFC 9842 §2.1.2 matches when `match-dest` is omitted.
 */
export function compressionDictionaryHeader(pathname: string): string | null {
  const parsed = parseHashedDictionaryAsset(pathname);
  return parsed ? formatCompressionDictionaryHeader(parsed) : null;
}

function contentTypeMatchesDictionaryExt(
  contentType: string,
  ext: 'js' | 'wasm',
  status: number,
): boolean {
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (status === 304 && mediaType === '') return true;
  if (ext === 'js') {
    return (
      mediaType === 'application/javascript' ||
      mediaType === 'text/javascript' ||
      mediaType === 'application/x-javascript'
    );
  }
  return mediaType === 'application/wasm';
}

function hasDisallowedDictionaryCacheControl(cacheControl: string | null): boolean {
  if (!cacheControl) return false;
  for (const part of cacheControl.split(',')) {
    const token = part.split('=', 1)[0]?.trim().toLowerCase();
    if (token === 'no-store' || token === 'private') return true;
  }
  return false;
}

/**
 * True when `pathname` is a cookie-independent static subresource or worker script
 * (`/assets/*`, `/assets/models/*`, `/assets/surfaces/*`, `/icon.svg`, `/manifest.webmanifest`,
 * `/sw.js`) that should be cached globally without `Vary: Cookie, Sec-GPC` or document-only
 * `COOP`/`Reporting-Endpoints`/`Document-Policy` headers.
 */
export function isStaticSubresourcePath(pathname: string): boolean {
  if (typeof pathname !== 'string') return false;
  return pathname.startsWith('/assets/') || STATIC_EXACT_PATHS.has(pathname);
}

/**
 * Isolation & MIME-sniffing headers for cookie-independent static subresources and worker scripts.
 * Keeps `COEP: require-corp` (required on worker scripts so dedicated workers stay cross-origin
 * isolated) and `CORP: same-origin`, while omitting `Vary: Cookie, Sec-GPC`, `COOP`,
 * `Reporting-Endpoints`, and `Document-Policy` so Cloudflare CDN & browsers cache cleanly.
 */
export function staticAssetHeaders(mode: Env['ISOLATION_MODE']): [string, string][] {
  const suffix = mode === 'report-only' ? '-Report-Only' : '';
  return [
    [`Cross-Origin-Embedder-Policy${suffix}`, 'require-corp'],
    ['Cross-Origin-Resource-Policy', 'same-origin'],
    ['X-Content-Type-Options', 'nosniff'],
  ];
}

function isHtmlDocumentPath(pathname: string): boolean {
  if (
    pathname.startsWith('/_/') ||
    pathname === '/mcp' ||
    pathname.startsWith('/mcp/') ||
    pathname === '/health' ||
    isFabricPath(pathname) ||
    pathname === '/admin/api' ||
    pathname.startsWith('/admin/api/') ||
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/og/') ||
    isDayAtlasPath(pathname) ||
    isSignalFiresPath(pathname) ||
    isRingRepairsPath(pathname)
  ) {
    return false;
  }
  const lower = pathname.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return true;
  if (
    lower === '/' ||
    lower.startsWith('/r/') ||
    lower.startsWith('/w/') ||
    lower === '/day' ||
    lower.startsWith('/day/')
  ) {
    return true;
  }
  const lastSeg = lower.slice(lower.lastIndexOf('/') + 1);
  return lastSeg === '' || !lastSeg.includes('.');
}

/**
 * Returns a copy of `response` with the isolation and reporting headers set. Works on
 * the immutable responses that the assets binding returns.
 */
export function withHeaders(response: Response, request: Request, env: Env): Response {
  // Never re-wrap WebSocket 101 Switching Protocols responses.
  if (response.status === 101) return response;
  const url = new URL(request.url);
  const out = new Response(response.body, response);
  // The production Worker is also reachable on workers.dev. HSTS belongs to the custom origin only.
  if (env.ENV === 'prod' && url.origin === 'https://arcward.app') {
    out.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  const ct = (response.headers.get('Content-Type') ?? '').toLowerCase();
  // Revalidated 304 Not Modified HTML responses from Workers Static Assets often omit Content-Type.
  const isHtml =
    ct.startsWith('text/html') ||
    (response.status === 304 && ct === '' && isHtmlDocumentPath(url.pathname));
  const isOkOrNotModified = response.ok || response.status === 304;
  if (isPublicSocialAssetPath(url.pathname) && isOkOrNotModified && !isHtml) {
    // Public, cookie-independent social card / PNG icon: allow cross-origin unfurling and omit Vary: Cookie, Sec-GPC.
    out.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    out.headers.set('X-Content-Type-Options', 'nosniff');
    if (url.pathname !== OG_CARD_ENDPOINT && !out.headers.has('Cache-Control')) {
      out.headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    }
    return out;
  }
  if (isPublicFeedPath(url.pathname) && isOkOrNotModified && !isHtml) {
    // Public, cookie-independent RSS/JSON feeds: allow cross-origin readers and CDN caching without Vary: Cookie, Sec-GPC.
    out.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    out.headers.set('X-Content-Type-Options', 'nosniff');
    if (!out.headers.has('Cache-Control')) {
      out.headers.set('Cache-Control', 'public, max-age=300');
    }
    return out;
  }
  const mode: Env['ISOLATION_MODE'] =
    env.ISOLATION_MODE === 'report-only' ? 'report-only' : 'enforce';

  // Public cookie-independent same-origin benchmark JSON (`/benchmarks/data.json`,
  // `GET /_/benchmarks/summary` 200/304 JSON) omits Vary: Cookie, Sec-GPC for clean edge caching.
  const isJsonOrNotModified =
    ct.startsWith('application/json') || (response.status === 304 && ct === '');
  if (
    isPublicSameOriginJsonPath(url.pathname) &&
    (response.status === 200 || response.status === 304) &&
    isJsonOrNotModified &&
    !hasDisallowedDictionaryCacheControl(response.headers.get('Cache-Control'))
  ) {
    for (const [name, value] of staticAssetHeaders(mode)) {
      out.headers.set(name, value);
    }
    if (url.pathname === '/benchmarks/data.json' && !out.headers.has('Cache-Control')) {
      out.headers.set('Cache-Control', 'public, max-age=300');
    }
    return out;
  }

  // Successful static subresources & worker scripts stay cookie-independent so Cloudflare CDN
  // and browsers never fragment or bypass cache on Cookie / Sec-GPC.
  if (isStaticSubresourcePath(url.pathname) && isOkOrNotModified && !isHtml) {
    for (const [name, value] of staticAssetHeaders(mode)) {
      out.headers.set(name, value);
    }
    if (
      (response.status === 200 || response.status === 304) &&
      !out.headers.has('Use-As-Dictionary') &&
      !hasDisallowedDictionaryCacheControl(out.headers.get('Cache-Control'))
    ) {
      const parsed = parseHashedDictionaryAsset(url.pathname);
      if (parsed && contentTypeMatchesDictionaryExt(ct, parsed.ext, response.status)) {
        out.headers.set('Use-As-Dictionary', formatCompressionDictionaryHeader(parsed));
      }
    }
    return out;
  }

  const opts: HeaderOptions = {
    origin: url.origin,
    mode,
    optedOut: hasOptedOut(request),
  };
  for (const [name, value] of securityHeaders(opts)) {
    if (name === 'Vary') appendVary(out.headers, value);
    else if (name === 'Permissions-Policy') appendPermissionsPolicy(out.headers, value);
    else out.headers.set(name, value);
  }
  if (isHtml) {
    // Discovery for the Fabric protocol (docs/ops/fabric.md).
    out.headers.append('Link', FABRIC_LINK);
    out.headers.set('X-Content-Type-Options', 'nosniff');
    // Vite workbenches, Vite dev HMR (blob SharedWorker), and the local collector fixture run report-only.
    const reportOnly =
      (env.CSP_MODE ?? (env.ENV === 'dev' ? 'report-only' : 'enforce')) === 'report-only';
    out.headers.append(
      reportOnly ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy',
      documentPolicy(request, opts.optedOut, url.pathname),
    );
    if (isOkOrNotModified && !out.headers.has('Cache-Control')) {
      out.headers.set('Cache-Control', 'no-cache');
    }
    // Cloudflare Web Analytics otherwise injects a third-party script after the
    // Worker, outside both obs opt-outs and our CSP. Keep route cache directives.
    if (!/(?:^|,)\s*no-transform\s*(?:,|$)/i.test(out.headers.get('Cache-Control') ?? '')) {
      out.headers.append('Cache-Control', 'no-transform');
    }
  }
  return out;
}

function appendVary(headers: Headers, value: string): void {
  const existing = headers.get('Vary');
  if (!existing) {
    headers.set('Vary', value);
    return;
  }
  const have = new Set(existing.split(',').map((s) => s.trim().toLowerCase()));
  const add = value
    .split(',')
    .map((s) => s.trim())
    .filter((s) => !have.has(s.toLowerCase()));
  if (add.length > 0) headers.set('Vary', `${existing}, ${add.join(', ')}`);
}

function appendPermissionsPolicy(headers: Headers, value: string): void {
  const existing = headers.get('Permissions-Policy');
  if (!existing) {
    headers.set('Permissions-Policy', value);
    return;
  }
  const have = new Set<string>();
  for (const part of existing.split(',')) {
    const eq = part.indexOf('=');
    const key = (eq >= 0 ? part.slice(0, eq) : part).trim().toLowerCase();
    if (key) have.add(key);
  }
  const add: string[] = [];
  for (const part of value.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    const key = (eq >= 0 ? trimmed.slice(0, eq) : trimmed).trim().toLowerCase();
    if (key && !have.has(key)) {
      have.add(key);
      add.push(trimmed);
    }
  }
  if (add.length > 0) headers.set('Permissions-Policy', `${existing}, ${add.join(', ')}`);
}
