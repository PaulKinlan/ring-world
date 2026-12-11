import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppOptions } from '../app.ts';
import { allFlags } from '../skeleton/flags.ts';
import flag, { SIGNAL_FIRES_FLAG } from './web-signal-fires.ts';

// Let lazy import() calls settle before Vitest tears the worker down.
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('flags/web-signal-fires', () => {
  it('registers signal-fires, off by default', () => {
    const flags = allFlags({ './web-signal-fires.ts': flag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe(SIGNAL_FIRES_FLAG);
    expect(SIGNAL_FIRES_FLAG).toBe('signal-fires');
    expect(flags[0]?.task).toBe('web-signal-fires');
    expect(flags[0]?.defaultEnabled).toBeUndefined();
  });

  it('hands the render worker one private port, and no other worker', () => {
    const posted: { kind: string; msg: unknown; transfer: unknown[] }[] = [];
    const opts = {
      workers: (kind: string) =>
        ({
          postMessage: (msg: unknown, transfer: unknown[]) =>
            void posted.push({ kind, msg, transfer }),
        }) as unknown as Worker,
    } as unknown as AppOptions;
    const teardown = flag.configure?.(opts);
    opts.workers?.('sim' as never, 0);
    opts.workers?.('render' as never, 0);
    opts.workers?.('render' as never, 1);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.kind).toBe('render');
    const msg = posted[0]?.msg as { __arcwardSignalFiresPort: boolean; port: MessagePort };
    expect(msg.__arcwardSignalFiresPort).toBe(true);
    expect(posted[0]?.transfer).toEqual([msg.port]);
    msg.port.close();
    teardown?.();
  });
});
