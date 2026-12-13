// pnpm gen-release <command>: golden links and the world generator release.
//
//   status                 GEN_VERSION and the golden fixtures that exist
//   snapshot               re-record the development fixture (only while GEN_VERSION ends in -dev)
//   release <N> [--dry-run]
//                          set GEN_VERSION to N, record and freeze links-N.json, remove the
//                          development fixture, print the checklist (docs/ops/generator-release.md)
//   checklist <N>          print the release checklist again
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fixturePath, fixtureVersions } from './fixture.ts';
import { readGenVersion, releaseChecklist, releaseProblem, withGenVersion } from './release.ts';

const TOOL_DIR = fileURLToPath(new URL('../', import.meta.url));
const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const IDS = `${REPO}packages/core/src/ids.ts`;

function fail(msg: string): never {
  process.stderr.write(`gen-release: ${msg}\n`);
  process.exit(1);
}

function run(cmd: string, args: string[], cwd: string, env: Record<string, string> = {}): boolean {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
  return r.status === 0;
}

const RECORD_TEST = 'the current generator reproduces its fixture';

/** Records the fixture for the GEN_VERSION in ids.ts (a fresh process, so it reads the file). */
function record(env: Record<string, string>): boolean {
  return run('pnpm', ['exec', 'vitest', 'run', 'src/golden.test.ts', '-t', RECORD_TEST], TOOL_DIR, {
    GOLDEN_UPDATE: '1',
    ...env,
  });
}

/** The whole golden test, as `pnpm check` runs it. */
function verify(): boolean {
  return run('pnpm', ['exec', 'vitest', 'run', 'src/golden.test.ts'], TOOL_DIR);
}

function format(paths: string[]): void {
  run('pnpm', ['exec', 'biome', 'format', '--write', ...paths], REPO);
}

function currentBranch(): string {
  const r = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: REPO,
    encoding: 'utf8',
  });
  return r.status === 0 ? r.stdout.trim() : '';
}

const [cmd, arg, ...rest] = process.argv.slice(2);
const ids = readFileSync(IDS, 'utf8');
const current = readGenVersion(ids);

switch (cmd) {
  case 'status': {
    process.stdout.write(
      `GEN_VERSION ${current}\nfixtures: ${fixtureVersions().join(', ') || 'none'}\n`,
    );
    break;
  }
  case 'snapshot': {
    if (!current.endsWith('-dev')) {
      fail(`GEN_VERSION ${current} is released; its golden links are frozen and never re-recorded`);
    }
    if (!record({})) fail('recording failed');
    format([fixturePath(current)]);
    process.stdout.write(`recorded ${fixturePath(current)}\n`);
    break;
  }
  case 'release': {
    const next = arg ?? '';
    const dryRun = rest.includes('--dry-run');
    const problem = releaseProblem(current, next, fixtureVersions());
    if (problem) fail(problem);
    const branch = currentBranch();
    if (branch === 'main' || branch === 'HEAD') {
      fail(`run a release on its own branch, not ${branch}`);
    }
    writeFileSync(IDS, withGenVersion(ids, next));
    if (!record({ GOLDEN_RELEASE: '1' })) {
      writeFileSync(IDS, ids);
      rmSync(fixturePath(next), { force: true });
      fail('recording failed; GEN_VERSION restored');
    }
    if (current.endsWith('-dev')) rmSync(fixturePath(current), { force: true });
    format([fixturePath(next)]);
    if (!verify()) fail(`the golden test does not pass on the frozen links-${next}.json`);
    process.stdout.write(`\n${releaseChecklist(current, next, dryRun).join('\n')}\n`);
    break;
  }
  case 'checklist': {
    const next = arg ?? current;
    const prev = current === next ? `${next}-dev` : current;
    process.stdout.write(
      `${releaseChecklist(prev, next, rest.includes('--dry-run')).join('\n')}\n`,
    );
    break;
  }
  default:
    fail('usage: pnpm gen-release status | snapshot | release <N> [--dry-run] | checklist <N>');
}
