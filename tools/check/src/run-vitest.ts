// Register the reader before Node resolves Vitest or imports any shared-store code.
import { fileURLToPath } from 'node:url';
import { runSafeGvsRead } from './gvs-install.ts';

const cli = fileURLToPath(new URL('../../../node_modules/vitest/vitest.mjs', import.meta.url));
process.exitCode = await runSafeGvsRead([
  '--read',
  '--',
  process.execPath,
  cli,
  ...process.argv.slice(2),
]);
