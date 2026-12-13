// Serves `docs/perf/public-benchmarks-snapshot.json` at `/benchmarks/data.json` during `vite dev`
// and copies it to `<outDir>/benchmarks/data.json` during `vite build` (`#5629`).
import { copyFileSync, createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { Plugin } from 'vite';

export const BENCHMARKS_DATA_PATH = '/benchmarks/data.json';
export const BENCHMARKS_DATA_CACHE = 'public, max-age=300';
const SNAPSHOT_REL_PATH = join('docs', 'perf', 'public-benchmarks-snapshot.json');

/**
 * Returns the snapshot path on disk when the request URL targets `/benchmarks/data.json` and
 * `docs/perf/public-benchmarks-snapshot.json` exists; otherwise returns `null`.
 */
export function resolveBenchmarksSnapshotFile(repoRoot: string, url: string): string | null {
  const pathEnd = url.search(/[?#]/);
  const rawPath = pathEnd >= 0 ? url.slice(0, pathEnd) : url;
  if (rawPath !== BENCHMARKS_DATA_PATH) return null;
  const target = resolve(repoRoot, SNAPSHOT_REL_PATH);
  try {
    if (!existsSync(target) || !statSync(target).isFile()) return null;
    return target;
  } catch {
    return null;
  }
}

/**
 * Copies `docs/perf/public-benchmarks-snapshot.json` into `<outDir>/benchmarks/data.json` if
 * present. Returns `true` when copied.
 */
export function copyBenchmarksSnapshot(repoRoot: string, outDir: string): boolean {
  const src = resolve(repoRoot, SNAPSHOT_REL_PATH);
  try {
    if (!existsSync(src) || !statSync(src).isFile()) return false;
  } catch {
    return false;
  }
  const dest = join(outDir, 'benchmarks', 'data.json');
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
  return true;
}

/** Vite plugin serving/copying the compiled public benchmarks snapshot at `/benchmarks/data.json`. */
export function benchmarksDataPlugin(repoRoot: string): Plugin {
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
        const url = req.url ?? '';
        const pathEnd = url.search(/[?#]/);
        const rawPath = pathEnd >= 0 ? url.slice(0, pathEnd) : url;
        if (rawPath !== BENCHMARKS_DATA_PATH) {
          next();
          return;
        }

        const method = (req.method ?? 'GET').toUpperCase();
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('X-Content-Type-Options', 'nosniff');

        if (method !== 'GET' && method !== 'HEAD') {
          res.statusCode = 405;
          res.setHeader('Allow', 'GET, HEAD');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end('{"error":"method not allowed"}');
          return;
        }

        const filePath = resolveBenchmarksSnapshotFile(repoRoot, url);
        if (!filePath) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end('{"error":"not found"}');
          return;
        }

        const size = statSync(filePath).size;
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Length', String(size));
        res.setHeader('Cache-Control', BENCHMARKS_DATA_CACHE);
        if (method === 'HEAD') {
          res.end();
          return;
        }
        const stream = createReadStream(filePath);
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
