// Static middleware serving `<repo>/assets/surfaces/` at `/assets/surfaces/` during
// `startBenchServer` (`pnpm bench`, `--visual`, `--gpu-check`) with cross-origin isolation headers
// matching `apps/web/dev/surfaces.ts` (#733). Kept local to `@arcward/tool-bench` to obey
// layer-8 / package-boundary import rules (`tools/check/src/imports.ts`).
import { createReadStream, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type { Plugin } from 'vite';

export const BENCH_SURFACES_URL_PREFIX = '/assets/surfaces/';
export const BENCH_SURFACES_MANIFEST_CACHE = 'public, max-age=300';
export const BENCH_SURFACES_TEXTURE_CACHE = 'public, max-age=31536000, immutable';

const TEXTURE_REL_RE = /^(?:1k|2k)\/(?:bc|fallback)\/[a-zA-Z0-9._-]+\.(ktx2|png)$/;

export interface ResolvedBenchSurfaceAsset {
  filePath: string;
  relPath: string;
  contentType: string;
  cacheControl: string;
}

/**
 * Resolves a `/assets/surfaces/<rel>` URL to an allowlisted file under `surfacesRoot`,
 * returning `null` for disallowed paths, docs (`README.md`), NUL bytes, or path traversal.
 */
export function resolveBenchSurfaceAsset(
  surfacesRoot: string,
  url: string,
): ResolvedBenchSurfaceAsset | null {
  const pathEnd = url.search(/[?#]/);
  const rawPath = pathEnd >= 0 ? url.slice(0, pathEnd) : url;
  if (!rawPath.startsWith(BENCH_SURFACES_URL_PREFIX)) return null;

  let relPath: string;
  try {
    relPath = decodeURIComponent(rawPath.slice(BENCH_SURFACES_URL_PREFIX.length));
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
    cacheControl = BENCH_SURFACES_MANIFEST_CACHE;
  } else {
    const m = TEXTURE_REL_RE.exec(relPath);
    if (!m) return null;
    contentType = m[1] === 'ktx2' ? 'image/ktx2' : 'image/png';
    cacheControl = BENCH_SURFACES_TEXTURE_CACHE;
  }

  const rootAbs = resolve(surfacesRoot);
  const filePath = resolve(rootAbs, relPath);
  if (!filePath.startsWith(`${rootAbs}${sep}`)) return null;
  return { filePath, relPath, contentType, cacheControl };
}

/** Vite dev-server plugin mounting `<repoRoot>/assets/surfaces/` at `/assets/surfaces/`. */
export function benchSurfacesPlugin(repoRoot: string): Plugin {
  const surfacesRoot = resolve(repoRoot, 'assets', 'surfaces');

  return {
    name: 'arcward-bench-surfaces',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        const pathEnd = url.search(/[?#]/);
        const rawPath = pathEnd >= 0 ? url.slice(0, pathEnd) : url;
        if (!rawPath.startsWith(BENCH_SURFACES_URL_PREFIX)) {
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

        const asset = resolveBenchSurfaceAsset(surfacesRoot, url);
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
