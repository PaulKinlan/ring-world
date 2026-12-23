// `pnpm logs`: see USAGE in args.ts and this package's AGENTS.md.
import type { DatabaseSync } from 'node:sqlite';
import { ArgError, type LogsArgs, parseArgs, USAGE } from './args.ts';
import { runCanaryWatchdogCli } from './canary-watchdog.ts';
import { NoDatabase, openDatabase } from './db.ts';
import { runEdgeSmokeCli } from './edge-smoke.ts';
import { appendLines, DEFAULT_LOG_DIR, Follower, tablesFor } from './follow.ts';
import { RemoteError, runRemote } from './remote.ts';
import { followLine, runOnce } from './run.ts';
import { telemetryPrinter, terminalText } from './telemetry-output.ts';

function stripLeadingDashDash(argv: readonly string[]): readonly string[] {
  let i = 0;
  while (i < argv.length && argv[i] === '--') i++;
  return argv.slice(i);
}

async function follow(
  db: DatabaseSync,
  a: LogsArgs,
  file: string,
  print: (line: string) => void,
): Promise<never> {
  const tables = tablesFor(a.command);
  const follower = new Follower(db, tables, a.since ?? Date.now(), a.session);
  console.error(
    `logs: following ${tables.join(', ')} in ${file}\nlogs: appending to ${DEFAULT_LOG_DIR}/ (Ctrl-C to stop)`,
  );
  for (;;) {
    const lines = follower.poll();
    appendLines(DEFAULT_LOG_DIR, lines);
    for (const l of lines) {
      const line = a.json ? JSON.stringify(l) : followLine(l);
      if (line) print(line);
    }
    await new Promise((r) => setTimeout(r, a.interval));
  }
}

try {
  const cleanArgv = stripLeadingDashDash(process.argv.slice(2));
  if (cleanArgv[0] === 'smoke') {
    process.exit(await runEdgeSmokeCli(cleanArgv.slice(1), process.env));
  }
  if (cleanArgv[0] === 'watchdog') {
    process.exit(await runCanaryWatchdogCli(cleanArgv.slice(1), process.env));
  }
  const a = parseArgs(cleanArgv, process.env);
  if (a.help) {
    console.log(
      `${USAGE}\n  smoke [--url u] [--json]  verify live edge headers, caching, and /_/health\n  watchdog [--canary-build sha] [--baseline-build sha] [--since 15m] [--json]`,
    );
    process.exit(0);
  }
  const print = telemetryPrinter(a.json);
  if (a.remote) {
    print(await runRemote(a, process.env));
    process.exit(0);
  }
  const { db, file } = openDatabase(a.db);
  try {
    if (a.follow) await follow(db, a, file, print);
    print(runOnce(db, a));
  } finally {
    db.close();
  }
} catch (e) {
  if (e instanceof ArgError || e instanceof NoDatabase || e instanceof RemoteError) {
    console.error(terminalText(e.message));
    process.exit(2);
  }
  console.error(terminalText(e instanceof Error ? (e.stack ?? e.message) : String(e)));
  process.exit(1);
}
