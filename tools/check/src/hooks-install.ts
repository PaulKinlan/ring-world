// `pnpm hooks:install`: enables `.githooks/` (pre-push receipt guard) for this repository.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

function main() {
  const hookPath = join(ROOT, '.githooks', 'pre-push');
  if (!existsSync(hookPath)) {
    console.error(`missing hook file: ${hookPath}`);
    process.exit(1);
  }
  if (process.platform !== 'win32') {
    chmodSync(hookPath, 0o755);
  }
  const r = spawnSync('git', ['config', 'core.hooksPath', '.githooks'], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (r.status !== 0) {
    process.exit(r.status ?? 1);
  }
  console.log(
    'Installed git hooks (core.hooksPath=.githooks). Pre-push verifies `pnpm check` receipts.',
  );
}

if (import.meta.main) main();
