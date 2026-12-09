// Starts an ephemeral Vite dev server for `apps/web` with cross-origin isolation headers
// (COOP + COEP so SharedArrayBuffer works) and `/r/*` -> `/index.html` fallback, without
// touching Wrangler or local D1 state.
import { resolve } from 'node:path';
import { createServer, type Plugin, type ViteDevServer } from 'vite';
import { REPO_ROOT } from './discover.ts';
import { benchModelsPlugin } from './models.ts';
import { benchSurfacesPlugin } from './surfaces.ts';

export interface BenchServer {
  readonly url: string;
  close(): Promise<void>;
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

export async function startBenchServer(repoRoot = REPO_ROOT): Promise<BenchServer> {
  const webRoot = resolve(repoRoot, 'apps/web');
  const server: ViteDevServer = await createServer({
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
    plugins: [isolationAndSpaPlugin(), benchSurfacesPlugin(repoRoot), benchModelsPlugin(repoRoot)],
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
