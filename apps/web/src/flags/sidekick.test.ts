import { afterEach, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import { linkBootPortsToApp } from '../skeleton/flag-helpers.ts';
import flag, { subscribeSidekick } from './sidekick.ts';

const attach = vi.hoisted(() => vi.fn());
vi.mock('../sidekick/boot.ts', async () => ({
  attachSidekick: attach,
  ...(await import('../sidekick/viewer.ts')),
}));

afterEach(() => vi.unstubAllGlobals());

const ownerId = `p_${'a'.repeat(32)}`;
function buildApp(shared = false) {
  return { spec: {}, address: { shared }, flags: ['sidekick', 'sidekick-build'] } as unknown as App;
}

it('publishes only the verified build controller, with the same owner after reload', async () => {
  const fetch = vi.fn(async () => Response.json({ ownerId }));
  vi.stubGlobal('fetch', fetch);
  attach.mockReset().mockImplementation((_app, options) => ({
    active: true,
    ownerId: options.ownerId,
    stop: vi.fn(),
  }));
  for (const app of [buildApp(), buildApp()]) {
    const published = vi.fn();
    subscribeSidekick(app, published);
    const stop = flag.apply?.(app);
    await vi.dynamicImportSettled();
    expect(published).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ controller: expect.objectContaining({ ownerId }) }),
    );
    stop?.();
  }
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenCalledWith(
    '/_/sidekick/build/viewer?flags=sidekick-build',
    expect.objectContaining({
      credentials: 'same-origin',
      redirect: 'error',
      method: 'POST',
    }),
  );
});

it('never attaches after teardown or a switch to shared during lookup', async () => {
  attach.mockReset();
  for (const dispose of [true, false]) {
    let finish!: (response: Response) => void;
    const fetch = vi.fn(
      (_url: string, _init: RequestInit) =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const app = buildApp();
    const stop = flag.apply?.(app);
    await vi.dynamicImportSettled();
    const signal = fetch.mock.calls[0]?.[1].signal;
    if (dispose) stop?.();
    else Object.assign(app.address, { shared: true });
    expect(signal?.aborted).toBe(dispose);
    finish(Response.json({ ownerId }));
    await vi.dynamicImportSettled();
    stop?.();
  }
  expect(attach).not.toHaveBeenCalled();
});

it('keeps offline or malformed replies local and never requests an owner in shared worlds', async () => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({ ownerId: 'wrong' }));
  vi.stubGlobal('fetch', fetch);
  attach.mockReset().mockReturnValue({ active: false, stop: vi.fn() });
  for (const app of [buildApp(), buildApp(), buildApp(true)]) {
    const stop = flag.apply?.(app);
    await vi.dynamicImportSettled();
    stop?.();
  }
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(attach).toHaveBeenCalledTimes(2);
  for (const [, options] of attach.mock.calls) expect(options.ownerId).toBeUndefined();
});

it('shares one controller and its session worker before and after lazy boot, only for this App', async () => {
  const app = { spec: {} } as App;
  const simWorker = {} as Worker;
  const boot: AppOptions = {
    canvas: {} as HTMLCanvasElement,
    message: {} as HTMLElement,
  };
  linkBootPortsToApp(boot, app, '', () => simWorker);
  const controller = { active: true, stop: vi.fn() };
  attach.mockReset().mockReturnValue(controller);
  const early = vi.fn();
  const other = vi.fn();
  const cancel = subscribeSidekick(app, early);
  const cancelOther = subscribeSidekick({ ...app }, other);
  const stop = flag.apply?.(app);
  await vi.dynamicImportSettled();
  expect(attach).toHaveBeenCalledExactlyOnceWith(app, { simWorker });
  expect(early).toHaveBeenCalledExactlyOnceWith({ controller, simWorker });
  expect(early.mock.calls[0]?.[0].controller).toBe(controller);
  expect(early.mock.calls[0]?.[0].simWorker).toBe(simWorker);
  const late = vi.fn();
  const unsubscribe = subscribeSidekick(app, late);
  expect(late).toHaveBeenCalledExactlyOnceWith(early.mock.calls[0]?.[0]);
  cancel();
  stop?.();
  stop?.();
  expect(controller.stop).toHaveBeenCalledOnce();
  expect(early).toHaveBeenCalledOnce();
  expect(late).toHaveBeenCalledTimes(2);
  expect(late).toHaveBeenLastCalledWith(null);
  expect(other).not.toHaveBeenCalled();
  const after = vi.fn();
  subscribeSidekick(app, after)();
  expect(after).not.toHaveBeenCalled();
  unsubscribe();
  cancelOther();
});

it('ignores a disposed import, a cancelled listener and an inactive controller', async () => {
  const app = { spec: {} } as App;
  attach.mockReset().mockReturnValue({ active: false, stop: vi.fn() });
  const listener = vi.fn();
  const cancel = subscribeSidekick(app, listener);
  flag.apply?.(app)?.();
  await vi.dynamicImportSettled();
  expect(attach).not.toHaveBeenCalled();
  const stop = flag.apply?.(app);
  await vi.dynamicImportSettled();
  stop?.();
  expect(attach).toHaveBeenCalledOnce();
  expect(listener).not.toHaveBeenCalled();
  attach.mockReturnValue({ active: true, stop: vi.fn() });
  const end = flag.apply?.(app);
  cancel();
  await vi.dynamicImportSettled();
  end?.();
  expect(listener).not.toHaveBeenCalled();
});
