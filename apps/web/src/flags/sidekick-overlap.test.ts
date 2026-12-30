import { expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { startSkeleton } from '../skeleton/wire.ts';
import sidekick from './sidekick.ts';

const attach = vi.hoisted(() => vi.fn());
vi.mock('../sidekick/boot.ts', () => ({ attachSidekick: attach }));

function boot() {
  let finish!: () => void;
  const started = new Promise<boolean>((resolve) => {
    finish = () => resolve(true);
  });
  const app = {
    spec: {},
    started,
    firstFrame: Promise.resolve(),
    stop: vi.fn(),
  } as unknown as App;
  const worker = { postMessage: vi.fn() } as unknown as Worker;
  let spawn!: () => void;
  const skeleton = startSkeleton(
    {
      canvas: {} as HTMLCanvasElement,
      message: { dataset: {} } as HTMLElement,
      hud: false,
      location: { pathname: '/', search: '?flags=sidekick' } as Location,
      workers: () => worker,
    },
    [sidekick],
    {
      startApp(options) {
        spawn = () => options.workers?.('sim', 0);
        return app;
      },
    },
  );
  return { app, worker, spawn, finish, skeleton };
}

it('binds each sidekick to its own sim worker when overlapping boots finish in reverse', async () => {
  attach.mockReturnValue({ active: true, stop: vi.fn() });
  const a = boot();
  const b = boot();
  try {
    a.spawn();
    b.spawn();
    for (const current of [b, a]) {
      current.finish();
      await current.skeleton.applied;
      await vi.dynamicImportSettled();
      const call = attach.mock.calls.at(-1);
      expect(call?.[0]).toBe(current.app);
      expect(call?.[1].simWorker).toBe(current.worker);
    }
    expect(attach).toHaveBeenCalledTimes(2);
  } finally {
    a.skeleton.stop();
    b.skeleton.stop();
  }
});
