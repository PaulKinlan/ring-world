// Starts an ephemeral Vite server for `apps/web` (`startBenchServer` dev mode for SPA
// `/r/*` routes & arbitrary minimal test fixtures; `startPrebundledBenchServer` builds
// `apps/web/src/bench/runner.html` once into static immutable ES bundles & workers,
// eliminating ~9,600 unbundled ESM requests per `pnpm bench` run).
import { execFile } from 'node:child_process';
import { createReadStream, existsSync, rmSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { createServer as createViteServer, type Plugin, type ViteDevServer } from 'vite';
import { buildRunner } from './build-runner.ts';
import { createBundleDir } from './bundle-dir.ts';
import { REPO_ROOT } from './discover.ts';
import { benchFlagManifestPlugin } from './flag-manifest.ts';
import { BENCH_MODELS_URL_PREFIX, benchModelsPlugin, resolveBenchModelAsset } from './models.ts';
import {
  BENCH_SURFACES_URL_PREFIX,
  benchSurfacesPlugin,
  resolveBenchSurfaceAsset,
} from './surfaces.ts';

export interface BenchServer {
  readonly url: string;
  close(): Promise<void>;
}

export interface PrebundledBenchServerOptions {
  /** Temporary directory prefix for the built static bundle (default `arcward-bench-bundle-`). */
  tempPrefix?: string;
  /** Release compiler memory before starting memory-intensive software captures. */
  isolateBuild?: boolean;
}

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
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function sendJsonError(res: ServerResponse, status: number, message: string): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({ error: message }));
}

function streamStaticFile(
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

function isolationAndSpaPlugin(): Plugin {
  return {
    name: 'arcward-bench-isolation',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        if (req.url && (req.url.startsWith('/r/') || req.url.startsWith('/w/'))) {
          req.url = '/index.html';
        }
        next();
      });
    },
  };
}

async function buildIsolatedRunner(repoRoot: string, outDir: string): Promise<void> {
  // Set native pool sizes before Node loads Rolldown. Host CPU count overstates the
  // memory available per build on shared VMs (#7177). Leave the parent untouched.
  const capped = (value: string | undefined) => (value && /^[1-3]$/.test(value) ? value : '4');
  const env = {
    ...process.env,
    RAYON_NUM_THREADS: capped(process.env.RAYON_NUM_THREADS),
    TOKIO_WORKER_THREADS: capped(process.env.TOKIO_WORKER_THREADS),
    MALLOC_ARENA_MAX: capped(process.env.MALLOC_ARENA_MAX),
  };
  try {
    // Wait for process exit, not just Vite completion: Rolldown can retain GiBs (#7107).
    await promisify(execFile)(
      process.execPath,
      [join(import.meta.dirname, 'build-runner.ts'), repoRoot, outDir],
      { env },
    );
  } catch (error) {
    if (error instanceof Error && 'signal' in error && error.signal) {
      throw new Error(`Bench prebundle killed by ${error.signal}: ${error.message}`, {
        cause: error,
      });
    }
    throw error;
  }
}

/**
 * Builds `apps/web/src/bench/runner.html` once into a temporary directory and serves the
 * compiled static ES bundles, workers, `/assets/surfaces/`, and `/assets/models/` with
 * immutable cache headers and COOP/COEP isolation headers.
 */
export async function startPrebundledBenchServer(
  repoRoot = REPO_ROOT,
  opts: PrebundledBenchServerOptions = {},
): Promise<BenchServer> {
  const webRoot = resolve(repoRoot, 'apps/web');
  const runnerInput = resolve(webRoot, 'src/bench/runner.html');
  if (!existsSync(runnerInput)) {
    throw new Error(`Missing bench runner entry ${runnerInput}`);
  }
  const surfacesRoot = resolve(repoRoot, 'assets', 'surfaces');
  const modelsRoot = resolve(repoRoot, 'assets', 'models');
  const outDir = createBundleDir(tmpdir(), opts.tempPrefix);

  try {
    if (opts.isolateBuild) {
      await buildIsolatedRunner(repoRoot, outDir);
    } else {
      await buildRunner(repoRoot, outDir);
    }
    const entryHtml = resolve(outDir, 'src/bench/runner.html');
    if (!existsSync(entryHtml)) {
      throw new Error(`Prebundled bench build missing ${entryHtml}`);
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
          !streamStaticFile(req, res, asset.filePath, asset.contentType, asset.cacheControl)
        ) {
          sendJsonError(res, 404, 'not found');
        }
        return;
      }

      if (rawPath.startsWith(BENCH_MODELS_URL_PREFIX)) {
        const asset = resolveBenchModelAsset(modelsRoot, url);
        if (
          !asset ||
          !streamStaticFile(req, res, asset.filePath, asset.contentType, asset.cacheControl)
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
      if (!streamStaticFile(req, res, bundlePath, mime, cacheControl)) {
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
      throw new Error('failed to bind ephemeral prebundled bench server');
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

export async function startBenchServer(repoRoot = REPO_ROOT): Promise<BenchServer> {
  const webRoot = resolve(repoRoot, 'apps/web');
  const server: ViteDevServer = await createViteServer({
    root: webRoot,
    configFile: false,
    logLevel: 'error',
    define: { 'import.meta.env.ARCWARD_BUILD': JSON.stringify('bench') },
    worker: { format: 'es' },
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false,
      fs: { allow: [repoRoot] },
    },
    plugins: [
      isolationAndSpaPlugin(),
      benchFlagManifestPlugin(repoRoot),
      benchSurfacesPlugin(repoRoot),
      benchModelsPlugin(repoRoot),
    ],
  });
  try {
    await server.listen();
    const addr = server.httpServer?.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('failed to bind ephemeral bench Vite server');
    }
    return {
      url: `http://127.0.0.1:${addr.port}`,
      async close() {
        await server.close();
      },
    };
  } catch (err) {
    await server.close();
    throw err;
  }
}
