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
process.exitCode = await runSafeGvsRead(['--read', '--', process.execPath, cli, ...args]);
