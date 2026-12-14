// CLI entrypoint for `pnpm --filter @arcward/tool-bench export:public`.
// Builds or checks `docs/perf/public-benchmarks-snapshot.json` deterministically.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { REPO_ROOT } from '../discover.ts';
import { buildPublicBenchmarksSnapshot, serializePublicBenchmarksSnapshot } from './build.ts';

interface CliArgs {
  readonly outPath: string;
  readonly logicLedgerPath?: string;
  readonly generatedAt?: string;
  readonly commit?: string;
  readonly measureCompile: boolean;
  readonly checkOnly: boolean;
  readonly help: boolean;
}

function parseArgs(argv: readonly string[]): CliArgs {
  let outPath = resolve(REPO_ROOT, 'docs', 'perf', 'public-benchmarks-snapshot.json');
  let logicLedgerPath: string | undefined;
  let generatedAt: string | undefined;
  let commit: string | undefined;
  let measureCompile = false;
  let checkOnly = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--measure-compile') measureCompile = true;
    else if (arg === '--check') checkOnly = true;
    else if (arg === '--out') outPath = resolve(argv[++i] ?? outPath);
    else if (arg.startsWith('--out=')) outPath = resolve(arg.slice('--out='.length));
    else if (arg === '--logic-ledger') logicLedgerPath = resolve(argv[++i] ?? '');
    else if (arg.startsWith('--logic-ledger='))
      logicLedgerPath = resolve(arg.slice('--logic-ledger='.length));
    else if (arg === '--generated-at') generatedAt = argv[++i];
    else if (arg.startsWith('--generated-at=')) generatedAt = arg.slice('--generated-at='.length);
    else if (arg === '--commit') commit = argv[++i];
    else if (arg.startsWith('--commit=')) commit = arg.slice('--commit='.length);
  }

  return { outPath, logicLedgerPath, generatedAt, commit, measureCompile, checkOnly, help };
}

function readGitMetadata(): { commit: string; commitIso: string } {
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%h %cI', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
    const [commit, commitIso] = out.split(/\s+/);
    if (commit && commitIso) return { commit, commitIso };
  } catch {
    // Fall back deterministically outside a git worktree.
  }
  return { commit: 'workspace', commitIso: '2026-12-13T18:00:00.000Z' };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(
      `${[
        'Usage: pnpm --filter @arcward/tool-bench export:public [options]',
        '  --out <path>           Output JSON path (default: docs/perf/public-benchmarks-snapshot.json)',
        '  --logic-ledger <path>  Optional logic-ledger.json path (overrides static catalog timings)',
        '  --commit <sha>         Commit SHA label recorded in snapshot',
        '  --generated-at <iso>   Deterministic ISO timestamp (default: git HEAD commit timestamp)',
        '  --measure-compile      Benchmark live WebAssembly compile timings instead of deterministic model',
        '  --check                Verify existing snapshot matches byte-for-byte without writing',
      ].join('\n')}\n`,
    );
    return;
  }

  const gitMeta = readGitMetadata();
  const snapshot = buildPublicBenchmarksSnapshot({
    repoRoot: REPO_ROOT,
    commit: args.commit ?? gitMeta.commit,
    generatedAt: args.generatedAt ?? gitMeta.commitIso,
    measureCompile: args.measureCompile,
    ...(args.logicLedgerPath ? { logicLedgerPath: args.logicLedgerPath } : {}),
  });
  const { json, rawBytes, gzipBytes } = serializePublicBenchmarksSnapshot(snapshot);

  if (args.checkOnly) {
    if (!existsSync(args.outPath)) {
      process.stderr.write(`Missing snapshot file: ${args.outPath}\n`);
      process.exitCode = 1;
      return;
    }
    const existing = readFileSync(args.outPath, 'utf8');
    if (existing !== json) {
      process.stderr.write(
        `Snapshot drift detected at ${args.outPath}; re-run export:public to update.\n`,
      );
      process.exitCode = 1;
      return;
    }
    process.stdout.write(
      `Snapshot OK (${rawBytes} B raw, ${gzipBytes} B gz, ${snapshot.gpuLedger.length} GPU runs, ${snapshot.subsystems.length} subsystems)\n`,
    );
    return;
  }

  mkdirSync(dirname(args.outPath), { recursive: true });
  writeFileSync(args.outPath, json, 'utf8');
  process.stdout.write(
    `Wrote ${args.outPath} (${rawBytes} B raw, ${gzipBytes} B gz, ${snapshot.gpuLedger.length} GPU runs, ${snapshot.subsystems.length} subsystems, ${snapshot.wasmFleetSummary.totalModules} WASM modules)\n`,
  );
}

main();
