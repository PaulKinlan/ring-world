// CLI entrypoint for `pnpm --filter @arcward/tool-bench two-player <url>` (#5904, Gap G7).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseTwoPlayerArgs, TWO_PLAYER_USAGE } from './args.ts';
import { runTwoPlayerSmoke } from './run.ts';

async function main(): Promise<void> {
  const opts = parseTwoPlayerArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(TWO_PLAYER_USAGE);
    return;
  }
  if (!opts.ok) {
    const errReport = {
      v: 1,
      ok: false,
      error: opts.error ?? 'Invalid CLI arguments',
    };
    process.stdout.write(`${JSON.stringify(errReport, null, 2)}\n`);
    process.exitCode = 2;
    return;
  }

  const report = await runTwoPlayerSmoke(opts);
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (opts.outPath) {
    const absOut = resolve(process.cwd(), opts.outPath);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, serialized, 'utf8');
  }
  process.stdout.write(serialized);
  process.exitCode = report.ok ? 0 : report.error?.startsWith('Refusing --write') ? 2 : 1;
}

void main();
