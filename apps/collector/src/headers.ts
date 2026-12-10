import { REPORTS_ENDPOINT } from '@arcward/core';
import type { Env } from './env.ts';
import { OG_CARD_ENDPOINT } from './og/route.ts';

export const TELEMETRY_COOKIE = 'arcward_telemetry';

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

/**
 * Returns a copy of `response` with the isolation and reporting headers set. Works on
 * the immutable responses that the assets binding returns.
 */
export function withHeaders(response: Response, request: Request, env: Env): Response {
  // Never re-wrap WebSocket 101 Switching Protocols responses.
  if (response.status === 101) return response;
  const url = new URL(request.url);
  if (url.pathname === OG_CARD_ENDPOINT) {
    // Public, cookie-independent Open Graph image: allow cross-origin embedding and omit Vary: Cookie, Sec-GPC.
    const out = new Response(response.body, response);
    out.headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
    out.headers.set('X-Content-Type-Options', 'nosniff');
    return out;
  }
  const mode: Env['ISOLATION_MODE'] =
    env.ISOLATION_MODE === 'report-only' ? 'report-only' : 'enforce';
  const ct = (response.headers.get('Content-Type') ?? '').toLowerCase();
  const isHtml = ct.startsWith('text/html');
  const isOkOrNotModified = response.ok || response.status === 304;

  // Successful static subresources & worker scripts stay cookie-independent so Cloudflare CDN
  // and browsers never fragment or bypass cache on Cookie / Sec-GPC.
  if (isStaticSubresourcePath(url.pathname) && isOkOrNotModified && !isHtml) {
    const out = new Response(response.body, response);
    for (const [name, value] of staticAssetHeaders(mode)) {
      out.headers.set(name, value);
    }
    return out;
  }

  const out = new Response(response.body, response);
  const opts: HeaderOptions = {
    origin: url.origin,
    mode,
    optedOut: hasOptedOut(request),
  };
  for (const [name, value] of securityHeaders(opts)) {
    if (name === 'Vary') appendVary(out.headers, value);
    else out.headers.set(name, value);
  }
  if (isHtml && isOkOrNotModified && !out.headers.has('Cache-Control')) {
    out.headers.set('Cache-Control', 'no-cache');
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
