// `pnpm test noise` -> `node tools/check/src/dag/runner.ts run test --filter=@arcward/noise`. With no name, runs all.
import { spawnSync } from 'node:child_process';

const [task, name, ...rest] = process.argv.slice(2);
if (!task) {
  console.error('usage: pkg-run.ts <task> [package] [extra args]');
  process.exit(2);
}
const args = ['tools/check/src/dag/runner.ts', 'run', task];
if (name) {
  args.push(
    name.startsWith('-') ? name : `--filter=${name.startsWith('@') ? name : `@arcward/${name}`}`,
  );
}
args.push(...rest);
const r = spawnSync(process.execPath, args, { stdio: 'inherit' });
process.exit(r.status ?? 1);
