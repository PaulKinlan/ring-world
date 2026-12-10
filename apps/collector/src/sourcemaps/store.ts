// Private source map store and public-route guard.
// Source maps live under `/__sourcemaps__/<asset-pathname>.map` inside Workers Static Assets
// (or an R2 bucket later) and are blocked with 404 by the public router so browsers never see them.
import { type ParsedSourceMap, parseSourceMap } from './map.ts';

/** Private Worker-only prefix where deploy builds place `.map` files. */
export const SOURCEMAP_PREFIX = '/__sourcemaps__';

/** Maximum parsed source maps retained in one Worker isolate's LRU cache. */
export const DEFAULT_MAX_CACHED_MAPS = 32;

/** Maximum source map payload size accepted from the store (16 MB). */
export const DEFAULT_MAX_MAP_BYTES = 16 * 1024 * 1024;

export interface SourceMapStore {
  /** Fetches and parses the source map for a generated script pathname (e.g. `/assets/main-abc.js`). */
  get(scriptPathname: string): Promise<ParsedSourceMap | null>;
}

const SOURCEMAP_SEGMENT = SOURCEMAP_PREFIX.slice(1).toLowerCase();
const MAX_DECODE_PASSES = 3;

function safeDecodePath(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

function decodePass(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    // Decode any individually valid segments even if another segment has malformed `%` escapes.
    return pathname
      .split('/')
      .map((seg) => safeDecodePath(seg))
      .join('/');
  }
}

function isBlockedDecodedPath(candidate: string): boolean {
  const normalized = candidate.replace(/\\/g, '/').toLowerCase();
  const rawSegments = normalized.split('/').filter(Boolean);
  const resolved: string[] = [];
  for (const seg of rawSegments) {
    if (seg === SOURCEMAP_SEGMENT) return true;
    if (seg === '.') continue;
    if (seg === '..') {
      resolved.pop();
      continue;
    }
    resolved.push(seg);
  }
  if (resolved.includes(SOURCEMAP_SEGMENT)) return true;
  const last = resolved[resolved.length - 1] ?? '';
  return last.replace(/\0+$/, '').endsWith('.map');
}

/**
 * True for any public request path that targets a source map (`.map`) or the private
 * `/__sourcemaps__` directory (including dot-segment, double-slash, backslash, or
 * multi-encoded forms). The public router must answer these with HTTP 404.
 */
export function isBlockedSourceMapPath(pathname: string): boolean {
  if (typeof pathname !== 'string') return true;
  let current = pathname;
  for (let pass = 0; pass <= MAX_DECODE_PASSES; pass++) {
    if (isBlockedDecodedPath(current)) return true;
    const next = decodePass(current);
    if (next === current) break;
    current = next;
  }
  return false;
}

/**
 * Converts a generated script pathname (e.g. `/assets/main-3f9a1c2b.js`) into its private
 * asset path (`/__sourcemaps__/assets/main-3f9a1c2b.js.map`), rejecting traversal attempts
 * and URL-encoding every validated segment so double-encoded dots or `#`/`?` cannot escape
 * the private prefix or alter URL parsing.
 */
function hasControlChar(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function privateMapPath(scriptPathname: string): string | null {
  if (typeof scriptPathname !== 'string' || hasControlChar(scriptPathname)) return null;
  const decoded = safeDecodePath(scriptPathname).replace(/\\/g, '/');
  if (!decoded.startsWith('/') || hasControlChar(decoded)) return null;
  const segments = decoded.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || hasControlChar(seg)) return null;
  }
  const last = segments[segments.length - 1] ?? '';
  if (!/\.(?:m?js|cjs)$/i.test(last)) return null;
  const encoded = segments.map((s) => encodeURIComponent(s)).join('/');
  return `${SOURCEMAP_PREFIX}/${encoded}.map`;
}

/**
 * Reads a UTF-8 response body up to `maxBytes` while streaming, cancelling the body stream
 * immediately if the byte budget is exceeded so oversized maps cannot exhaust Worker memory.
 */
async function readResponseUtf8Bounded(res: Response, maxBytes: number): Promise<string | null> {
  const headerLen = res.headers.get('content-length');
  if (headerLen !== null) {
    const declared = Number(headerLen);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(out);
}

export interface AssetsStoreOptions {
  /** Max cached entries (both hits and misses). Default 32. */
  maxEntries?: number;
  /** Max source map byte size accepted while streaming. Default 16 MB. */
  maxMapBytes?: number;
}

/**
 * Creates a bounded-LRU `SourceMapStore` backed by the Worker's `env.ASSETS` binding,
 * reading maps from `/__sourcemaps__/<script-pathname>.map`.
 */
export function createAssetsMapStore(
  assets: Pick<Fetcher, 'fetch'>,
  origin: string,
  opts: AssetsStoreOptions | null = {},
): SourceMapStore {
  const rawMaxEntries = opts?.maxEntries;
  const maxEntries =
    rawMaxEntries !== undefined && Number.isFinite(rawMaxEntries)
      ? Math.max(1, Math.floor(rawMaxEntries))
      : DEFAULT_MAX_CACHED_MAPS;
  const rawMaxMapBytes = opts?.maxMapBytes;
  const maxMapBytes =
    rawMaxMapBytes !== undefined && Number.isFinite(rawMaxMapBytes)
      ? Math.max(1, Math.floor(rawMaxMapBytes))
      : DEFAULT_MAX_MAP_BYTES;
  const cache = new Map<string, ParsedSourceMap | null>();

  const setCache = (key: string, value: ParsedSourceMap | null): void => {
    if (cache.has(key)) cache.delete(key);
    cache.set(key, value);
    if (cache.size > maxEntries) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  };

  return {
    async get(scriptPathname: string): Promise<ParsedSourceMap | null> {
      const mapPath = privateMapPath(scriptPathname);
      if (!mapPath || !assets || typeof assets.fetch !== 'function' || typeof origin !== 'string') {
        return null;
      }

      if (cache.has(mapPath)) {
        const hit = cache.get(mapPath) ?? null;
        // Refresh LRU position.
        cache.delete(mapPath);
        cache.set(mapPath, hit);
        return hit;
      }

      let parsed: ParsedSourceMap | null = null;
      try {
        const url = new URL(mapPath, origin);
        if (
          (url.protocol === 'http:' || url.protocol === 'https:') &&
          url.pathname.startsWith(`${SOURCEMAP_PREFIX}/`)
        ) {
          const res = await assets.fetch(new Request(url));
          if (res.ok) {
            const text = await readResponseUtf8Bounded(res, maxMapBytes);
            if (text !== null) {
              parsed = parseSourceMap(text);
            }
          } else {
            await res.body?.cancel().catch(() => {});
          }
        }
      } catch {
        parsed = null;
      }

      setCache(mapPath, parsed);
      return parsed;
    },
  };
}
