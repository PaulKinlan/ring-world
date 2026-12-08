// `pnpm dev` and `pnpm wb [pkg]`: migrates the collector's local D1 database, then starts
// the Vite dev server (vite.config.ts) over HTTPS with the collector Worker in front.
//
//   pnpm dev              https://localhost:5173/  the game
//   pnpm wb               https://localhost:5173/wb/  every workbench (opens a browser)
//   pnpm wb noise         https://localhost:5173/wb/noise/
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { createServer } from 'vite';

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
      resolve(repo, 'apps/collector/wrangler.jsonc'),
      '--persist-to',
      resolve(repo, 'apps/collector/.wrangler/state'),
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
  migrateLocalDb();
  const open = wb ? (pkg ? `/wb/${pkg}/` : '/wb/') : false;
  const server = await createServer({
    root: web,
    configFile: resolve(web, 'vite.config.ts'),
    server: { open },
  });
  await server.listen();
  server.printUrls();
  console.log(
    '\nThe certificate is self-signed: accept the warning once. Telemetry goes to the local D1 database; see /_/dev/recent or `pnpm logs`.',
  );
  server.bindCLIShortcuts({ print: true });
}
