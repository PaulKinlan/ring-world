// Serves the committed 3D model library (`assets/models/`) at `/assets/models/` during
// `pnpm dev` / `pnpm wb` / `pnpm bench` and Vitest browser runs, and copies its runtime
// files (`manifest.json` and `*.glb`, excluding `README.md` / `SOURCE.md`) into
// `dist/assets/models/` during `vite build` for Cloudflare Workers Static Assets (#1416).
import { cpSync, createReadStream, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import type { Plugin } from 'vite';

export const MODELS_URL_PREFIX = '/assets/models/';
export const MODELS_MANIFEST_CACHE = 'public, max-age=300';
export const MODELS_GLB_CACHE = 'public, max-age=31536000, immutable';

const MODEL_GLB_REL_RE = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*\.[0-9a-f]{8}\.glb$/;
const MODEL_GLB_UNHASHED_REL_RE = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*\.glb$/;

export interface ResolvedModelAsset {
  filePath: string;
  relPath: string;
  contentType: string;
  cacheControl: string;
}

/**
 * Resolves a `/assets/models/<rel>` URL to an allowlisted runtime file (`manifest.json`
 * or `*.glb`) under `modelsRoot`, or returns `null` when outside the prefix, invalid, or
 * disallowed (e.g. `README.md`, `SOURCE.md`, or `..` traversal).
 */
export function resolveModelAsset(modelsRoot: string, url: string): ResolvedModelAsset | null {
  const pathEnd = url.search(/[?#]/);
  const rawPath = pathEnd >= 0 ? url.slice(0, pathEnd) : url;
  if (!rawPath.startsWith(MODELS_URL_PREFIX)) return null;

  let relPath: string;
  try {
    relPath = decodeURIComponent(rawPath.slice(MODELS_URL_PREFIX.length));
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
    cacheControl = MODELS_MANIFEST_CACHE;
  } else if (MODEL_GLB_REL_RE.test(relPath)) {
    contentType = 'model/gltf-binary';
    cacheControl = MODELS_GLB_CACHE;
  } else if (MODEL_GLB_UNHASHED_REL_RE.test(relPath)) {
    contentType = 'model/gltf-binary';
    cacheControl = MODELS_MANIFEST_CACHE;
  } else {
    return null;
  }

  const rootAbs = resolve(modelsRoot);
  const filePath = resolve(rootAbs, relPath);
  if (!filePath.startsWith(`${rootAbs}${sep}`)) return null;
  return { filePath, relPath, contentType, cacheControl };
}

/**
 * Copies only runtime model assets (`manifest.json` and `*.glb`, excluding `README.md`,
 * `SOURCE.md`, and any non-GLB files) from `modelsRoot` into `<outDir>/assets/models/`.
 * Returns the number of files copied (0 when `modelsRoot` does not exist yet).
 */
export function copyModelAssets(modelsRoot: string, outDir: string): number {
  if (!existsSync(modelsRoot)) return 0;
  const destRoot = join(outDir, 'assets', 'models');
  let copied = 0;

  const manifestSrc = join(modelsRoot, 'manifest.json');
  if (existsSync(manifestSrc)) {
    mkdirSync(destRoot, { recursive: true });
    cpSync(manifestSrc, join(destRoot, 'manifest.json'));
    copied++;
  }

  const walk = (srcDir: string, relDir: string) => {
    for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
      const srcPath = join(srcDir, entry.name);
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(srcPath, rel);
      } else if (entry.isFile() && entry.name.endsWith('.glb')) {
        const destPath = join(destRoot, rel);
        mkdirSync(dirname(destPath), { recursive: true });
        cpSync(srcPath, destPath);
        copied++;
      }
    }
  };
  walk(modelsRoot, '');
  return copied;
}

/**
 * Vite plugin mounting `<repo>/assets/models/` at `/assets/models/` in dev/test and
 * copying runtime files (`manifest.json`, `*.glb`) into `<outDir>/assets/models/` on build.
 */
export function models(repo: string): Plugin {
  const modelsRoot = resolve(repo, 'assets', 'models');
  let outDir = '';
  let isBuild = false;

  return {
    name: 'arcward-models',
    configResolved(cfg) {
      isBuild = cfg.command === 'build';
      outDir = resolve(cfg.root, cfg.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        const pathEnd = url.search(/[?#]/);
        const rawPath = pathEnd >= 0 ? url.slice(0, pathEnd) : url;
        if (!rawPath.startsWith(MODELS_URL_PREFIX)) {
          next();
          return;
        }

        const method = (req.method ?? 'GET').toUpperCase();
        // Match the collector Worker's isolation headers so COEP-isolated workers can fetch
        // models cleanly in local dev without CORP blocks.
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

        const asset = resolveModelAsset(modelsRoot, url);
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
    closeBundle() {
      if (!isBuild || !outDir) return;
      copyModelAssets(modelsRoot, outDir);
    },
  };
}
