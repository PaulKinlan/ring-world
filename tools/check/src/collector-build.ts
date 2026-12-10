// Dry-run bundle verification for `apps/collector` (`wrangler deploy --dry-run`), used as
// `@arcward/collector`'s `build` task in Turbo and `pnpm check`. Uses an isolated temp
// `HOME` / `XDG_CONFIG_HOME` / `--outdir` so Wrangler never writes outside `/tmp` or hits
// sandbox `EPERM` on `~/Library/Preferences/.wrangler/logs`.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const WEB_DIST_DIR = join(ROOT, 'apps', 'web', 'dist');

export function runCollectorDryRunBuild(root: string = ROOT): {
  ok: boolean;
  stdout: string;
  stderr: string;
} {
  const collectorDir = join(root, 'apps', 'collector');
  const webDistDir = join(root, 'apps', 'web', 'dist');
  const wranglerBin = join(
    root,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler',
  );
  const tmpRoot = mkdtempSync(join(tmpdir(), 'arcward-collector-build-'));
  const outDir = join(tmpRoot, 'out');
  const xdgConfig = join(tmpRoot, 'config');
  try {
    const args = [
      'deploy',
      '--config',
      join(collectorDir, 'wrangler.jsonc'),
      '--dry-run',
      '--outdir',
      outDir,
    ];
    // When `@arcward/collector#build` runs via Turbo, `@arcward/web#build` populates
    // `apps/web/dist` first. If invoked standalone on a cold checkout, fall back to
    // `apps/collector/fixtures` so bundle verification still succeeds.
    if (!existsSync(webDistDir)) {
      args.push('--assets', join(collectorDir, 'fixtures'));
    }
    const res = spawnSync(wranglerBin, args, {
      cwd: collectorDir,
      env: {
        ...process.env,
        HOME: tmpRoot,
        XDG_CONFIG_HOME: xdgConfig,
        WRANGLER_LOG: 'none',
        CI: 'true',
      },
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });
    return {
      ok: res.status === 0,
      stdout: res.stdout ?? '',
      stderr: res.stderr ?? '',
    };
  } finally {
    try {
      rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup.
    }
  }
}

if (import.meta.main) {
  const start = performance.now();
  const res = runCollectorDryRunBuild(ROOT);
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.stderr) process.stderr.write(res.stderr);
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  if (!res.ok) {
    console.error(`collector dry-run build FAILED in ${seconds} s`);
    process.exit(1);
  }
  console.log(
    `collector dry-run build passed in ${seconds} s (${existsSync(WEB_DIST_DIR) ? 'apps/web/dist' : 'fixtures'})`,
  );
}
