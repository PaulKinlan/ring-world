// `pnpm test noise` -> `turbo run test --filter=@arcward/noise`. With no name, runs all.
import { spawnSync } from 'node:child_process';

const [task, name, ...rest] = process.argv.slice(2);
if (!task) {
  console.error('usage: pkg-run.ts <task> [package] [extra args]');
  process.exit(2);
}
const args = ['run', task];
if (name) args.push(`--filter=${name.startsWith('@') ? name : `@arcward/${name}`}`);
args.push(...rest);
const r = spawnSync('turbo', args, { stdio: 'inherit', shell: process.platform === 'win32' });
process.exit(r.status ?? 1);
