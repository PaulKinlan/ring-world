// Serves the checked-in verified public benchmarks snapshot (`docs/perf/public-benchmarks-snapshot.json`)
// at `/benchmarks/data.json` during `vite dev` and copies it to `dist/benchmarks/data.json` during
// `vite build` for Cloudflare Workers Static Assets deployment (Task web-public-benchmarks-page, #5629).
import { cpSync, createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Plugin } from 'vite';

export const BENCHMARKS_DATA_URL = '/benchmarks/data.json';
export const BENCHMARKS_DATA_CACHE = 'public, max-age=300';
export const BENCHMARKS_SNAPSHOT_REL = 'docs/perf/public-benchmarks-snapshot.json';

/** Resolves the absolute path to `docs/perf/public-benchmarks-snapshot.json` inside `repoRoot`. */
export function resolveBenchmarksSnapshotPath(repoRoot: string): string {
  return resolve(repoRoot, BENCHMARKS_SNAPSHOT_REL);
}

/**
 * Copies `docs/perf/public-benchmarks-snapshot.json` into `<outDir>/benchmarks/data.json` when
 * present. Returns `true` if copied, or `false` if the snapshot has not been generated yet.
 */
export function copyBenchmarksSnapshot(repoRoot: string, outDir: string): boolean {
  const src = resolveBenchmarksSnapshotPath(repoRoot);
  if (!existsSync(src)) return false;
  const dest = join(outDir, 'benchmarks', 'data.json');
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest);
  return true;
}

/** Strips query string and fragment from a request URL. */
function stripQueryAndHash(url: string): string {
  const idx = url.search(/[?#]/);
  return idx >= 0 ? url.slice(0, idx) : url;
}

/**
 * Vite plugin serving `<repoRoot>/docs/perf/public-benchmarks-snapshot.json` at
 * `/benchmarks/data.json` during `vite dev` and copying it to `dist/benchmarks/data.json`
 * during `vite build`.
 */
export function benchmarksDataPlugin(repoRoot: string): Plugin {
  const snapshotPath = resolveBenchmarksSnapshotPath(repoRoot);
  let outDir = '';
  let isBuild = false;

  return {
    name: 'arcward-benchmarks-data',
    configResolved(cfg) {
      isBuild = cfg.command === 'build';
      outDir = resolve(cfg.root, cfg.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawPath = stripQueryAndHash(req.url ?? '');
        if (rawPath !== BENCHMARKS_DATA_URL) {
          next();
          return;
        }

        const method = (req.method ?? 'GET').toUpperCase();
        // Match the collector Worker's isolation and security headers in local dev.
        res.setHeader('X-Content-Type-Options', 'nosniff');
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

        let size: number;
        try {
          const st = statSync(snapshotPath);
          if (!st.isFile()) throw new Error('not a file');
          size = st.size;
        } catch {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end('{"error":"benchmarks snapshot not found"}');
          return;
        }

        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Length', String(size));
        res.setHeader('Cache-Control', BENCHMARKS_DATA_CACHE);
        if (method === 'HEAD') {
          res.end();
          return;
        }

        const stream = createReadStream(snapshotPath);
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
      copyBenchmarksSnapshot(repoRoot, outDir);
    },
  };
}
