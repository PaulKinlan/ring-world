// Post-deploy live edge HTTP header & /_/health smoke verifier (`pnpm logs smoke`, #5420).
import { ArgError } from './args.ts';

export const DEFAULT_EDGE_ORIGIN = 'https://arcward.app';
export const DEFAULT_SMOKE_TIMEOUT_MS = 15_000;
export const MAX_SMOKE_TIMEOUT_MS = 2_147_483_647;
export const MAX_SMOKE_HTML_BYTES = 2 * 1024 * 1024;
export const MAX_SMOKE_HEALTH_BYTES = 256 * 1024;

export const SMOKE_USAGE = `usage: pnpm logs smoke [--url <origin>] [--json] [--allow-report-only] [--timeout <ms>]

Verifies CDN/Worker isolation, caching, dictionary, and /_/health headers on a live origin.

options
  --url u               origin to verify (default ${DEFAULT_EDGE_ORIGIN})
  --json                print structured JSON result (use \`pnpm -s logs smoke --json\`)
  --allow-report-only   accept -Report-Only COOP/COEP headers instead of enforced headers
  --timeout ms          per-request timeout in ms (default ${DEFAULT_SMOKE_TIMEOUT_MS})
  -h, --help            this text`;

export type SmokeFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface VerifyEdgeHeadersOptions {
  readonly fetchFn?: SmokeFetch;
  readonly timeoutMs?: number;
  readonly allowReportOnly?: boolean;
  readonly now?: () => number;
}

export interface EdgeEndpointCheck {
  readonly name: 'document' | 'asset' | 'og-image' | 'service-worker' | 'health';
  readonly url: string;
  readonly status: number | null;
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface EdgeSmokeResult {
  readonly ok: boolean;
  readonly origin: string;
  readonly checkedAt: string;
  readonly assetUrl: string | null;
  readonly earlyHintsLinks: readonly string[];
  readonly checks: readonly EdgeEndpointCheck[];
}

export interface SmokeCliArgs {
  readonly help: boolean;
  readonly json: boolean;
  readonly allowReportOnly: boolean;
  readonly timeoutMs: number;
  readonly origin: string;
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function redactCredentials(text: string): string {
  return text.replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[REDACTED]@');
}

/** Validates that `raw` is a clean `http:` or `https:` origin without credentials, path, query, or fragment. */
export function validateEdgeOrigin(raw: string, flag = '--url'): string {
  if (typeof raw !== 'string') {
    throw new ArgError(`${flag}: expected an http(s) origin URL`);
  }
  if (hasControlChars(raw)) {
    throw new ArgError(`${flag}: expected an http(s) origin URL without control characters`);
  }
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new ArgError(`${flag}: expected an http(s) origin URL`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ArgError(`${flag}: expected an http(s) origin URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ArgError(
      `${flag}: expected an http(s) origin URL, got protocol "${parsed.protocol}"`,
    );
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new ArgError(`${flag}: credentials in URL are not allowed (${parsed.origin})`);
  }
  if (parsed.search || parsed.hash) {
    throw new ArgError(`${flag}: origin URL must not include a query string or fragment`);
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new ArgError(`${flag}: expected an origin without path, got "${parsed.pathname}"`);
  }
  return parsed.origin;
}

export function parseSmokeArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = {},
): SmokeCliArgs {
  const safeEnv = env && typeof env === 'object' && !Array.isArray(env) ? env : {};
  const rawEnvUrl = Object.hasOwn(safeEnv, 'ARCWARD_EDGE_URL')
    ? safeEnv.ARCWARD_EDGE_URL
    : undefined;
  let origin = rawEnvUrl?.trim()
    ? validateEdgeOrigin(rawEnvUrl, 'ARCWARD_EDGE_URL')
    : DEFAULT_EDGE_ORIGIN;
  let json = false;
  let allowReportOnly = false;
  let timeoutMs = DEFAULT_SMOKE_TIMEOUT_MS;
  let help = false;

  const rest = Array.isArray(argv) ? [...argv] : [];
  const nextValue = (flag: string): string => {
    const v = rest.shift();
    if (v === undefined || v.startsWith('--') || v.trim() === '') {
      throw new ArgError(`${flag} needs a value`);
    }
    if (hasControlChars(v)) {
      throw new ArgError(`${flag}: value must not contain control characters`);
    }
    return v;
  };

  while (rest.length > 0) {
    const token = rest.shift() as string;
    switch (token) {
      case '--':
        break;
      case '-h':
      case '--help':
        help = true;
        break;
      case '--json':
        json = true;
        break;
      case '--allow-report-only':
        allowReportOnly = true;
        break;
      case '--url':
        origin = validateEdgeOrigin(nextValue(token), '--url');
        break;
      case '--timeout': {
        const rawTimeout = nextValue(token).trim();
        const ms = Number(rawTimeout);
        if (!Number.isSafeInteger(ms) || ms < 1 || ms > MAX_SMOKE_TIMEOUT_MS) {
          throw new ArgError(
            `--timeout: expected an integer in [1, ${MAX_SMOKE_TIMEOUT_MS}], got "${rawTimeout}"`,
          );
        }
        timeoutMs = ms;
        break;
      }
      default:
        throw new ArgError(
          token.startsWith('-')
            ? `unknown option ${token}\n\n${SMOKE_USAGE}`
            : `unexpected argument "${token}"\n\n${SMOKE_USAGE}`,
        );
    }
  }

  return { help, json, allowReportOnly, timeoutMs, origin };
}

const HASHED_JS_ASSET_PATH_RE =
  /^\/assets\/[A-Za-z0-9][A-Za-z0-9._/-]*-(?:[A-Za-z0-9_-]{8}|[0-9a-f]{9,64})\.js$/;

/** Extracts deduplicated hashed `/assets/*-<hash>.js` modulepreload URLs from HTML `<link>` tags. */
export function extractModulePreloadAssets(html: string): string[] {
  if (typeof html !== 'string' || html.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const linkTagRe = /<link\b([^>]*)>/gi;
  for (const tagMatch of html.matchAll(linkTagRe)) {
    const attrs = tagMatch[1] ?? '';
    if (
      !/\brel\s*=\s*(?:"[^"]*\bmodulepreload\b[^"]*"|'[^']*\bmodulepreload\b[^']*'|modulepreload(?:\s|$))/i.test(
        attrs,
      )
    ) {
      continue;
    }
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(attrs);
    const rawHref = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '').trim();
    if (!rawHref || rawHref.includes('..') || rawHref.includes('\\')) continue;
    if (!HASHED_JS_ASSET_PATH_RE.test(rawHref)) continue;
    if (!seen.has(rawHref)) {
      seen.add(rawHref);
      out.push(rawHref);
    }
  }
  return out;
}

/** Extracts `Link` header modulepreload targets (Cloudflare 103 Early Hints / 200 preload hints). */
export function extractEarlyHintsLinks(linkHeader: string | null): string[] {
  if (!linkHeader) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of linkHeader.split(',')) {
    const targetMatch = /^\s*<([^>]+)>(.*)$/.exec(part);
    if (!targetMatch) continue;
    const target = (targetMatch[1] ?? '').trim();
    const params = targetMatch[2] ?? '';
    if (!/\brel\s*=\s*(?:"[^"]*\bmodulepreload\b[^"]*"|modulepreload(?:\s*;|\s|$))/i.test(params)) {
      continue;
    }
    if (target && !seen.has(target)) {
      seen.add(target);
      out.push(target);
    }
  }
  return out;
}

function headerPrimaryDirective(value: string | null): string {
  if (!value) return '';
  return (value.split(';', 1)[0] ?? '').trim().toLowerCase();
}

function headerTokens(value: string | null): Set<string> {
  const out = new Set<string>();
  if (!value) return out;
  for (const part of value.split(',')) {
    const token = part.split('=', 1)[0]?.trim().toLowerCase();
    if (token) out.add(token);
  }
  return out;
}

function hasCookieInVary(headers: Headers): boolean {
  const vary = headers.get('Vary');
  if (!vary) return false;
  for (const part of vary.split(',')) {
    const token = part.trim().toLowerCase();
    if (token === 'cookie' || token === '*') return true;
  }
  return false;
}

function hasComputePressureSelf(permissionsPolicy: string | null): boolean {
  if (!permissionsPolicy) return false;
  for (const part of permissionsPolicy.split(',')) {
    const match = /^\s*compute-pressure\s*=\s*\(([^)]*)\)\s*$/i.exec(part);
    if (!match) continue;
    const allowlist = (match[1] ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (allowlist.includes('self')) return true;
  }
  return false;
}

function resolveIsolationHeader(
  headers: Headers,
  baseName: 'Cross-Origin-Opener-Policy' | 'Cross-Origin-Embedder-Policy',
  allowReportOnly: boolean,
): { readonly presentName: string | null; readonly directive: string } {
  const enforced = headers.get(baseName);
  if (enforced !== null) {
    return { presentName: baseName, directive: headerPrimaryDirective(enforced) };
  }
  if (allowReportOnly) {
    const roName = `${baseName}-Report-Only`;
    const roVal = headers.get(roName);
    if (roVal !== null) {
      return { presentName: roName, directive: headerPrimaryDirective(roVal) };
    }
  }
  return { presentName: null, directive: '' };
}

async function cancelBodyQuietly(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // Ignore body cancellation failures on closed or synthetic streams.
  }
}

async function readTextBounded(res: Response, maxBytes: number, safeUrl: string): Promise<string> {
  const declared = Number(res.headers.get('Content-Length') ?? 'NaN');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await cancelBodyQuietly(res);
    throw new Error(`${safeUrl}: response exceeds ${maxBytes} bytes`);
  }
  if (!res.body) {
    const text = await res.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new Error(`${safeUrl}: response exceeds ${maxBytes} bytes`);
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let completed = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`${safeUrl}: response exceeds ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    if (!completed) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(combined);
}

async function fetchEdgeEndpoint(
  url: string,
  fetchFn: SmokeFetch,
  timeoutMs: number,
): Promise<{ readonly res: Response } | { readonly error: string }> {
  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(new DOMException(`Request timed out after ${timeoutMs} ms`, 'TimeoutError')),
    timeoutMs,
  );
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
    });
    return { res };
  } catch (err) {
    if (controller.signal.aborted || (err instanceof Error && err.name === 'TimeoutError')) {
      return { error: `request timed out after ${timeoutMs} ms` };
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    return { error: `request failed: ${redactCredentials(rawMsg)}` };
  } finally {
    clearTimeout(timer);
  }
}

function checkNoVaryCookie(headers: Headers, errors: string[]): void {
  if (hasCookieInVary(headers)) {
    errors.push(`forbidden Vary: Cookie (${headers.get('Vary') ?? ''})`);
  }
}

function checkCoepHeader(headers: Headers, allowReportOnly: boolean, errors: string[]): void {
  const coep = resolveIsolationHeader(headers, 'Cross-Origin-Embedder-Policy', allowReportOnly);
  if (coep.directive !== 'require-corp') {
    errors.push(
      `expected Cross-Origin-Embedder-Policy${allowReportOnly ? '[-Report-Only]' : ''}: require-corp, got "${headers.get('Cross-Origin-Embedder-Policy') ?? headers.get('Cross-Origin-Embedder-Policy-Report-Only') ?? 'missing'}"`,
    );
  }
}

function checkCorpHeader(
  headers: Headers,
  expected: 'same-origin' | 'cross-origin',
  errors: string[],
): void {
  const corp = headerPrimaryDirective(headers.get('Cross-Origin-Resource-Policy'));
  if (corp !== expected) {
    errors.push(
      `expected Cross-Origin-Resource-Policy: ${expected}, got "${headers.get('Cross-Origin-Resource-Policy') ?? 'missing'}"`,
    );
  }
}

/** Runs live edge header & `/_/health` checks against `rawOrigin` using an injectable `fetch`. */
export async function verifyEdgeHeaders(
  rawOrigin: string = DEFAULT_EDGE_ORIGIN,
  opts: VerifyEdgeHeadersOptions = {},
): Promise<EdgeSmokeResult> {
  const origin = validateEdgeOrigin(rawOrigin, 'origin');
  const fetchFn: SmokeFetch = opts.fetchFn ?? fetch;
  const allowReportOnly = opts.allowReportOnly === true;
  const rawTimeout = opts.timeoutMs ?? DEFAULT_SMOKE_TIMEOUT_MS;
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout > 0
      ? Math.min(MAX_SMOKE_TIMEOUT_MS, Math.max(1, Math.floor(rawTimeout)))
      : DEFAULT_SMOKE_TIMEOUT_MS;
  const nowFn = opts.now ?? Date.now;
  const checks: EdgeEndpointCheck[] = [];

  // 1. Root HTML `/`
  const docUrl = `${origin}/`;
  let extractedAssets: string[] = [];
  let earlyHintsLinks: string[] = [];
  const docFetch = await fetchEdgeEndpoint(docUrl, fetchFn, timeoutMs);
  if ('error' in docFetch) {
    checks.push({
      name: 'document',
      url: docUrl,
      status: null,
      ok: false,
      errors: [docFetch.error],
    });
  } else {
    const { res } = docFetch;
    const errs: string[] = [];
    if (res.status !== 200) {
      errs.push(`expected HTTP 200, got ${res.status}`);
    }
    const coop = resolveIsolationHeader(res.headers, 'Cross-Origin-Opener-Policy', allowReportOnly);
    if (coop.directive !== 'same-origin') {
      errs.push(
        `expected Cross-Origin-Opener-Policy${allowReportOnly ? '[-Report-Only]' : ''}: same-origin, got "${res.headers.get('Cross-Origin-Opener-Policy') ?? res.headers.get('Cross-Origin-Opener-Policy-Report-Only') ?? 'missing'}"`,
      );
    }
    checkCoepHeader(res.headers, allowReportOnly, errs);
    if (!hasComputePressureSelf(res.headers.get('Permissions-Policy'))) {
      errs.push(
        `expected Permissions-Policy containing compute-pressure=(self), got "${res.headers.get('Permissions-Policy') ?? 'missing'}"`,
      );
    }
    earlyHintsLinks = extractEarlyHintsLinks(res.headers.get('Link'));
    try {
      const html = await readTextBounded(res, MAX_SMOKE_HTML_BYTES, docUrl);
      extractedAssets = extractModulePreloadAssets(html);
      if (extractedAssets.length === 0) {
        errs.push('no /assets/*-<hash>.js modulepreload link found in HTML');
      }
    } catch (err) {
      errs.push(err instanceof Error ? err.message : String(err));
    }
    checks.push({
      name: 'document',
      url: docUrl,
      status: res.status,
      ok: errs.length === 0,
      errors: errs,
      details: {
        modulepreloadCount: extractedAssets.length,
        earlyHintsCount: earlyHintsLinks.length,
      },
    });
  }

  // 2. Extracted `/assets/*-<hash>.js`
  const primaryAssetPath = extractedAssets[0] ?? null;
  const assetUrl = primaryAssetPath ? `${origin}${primaryAssetPath}` : null;
  if (!assetUrl) {
    checks.push({
      name: 'asset',
      url: `${origin}/assets/*-<hash>.js`,
      status: null,
      ok: false,
      errors: ['skipped: no /assets/*-<hash>.js modulepreload URL extracted from /'],
    });
  } else {
    const assetFetch = await fetchEdgeEndpoint(assetUrl, fetchFn, timeoutMs);
    if ('error' in assetFetch) {
      checks.push({
        name: 'asset',
        url: assetUrl,
        status: null,
        ok: false,
        errors: [assetFetch.error],
      });
    } else {
      const { res } = assetFetch;
      await cancelBodyQuietly(res);
      const errs: string[] = [];
      if (res.status !== 200) errs.push(`expected HTTP 200, got ${res.status}`);
      checkCoepHeader(res.headers, allowReportOnly, errs);
      checkCorpHeader(res.headers, 'same-origin', errs);
      const xcto = res.headers.get('X-Content-Type-Options')?.trim().toLowerCase() ?? '';
      if (xcto !== 'nosniff') {
        errs.push(
          `expected X-Content-Type-Options: nosniff, got "${res.headers.get('X-Content-Type-Options') ?? 'missing'}"`,
        );
      }
      const cc = headerTokens(res.headers.get('Cache-Control'));
      if (!cc.has('immutable') || cc.has('no-store') || cc.has('no-cache')) {
        errs.push(
          `expected immutable Cache-Control without no-cache/no-store, got "${res.headers.get('Cache-Control') ?? 'missing'}"`,
        );
      }
      checkNoVaryCookie(res.headers, errs);
      const dict = res.headers.get('Use-As-Dictionary')?.trim() ?? '';
      if (!dict || !/\bmatch\s*=/.test(dict)) {
        errs.push(
          `expected Use-As-Dictionary header with match=, got "${res.headers.get('Use-As-Dictionary') ?? 'missing'}"`,
        );
      }
      checks.push({
        name: 'asset',
        url: assetUrl,
        status: res.status,
        ok: errs.length === 0,
        errors: errs,
      });
    }
  }

  // 3. `/og/home.jpg`
  const ogUrl = `${origin}/og/home.jpg`;
  const ogFetch = await fetchEdgeEndpoint(ogUrl, fetchFn, timeoutMs);
  if ('error' in ogFetch) {
    checks.push({ name: 'og-image', url: ogUrl, status: null, ok: false, errors: [ogFetch.error] });
  } else {
    const { res } = ogFetch;
    await cancelBodyQuietly(res);
    const errs: string[] = [];
    if (res.status !== 200) errs.push(`expected HTTP 200, got ${res.status}`);
    checkCorpHeader(res.headers, 'cross-origin', errs);
    const cc = headerTokens(res.headers.get('Cache-Control'));
    if (!cc.has('immutable') || cc.has('no-store') || cc.has('no-cache')) {
      errs.push(
        `expected immutable Cache-Control without no-cache/no-store, got "${res.headers.get('Cache-Control') ?? 'missing'}"`,
      );
    }
    checkNoVaryCookie(res.headers, errs);
    checks.push({
      name: 'og-image',
      url: ogUrl,
      status: res.status,
      ok: errs.length === 0,
      errors: errs,
    });
  }

  // 4. `/sw.js`
  const swUrl = `${origin}/sw.js`;
  const swFetch = await fetchEdgeEndpoint(swUrl, fetchFn, timeoutMs);
  if ('error' in swFetch) {
    checks.push({
      name: 'service-worker',
      url: swUrl,
      status: null,
      ok: false,
      errors: [swFetch.error],
    });
  } else {
    const { res } = swFetch;
    await cancelBodyQuietly(res);
    const errs: string[] = [];
    if (res.status !== 200) errs.push(`expected HTTP 200, got ${res.status}`);
    const cc = headerTokens(res.headers.get('Cache-Control'));
    if (!cc.has('no-cache') || cc.has('immutable')) {
      errs.push(
        `expected Cache-Control with no-cache and without immutable, got "${res.headers.get('Cache-Control') ?? 'missing'}"`,
      );
    }
    checkCoepHeader(res.headers, allowReportOnly, errs);
    checkCorpHeader(res.headers, 'same-origin', errs);
    checks.push({
      name: 'service-worker',
      url: swUrl,
      status: res.status,
      ok: errs.length === 0,
      errors: errs,
    });
  }

  // 5. `/_/health`
  const healthUrl = `${origin}/_/health`;
  const healthFetch = await fetchEdgeEndpoint(healthUrl, fetchFn, timeoutMs);
  if ('error' in healthFetch) {
    checks.push({
      name: 'health',
      url: healthUrl,
      status: null,
      ok: false,
      errors: [healthFetch.error],
    });
  } else {
    const { res } = healthFetch;
    const errs: string[] = [];
    if (res.status !== 200) errs.push(`expected HTTP 200, got ${res.status}`);
    let healthEnv: string | undefined;
    let healthOk: unknown;
    try {
      const text = await readTextBounded(res, MAX_SMOKE_HEALTH_BYTES, healthUrl);
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        errs.push('expected JSON object body');
      } else {
        const obj = parsed as Record<string, unknown>;
        healthOk = Object.hasOwn(obj, 'ok') ? obj.ok : undefined;
        const rawEnv = Object.hasOwn(obj, 'env') ? obj.env : undefined;
        if (healthOk !== true) {
          errs.push(`expected health ok === true, got ${JSON.stringify(healthOk)}`);
        }
        if (typeof rawEnv !== 'string' || rawEnv.trim() === '') {
          errs.push(
            `expected non-empty string "env" in health JSON, got ${JSON.stringify(rawEnv)}`,
          );
        } else {
          healthEnv = rawEnv;
        }
      }
    } catch (err) {
      errs.push(err instanceof Error ? err.message : String(err));
    }
    checks.push({
      name: 'health',
      url: healthUrl,
      status: res.status,
      ok: errs.length === 0,
      errors: errs,
      ...(healthEnv !== undefined ? { details: { env: healthEnv, ok: healthOk } } : {}),
    });
  }

  return {
    ok: checks.every((c) => c.ok),
    origin,
    checkedAt: new Date(nowFn()).toISOString(),
    assetUrl,
    earlyHintsLinks,
    checks,
  };
}

export function formatEdgeSmokeResult(result: EdgeSmokeResult): string {
  const lines: string[] = [
    `edge smoke ${result.ok ? 'PASS' : 'FAIL'}: ${result.origin} (${result.checkedAt})`,
  ];
  if (result.earlyHintsLinks.length > 0) {
    lines.push(`  early-hints: ${result.earlyHintsLinks.length} modulepreload Link target(s)`);
  }
  for (const c of result.checks) {
    const statusText = c.status === null ? 'ERR' : String(c.status);
    const detail = c.errors.length > 0 ? ` — ${c.errors.join('; ')}` : '';
    lines.push(`  ${c.ok ? 'PASS' : 'FAIL'} [${c.name}] ${statusText} ${c.url}${detail}`);
  }
  return lines.join('\n');
}

export interface RunEdgeSmokeCliIo {
  readonly log?: (line: string) => void;
  readonly error?: (line: string) => void;
  readonly fetchFn?: SmokeFetch;
}

/** Runs the `pnpm logs smoke` CLI command cleanly, returning exit code `0`, `1`, or `2`. */
export async function runEdgeSmokeCli(
  argv: readonly string[],
  env: Record<string, string | undefined> = {},
  io: RunEdgeSmokeCliIo = {},
): Promise<number> {
  const log = io.log ?? console.log;
  const errLog = io.error ?? console.error;
  let parsed: SmokeCliArgs;
  try {
    parsed = parseSmokeArgs(argv, env);
  } catch (err) {
    if (err instanceof ArgError) {
      errLog(err.message);
      return 2;
    }
    throw err;
  }
  if (parsed.help) {
    log(SMOKE_USAGE);
    return 0;
  }
  const result = await verifyEdgeHeaders(parsed.origin, {
    fetchFn: io.fetchFn,
    timeoutMs: parsed.timeoutMs,
    allowReportOnly: parsed.allowReportOnly,
  });
  log(parsed.json ? JSON.stringify(result) : formatEdgeSmokeResult(result));
  return result.ok ? 0 : 1;
}
