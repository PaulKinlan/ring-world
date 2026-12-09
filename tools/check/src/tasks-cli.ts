// `pnpm tasks [--done id,id] [--claims [--paths p1,p2] [--task id] [--json]]`:
// prints the task board from docs/tasks front matter, or checks live GitHub PR/claim locks (#1119).
import { resolve } from 'node:path';
import {
  analyzeClaims,
  fetchLiveGitHubState,
  formatClaimsReport,
  resolveTaskOwns,
} from './claims.ts';
import { formatBoard, readTasks } from './tasks.ts';

function flagValue(argv: readonly string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  if (idx < 0) return undefined;
  const val = argv[idx + 1];
  return val && !val.startsWith('--') ? val : undefined;
}

const root = resolve(import.meta.dirname, '../../..');
const { tasks, errors } = readTasks(root);

if (process.argv.includes('--claims')) {
  const pathsArg = flagValue(process.argv, '--paths');
  const taskArg = flagValue(process.argv, '--task');
  const asJson = process.argv.includes('--json');

  const checkPaths: string[] = [];
  if (pathsArg) {
    checkPaths.push(
      ...pathsArg
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );
  }
  if (taskArg) {
    checkPaths.push(...resolveTaskOwns(tasks, taskArg));
  }

  const { prs, issues } = fetchLiveGitHubState(root);
  const report = analyzeClaims({ prs, issues, checkPaths });
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatClaimsReport(report));
  }
  if (report.pathConflicts.length > 0) {
    process.exit(2);
  }
  process.exit(0);
}

const doneArg = flagValue(process.argv, '--done');
const done = new Set(doneArg ? doneArg.split(',').filter(Boolean) : []);
console.log(formatBoard(tasks, done));
if (errors.length) {
  console.error(`\n${errors.length} task file problem(s):`);
  for (const e of errors) console.error(`  ${e}`);
  process.exit(1);
}
