// `pnpm tasks [--done id,id]`: prints the task board from docs/tasks front matter.
import { resolve } from 'node:path';
import { formatBoard, readTasks } from './tasks.ts';

const root = resolve(import.meta.dirname, '../../..');
const { tasks, errors } = readTasks(root);
const i = process.argv.indexOf('--done');
const done = new Set(i > 0 ? (process.argv[i + 1] ?? '').split(',').filter(Boolean) : []);
console.log(formatBoard(tasks, done));
if (errors.length) {
  console.error(`\n${errors.length} task file problem(s):`);
  for (const e of errors) console.error(`  ${e}`);
  process.exit(1);
}
