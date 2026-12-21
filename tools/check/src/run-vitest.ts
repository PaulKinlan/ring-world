// Register the reader before Node resolves Vitest or imports any shared-store code.
import { fileURLToPath } from 'node:url';
import { browserReporters } from './browser-progress.ts';
import { runSafeGvsRead } from './gvs-install.ts';

const cli = fileURLToPath(new URL('../../../node_modules/vitest/vitest.mjs', import.meta.url));
const args = process.argv.slice(2);
if (
  args.some((arg, i) => arg === '--project' && args[i + 1]?.startsWith('chromium')) &&
  !args.some((arg) => arg === '--reporter' || arg.startsWith('--reporter='))
) {
  args.push(...browserReporters);
}
const workerApps = ['web', 'collector'].map((app) =>
  fileURLToPath(new URL(`../../../apps/${app}`, import.meta.url)),
);
const preload =
  process.platform === 'linux' && workerApps.includes(process.cwd())
    ? ['--import', new URL('./workerd-parent.ts', import.meta.url).href]
    : [];
process.exitCode = await runSafeGvsRead([
  '--read',
  '--',
  process.execPath,
  ...preload,
  cli,
  ...args,
]);
