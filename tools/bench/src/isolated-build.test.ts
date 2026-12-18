import { existsSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { REPO_ROOT } from './discover.ts';
import { startPrebundledBenchServer } from './server.ts';

const execFile = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFile,
}));

it('bounds native build pools and reports a silent kill before cleaning up (#7177)', async () => {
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
  expect(options.env).toMatchObject({
    RAYON_NUM_THREADS: '2',
    TOKIO_WORKER_THREADS: '2',
    MALLOC_ARENA_MAX: '2',
  });
});
