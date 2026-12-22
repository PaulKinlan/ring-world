import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { trackPlay } from '../lazy-input.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import firstLightFlag, { FIRST_LIGHT_FLAG } from './first-light.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

describe('?flags=first-light (docs/design/31-onboarding.md)', () => {
  it('registers uniquely in allFlags() and is on by default as a page-only flag, with no-first-light as the way back', () => {
    expect(FIRST_LIGHT_FLAG).toBe('first-light');
    expect(firstLightFlag.name).toBe(FIRST_LIGHT_FLAG);
    expect(firstLightFlag.task).toBe('first-light');
    expect(firstLightFlag.configure).toBeUndefined();

    const registered = allFlags();
    const matches = registered.filter((f) => f.name === FIRST_LIGHT_FLAG);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.turnsOn).toMatch(/arrival|dawn|eclipse/i);

    // On by default since 2026-12-11 (decision 2026-12-11-flags-on-as-much-as-possible).
    // Page-only, so it is `defaultEnabled` and never sent to the workers.
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(FIRST_LIGHT_FLAG);
    expect(firstLightFlag.defaultEnabled).toBe(true);
    const resolvedDefaults = resolveSkeletonDefaultFlags(new Set());
    expect(resolvedDefaults).not.toContain(FIRST_LIGHT_FLAG);
    expect(flagsOn(resolvedDefaults, registered).some((f) => f.name === FIRST_LIGHT_FLAG)).toBe(
      true,
    );
    expect(
      flagsOn(['no-first-light', ...resolvedDefaults], registered).some(
        (f) => f.name === FIRST_LIGHT_FLAG,
      ),
    ).toBe(false);
  });

  it('is a no-op when app.spec is missing and handles immediate or deferred teardown cleanly', async () => {
    expect(firstLightFlag.apply?.({ spec: undefined } as unknown as App)).toBeUndefined();

    const app = {
      spec: ringSpecFromName('amber-reach').spec,
      address: { ring: 'amber-reach', overrides: {}, flags: [FIRST_LIGHT_FLAG] },
      flags: [FIRST_LIGHT_FLAG],
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 0, u: 0, h: 12 },
        look: [0, 0] as const,
      }),
    } as unknown as App;

    const immediateStop = firstLightFlag.apply?.(app);
    expect(typeof immediateStop).toBe('function');
    immediateStop?.();

    const settledStop = firstLightFlag.apply?.(app);
    expect(typeof settledStop).toBe('function');
    await import('../first-light/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    settledStop?.();
    settledStop?.();
  });

  const startTap = {
    type: 'pointerdown',
    target: { closest: (q: string) => (q === '.aw-mobile-start' ? {} : null) },
  } as unknown as Event;

  it.each([
    ['cancels on a key press', new Event('keydown'), false, false],
    ['keeps framing on the phone start tap', startTap, true, false],
    ['keeps framing on an early phone start tap', startTap, true, true],
    ['cancels on an early phone gesture', new Event('pointerdown'), false, true],
  ])('%s before the first grounded view', async (_name, input, teleports, early) => {
    const winListeners = new Map<string, Set<(e: Event) => void>>();
    const prevWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        addEventListener: (ev: string, fn: (e: Event) => void) => {
          let s = winListeners.get(ev);
          if (!s) {
            s = new Set();
            winListeners.set(ev, s);
          }
          s.add(fn);
        },
        removeEventListener: (ev: string, fn: (e: Event) => void) => {
          winListeners.get(ev)?.delete(fn);
        },
      },
    });
    try {
      const sent: Array<Record<string, unknown>> = [];
      let viewListener: ((msg: unknown) => void) | null = null;
      let resolveRing!: () => void;
      const ringReady = new Promise<void>((r) => {
        resolveRing = r;
      });
      const play = early ? trackPlay() : undefined;
      const app = {
        play,
        spec: ringSpecFromName('amber-reach').spec,
        address: { ring: 'amber-reach', overrides: {}, flags: [FIRST_LIGHT_FLAG] },
        flags: [FIRST_LIGHT_FLAG],
        ringReady,
        sim: {
          send: (msg: Record<string, unknown>) => sent.push(msg),
          on: (type: string, fn: (msg: unknown) => void) => {
            if (type === 'view') viewListener = fn;
            return () => {
              if (viewListener === fn) viewListener = null;
            };
          },
        },
        readLiveView: () => null,
        readCurrentView: () => ({
          pos: { ts0: 0, s: 120, u: 40, h: 0 },
          look: [0, 0] as const,
          timeS: 0,
          mode: 'walk' as const,
        }),
      } as unknown as App;

      if (early) {
        if (input !== startTap) {
          for (const fn of [...(winListeners.get('pointerdown') ?? [])]) fn(startTap);
        }
        for (const fn of [...(winListeners.get(input.type) ?? [])]) fn(input);
      }
      const stop = firstLightFlag.apply?.(app);
      resolveRing();
      await import('../first-light/boot.ts');
      await new Promise((r) => setTimeout(r, 35));

      // Before sim publishes a grounded view, no h=0 teleport was sent.
      expect(sent.some((m) => m.type === 'teleport')).toBe(false);

      if (!early) {
        for (const fn of [...(winListeners.get(input.type) ?? [])]) fn(input);
      }
      (viewListener as ((msg: unknown) => void) | null)?.({
        pos: { ts0: 0, s: 120, u: 40, h: 38 },
        look: [0, 0],
        mode: 'walk',
      });
      expect(sent.some((m) => m.type === 'teleport')).toBe(teleports);
      stop?.();
      play?.stop();
      expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
      expect(winListeners.get('pointerdown')?.size ?? 0).toBe(0);
      // Let any budgeted mountLazyFlag slice-reset timer settle before exiting shared Node worker.
      await new Promise((r) => setTimeout(r, 10));
    } finally {
      if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
      else
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          writable: true,
          value: prevWindow,
        });
    }
  });
});
