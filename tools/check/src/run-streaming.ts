import childProcess from 'node:child_process';
import { join } from 'node:path';

// Allow testkit's five-minute browser slot wait plus connection and test startup.
// Vitest's in-page timeout cannot report back from a wedged renderer (#7167).
const BROWSER_SILENCE_MS = 8 * 60_000;

export function runStreaming(
  label: string,
  cmd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = {},
  browserSignal?: AbortSignal,
): Promise<{ ok: boolean; output: string; seconds: number }> {
  const start = performance.now();
  console.log(`\n▶ ${label}`);
  return new Promise((resolve, reject) => {
    browserSignal?.throwIfAborted();
    const chunks: string[] = [];
    const grouped = !!browserSignal && process.platform !== 'win32';
    const child = childProcess.spawn(cmd, args, {
      cwd: join(import.meta.dirname, '../../..'),
      env: { ...process.env, ...env },
      stdio: ['inherit', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
      detached: grouped,
    });
    let watchdog: NodeJS.Timeout | undefined;
    const cleanup = () => {
      clearTimeout(watchdog);
      watchdog = undefined;
      browserSignal?.removeEventListener('abort', abort);
    };
    const stop = (reason: string) => {
      cleanup();
      // Stop the DAG/pnpm wrappers AND Vitest. The shared server belongs to
      // the parent session, which closes it in finally rather than reusing it.
      if (child.pid) {
        if (grouped) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ESRCH') console.error(err);
          }
        } else {
          childProcess.spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
            timeout: 5000,
          });
        }
      }
      // A descendant holding a pipe open must not keep the gate waiting for close.
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      reject(new Error(`${label}: ${reason} (pid ${child.pid})`));
    };
    const abort = () => stop('aborted');
    if (browserSignal) {
      browserSignal.addEventListener('abort', abort, { once: true });
      watchdog = setTimeout(
        () => stop(`no output for ${BROWSER_SILENCE_MS / 1000} s`),
        BROWSER_SILENCE_MS,
      );
    }
    child.stdout?.on('data', (chunk: Buffer) => {
      watchdog?.refresh();
      const text = chunk.toString('utf8');
      chunks.push(text);
      process.stdout.write(text);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      watchdog?.refresh();
      process.stderr.write(chunk);
    });
    child.on('error', (err) => {
      cleanup();
      const seconds = (performance.now() - start) / 1000;
      console.error(`  ${label}: FAILED to spawn (${err.message})`);
      resolve({ ok: false, output: chunks.join(''), seconds });
    });
    child.on('close', (code) => {
      if (browserSignal && !watchdog) return;
      cleanup();
      const seconds = (performance.now() - start) / 1000;
      const ok = code === 0;
      console.log(`  ${label}: ${ok ? 'passed' : 'FAILED'} in ${seconds.toFixed(1)} s`);
      resolve({ ok, output: chunks.join(''), seconds });
    });
  });
}
