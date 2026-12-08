// `pnpm logs`: see USAGE in args.ts and this package's AGENTS.md.
import type { DatabaseSync } from 'node:sqlite';
import { ArgError, type LogsArgs, parseArgs, USAGE } from './args.ts';
import { NoDatabase, openDatabase } from './db.ts';
import { appendLines, DEFAULT_LOG_DIR, Follower, tablesFor } from './follow.ts';
import { RemoteError, runRemote } from './remote.ts';
import { followLine, runOnce } from './run.ts';

async function follow(db: DatabaseSync, a: LogsArgs, file: string): Promise<never> {
  const tables = tablesFor(a.command);
  const follower = new Follower(db, tables, a.since ?? Date.now(), a.session);
  console.error(
    `logs: following ${tables.join(', ')} in ${file}\nlogs: appending to ${DEFAULT_LOG_DIR}/ (Ctrl-C to stop)`,
  );
  for (;;) {
    const lines = follower.poll();
    appendLines(DEFAULT_LOG_DIR, lines);
    for (const l of lines) {
      if (a.json) console.log(JSON.stringify(l));
      else {
        const s = followLine(l);
        if (s) console.log(s);
      }
    }
    await new Promise((r) => setTimeout(r, a.interval));
  }
}

try {
  const a = parseArgs(process.argv.slice(2), process.env);
  if (a.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (a.remote) {
    console.log(await runRemote(a, process.env));
    process.exit(0);
  }
  const { db, file } = openDatabase(a.db);
  try {
    if (a.follow) await follow(db, a, file);
    console.log(runOnce(db, a));
  } finally {
    db.close();
  }
} catch (e) {
  if (e instanceof ArgError || e instanceof NoDatabase || e instanceof RemoteError) {
    console.error(e.message);
    process.exit(2);
  }
  console.error(e);
  process.exit(1);
}
