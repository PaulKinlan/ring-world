// Build-derived Cloudflare 103 Early Hints (`Link` headers) on entry HTML responses (#5419).
// Reads `/__early-hints.json` from `env.ASSETS` once per isolate (cached weakly per Fetcher).
import type { Env } from './env.ts';

export const EARLY_HINTS_ASSET_PATH = '/__early-hints.json';
const MAX_EARLY_HINTS = 16;
const SAFE_EARLY_HINT_PATH_RE = /^\/assets\/[A-Za-z0-9][A-Za-z0-9._/-]*\.(?:js|mjs|css|wasm)$/;

export interface EarlyHintEntry {
  readonly href: string;
  readonly rel: 'modulepreload' | 'preload';
  readonly as: 'script' | 'style';
  readonly crossorigin: boolean;
}

const earlyHintCache = new WeakMap<Fetcher, readonly string[]>();

function isSafeHintPath(href: unknown): href is string {
  return (
    typeof href === 'string' &&
    href.length > 0 &&
    href.length <= 256 &&
    !href.includes('..') &&
    !href.includes('//') &&
    SAFE_EARLY_HINT_PATH_RE.test(href)
  );
}

/** Formats one valid RFC 8288 `Link` header value for Cloudflare 103 Early Hints. */
export function formatEarlyHintLinkHeader(entry: EarlyHintEntry): string {
  const parts = [`<${entry.href}>`, `rel=${entry.rel}`, `as=${entry.as}`];
  if (entry.crossorigin) parts.push('crossorigin');
  return parts.join('; ');
}

/** Validates and formats a parsed `__early-hints.json` object into safe `Link` header strings. */
export function parseEarlyHintManifest(raw: unknown): readonly string[] {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return [];
  const rawLinks = Object.hasOwn(raw, 'links') ? (raw as { links?: unknown }).links : undefined;
  if (!Array.isArray(rawLinks)) return [];

  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of rawLinks) {
    if (out.length >= MAX_EARLY_HINTS) break;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const href = Object.hasOwn(rec, 'href') ? rec.href : undefined;
    if (!isSafeHintPath(href) || seen.has(href)) continue;
    const relRaw = Object.hasOwn(rec, 'rel') ? rec.rel : undefined;
    const asRaw = Object.hasOwn(rec, 'as') ? rec.as : undefined;
    const rel = relRaw === 'preload' && asRaw === 'style' ? 'preload' : 'modulepreload';
    const as = rel === 'preload' ? 'style' : 'script';
    const crossorigin =
      Object.hasOwn(rec, 'crossorigin') && typeof rec.crossorigin === 'boolean'
        ? rec.crossorigin
        : rel === 'modulepreload';
    seen.add(href);
    out.push(formatEarlyHintLinkHeader({ href, rel, as, crossorigin }));
  }
  return out;
}

/**
 * Loads cached `Link` header values from `env.ASSETS` (`/__early-hints.json`), or `[]` when
 * missing / unreadable (for example in fixture or unit-test environments without a manifest).
 */
export async function resolveEarlyHintLinkValues(
  request: Request,
  env: Env,
): Promise<readonly string[]> {
  const assets = env.ASSETS;
  if (!assets || typeof assets.fetch !== 'function') return [];
  const cached = earlyHintCache.get(assets);
  if (cached) return cached;

  try {
    const url = new URL(EARLY_HINTS_ASSET_PATH, request.url);
    const res = await assets.fetch(new Request(url, { method: 'GET' }));
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    if (!res.ok || !ct.startsWith('application/json')) {
      await res.body?.cancel().catch(() => {});
      earlyHintCache.set(assets, []);
      return [];
    }
    const parsed: unknown = await res.json();
    const values = parseEarlyHintManifest(parsed);
    earlyHintCache.set(assets, values);
    return values;
  } catch {
    return [];
  }
}

/** Appends precomputed 103 Early Hints `Link` values without duplicating existing `Link` headers. */
export function appendEarlyHintLinks(response: Response, values: readonly string[]): Response {
  if (!values || values.length === 0) return response;
  const out = new Response(response.body, response);
  const existing = out.headers.get('Link') ?? '';
  for (const val of values) {
    if (!existing.includes(val)) {
      out.headers.append('Link', val);
    }
  }
  return out;
}
