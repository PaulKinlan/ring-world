import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const setpriv = '/usr/bin/setpriv';
const supported =
  process.platform === 'linux' &&
  spawnSync(setpriv, ['--pdeathsig', 'KILL', '/bin/true']).status === 0;

function preload(override?: string) {
  const env = { ...process.env };
  delete env.ARCWARD_WORKERD_BIN;
  delete env.MINIFLARE_WORKERD_PATH;
  if (override) env.MINIFLARE_WORKERD_PATH = override;
  return execFileSync(
    process.execPath,
    [
      '--import',
      join(import.meta.dirname, 'workerd-parent.ts'),
      '-p',
      '[process.env.MINIFLARE_WORKERD_PATH, process.env.ARCWARD_WORKERD_BIN].join("\\n")',
    ],
    { env, encoding: 'utf8' },
  )
    .trim()
    .split('\n');
}

describe.runIf(supported)('Miniflare parent-death guard (#7417)', () => {
  it('execs the installed workerd with a kernel kill signal on parent exit', () => {
    const [launcher = '', bin] = preload();
    const run = (binary: string | undefined, arg: string) =>
      execFileSync(launcher, [arg], {
        env: { ...process.env, ARCWARD_WORKERD_BIN: binary, LC_ALL: 'C' },
        encoding: 'utf8',
      });
    expect(run(bin, '--version')).toContain('workerd');
    // Inspect the inherited kernel setting without leaving an orphan on regression.
    expect(run(setpriv, '--dump')).toContain('Parent death signal: KILL');
  });

  it('respects an explicit Miniflare executable', () => {
    expect(preload('/custom/workerd')).toEqual(['/custom/workerd']);
  });
});
