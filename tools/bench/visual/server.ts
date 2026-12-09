// Pre-builds `apps/web/src/bench/runner.html` once into a temporary directory and serves the
// compiled ES bundles & workers with immutable cache headers plus `/assets/surfaces/` and
// `/assets/models/` and COOP/COEP isolation headers, eliminating ~9,600 unbundled Vite dev
// requests and repeated ESM parses across visual comparison runs (#2048).
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { build } from 'vite';
import { REPO_ROOT } from '../src/discover.ts';
import type { BenchServer } from '../src/server.ts';
import { BENCH_SURFACES_URL_PREFIX, resolveBenchSurfaceAsset } from '../src/surfaces.ts';

const MODELS_URL_PREFIX = '/assets/models/';
const MODELS_MANIFEST_CACHE = 'public, max-age=300';
const MODELS_GLB_CACHE = 'public, max-age=31536000, immutable';
const MODEL_GLB_REL_RE = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*\.[0-9a-f]{8}\.glb$/;
const MODEL_GLB_UNHASHED_REL_RE = /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*\.glb$/;

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ktx2': 'image/ktx2',
  '.glb': 'model/gltf-binary',
};

function setIsolationHeaders(res: ServerResponse): void {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

function sendJsonError(res: ServerResponse, status: number, message: string): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ error: message }));
}

function streamFile(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  contentType: string,
  cacheControl: string,
): boolean {
  let size: number;
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    size = st.size;
  } catch {
    return false;
  }
  const method = (req.method ?? 'GET').toUpperCase();
  res.statusCode = 200;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', String(size));
  res.setHeader('Cache-Control', cacheControl);
  if (method === 'HEAD') {
    res.end();
    return true;
  }
  const stream = createReadStream(filePath);
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.on('error', () => {
    if (!res.headersSent) res.statusCode = 500;
    if (!res.writableEnded) res.end();
  });
  stream.pipe(res);
  return true;
}

/**
 * Resolves an allowlisted `/assets/models/<rel>` request under `modelsRoot`, returning `null`
 * for disallowed filenames (`README.md`, `SOURCE.md`), traversal, or malformed paths.
 */
export function resolveVisualModelAsset(
  modelsRoot: string,
  url: string,
): { filePath: string; contentType: string; cacheControl: string } | null {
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
  return { filePath, contentType, cacheControl };
}

function resolveBundleFile(bundleRoot: string, rawPath: string): string | null {
  let rel: string;
  try {
    rel = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  const trimmed = rel.replace(/^\/+/, '');
  if (trimmed === '' || trimmed.includes('\\') || trimmed.includes('\0')) return null;
  const segments = trimmed.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;
  const rootAbs = resolve(bundleRoot);
  const candidate = resolve(rootAbs, trimmed);
  if (!candidate.startsWith(`${rootAbs}${sep}`)) return null;
  return candidate;
}

/**
 * Builds `apps/web/src/bench/runner.html` once into a temporary directory and serves the
 * bundled static assets + `/assets/surfaces/` + `/assets/models/` with COOP/COEP headers.
 */
export async function startVisualServer(repoRoot: string = REPO_ROOT): Promise<BenchServer> {
  const webRoot = resolve(repoRoot, 'apps/web');
  const surfacesRoot = resolve(repoRoot, 'assets', 'surfaces');
  const modelsRoot = resolve(repoRoot, 'assets', 'models');
  const outDir = mkdtempSync(join(tmpdir(), 'arcward-visual-bundle-'));

  try {
    await build({
      root: webRoot,
      configFile: false,
      logLevel: 'error',
      define: { 'import.meta.env.ARCWARD_BUILD': JSON.stringify('bench') },
      worker: { format: 'es' },
      build: {
        outDir,
        emptyOutDir: true,
        minify: false,
        sourcemap: false,
        target: 'es2023',
        rolldownOptions: {
          input: {
            runner: resolve(webRoot, 'src/bench/runner.html'),
          },
        },
      },
    });
    const entryHtml = resolve(outDir, 'src/bench/runner.html');
    if (!existsSync(entryHtml)) {
      throw new Error(`Visual bundle build missing ${entryHtml}`);
    }

    const httpServer = createServer((req, res) => {
      setIsolationHeaders(res);
      const url = req.url ?? '/';
      const pathEnd = url.search(/[?#]/);
      const rawPath = pathEnd >= 0 ? url.slice(0, pathEnd) : url;
      const method = (req.method ?? 'GET').toUpperCase();

      if (method !== 'GET' && method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        sendJsonError(res, 405, 'method not allowed');
        return;
      }

      if (rawPath.startsWith(BENCH_SURFACES_URL_PREFIX)) {
        const asset = resolveBenchSurfaceAsset(surfacesRoot, url);
        if (
          !asset ||
          !streamFile(req, res, asset.filePath, asset.contentType, asset.cacheControl)
        ) {
          sendJsonError(res, 404, 'not found');
        }
        return;
      }

      if (rawPath.startsWith(MODELS_URL_PREFIX)) {
        const asset = resolveVisualModelAsset(modelsRoot, url);
        if (
          !asset ||
          !streamFile(req, res, asset.filePath, asset.contentType, asset.cacheControl)
        ) {
          sendJsonError(res, 404, 'not found');
        }
        return;
      }

      const bundlePath =
        rawPath === '/' || rawPath === '/src/bench/runner.html'
          ? entryHtml
          : resolveBundleFile(outDir, rawPath);
      if (!bundlePath) {
        sendJsonError(res, 404, 'not found');
        return;
      }
      const ext = extname(bundlePath).toLowerCase();
      const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream';
      const cacheControl =
        rawPath.startsWith('/assets/') && ext !== '.html'
          ? 'public, max-age=31536000, immutable'
          : 'no-cache';
      if (!streamFile(req, res, bundlePath, mime, cacheControl)) {
        sendJsonError(res, 404, 'not found');
      }
    });

    await new Promise<void>((resolveListen, rejectListen) => {
      httpServer.once('error', rejectListen);
      httpServer.listen(0, '127.0.0.1', () => {
        httpServer.off('error', rejectListen);
        resolveListen();
      });
    });

    const addr = httpServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('failed to bind ephemeral visual bench server');
    }
    return {
      url: `http://127.0.0.1:${addr.port}`,
      async close() {
        await new Promise<void>((resolveClose) => {
          httpServer.close(() => resolveClose());
          httpServer.closeAllConnections();
        });
        rmSync(outDir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    rmSync(outDir, { recursive: true, force: true });
    throw err;
  }
}
