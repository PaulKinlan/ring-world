// Ephemeral production Vite static bundle server for apples-to-apples startup byte/request
// audits against deployed Cloudflare assets (`#6503`, `ridge-discovery-review`).
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { build as viteBuild } from 'vite';

export interface StaticWebServer {
  readonly url: string;
  close(): Promise<void>;
}

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ktx2': 'image/ktx2',
  '.glb': 'model/gltf-binary',
  '.wgsl': 'text/plain; charset=utf-8',
};

function resolveDistFile(outDir: string, repoRoot: string, rawPath: string): string | null {
  let rel: string;
  try {
    rel = decodeURIComponent(rawPath).replace(/^\/+/, '');
  } catch {
    return null;
  }
  if (rel.includes('\\') || rel.includes('\0')) return null;
  const candidate = rel === '' ? resolve(outDir, 'index.html') : resolve(outDir, rel);
  const rootPrefix = outDir.endsWith(sep) ? outDir : `${outDir}${sep}`;
  if (candidate !== outDir && !candidate.startsWith(rootPrefix)) return null;
  if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  const indexHtml = resolve(candidate, 'index.html');
  if (existsSync(indexHtml) && statSync(indexHtml).isFile()) return indexHtml;
  if (rel.startsWith('assets/')) {
    const repoAsset = resolve(repoRoot, rel);
    const repoAssetsRoot = resolve(repoRoot, 'assets');
    if (
      repoAsset.startsWith(`${repoAssetsRoot}${sep}`) &&
      existsSync(repoAsset) &&
      statSync(repoAsset).isFile()
    ) {
      return repoAsset;
    }
    return null;
  }
  const ext = extname(rel).toLowerCase();
  return ext && ext in MIME_TYPES ? null : resolve(outDir, 'index.html');
}

function sendFile(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  rawPath: string,
): void {
  const size = statSync(filePath).size;
  const ext = extname(filePath).toLowerCase();
  res.statusCode = 200;
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream');
  res.setHeader('Content-Length', String(size));
  res.setHeader(
    'Cache-Control',
    rawPath.startsWith('/assets/') && ext !== '.html'
      ? 'public, max-age=31536000, immutable'
      : 'no-cache',
  );
  if ((req.method ?? 'GET').toUpperCase() === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(filePath);
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  stream.pipe(res);
}

export async function startWebDistServer(repoRoot: string): Promise<StaticWebServer> {
  const webRoot = resolve(repoRoot, 'apps/web');
  const outDir = mkdtempSync(join(tmpdir(), 'arcward-ridge-dist-'));
  try {
    await viteBuild({
      root: webRoot,
      configFile: resolve(webRoot, 'vite.config.ts'),
      mode: 'production',
      logLevel: 'silent',
      build: { outDir, emptyOutDir: true },
    });

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/_/obs' || url.pathname === '/api/obs') {
        res.statusCode = 204;
        res.end();
        return;
      }
      const file = resolveDistFile(outDir, repoRoot, url.pathname);
      if (!file) {
        res.statusCode = 404;
        res.end('not found');
        return;
      }
      sendFile(req, res, file, url.pathname);
    });

    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', rejectListen);
        resolveListen();
      });
    });

    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('failed to bind ephemeral static web server');
    }
    return {
      url: `http://127.0.0.1:${addr.port}`,
      async close() {
        await new Promise<void>((done) => {
          server.close(() => done());
          server.closeAllConnections();
        });
        rmSync(outDir, { recursive: true, force: true });
      },
    };
  } catch (err) {
    rmSync(outDir, { recursive: true, force: true });
    throw err;
  }
}
