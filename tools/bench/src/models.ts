// Static middleware serving `<repo>/assets/models/` at `/assets/models/` during
// `startBenchServer` (`pnpm bench`, `--visual`, `--gpu-check`) with cross-origin isolation headers
// matching `apps/web/dev/models.ts` (#1416, #1928). Kept local to `@arcward/tool-bench` to obey
// layer-8 / package-boundary import rules (`tools/check/src/imports.ts`).
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import {
  createBenchStaticPlugin,
  type ResolvedStaticAsset,
  resolveAllowlistedAsset,
  type StaticAssetRule,
} from './static-asset.ts';

export const BENCH_MODELS_URL_PREFIX = '/assets/models/';
export const BENCH_MODELS_MANIFEST_CACHE = 'public, max-age=300';
export const BENCH_MODELS_GLB_CACHE = 'public, max-age=31536000, immutable';

const MODEL_GLB_REL_RE = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*\.[0-9a-f]{8}\.glb$/;
const MODEL_GLB_UNHASHED_REL_RE = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*\.glb$/;

export type ResolvedBenchModelAsset = ResolvedStaticAsset;

const MODELS_RULE: StaticAssetRule = {
  urlPrefix: BENCH_MODELS_URL_PREFIX,
  classify(relPath) {
    if (relPath === 'manifest.json') {
      return {
        contentType: 'application/json; charset=utf-8',
        cacheControl: BENCH_MODELS_MANIFEST_CACHE,
      };
    }
    if (MODEL_GLB_REL_RE.test(relPath)) {
      return {
        contentType: 'model/gltf-binary',
        cacheControl: BENCH_MODELS_GLB_CACHE,
      };
    }
    if (MODEL_GLB_UNHASHED_REL_RE.test(relPath)) {
      return {
        contentType: 'model/gltf-binary',
        cacheControl: BENCH_MODELS_MANIFEST_CACHE,
      };
    }
    return null;
  },
};

/**
 * Resolves a `/assets/models/<rel>` URL to an allowlisted runtime file (`manifest.json` or `*.glb`)
 * under `modelsRoot`, returning `null` for disallowed paths, docs (`README.md`/`SOURCE.md`),
 * NUL bytes, or path traversal.
 */
export function resolveBenchModelAsset(
  modelsRoot: string,
  url: string,
): ResolvedBenchModelAsset | null {
  return resolveAllowlistedAsset(modelsRoot, url, MODELS_RULE);
}

/** Vite dev-server plugin mounting `<repoRoot>/assets/models/` at `/assets/models/`. */
export function benchModelsPlugin(repoRoot: string): Plugin {
  return createBenchStaticPlugin(
    'arcward-bench-models',
    resolve(repoRoot, 'assets', 'models'),
    MODELS_RULE,
  );
}
