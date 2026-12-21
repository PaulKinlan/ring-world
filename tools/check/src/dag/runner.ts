// Zero-dependency native topological DAG task runner replacing `turbo` (#5694, Wave 41 Tier 2B).
// Usage: node tools/check/src/dag/runner.ts run <tasks...> [--affected] [--filter=...] [--concurrency=N] [--continue] [--force]
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withGvsStoreAccess } from '../gvs-install.ts';
import {
  captureOutputManifest,
  computeTaskHash,
  createDagHashContext,
  DAG_CACHE_VERSION,
  evictDagCacheLru,
  isForceBypassEnv,
  readDagCacheReceipt,
  resolveDagCacheDir,
  writeDagCacheReceipt,
} from './cache.ts';
import {
  buildTaskDag,
  type DagNode,
  listChangedFilesSince,
  loadWorkspaceGraph,
  selectTargetPackages,
} from './graph.ts';

type OutputLogsMode = 'full' | 'new-only' | 'errors-only';

interface ParsedDagCliArgs {
  readonly tasks: readonly string[];
  readonly filters: readonly string[];
  readonly affected: boolean;
  readonly continueOnError: boolean;
  readonly force: boolean;
  readonly concurrency: number;
  readonly outputLogs: OutputLogsMode;
  readonly cacheDir?: string;
  readonly baseRef?: string;
}

interface TaskExecResult {
  readonly ok: boolean;
  readonly output: string;
  readonly durationMs: number;
}

interface RunDagOptions {
  readonly root: string;
  readonly tasks: readonly string[];
  readonly filters?: readonly string[];
  readonly affected?: boolean;
  readonly changedFiles?: readonly string[];
  readonly baseRef?: string;
  readonly continueOnError?: boolean;
  readonly force?: boolean;
  readonly concurrency?: number;
  readonly outputLogs?: OutputLogsMode;
  readonly cacheDir?: string;
  readonly env?: Record<string, string | undefined>;
  readonly writeStdout?: (text: string) => void;
  readonly writeStderr?: (text: string) => void;
  readonly executeTask?: (
    node: DagNode,
    onLine: (line: string, isErr: boolean) => void,
  ) => Promise<TaskExecResult>;
}

interface RunDagSummary {
  readonly ok: boolean;
  readonly total: number;
  readonly succeeded: number;
  readonly cached: number;
  readonly failed: readonly string[];
  readonly durationMs: number;
  readonly output: string;
}

function defaultConcurrency(env: Record<string, string | undefined>): number {
  const raw = Number(env.ARCWARD_CHECK_CONCURRENCY);
  if (Number.isFinite(raw) && raw >= 1) return Math.floor(raw);
  return Math.max(1, Math.min(4, availableParallelism()));
}

/** Parses `turbo run`-compatible CLI flags into structured DAG runner options. */
export function parseDagCliArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): ParsedDagCliArgs {
  const args = argv[0] === 'run' ? argv.slice(1) : [...argv];
  const tasks: string[] = [];
  const filters: string[] = [];
  let affected = false;
  let continueOnError = false;
  let force = isForceBypassEnv(env);
  let concurrency = defaultConcurrency(env);
  let outputLogs: OutputLogsMode = 'full';
  let cacheDir: string | undefined;
  let baseRef: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? '';
    if (a === '--affected') {
      affected = true;
    } else if (a === '--continue') {
      continueOnError = true;
    } else if (a === '--force') {
      force = true;
    } else if (a.startsWith('--filter=')) {
      filters.push(a.slice('--filter='.length));
    } else if (a === '--filter' && args[i + 1]) {
      filters.push(args[++i] as string);
    } else if (a.startsWith('--concurrency=')) {
      const n = Number(a.slice('--concurrency='.length));
      if (Number.isFinite(n) && n >= 1) concurrency = Math.floor(n);
    } else if (a.startsWith('--output-logs=')) {
      const mode = a.slice('--output-logs='.length);
      if (mode === 'full' || mode === 'new-only' || mode === 'errors-only') {
        outputLogs = mode;
      }
    } else if (a.startsWith('--cache-dir=')) {
      cacheDir = a.slice('--cache-dir='.length);
    } else if (a.startsWith('--base=')) {
      baseRef = a.slice('--base='.length);
    } else if (!a.startsWith('-')) {
      tasks.push(a);
    }
  }

  return {
    tasks,
    filters,
    affected,
    continueOnError,
    force,
    concurrency,
    outputLogs,
    cacheDir,
    baseRef,
  };
}

function findGitBaseRef(root: string, env: Record<string, string | undefined>): string | undefined {
  for (const key of ['ARCWARD_SCM_BASE', 'TURBO_SCM_BASE']) {
    const val = env[key]?.trim();
    if (val) return val;
  }
  for (const ref of ['origin/main', 'main']) {
    const res = spawnSync('git', ['merge-base', 'HEAD', ref], { cwd: root, encoding: 'utf8' });
    if (res.status === 0 && res.stdout.trim()) return res.stdout.trim();
  }
  return undefined;
}

function spawnPackageScript(
  root: string,
  node: DagNode,
  env: Record<string, string | undefined>,
  activeChildren: Set<ChildProcess>,
  onLine: (line: string, isErr: boolean) => void,
): Promise<TaskExecResult> {
  const start = performance.now();
  const pkgAbsDir = join(root, node.pkg.dir);
  return new Promise((resolveDone) => {
    const child = spawn('pnpm', ['--dir', pkgAbsDir, 'run', node.task], {
      cwd: root,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
    });
    activeChildren.add(child);
    const lines: string[] = [];
    let outBuf = '';
    let errBuf = '';

    const flushBuf = (buf: string, isErr: boolean, final: boolean): string => {
      const parts = buf.split(/\r?\n/);
      const tail = final ? '' : (parts.pop() ?? '');
      for (const line of parts) {
        if (final && line === '' && parts.length === 1) continue;
        lines.push(line);
        onLine(line, isErr);
      }
      return tail;
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      outBuf = flushBuf(outBuf + chunk.toString('utf8'), false, false);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      errBuf = flushBuf(errBuf + chunk.toString('utf8'), true, false);
    });
    child.on('error', (err) => {
      activeChildren.delete(child);
      const msg = `spawn failed: ${err.message}`;
      lines.push(msg);
      onLine(msg, true);
      resolveDone({ ok: false, output: lines.join('\n'), durationMs: performance.now() - start });
    });
    child.on('close', (code) => {
      activeChildren.delete(child);
      if (outBuf.length > 0) flushBuf(outBuf, false, true);
      if (errBuf.length > 0) flushBuf(errBuf, true, true);
      resolveDone({
        ok: code === 0,
        output: lines.join('\n'),
        durationMs: performance.now() - start,
      });
    });
  });
}

/**
 * Executes workspace tasks in topological order with bounded concurrency, content-hash
 * receipt caching (never tarballing `dist/**`), and `<pkg>:<task>: ` streaming output.
 */
export async function runDag(options: RunDagOptions): Promise<RunDagSummary> {
  const start = performance.now();
  const env = options.env ?? process.env;
  const force = options.force ?? isForceBypassEnv(env);
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? defaultConcurrency(env)));
  const continueOnError = options.continueOnError === true;
  const outputLogs = options.outputLogs ?? 'full';
  const cacheDir = resolveDagCacheDir(env, options.cacheDir);
  const chunks: string[] = [];
  const emitOut = (text: string) => {
    chunks.push(text);
    (options.writeStdout ?? ((s) => process.stdout.write(s)))(text);
  };
  const emitErr = (text: string) => {
    chunks.push(text);
    (options.writeStderr ?? ((s) => process.stderr.write(s)))(text);
  };

  const graph = loadWorkspaceGraph(options.root);
  let changedFiles = options.changedFiles;
  if (options.affected && !changedFiles) {
    const baseRef = options.baseRef ?? findGitBaseRef(options.root, env);
    changedFiles = baseRef ? listChangedFilesSince(options.root, baseRef) : undefined;
  }

  const targetPkgs = selectTargetPackages(graph, {
    filters: options.filters,
    affected: options.affected && changedFiles !== undefined,
    changedFiles,
  });
  const nodes = buildTaskDag(graph, options.tasks, targetPkgs);
  if (nodes.length === 0) {
    return {
      ok: true,
      total: 0,
      succeeded: 0,
      cached: 0,
      failed: [],
      durationMs: performance.now() - start,
      output: '',
    };
  }

  const hashCtx = createDagHashContext(options.root, env);
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const remainingDeps = new Map<string, number>(nodes.map((n) => [n.id, n.deps.length]));
  const dependents = new Map<string, string[]>();
  for (const n of nodes) {
    for (const dep of n.deps) {
      let list = dependents.get(dep);
      if (!list) {
        list = [];
        dependents.set(dep, list);
      }
      list.push(n.id);
    }
  }

  const ready: string[] = nodes.filter((n) => n.deps.length === 0).map((n) => n.id);
  const failed: string[] = [];
  let succeeded = 0;
  let cached = 0;
  let aborted = false;
  let inFlight = 0;
  const activeChildren = new Set<ChildProcess>();

  const onSignal = (sig: NodeJS.Signals) => {
    aborted = true;
    for (const child of activeChildren) {
      try {
        child.kill(sig);
      } catch {
        // Already exited.
      }
    }
  };
  const onSigInt = () => onSignal('SIGINT');
  const onSigTerm = () => onSignal('SIGTERM');
  process.once('SIGINT', onSigInt);
  process.once('SIGTERM', onSigTerm);

  const runSingleNode = async (node: DagNode): Promise<void> => {
    const prefix = `${node.pkg.name}:${node.task}: `;
    const pkgAbsDir = join(options.root, node.pkg.dir);
    const hasOutputs = node.rule.outputs.length > 0;
    const hash = computeTaskHash(graph, node, hashCtx);

    if (node.rule.cache && !force) {
      const hit = readDagCacheReceipt(cacheDir, hash, pkgAbsDir, hasOutputs);
      if (hit) {
        cached++;
        succeeded++;
        emitOut(`${prefix}cache hit (${hash.slice(0, 12)})\n`);
        if (outputLogs === 'full' && hit.logTail) {
          for (const line of hit.logTail.split('\n')) {
            if (line) emitOut(`${prefix}${line}\n`);
          }
        }
        return;
      }
    }

    emitOut(
      `${prefix}${force ? 'cache bypass, force executing' : 'cache miss, executing'} ${hash.slice(0, 12)}\n`,
    );
    const bufferedLines: { line: string; isErr: boolean }[] = [];
    const onLine = (line: string, isErr: boolean) => {
      if (outputLogs === 'errors-only') {
        bufferedLines.push({ line, isErr });
      } else if (isErr) {
        emitErr(`${prefix}${line}\n`);
      } else {
        emitOut(`${prefix}${line}\n`);
      }
    };

    const result = options.executeTask
      ? await options.executeTask(node, onLine)
      : await spawnPackageScript(options.root, node, env, activeChildren, onLine);

    if (result.ok) {
      // Post-build checks consume stdout only; a cache miss proves start, not completion.
      if (node.task === 'build') emitOut(`${prefix}task succeeded\n`);
      succeeded++;
      if (node.rule.cache) {
        const outputManifest = hasOutputs
          ? captureOutputManifest(pkgAbsDir, node.rule.outputs)
          : undefined;
        try {
          writeDagCacheReceipt(cacheDir, {
            version: DAG_CACHE_VERSION,
            hash,
            pkg: node.pkg.name,
            task: node.task,
            timestamp: new Date().toISOString(),
            durationMs: Math.round(result.durationMs),
            outputManifest,
            logTail: result.output,
          });
        } catch {
          // Cache write failure is best-effort and must not fail a passing task.
        }
      }
    } else {
      if (outputLogs === 'errors-only') {
        for (const item of bufferedLines) {
          if (item.isErr) emitErr(`${prefix}${item.line}\n`);
          else emitOut(`${prefix}${item.line}\n`);
        }
      }
      failed.push(node.id);
      emitErr(`${node.id}: ERROR task failed\n`);
      if (!continueOnError) aborted = true;
    }
  };

  try {
    await new Promise<void>((resolveAll) => {
      const pump = () => {
        while (!aborted && inFlight < concurrency && ready.length > 0) {
          const id = ready.shift();
          if (!id) break;
          const node = nodeById.get(id);
          if (!node) continue;
          inFlight++;
          void runSingleNode(node).finally(() => {
            inFlight--;
            if (!failed.includes(id)) {
              for (const nextId of dependents.get(id) ?? []) {
                const nextDeg = (remainingDeps.get(nextId) ?? 1) - 1;
                remainingDeps.set(nextId, nextDeg);
                if (nextDeg === 0) {
                  ready.push(nextId);
                  ready.sort();
                }
              }
            }
            if ((ready.length === 0 || aborted) && inFlight === 0) {
              resolveAll();
            } else {
              pump();
            }
          });
        }
        if ((ready.length === 0 || aborted) && inFlight === 0) {
          resolveAll();
        }
      };
      pump();
    });
  } finally {
    process.off('SIGINT', onSigInt);
    process.off('SIGTERM', onSigTerm);
  }

  try {
    evictDagCacheLru({ cacheDir });
  } catch {
    // Best-effort post-run LRU bound.
  }

  const durationMs = performance.now() - start;
  const ok = failed.length === 0 && !aborted;
  emitOut(
    `\n Tasks:    ${succeeded} successful, ${nodes.length} total\n` +
      `Cached:    ${cached} cached, ${nodes.length} total\n` +
      `  Time:    ${(durationMs / 1000).toFixed(2)}s\n`,
  );
  if (failed.length > 0) {
    emitErr(`Failed:    ${failed.join(', ')}\n`);
  }

  return {
    ok,
    total: nodes.length,
    succeeded,
    cached,
    failed,
    durationMs,
    output: chunks.join(''),
  };
}

/** Runs the DAG CLI entrypoint while holding a shared GVS reader lease (#6206). */
export async function runDagCli(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
  root: string = join(dirname(fileURLToPath(import.meta.url)), '../../../..'),
  executeDag: typeof runDag = runDag,
): Promise<number> {
  const parsed = parseDagCliArgs(argv, env);
  if (parsed.tasks.length === 0) {
    console.error(
      'usage: dag/runner.ts run <tasks...> [--affected] [--filter=...] [--concurrency=N]',
    );
    return 2;
  }
  let aborted = false;
  const onAbort = () => {
    aborted = true;
  };
  process.once('SIGINT', onAbort);
  process.once('SIGTERM', onAbort);
  try {
    const res = await withGvsStoreAccess(
      'read',
      {
        env,
        shouldAbort: () => aborted,
        onWait: () => console.error('  [gvs-lock] waiting for active worktree pnpm install...'),
      },
      (gvsEnv) =>
        executeDag({
          root,
          tasks: parsed.tasks,
          filters: parsed.filters,
          affected: parsed.affected,
          continueOnError: parsed.continueOnError,
          force: parsed.force,
          concurrency: parsed.concurrency,
          outputLogs: parsed.outputLogs,
          cacheDir: parsed.cacheDir,
          baseRef: parsed.baseRef,
          env: { ...env, ...gvsEnv },
        }),
    );
    return res.ok ? 0 : 1;
  } finally {
    process.off('SIGINT', onAbort);
    process.off('SIGTERM', onAbort);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void runDagCli(process.argv.slice(2), process.env).then((code) => process.exit(code));
}
