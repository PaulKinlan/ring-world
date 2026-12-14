// `pnpm test noise` runs the package DAG. `pnpm test web --vitest <file>` targets Vitest directly.
import { spawnSync } from 'node:child_process';
import { PNPM_BIN_ENV, withGvsStoreAccess } from './gvs-install.ts';

const [task, name, ...rest] = process.argv.slice(2);
if (!task) {
  console.error('usage: pkg-run.ts <task> [package] [extra args]');
  process.exit(2);
}
const pkg = name && (name.startsWith('@') ? name : `@arcward/${name}`);
const focused = task === 'test' && pkg && rest[0] === '--vitest';
const args = focused
  ? ['--fail-if-no-match', '--filter', pkg, 'exec', 'vitest', 'run', ...rest.slice(1)]
  : ['tools/check/src/dag/runner.ts', 'run', task, ...(pkg ? [`--filter=${pkg}`] : []), ...rest];
const bin = focused ? process.env[PNPM_BIN_ENV] || 'pnpm' : process.execPath;

// Acquire before starting the runner: even Vitest's first imports can race a shared install.
process.exitCode = await withGvsStoreAccess(
  'read',
  { onWait: () => console.error('[pkg-run] waiting for a shared GVS install') },
  async (readerEnv) => {
    const child = spawnSync(bin, args, { stdio: 'inherit', env: { ...process.env, ...readerEnv } });
    if (child.error) throw child.error;
    return child.status ?? 1;
  },
);
