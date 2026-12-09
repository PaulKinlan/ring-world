// Static middleware serving `<repo>/assets/models/` at `/assets/models/` during
// `startBenchServer` (`pnpm bench`, `--visual`, `--gpu-check`) with cross-origin isolation headers
// matching `apps/web/dev/models.ts` (#1928). Kept local to `@arcward/tool-bench` to obey
// layer-8 / package-boundary import rules (`tools/check/src/imports.ts`).
import { createReadStream, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type { Plugin } from 'vite';

export const BENCH_MODELS_URL_PREFIX = '/assets/models/';
export const BENCH_MODELS_MANIFEST_CACHE = 'public, max-age=300';
export const BENCH_MODELS_GLB_CACHE = 'public, max-age=31536000, immutable';

const MODEL_GLB_HASHED_REL_RE = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*\.[0-9a-f]{8}\.glb$/;
const MODEL_GLB_UNHASHED_REL_RE = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*\.glb$/;

export interface ResolvedBenchModelAsset {
  filePath: string;
  relPath: string;
  contentType: string;
  cacheControl: string;
}

/**
 * Resolves a `/assets/models/<rel>` URL to an allowlisted runtime file (`manifest.json`
 * or `*.glb`) under `modelsRoot`, returning `null` for disallowed paths (`README.md`,
 * `SOURCE.md`), malformed encodings, NUL bytes, backslashes, or path traversal.
 */
export function resolveBenchModelAsset(
  modelsRoot: string,
  url: string,
): ResolvedBenchModelAsset | null {
  const pathEnd = url.search(/[?#]/);
  const rawPath = pathEnd >= 0 ? url.slice(0, pathEnd) : url;
  if (!rawPath.startsWith(BENCH_MODELS_URL_PREFIX)) return null;

  let relPath: string;
  try {
    relPath = decodeURIComponent(rawPath.slice(BENCH_MODELS_URL_PREFIX.length));
  } catch {
    return null;
  }
  if (relPath === '' || relPath.includes('\\') || relPath.includes('\0')) return null;
  const segments = relPath.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;

  let contentType: string;
  let cacheControl: string;
  if (relPath === 'manifest.json') {
    contentType = 'application/json; charset=utf-8';
    cacheControl = BENCH_MODELS_MANIFEST_CACHE;
  } else if (MODEL_GLB_HASHED_REL_RE.test(relPath)) {
    contentType = 'model/gltf-binary';
    cacheControl = BENCH_MODELS_GLB_CACHE;
  } else if (MODEL_GLB_UNHASHED_REL_RE.test(relPath)) {
    contentType = 'model/gltf-binary';
    cacheControl = BENCH_MODELS_MANIFEST_CACHE;
  } else {
    return null;
  }

  const rootAbs = resolve(modelsRoot);
  const filePath = resolve(rootAbs, relPath);
  if (!filePath.startsWith(`${rootAbs}${sep}`)) return null;
  return { filePath, relPath, contentType, cacheControl };
}

/** Vite dev-server plugin mounting `<repoRoot>/assets/models/` at `/assets/models/`. */
export function benchModelsPlugin(repoRoot: string): Plugin {
  const modelsRoot = resolve(repoRoot, 'assets', 'models');

  return {
    name: 'arcward-bench-models',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        const pathEnd = url.search(/[?#]/);
        const rawPath = pathEnd >= 0 ? url.slice(0, pathEnd) : url;
        if (!rawPath.startsWith(BENCH_MODELS_URL_PREFIX)) {
          next();
          return;
        }

        const method = (req.method ?? 'GET').toUpperCase();
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');

        if (method !== 'GET' && method !== 'HEAD') {
          res.statusCode = 405;
          res.setHeader('Allow', 'GET, HEAD');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end('{"error":"method not allowed"}');
          return;
        }

        const asset = resolveBenchModelAsset(modelsRoot, url);
        if (!asset) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end('{"error":"not found"}');
          return;
        }

        let size: number;
        try {
          const st = statSync(asset.filePath);
          if (!st.isFile()) throw new Error('not a file');
          size = st.size;
        } catch {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end('{"error":"not found"}');
          return;
        }

        res.statusCode = 200;
        res.setHeader('Content-Type', asset.contentType);
        res.setHeader('Content-Length', String(size));
        res.setHeader('Cache-Control', asset.cacheControl);
        if (method === 'HEAD') {
          res.end();
          return;
        }
        const stream = createReadStream(asset.filePath);
        res.on('close', () => {
          if (!res.writableEnded) stream.destroy();
        });
        stream.on('error', () => {
          if (!res.headersSent) {
            res.statusCode = 500;
            res.end();
          } else {
            res.destroy();
          }
        });
        stream.pipe(res);
      });
    },
  };
}
