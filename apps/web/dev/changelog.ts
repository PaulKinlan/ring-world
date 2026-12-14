// Vite plugin serving `/changelog`, `/changelog.xml`, and `/changelog.json` in dev and
// emitting static zero-JS changelog artifacts into `dist/` during `vite build` (#5626).
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

type ChangelogRouteKind = 'html' | 'xml' | 'json';

interface ChangelogArtifacts {
  readonly html: string;
  readonly xml: string;
  readonly json: string;
}

interface ChangelogCompiler {
  buildChangelogArtifacts(repoRoot: string): ChangelogArtifacts;
  writeChangelogDist(repoRoot: string, distDir: string): unknown;
}

const COMPILER_URL = new URL('../scripts/build-changelog.mjs', import.meta.url).href;

/** Resolves a request URL to a public changelog artifact route, or `null` otherwise. */
export function resolveChangelogRoute(url: string): ChangelogRouteKind | null {
  const qIdx = url.search(/[?#]/);
  const pathPart = qIdx >= 0 ? url.slice(0, qIdx) : url;
  if (pathPart === '/changelog' || pathPart === '/changelog/') return 'html';
  if (pathPart === '/changelog.xml') return 'xml';
  if (pathPart === '/changelog.json') return 'json';
  return null;
}

function sendRoute(
  res: {
    statusCode: number;
    setHeader(name: string, value: string): void;
    end(body?: string): void;
  },
  method: string,
  route: ChangelogRouteKind,
  artifacts: ChangelogArtifacts,
): void {
  res.statusCode = 200;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  let body: string;
  if (route === 'html') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    body = artifacts.html;
  } else if (route === 'xml') {
    res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    body = artifacts.xml;
  } else {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    body = artifacts.json;
  }
  res.end(method === 'HEAD' ? '' : body);
}

/** Vite plugin for static `/changelog`, `/changelog.xml`, and `/changelog.json`. */
export function changelogPlugin(repoRoot: string): Plugin {
  let outDir = '';
  let isBuild = false;
  let compilerPromise: Promise<ChangelogCompiler> | null = null;
  const loadCompiler = (): Promise<ChangelogCompiler> => {
    if (!compilerPromise) {
      compilerPromise = import(COMPILER_URL) as Promise<ChangelogCompiler>;
    }
    return compilerPromise;
  };

  return {
    name: 'arcward-changelog',
    configResolved(cfg) {
      isBuild = cfg.command === 'build';
      outDir = resolve(cfg.root, cfg.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const route = resolveChangelogRoute(req.url ?? '');
        if (!route) {
          next();
          return;
        }
        const method = (req.method ?? 'GET').toUpperCase();
        if (method !== 'GET' && method !== 'HEAD') {
          res.statusCode = 405;
          res.setHeader('Allow', 'GET, HEAD');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end('{"error":"method not allowed"}');
          return;
        }
        try {
          const compiler = await loadCompiler();
          const artifacts = compiler.buildChangelogArtifacts(repoRoot);
          sendRoute(res, method, route, artifacts);
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(
            JSON.stringify({ error: err instanceof Error ? err.message : 'changelog failed' }),
          );
        }
      });
    },
    async closeBundle() {
      if (!isBuild || !outDir) return;
      const compiler = await loadCompiler();
      compiler.writeChangelogDist(repoRoot, outDir);
    },
  };
}
