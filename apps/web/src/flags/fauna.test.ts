import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import faunaFlag, { FAUNA_FLAG } from './fauna.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function fakeApp(spec = ringSpecFromName('amber-arc').spec): App {
  return {
    spec,
    flags: [FAUNA_FLAG],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 20, s: 12, u: 0, h: 18 },
      look: [0, 0],
    }),
    readCurrentView: () => ({
      pos: { ts0: 20, s: 12, u: 0, h: 18 },
      look: [0, 0],
      timeS: 43_200,
      mode: 'walk',
    }),
  } as unknown as App;
}

describe('flags/fauna (#1356)', () => {
  it('auto-discovers cleanly in allFlags and stays inert when ?flags=fauna is absent', () => {
    const all = allFlags();
    const found = all.find((f) => f.name === FAUNA_FLAG);
    expect(found).toBeDefined();
    expect(found?.task).toBe('web-fauna-flag');
    expect(flagsOn([], all).some((f) => f.name === FAUNA_FLAG)).toBe(false);
    expect(flagsOn([FAUNA_FLAG], all).map((f) => f.name)).toContain(FAUNA_FLAG);
  });

  it('transfers a private render MessagePort in configure() and cleans up before/after lazy apply()', async () => {
    const posted: Array<{ msg: unknown; transfers: unknown }> = [];
    const boot = {
      workers: (kind: string) =>
        ({
          postMessage: (msg: unknown, transfers: unknown) => {
            if (kind === 'render') posted.push({ msg, transfers });
          },
        }) as unknown as Worker,
    } as unknown as AppOptions;

    const offConfigure = configureDeclarativeBoot(faunaFlag, boot);
    const renderWorker = boot.workers?.('render', 0);
    expect(renderWorker).toBeDefined();
    boot.workers?.('sim', 0);
    expect(posted).toHaveLength(1);
    expect((posted[0]?.msg as Record<string, unknown> | undefined)?.__arcwardFaunaPort).toBe(true);

    // No-op when app.spec is absent.
    expect(faunaFlag.apply?.({ spec: undefined } as unknown as App)).toBeUndefined();

    // Immediate teardown before dynamic import settles must not throw.
    const earlyStop = faunaFlag.apply?.(fakeApp());
    earlyStop?.();

    const stop = faunaFlag.apply?.(fakeApp());
    expect(typeof stop).toBe('function');
    await import('../fauna/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    stop?.();
    offConfigure?.();
  });
});
