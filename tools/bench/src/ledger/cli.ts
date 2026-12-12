// Standalone CLI (`node --experimental-strip-types tools/bench/src/ledger/cli.ts append|check|bisect`).
import { readFileSync } from 'node:fs';
import {
  DEFAULT_REGRESSION_THRESHOLD_PCT,
  detectLedgerRegressions,
  findRegressionWindow,
  formatLedgerDiffMarkdown,
} from './regression.ts';
import { validateLedgerEntry } from './schema.ts';
import { appendLedgerEntry, readLedger } from './store.ts';

function getFlag(argv: readonly string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  const ledgerPath = getFlag(rest, '--ledger') ?? '.logs/bench/perf-ledger.ndjson';
  const threshold = Number(getFlag(rest, '--threshold') ?? DEFAULT_REGRESSION_THRESHOLD_PCT);

  if (cmd === 'append') {
    const entryPath = getFlag(rest, '--entry');
    if (!entryPath) throw new Error('append requires --entry <file.json>');
    const raw: unknown = JSON.parse(readFileSync(entryPath, 'utf8'));
    const entry = validateLedgerEntry(raw);
    await appendLedgerEntry(ledgerPath, entry, {
      allowSoftware: rest.includes('--allow-software'),
    });
    console.log(`Appended commit ${entry.commit} to ${ledgerPath}`);
    return;
  }

  if (cmd === 'check') {
    const entries = await readLedger(ledgerPath);
    const regressions = detectLedgerRegressions(entries, { thresholdPct: threshold });
    console.log(formatLedgerDiffMarkdown(entries, regressions));
    if (regressions.length > 0) process.exit(1);
    return;
  }

  if (cmd === 'bisect') {
    const metric = getFlag(rest, '--metric');
    if (!metric) throw new Error('bisect requires --metric <key>');
    const entries = await readLedger(ledgerPath);
    const win = findRegressionWindow(entries, metric, threshold);
    if (!win) {
      console.log(`No >${threshold}% regression window found for ${metric}.`);
      return;
    }
    console.log(
      `Regression for ${metric}: ${win.goodCommit} -> ${win.badCommit} (${win.deltaPct}%)`,
    );
    console.log(`git bisect start ${win.badCommit} ${win.goodCommit}`);
    return;
  }

  console.error(
    'usage: node tools/bench/src/ledger/cli.ts <append --entry f | check | bisect --metric k> [--ledger path] [--threshold pct]',
  );
  process.exit(2);
}

if (import.meta.main) {
  await main();
}
