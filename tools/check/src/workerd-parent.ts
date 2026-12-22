// Preload inside the GVS reader lease, before Vitest forks the Miniflare owners.
// A killed fork cannot run afterAll/dispose, even when the Vitest CLI survives.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';

if (
  process.platform === 'linux' &&
  process.env.MINIFLARE_WORKERD_PATH === undefined &&
  spawnSync('/usr/bin/setpriv', ['--pdeathsig', 'KILL', '/bin/true']).status === 0
) {
  const require = createRequire(import.meta.url);
  const fromWrangler = createRequire(require.resolve('wrangler'));
  process.env.ARCWARD_WORKERD_BIN = fromWrangler('workerd').default;
  process.env.MINIFLARE_WORKERD_PATH = join(import.meta.dirname, 'workerd-parent.sh');
}
