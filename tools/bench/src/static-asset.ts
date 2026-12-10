// Shared allowlisted static asset resolver and cross-origin-isolated Vite middleware
// for `@arcward/tool-bench` (`/assets/surfaces/` and `/assets/models/`).
import { createReadStream, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type { Plugin } from 'vite';

export interface ResolvedStaticAsset {
  filePath: string;
  relPath: string;
  contentType: string;
  cacheControl: string;
}

export interface StaticAssetRule {
  urlPrefix: string;
  classify: (relPath: string) => { contentType: string; cacheControl: string } | null;
}

/**
 * Resolves a request URL under `rule.urlPrefix` against `assetRoot`, rejecting malformed URIs,
 * backslashes, NUL bytes, empty/. /.. segments, path traversal outside `assetRoot`, and files
 * not accepted by `rule.classify`.
 */
export function resolveAllowlistedAsset(
  assetRoot: string,
  url: string,
  rule: StaticAssetRule,
): ResolvedStaticAsset | null {
  if (
    typeof assetRoot !== 'string' ||
    assetRoot.trim().length === 0 ||
    typeof url !== 'string' ||
    !rule ||
    typeof rule !== 'object' ||
    typeof rule.urlPrefix !== 'string' ||
    typeof rule.classify !== 'function'
  ) {
    return null;
  }
  const pathEnd = url.search(/[?#]/);
  const rawPath = pathEnd >= 0 ? url.slice(0, pathEnd) : url;
  if (!rawPath.startsWith(rule.urlPrefix)) return null;

  let relPath: string;
  try {
    relPath = decodeURIComponent(rawPath.slice(rule.urlPrefix.length));
  } catch {
    return null;
  }
  if (relPath === '' || relPath.includes('\\') || relPath.includes('\0')) return null;
  const segments = relPath.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;

  const meta = rule.classify(relPath);
  if (!meta) return null;

  const rootAbs = resolve(assetRoot);
  const filePath = resolve(rootAbs, relPath);
  if (!filePath.startsWith(`${rootAbs}${sep}`)) return null;
  return { filePath, relPath, contentType: meta.contentType, cacheControl: meta.cacheControl };
}

/**
 * Builds a Vite dev-server plugin serving allowlisted files under `assetRoot` with COOP/COEP/CORP
 * headers so Cross-Origin-Isolated WebGPU/SharedArrayBuffer workers can fetch them cleanly.
 */
export function createBenchStaticPlugin(
  name: string,
  assetRoot: string,
  rule: StaticAssetRule,
): Plugin {
  return {
    name,
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        const pathEnd = url.search(/[?#]/);
        const rawPath = pathEnd >= 0 ? url.slice(0, pathEnd) : url;
        if (!rawPath.startsWith(rule.urlPrefix)) {
          next();
          return;
        }

        const method = (req.method ?? 'GET').toUpperCase();
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        res.setHeader('X-Content-Type-Options', 'nosniff');

        if (method !== 'GET' && method !== 'HEAD') {
          res.statusCode = 405;
          res.setHeader('Allow', 'GET, HEAD');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end('{"error":"method not allowed"}');
          return;
        }

        const asset = resolveAllowlistedAsset(assetRoot, url, rule);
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
