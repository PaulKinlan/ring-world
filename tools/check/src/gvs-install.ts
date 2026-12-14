// Cross-worktree Global Virtual Store (GVS) reader-writer guard & safe `pnpm install` wrapper (#5724).
//
// `pnpm-workspace.yaml` enables `enableGlobalVirtualStore: true` so local worktrees share a single
// host-wide virtual store (`<storeDir>/links`) instead of duplicating native binaries per worktree.
// Because pnpm 10 re-links entries inside `<storeDir>/links` in-place without cross-process locking,
// running `pnpm install` in one worktree while another worktree runs Vitest/Node/Vite causes
// transient `ERR_MODULE_NOT_FOUND` crashes mid-import.
//
// This module coordinates host GVS access via atomic `O_CREAT | O_EXCL` locks (`./check-slots.ts`):
// - Readers (`pnpm check`) register a private `gvs-reader-<token>-0.lock` marker under
//   `gvs-install-gate` and run concurrently in parallel.
// - Shared GVS writers (`node tools/check/src/gvs-install.ts`) acquire `gvs-install-gate`
//   exclusively, drain active reader markers, and run `pnpm install` without racing any check.
// - Isolated writers (`--isolated`, `CI=true`, `ARCWARD_INSTALL_ISOLATED=1`, or checkouts inside
//   `os.tmpdir()` such as `/tmp/verify-*`) pass `--config.enable-global-virtual-store=false` so
//   they never touch `<storeDir>/links` and can install immediately with zero cross-worktree wait.
import { readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type AcquireCheckSlotOptions,
  acquireCheckSlot,
  type CheckSlotLease,
  defaultCheckSlotDir,
  isCiEnv,
} from './check-slots.ts';
import {
  executeReadCommandPlan,
  type SafeCommandSpec,
  spawnChildCommand,
  withSignalAbort,
} from './gvs-read.ts';

/** Environment variable disabling the cross-worktree GVS lock (`0`/`off`/`false`/`none`). */
export const GVS_LOCK_ENV = 'ARCWARD_GVS_LOCK';

/** Environment variable forcing isolated (non-GVS) installs (`1`/`true`/`yes`/`on`). */
export const INSTALL_ISOLATED_ENV = 'ARCWARD_INSTALL_ISOLATED';

/** Internal marker set while a parent process already holds a GVS reader marker. */
export const GVS_READER_HELD_ENV = 'ARCWARD_GVS_READER_HELD';

/** Environment variable overriding the `pnpm` executable path (primarily for tests). */
export const PNPM_BIN_ENV = 'ARCWARD_PNPM_BIN';

const GVS_GATE_PREFIX = 'gvs-install-gate';
const GVS_READER_FILE_RE = /^(gvs-reader-[a-f0-9]+)-0\.lock$/;
const DEFAULT_GVS_WAIT_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_GVS_MAX_LEASE_MS = 30 * 60_000;
const MAX_WAIT_TIMEOUT_MS = 2 * 60 * 60_000;

type GvsAccessMode = 'read' | 'write';

interface GvsStoreAccessOptions
  extends Pick<
    AcquireCheckSlotOptions,
    | 'dir'
    | 'shouldAbort'
    | 'waitTimeoutMs'
    | 'maxLeaseMs'
    | 'pollIntervalMs'
    | 'isPidAlive'
    | 'now'
    | 'env'
  > {
  /** Called once before draining active readers (writer mode) or waiting on the gate. */
  onWait?: (info: { mode: GvsAccessMode; activeReaders: number }) => void | Promise<void>;
}

interface SafeInstallPlan {
  readonly mode: 'isolated' | 'shared';
  readonly reason: string;
  readonly pnpmBin: string;
  readonly args: string[];
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
  readonly waitTimeoutMs: number;
  readonly slotDir: string;
  readonly dryRun: boolean;
}

interface ParsedCliArgs {
  read?: boolean;
  isolated?: boolean;
  shared?: boolean;
  dryRun: boolean;
  help: boolean;
  waitTimeoutMs?: number;
  cwd?: string;
  slotDir?: string;
  pnpmArgs: string[];
}

function ownEnv(env: Record<string, string | undefined>, key: string): string {
  if (!Object.hasOwn(env, key)) return '';
  const value = env[key];
  return typeof value === 'string' ? value.trim() : '';
}

function isTruthyFlag(raw: string): boolean {
  const lower = raw.toLowerCase();
  return lower === '1' || lower === 'true' || lower === 'yes' || lower === 'on';
}

function isDisabledFlag(raw: string): boolean {
  const lower = raw.toLowerCase();
  return lower === '0' || lower === 'false' || lower === 'off' || lower === 'none';
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function assertSafeToken(label: string, value: string): string {
  if (hasControlChars(value)) {
    throw new Error(`${label} contains disallowed control characters`);
  }
  return value;
}

function tryRealpath(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch {
    return resolve(targetPath);
  }
}

/** Returns true when `candidate` resolves inside `baseDir` (including equality). */
export function isPathInsideDir(candidate: string, baseDir: string): boolean {
  const resolvedCandidate = tryRealpath(candidate);
  const resolvedBase = tryRealpath(baseDir);
  const rel = relative(resolvedBase, resolvedCandidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** True unless `ARCWARD_GVS_LOCK` explicitly disables cross-worktree GVS locking. */
export function isGvsLockEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = ownEnv(env, GVS_LOCK_ENV);
  return raw === '' ? true : !isDisabledFlag(raw);
}

/**
 * Coordinates cross-worktree access to pnpm's shared Global Virtual Store (`<storeDir>/links`).
 *
 * - `'read'` (`pnpm check`): registers a private `gvs-reader-<token>` marker under
 *   `gvs-install-gate`, releases the gate immediately, and runs concurrently with other readers.
 * - `'write'` (shared `pnpm install`): holds `gvs-install-gate`, drains all active reader markers,
 *   and runs exclusively before releasing the gate.
 */
export async function withGvsStoreAccess<T>(
  mode: GvsAccessMode,
  options: GvsStoreAccessOptions,
  run: (childEnv: Record<string, string>) => Promise<T>,
): Promise<T> {
  const env = options.env ?? process.env;
  if (!isGvsLockEnabled(env)) {
    return run({});
  }
  // Prevent nested reader-writer deadlock if a child process inside `pnpm check` re-enters read mode.
  if (mode === 'read' && isTruthyFlag(ownEnv(env, GVS_READER_HELD_ENV))) {
    return run({ [GVS_READER_HELD_ENV]: '1' });
  }

  const lease = await acquireGvsLease(mode, options);
  try {
    return await run(mode === 'read' ? { [GVS_READER_HELD_ENV]: '1' } : {});
  } finally {
    lease.release();
  }
}

/** pnpm has no post-install hook on all exit paths. CheckSlotLease releases on process exit. */
export async function guardPnpmProcess(): Promise<void> {
  if (!isGvsLockEnabled() || process.env.ARCWARD_GVS_WRITER_HELD === '1') return;
  await acquireGvsLease('write', {
    onWait: () => console.error('[gvs-install] waiting for active worktree checks or install'),
  });
}

async function acquireGvsLease(
  mode: GvsAccessMode,
  options: GvsStoreAccessOptions,
): Promise<CheckSlotLease> {
  const env = options.env ?? process.env;
  const nowFn = options.now ?? Date.now;
  const totalWaitTimeoutMs = options.waitTimeoutMs ?? DEFAULT_GVS_WAIT_TIMEOUT_MS;
  const deadline = nowFn() + totalWaitTimeoutMs;
  const remainingWaitMs = (): number => Math.max(0, deadline - nowFn());

  const slotBase: AcquireCheckSlotOptions = {
    dir: options.dir ?? defaultCheckSlotDir(env),
    waitTimeoutMs: totalWaitTimeoutMs,
    maxLeaseMs: options.maxLeaseMs ?? DEFAULT_GVS_MAX_LEASE_MS,
    pollIntervalMs: options.pollIntervalMs,
    shouldAbort: options.shouldAbort,
    isPidAlive: options.isPidAlive,
    now: options.now,
    env,
    slots: 1,
  };

  let notifiedWait = false;
  const notifyWait = async (activeReaders: number): Promise<void> => {
    if (notifiedWait || !options.onWait) return;
    notifiedWait = true;
    await options.onWait({ mode, activeReaders });
  };

  const gate = await acquireCheckSlot({
    ...slotBase,
    waitTimeoutMs: remainingWaitMs(),
    prefix: GVS_GATE_PREFIX,
    onWait: options.onWait ? () => notifyWait(0) : undefined,
  });
  if (!gate) throw new Error('Missing GVS install gate');

  try {
    if (mode === 'write') {
      const lockDir = dirname(gate.lockPath);
      const markers = readdirSync(lockDir)
        .map((file) => GVS_READER_FILE_RE.exec(file)?.[1])
        .filter((name): name is string => Boolean(name));
      for (const marker of markers) {
        const drained = await acquireCheckSlot({
          ...slotBase,
          waitTimeoutMs: remainingWaitMs(),
          prefix: marker,
          onWait: options.onWait ? () => notifyWait(markers.length) : undefined,
        });
        drained?.release();
      }
      return gate;
    }

    const reader = await acquireCheckSlot({
      ...slotBase,
      waitTimeoutMs: remainingWaitMs(),
      prefix: `gvs-reader-${gate.token}`,
    });
    if (!reader) throw new Error('Missing GVS reader marker');
    gate.release();
    return reader;
  } catch (error) {
    gate.release();
    throw error;
  }
}

/**
 * Decides whether `pnpm install` should disable GVS (`isolated`) or serialize against the host
 * GVS store (`shared`).
 */
export function resolveInstallIsolation(options: {
  cwd: string;
  env?: Record<string, string | undefined>;
  isolatedFlag?: boolean;
  sharedFlag?: boolean;
  tempRoot?: string;
}): { mode: 'isolated' | 'shared'; reason: string } {
  if (options.isolatedFlag && options.sharedFlag) {
    throw new Error('Cannot pass both --isolated and --shared');
  }
  if (options.isolatedFlag) {
    return { mode: 'isolated', reason: '--isolated flag' };
  }
  if (options.sharedFlag) {
    return { mode: 'shared', reason: '--shared flag' };
  }
  const env = options.env ?? process.env;
  if (isCiEnv(env)) {
    return { mode: 'isolated', reason: 'CI environment' };
  }
  if (isTruthyFlag(ownEnv(env, INSTALL_ISOLATED_ENV))) {
    return { mode: 'isolated', reason: `${INSTALL_ISOLATED_ENV}=1` };
  }
  const tempDirs = new Set<string>([options.tempRoot ?? tmpdir()]);
  if (!options.tempRoot && process.platform !== 'win32') {
    tempDirs.add('/tmp');
  }
  for (const tempDir of tempDirs) {
    if (isPathInsideDir(options.cwd, tempDir)) {
      return { mode: 'isolated', reason: 'checkout inside temporary directory' };
    }
  }
  return { mode: 'shared', reason: 'persistent worktree with host-shared GVS' };
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const parsed: ParsedCliArgs = {
    dryRun: false,
    help: false,
    pnpmArgs: [],
  };
  let passthrough = false;

  for (let i = 0; i < argv.length; i++) {
    const token = assertSafeToken(`argv[${i}]`, argv[i] ?? '');
    if (passthrough) {
      parsed.pnpmArgs.push(token);
      continue;
    }
    if (token === '--') {
      passthrough = true;
      continue;
    }
    if (token === '--help' || token === '-h') {
      parsed.help = true;
      continue;
    }
    if (token === '--read') {
      parsed.read = true;
      continue;
    }
    if (token === '--isolated') {
      parsed.isolated = true;
      continue;
    }
    if (token === '--shared') {
      parsed.shared = true;
      continue;
    }
    if (token === '--dry-run') {
      parsed.dryRun = true;
      continue;
    }
    if (token.startsWith('--wait-timeout-ms=')) {
      const raw = token.slice('--wait-timeout-ms='.length);
      if (!/^\d+$/.test(raw)) {
        throw new Error(`Invalid --wait-timeout-ms value: ${raw}`);
      }
      const value = Number(raw);
      if (!Number.isSafeInteger(value) || value < 0 || value > MAX_WAIT_TIMEOUT_MS) {
        throw new Error(`--wait-timeout-ms must be between 0 and ${MAX_WAIT_TIMEOUT_MS}`);
      }
      parsed.waitTimeoutMs = value;
      continue;
    }
    if (token.startsWith('--cwd=')) {
      const raw = token.slice('--cwd='.length).trim();
      if (!raw) throw new Error('--cwd must not be empty');
      parsed.cwd = resolve(raw);
      continue;
    }
    if (token.startsWith('--slot-dir=')) {
      const raw = token.slice('--slot-dir='.length).trim();
      if (!raw) throw new Error('--slot-dir must not be empty');
      parsed.slotDir = resolve(raw);
      continue;
    }
    // Strip leading `install` if a caller passes `gvs-install.ts install --frozen-lockfile`.
    if (!parsed.read && token === 'install' && parsed.pnpmArgs.length === 0) {
      continue;
    }
    parsed.pnpmArgs.push(token);
  }
  return parsed;
}

/** Builds a validated, shell-free `pnpm install` execution plan. */
export function buildSafeInstallPlan(
  argv: readonly string[],
  options: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    tempRoot?: string;
  } = {},
): SafeInstallPlan {
  const env = options.env ?? process.env;
  const parsed = parseCliArgs(argv);
  if (parsed.read) {
    throw new Error('--read cannot be combined with pnpm install mode');
  }
  const cwd = parsed.cwd ?? resolve(options.cwd ?? process.cwd());
  const isolation = resolveInstallIsolation({
    cwd,
    env,
    isolatedFlag: parsed.isolated,
    sharedFlag: parsed.shared,
    tempRoot: options.tempRoot,
  });

  const rawBin = ownEnv(env, PNPM_BIN_ENV);
  const pnpmBin = rawBin ? assertSafeToken(PNPM_BIN_ENV, rawBin) : 'pnpm';
  const args: string[] = [];
  if (isolation.mode === 'isolated') {
    args.push('--config.enable-global-virtual-store=false');
  }
  args.push('install', ...parsed.pnpmArgs);

  const childEnv: Record<string, string | undefined> = { ...env };
  // The wrapper holds the writer gate for the lifetime of the pnpm child.
  if (isolation.mode === 'shared') childEnv.ARCWARD_GVS_WRITER_HELD = '1';
  if (isolation.mode === 'isolated' && !isCiEnv(childEnv)) {
    // Setting CI=true reinforces pnpm's own GVS guard when frozen-lockfile is desired;
    // omit CI=true if caller explicitly asked for --no-frozen-lockfile so pnpm does not reject.
    const wantsUnlocked = parsed.pnpmArgs.some(
      (arg) => arg === '--no-frozen-lockfile' || arg === '--frozen-lockfile=false',
    );
    if (!wantsUnlocked) {
      childEnv.CI = 'true';
    }
  }

  return {
    mode: isolation.mode,
    reason: isolation.reason,
    pnpmBin,
    args,
    cwd,
    env: childEnv,
    waitTimeoutMs: parsed.waitTimeoutMs ?? DEFAULT_GVS_WAIT_TIMEOUT_MS,
    slotDir: parsed.slotDir ?? defaultCheckSlotDir(env),
    dryRun: parsed.dryRun,
  };
}

/** Builds a validated, shell-free read-locked command execution plan (`--read`). */
export function buildSafeReadPlan(
  argv: readonly string[],
  options: {
    cwd?: string;
    env?: Record<string, string | undefined>;
  } = {},
): SafeCommandSpec {
  const env = options.env ?? process.env;
  const parsed = parseCliArgs(argv);
  if (parsed.isolated || parsed.shared) {
    throw new Error('Cannot combine --read with --isolated or --shared');
  }
  const [rawCommand, ...args] = parsed.pnpmArgs;
  if (!rawCommand) {
    throw new Error('Missing command after --read (example: --read -- pnpm exec vitest run)');
  }
  return {
    command: assertSafeToken('command', rawCommand),
    args,
    cwd: parsed.cwd ?? resolve(options.cwd ?? process.cwd()),
    env: { ...env },
    waitTimeoutMs: parsed.waitTimeoutMs ?? DEFAULT_GVS_WAIT_TIMEOUT_MS,
    slotDir: parsed.slotDir ?? defaultCheckSlotDir(env),
    dryRun: parsed.dryRun,
  };
}

/** Runs `pnpm install` with cross-worktree GVS serialization or isolated non-GVS mode. */
export async function runSafePnpmInstall(
  argv: readonly string[],
  options: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    tempRoot?: string;
    log?: (line: string) => void;
  } = {},
): Promise<number> {
  const plan = buildSafeInstallPlan(argv, options);
  const log = options.log ?? ((line: string) => console.error(line));

  if (plan.dryRun) {
    log(
      `[gvs-install] dry-run mode=${plan.mode} (${plan.reason}) cwd=${plan.cwd} cmd=${plan.pnpmBin} ${plan.args.join(' ')}`,
    );
    return 0;
  }

  return withSignalAbort(({ aborted, setKill }) => {
    if (plan.mode === 'isolated') {
      log(`[gvs-install] isolated mode (${plan.reason}): skipping shared GVS lock`);
      return spawnChildCommand(plan.pnpmBin, plan.args, plan.cwd, plan.env, setKill);
    }

    return withGvsStoreAccess(
      'write',
      {
        dir: plan.slotDir,
        waitTimeoutMs: plan.waitTimeoutMs,
        shouldAbort: aborted,
        env: plan.env,
        onWait: ({ activeReaders }) => {
          const detail =
            activeReaders > 0
              ? `${activeReaders} active worktree check(s)`
              : 'another worktree install';
          log(
            `[gvs-install] waiting for ${detail} before mutating shared GVS store (pass --isolated to install into local node_modules/.pnpm without waiting)`,
          );
        },
      },
      () => spawnChildCommand(plan.pnpmBin, plan.args, plan.cwd, plan.env, setKill),
    );
  });
}

/** Runs an arbitrary standalone test/build command while holding a concurrent GVS reader lock (#6206). */
export async function runSafeGvsRead(
  argv: readonly string[],
  options: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    log?: (line: string) => void;
  } = {},
): Promise<number> {
  const plan = buildSafeReadPlan(argv, options);
  const log = options.log ?? ((line: string) => console.error(line));
  return executeReadCommandPlan(
    plan,
    (lockOpts, run) =>
      withGvsStoreAccess(
        'read',
        {
          ...lockOpts,
          onWait: () => {
            log(
              '[gvs-install] waiting for active worktree pnpm install before running read command',
            );
          },
        },
        run,
      ),
    log,
  );
}

function printUsage(): void {
  console.log(`Usage: node tools/check/src/gvs-install.ts [wrapper flags] [--] [pnpm install flags...]
       node tools/check/src/gvs-install.ts --read [wrapper flags] -- <command> [args...]

Safely coordinates cross-worktree access to pnpm's enableGlobalVirtualStore (#5724, #6206).

Wrapper flags:
  --read                   Hold a concurrent GVS reader lock while running an arbitrary command
  --isolated               Disable GVS for this install (never mutates shared <store>/links; zero wait)
  --shared                 Force shared GVS mode even when CI=true or cwd is inside os.tmpdir()
  --wait-timeout-ms=<N>    Max milliseconds to wait for active worktree checks (default: 1800000)
  --cwd=<path>             Target checkout directory (default: current working directory)
  --slot-dir=<path>        Override cross-worktree lock directory (default: ARCWARD_CHECK_SLOT_DIR)
  --dry-run                Print resolved mode and command without executing
  -h, --help               Show this help

Examples:
  node tools/check/src/gvs-install.ts --offline --frozen-lockfile
  node tools/check/src/gvs-install.ts --isolated --offline --frozen-lockfile
  node tools/check/src/gvs-install.ts --read -- pnpm --filter @arcward/web exec vitest run src/shared-edits/player-tools.browser.test.ts`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const parsed = parseCliArgs(argv);
  if (parsed.help) {
    printUsage();
    return;
  }
  const code = parsed.read ? await runSafeGvsRead(argv) : await runSafePnpmInstall(argv);
  process.exit(code);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch((err) => {
    console.error(`[gvs-install] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
