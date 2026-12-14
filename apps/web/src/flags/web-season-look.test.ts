import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppOptions } from '../app.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import { allFlags } from '../skeleton/flags.ts';
import flag, { SEASON_LOOK_FLAG } from './web-season-look.ts';

afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('flags/web-season-look', () => {
  it('registers season-look as a living-ring high default with opt-out and lowStart skip', () => {
    const flags = allFlags({ './web-season-look.ts': flag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe(SEASON_LOOK_FLAG);
    expect(SEASON_LOOK_FLAG).toBe('season-look');
    expect(flags[0]?.task).toBe('web-season-look');
    expect(flags[0]?.defaults).toEqual({ group: 'living-ring', order: 12 });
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
    const teardown = configureDeclarativeBoot(flag, opts);
    opts.workers?.('sim' as never, 0);
    opts.workers?.('render' as never, 0);
    opts.workers?.('render' as never, 1);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.kind).toBe('render');
    const msg = posted[0]?.msg as { __arcwardSeasonLookPort: boolean; port: MessagePort };
    expect(msg.__arcwardSeasonLookPort).toBe(true);
    expect(posted[0]?.transfer).toEqual([msg.port]);
    msg.port.close();
    teardown?.();
  });
});
