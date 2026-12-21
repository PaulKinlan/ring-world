import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const LEGACY_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const LEGACY = /^arcward-(?:visual-bundle|bench-bundle|bench-test)-[a-zA-Z0-9]{6}$/;
const OWNED =
  /^arcward-(?:visual-bundle|bench-bundle|bench-test|gallery|identity)-pid-([1-9]\d*)-[a-zA-Z0-9]{6}$/;

function ownerGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // Permission failures and ambiguous results are not evidence of death.
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

function sweep(root: string): void {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return; // A writable temp root need not be listable.
  }
  for (const name of names) {
    const pid = OWNED.exec(name)?.[1];
    if (!pid && !LEGACY.test(name)) continue;
    const path = join(root, name);
    try {
      const dir = lstatSync(path);
      if (!dir.isDirectory() || (process.getuid && dir.uid !== process.getuid())) continue;
      if (pid ? ownerGone(Number(pid)) : Date.now() - dir.mtimeMs > LEGACY_MAX_AGE_MS) {
        rmSync(path, { recursive: true, force: true });
      }
    } catch {
      // Another runner can be cleaning the same directory. Never block a build on cleanup.
    }
  }
}

export function createBundleDir(root: string, prefix = 'arcward-bench-bundle-'): string {
  // SIGKILL bypasses exit handlers. Record ownership atomically with creation,
  // before even an isolated Vite build can leave a partially written bundle.
  sweep(root);
  return mkdtempSync(join(root, `${prefix}pid-${process.pid}-`));
}
