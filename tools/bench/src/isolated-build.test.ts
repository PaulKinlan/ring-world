import { existsSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { REPO_ROOT } from './discover.ts';
import { startPrebundledBenchServer } from './server.ts';

const execFile = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFile,
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

it('bounds native build pools and reports a silent kill before cleaning up (#7177)', async () => {
  vi.stubEnv('RAYON_NUM_THREADS', '32');
  vi.stubEnv('TOKIO_WORKER_THREADS', '2');
  vi.stubEnv('MALLOC_ARENA_MAX', undefined);
  const killed = Object.assign(new Error('Command failed: build-runner.ts'), { signal: 'SIGKILL' });
  execFile.mockImplementation((...args: unknown[]) => {
    const callback = args.at(-1) as (error: Error) => void;
    callback(killed);
  });
  await expect(startPrebundledBenchServer(REPO_ROOT, { isolateBuild: true })).rejects.toThrow(
    /SIGKILL/,
  );
  const call = execFile.mock.calls[0];
  expect.assert(call);
  const [, [, , outDir], options] = call;
  expect(existsSync(outDir)).toBe(false);
  expect(process.env.RAYON_NUM_THREADS).toBe('32');
  expect(options.env).toMatchObject({
    RAYON_NUM_THREADS: '4',
    TOKIO_WORKER_THREADS: '2',
    MALLOC_ARENA_MAX: '4',
  });
});
