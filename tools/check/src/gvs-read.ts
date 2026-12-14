// Tracked child execution and `--read` wrapper helpers for `tools/check/src/gvs-install.ts` (#6206).
import { spawn } from 'node:child_process';

export interface SafeCommandSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
  readonly waitTimeoutMs: number;
  readonly slotDir: string;
  readonly dryRun: boolean;
}

/** Spawns a shell-free child process while registering a signal kill callback. */
export function spawnChildCommand(
  command: string,
  args: readonly string[],
  cwd: string,
  env: Record<string, string | undefined>,
  onChild: (kill: (signal: NodeJS.Signals) => void) => void,
): Promise<number> {
  return new Promise((resolveExit, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: 'inherit',
      shell: false,
    });
    onChild((sig) => {
      try {
        child.kill(sig);
      } catch {
        // Child may already have exited.
      }
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (signal) {
        resolveExit(signal === 'SIGINT' ? 130 : 143);
        return;
      }
      resolveExit(code ?? 1);
    });
  });
}

/** Installs `SIGINT`/`SIGTERM` listeners around an async command execution and cleans up cleanly. */
export async function withSignalAbort(
  run: (state: {
    aborted: () => boolean;
    setKill: (kill: (sig: NodeJS.Signals) => void) => void;
  }) => Promise<number>,
): Promise<number> {
  let aborted = false;
  let killChild: ((signal: NodeJS.Signals) => void) | undefined;
  const onSignal = (signal: NodeJS.Signals) => {
    aborted = true;
    killChild?.(signal);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    return await run({
      aborted: () => aborted,
      setKill: (kill) => {
        killChild = kill;
      },
    });
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

/** Runs an arbitrary command under a shared GVS reader lease using the provided lock helper. */
export async function executeReadCommandPlan(
  plan: SafeCommandSpec,
  withReadLease: (
    options: {
      dir: string;
      waitTimeoutMs: number;
      shouldAbort: () => boolean;
      env: Record<string, string | undefined>;
    },
    run: (gvsEnv: Record<string, string>) => Promise<number>,
  ) => Promise<number>,
  log: (line: string) => void,
): Promise<number> {
  if (plan.dryRun) {
    log(
      `[gvs-install] dry-run mode=read cwd=${plan.cwd} cmd=${plan.command} ${plan.args.join(' ')}`,
    );
    return 0;
  }
  return withSignalAbort(({ aborted, setKill }) =>
    withReadLease(
      {
        dir: plan.slotDir,
        waitTimeoutMs: plan.waitTimeoutMs,
        shouldAbort: aborted,
        env: plan.env,
      },
      (gvsEnv) =>
        spawnChildCommand(plan.command, plan.args, plan.cwd, { ...plan.env, ...gvsEnv }, setKill),
    ),
  );
}
