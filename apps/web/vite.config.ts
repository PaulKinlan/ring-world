// The game page's Vite config. `pnpm dev` serves it over HTTPS with the collector Worker
// (apps/collector) running in the local Workers runtime in front of every request, so the
// page gets the same isolation and reporting headers as production, and telemetry lands
// in the collector's local D1 database (apps/collector/.wrangler/state).
import { resolve } from 'node:path';
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';
import { devCert } from './dev/cert.ts';
import { workbenches } from './dev/workbenches.ts';

const repo = resolve(import.meta.dirname, '../..');
/** Shared with `pnpm --filter @arcward/collector dev:fixture` and `pnpm logs`. */
export const COLLECTOR_STATE = resolve(repo, 'apps/collector/.wrangler/state');
export const COLLECTOR_CONFIG = resolve(repo, 'apps/collector/wrangler.jsonc');

export default defineConfig(({ command }) => ({
  // Workers are ES modules in development and in the build.
  worker: { format: 'es' },
  build: { target: 'es2023', sourcemap: true },
  server: {
    // Chrome delivers Reporting-Endpoints reports only over HTTPS
    // (decision 2026-12-08-local-dev-over-https).
    https:
      command === 'serve'
        ? devCert(resolve(import.meta.dirname, 'node_modules/.cache/arcward-dev-cert'))
        : undefined,
    // Workbenches live in packages/*/workbench.
    fs: { allow: [repo] },
  },
  // The build is plain static files in dist/; the collector Worker serves them in
  // production (apps/collector/wrangler.jsonc, task deploy-pipeline).
  plugins:
    command === 'serve'
      ? [
          workbenches(repo, resolve(import.meta.dirname, 'node_modules/.cache/arcward-wb')),
          cloudflare({ configPath: COLLECTOR_CONFIG, persistState: { path: COLLECTOR_STATE } }),
        ]
      : [],
}));
