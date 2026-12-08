// Private source map store and public-route guard.
// Source maps live under `/__sourcemaps__/<asset-pathname>.map` inside Workers Static Assets
// (or an R2 bucket later) and are blocked with 404 by the public router so browsers never see them.
import { type ParsedSourceMap, parseSourceMap } from './map.ts';

/** Private Worker-only prefix where deploy builds place `.map` files. */
export const SOURCEMAP_PREFIX = '/__sourcemaps__';

/** Maximum parsed source maps retained in one Worker isolate's LRU cache. */
export const DEFAULT_MAX_CACHED_MAPS = 32;

/** Maximum source map payload size accepted from the store (16 MB). */
const MAX_MAP_BYTES = 16 * 1024 * 1024;

export interface SourceMapStore {
  /** Fetches and parses the source map for a generated script pathname (e.g. `/assets/main-abc.js`). */
  get(scriptPathname: string): Promise<ParsedSourceMap | null>;
}

function safeDecodePath(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

/**
 * True for any public request path that targets a source map (`.map`) or the private
 * `/__sourcemaps__` directory. The public router must answer these with HTTP 404.
 */
export function isBlockedSourceMapPath(pathname: string): boolean {
  const decoded = safeDecodePath(pathname).replace(/\\/g, '/').toLowerCase();
  if (decoded === SOURCEMAP_PREFIX || decoded.startsWith(`${SOURCEMAP_PREFIX}/`)) {
    return true;
  }
  const clean = decoded.replace(/\/+$/, '');
  return clean.endsWith('.map');
}

/**
 * Converts a generated script pathname (e.g. `/assets/main-3f9a1c2b.js`) into its private
 * asset path (`/__sourcemaps__/assets/main-3f9a1c2b.js.map`), rejecting traversal attempts.
 */
export function privateMapPath(scriptPathname: string): string | null {
  const decoded = safeDecodePath(scriptPathname).replace(/\\/g, '/');
  if (!decoded.startsWith('/')) return null;
  const segments = decoded.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || seg.includes('\0')) return null;
  }
  const rel = segments.join('/');
  if (!/\.(?:m?js|cjs)$/i.test(rel)) return null;
  return `${SOURCEMAP_PREFIX}/${rel}.map`;
}

export interface AssetsStoreOptions {
  /** Max cached entries (both hits and misses). Default 32. */
  maxEntries?: number;
}

/**
 * Creates a bounded-LRU `SourceMapStore` backed by the Worker's `env.ASSETS` binding,
 * reading maps from `/__sourcemaps__/<script-pathname>.map`.
 */
export function createAssetsMapStore(
  assets: Pick<Fetcher, 'fetch'>,
  origin: string,
  opts: AssetsStoreOptions = {},
): SourceMapStore {
  const maxEntries = Math.max(1, opts.maxEntries ?? DEFAULT_MAX_CACHED_MAPS);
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
      if (!mapPath) return null;

      if (cache.has(mapPath)) {
        const hit = cache.get(mapPath) ?? null;
        // Refresh LRU position.
        cache.delete(mapPath);
        cache.set(mapPath, hit);
        return hit;
      }

      let parsed: ParsedSourceMap | null = null;
      try {
        const res = await assets.fetch(new Request(new URL(mapPath, origin)));
        if (res.ok) {
          const text = await res.text();
          if (text.length <= MAX_MAP_BYTES) {
            parsed = parseSourceMap(text);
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
