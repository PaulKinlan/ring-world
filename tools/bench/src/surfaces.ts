// Static middleware serving `<repo>/assets/surfaces/` at `/assets/surfaces/` during
// `startBenchServer` (`pnpm bench`, `--visual`, `--gpu-check`) with cross-origin isolation headers
// matching `apps/web/dev/surfaces.ts` (#733). Kept local to `@arcward/tool-bench` to obey
// layer-8 / package-boundary import rules (`tools/check/src/imports.ts`).
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import {
  createBenchStaticPlugin,
  type ResolvedStaticAsset,
  resolveAllowlistedAsset,
  type StaticAssetRule,
} from './static-asset.ts';

export const BENCH_SURFACES_URL_PREFIX = '/assets/surfaces/';
export const BENCH_SURFACES_MANIFEST_CACHE = 'public, max-age=300';
export const BENCH_SURFACES_TEXTURE_CACHE = 'public, max-age=31536000, immutable';

const TEXTURE_REL_RE = /^(?:1k|2k)\/(?:bc|fallback)\/[a-zA-Z0-9._-]+\.(ktx2|png)$/;

export type ResolvedBenchSurfaceAsset = ResolvedStaticAsset;

const SURFACES_RULE: StaticAssetRule = {
  urlPrefix: BENCH_SURFACES_URL_PREFIX,
  classify(relPath) {
    if (relPath === 'manifest.json') {
      return {
        contentType: 'application/json; charset=utf-8',
        cacheControl: BENCH_SURFACES_MANIFEST_CACHE,
      };
    }
    const m = TEXTURE_REL_RE.exec(relPath);
    if (!m) return null;
    return {
      contentType: m[1] === 'ktx2' ? 'image/ktx2' : 'image/png',
      cacheControl: BENCH_SURFACES_TEXTURE_CACHE,
    };
  },
};

/**
 * Resolves a `/assets/surfaces/<rel>` URL to an allowlisted file under `surfacesRoot`,
 * returning `null` for disallowed paths, docs (`README.md`), NUL bytes, or path traversal.
 */
export function resolveBenchSurfaceAsset(
  surfacesRoot: string,
  url: string,
): ResolvedBenchSurfaceAsset | null {
  return resolveAllowlistedAsset(surfacesRoot, url, SURFACES_RULE);
}

/** Vite dev-server plugin mounting `<repoRoot>/assets/surfaces/` at `/assets/surfaces/`. */
export function benchSurfacesPlugin(repoRoot: string): Plugin {
  return createBenchStaticPlugin(
    'arcward-bench-surfaces',
    resolve(repoRoot, 'assets', 'surfaces'),
    SURFACES_RULE,
  );
}
