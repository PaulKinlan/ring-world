// Lazy bounded-LRU R2 source map store with transparent fallback to `env.ASSETS` (#5451).
import type { R2Bucket } from '../env.ts';
import { type ParsedSourceMap, parseSourceMap } from './map.ts';
import {
  type AssetsStoreOptions,
  createAssetsMapStore,
  DEFAULT_MAX_CACHED_MAPS,
  DEFAULT_MAX_MAP_BYTES,
  privateMapPath,
  SOURCEMAP_PREFIX,
  type SourceMapStore,
} from './store.ts';

const VALID_BUILD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function isSafeBuildId(buildId: string): boolean {
  if (typeof buildId !== 'string' || !VALID_BUILD_ID_RE.test(buildId)) return false;
  return buildId !== '.' && buildId !== '..' && !buildId.includes('..');
}

/**
 * Converts a generated script pathname (e.g. `/assets/main-abc12345.js`) and `buildId`
 * into its private R2 object key (`sourcemaps/<buildId>/assets/main-abc12345.js.map`),
 * rejecting traversal attempts, slashes/control chars in `buildId`, and non-JS paths.
 */
export function r2MapKey(buildId: string, scriptPathname: string): string | null {
  if (!isSafeBuildId(buildId)) return null;
  const assetPath = privateMapPath(scriptPathname);
  if (!assetPath) return null;
  const rel = assetPath.slice(SOURCEMAP_PREFIX.length + 1);
  return `sourcemaps/${buildId}/${rel}`;
}

/**
 * Creates a bounded-LRU `SourceMapStore` backed by a private Cloudflare R2 bucket
 * (`sourcemaps/<buildId>/...`), checking `obj.size` before buffering and caching misses.
 */
export function createR2MapStore(
  bucket: R2Bucket,
  buildId: string,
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
      const key = r2MapKey(buildId, scriptPathname);
      if (!key || !bucket || typeof bucket.get !== 'function') return null;

      if (cache.has(key)) {
        const hit = cache.get(key) ?? null;
        cache.delete(key);
        cache.set(key, hit);
        return hit;
      }

      try {
        const obj = await bucket.get(key);
        if (!obj) {
          setCache(key, null);
          return null;
        }
        if (
          typeof obj.size === 'number' &&
          (!Number.isFinite(obj.size) || obj.size < 0 || obj.size > maxMapBytes)
        ) {
          setCache(key, null);
          return null;
        }
        const buf = await obj.arrayBuffer();
        if (buf.byteLength > maxMapBytes) {
          setCache(key, null);
          return null;
        }
        const parsed = parseSourceMap(new TextDecoder().decode(buf));
        setCache(key, parsed);
        return parsed;
      } catch {
        // Transient R2 failures isolate cleanly to null so composite stores can fall back.
        return null;
      }
    },
  };
}

export interface CompositeMapStoreOptions {
  readonly r2?: R2Bucket | null;
  readonly buildId?: string | null;
  readonly assets: Pick<Fetcher, 'fetch'>;
  readonly origin: string;
  readonly storeOpts?: AssetsStoreOptions | null;
}

/**
 * Creates a composite `SourceMapStore` that tries `SOURCEMAPS_R2` first when bound with a
 * valid `buildId`, and falls back transparently to `createAssetsMapStore(assets, origin)`.
 */
export function createCompositeMapStore(opts: CompositeMapStoreOptions): SourceMapStore {
  const assetsStore = createAssetsMapStore(opts.assets, opts.origin, opts.storeOpts);
  const r2Store =
    opts.r2 && typeof opts.buildId === 'string' && isSafeBuildId(opts.buildId)
      ? createR2MapStore(opts.r2, opts.buildId, opts.storeOpts)
      : null;

  return {
    async get(scriptPathname: string): Promise<ParsedSourceMap | null> {
      if (r2Store) {
        try {
          const hit = await r2Store.get(scriptPathname);
          if (hit) return hit;
        } catch {
          // Fall back cleanly to Workers Static Assets.
        }
      }
      return assetsStore.get(scriptPathname);
    },
  };
}
