import { expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import { linkBootPortsToApp } from '../skeleton/flag-helpers.ts';
import flag, { subscribeSidekick } from './sidekick.ts';

const attach = vi.hoisted(() => vi.fn());
vi.mock('../sidekick/boot.ts', () => ({ attachSidekick: attach }));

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
