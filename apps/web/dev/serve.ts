// `pnpm dev` and `pnpm wb [pkg]`: migrates the collector's local D1 database, starts the
// local `apps/collector` Worker, and starts the Vite dev server (vite.config.ts) with
// `collectorProxy` forwarding collector API/WS routes and emitting production-parity headers.
//
//   pnpm dev              http://localhost:5173/  the game
//   pnpm wb               http://localhost:5173/wb/  every workbench (opens a browser)
//   pnpm wb noise         http://localhost:5173/wb/noise/
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createServer } from 'vite';
import { COLLECTOR_CONFIG, COLLECTOR_STATE } from '../vite.config.ts';
import { startLocalCollectorWorker } from './collector-proxy.ts';
import { waitForCollectorReady } from './serve-readiness.ts';

const here = import.meta.dirname;
const web = resolve(here, '..');
const repo = resolve(web, '../..');

export function migrateLocalDb(): void {
  const wrangler = resolve(repo, 'node_modules/.bin/wrangler');
  execFileSync(
    wrangler,
    [
      'd1',
      'migrations',
      'apply',
      'OBS_DB',
      '--local',
      '--config',
      COLLECTOR_CONFIG,
      '--persist-to',
      COLLECTOR_STATE,
    ],
    { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, CI: 'true' } },
  );
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const wb = args[0] === '--wb';
  const pkg = wb ? args[1] : undefined;
  if (pkg !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(pkg)) {
    console.error(`not a package name: ${pkg}`);
    process.exit(1);
  }
  const ephemeral = process.env.ARCWARD_EPHEMERAL_COLLECTOR === '1';
  if (!ephemeral) migrateLocalDb();
  const collector = await startLocalCollectorWorker({
    configPath: COLLECTOR_CONFIG,
    persistState: ephemeral ? false : { path: COLLECTOR_STATE },
  });
  let cleanedUp = false;
  const disposeCollector = async () => {
    if (cleanedUp) return;
    cleanedUp = true;
    await collector.dispose().catch(() => {});
  };
  try {
    await waitForCollectorReady(new URL('/_/health', collector.url).href, {
      totalTimeoutMs: 30_000,
      attemptTimeoutMs: 10_000,
    });
  } catch (err) {
    await disposeCollector();
    throw err;
  }
  process.env.ARCWARD_COLLECTOR_URL = collector.url.origin;
  const open = wb ? (pkg ? `/wb/${pkg}/` : '/wb/') : false;
  const server = await createServer({
    root: web,
    configFile: resolve(web, 'vite.config.ts'),
    server: { open },
  });
  const onSignal = () => {
    void server
      .close()
      .catch(() => {})
      .finally(() => {
        void disposeCollector().finally(() => process.exit(0));
      });
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  server.httpServer?.once('close', () => {
    void disposeCollector();
  });
  await server.listen();
  server.printUrls();
  console.log(
    '\nTelemetry goes to the local D1 database: see /_/dev/recent or `pnpm logs`. Over plain HTTP Chrome does not deliver Reporting-Endpoints reports; check those on a preview deploy (decision 2026-12-08-local-dev-over-http).',
  );
  server.bindCLIShortcuts({ print: true });
}
