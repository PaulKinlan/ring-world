// Tests for lazy `?flags=flag-hub` registration (docs/tasks/web-flag-hub-flag.md, #1413).
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import flagHubFlag, { FLAG_HUB_FLAG } from './flag-hub.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function fakeApp(spec = ringSpecFromName('amber-reach').spec): App {
  return {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: [FLAG_HUB_FLAG] },
    flags: [FLAG_HUB_FLAG],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0],
    }),
    readCurrentView: () => ({
      pos: { ts0: 0, s: 10, u: 0, h: 12 },
      look: [0, 0],
      timeS: 0,
      mode: 'walk',
    }),
  } as unknown as App;
}

describe('flags/flag-hub (#1413)', () => {
  it('registers canonical flag-hub metadata', () => {
    expect(FLAG_HUB_FLAG).toBe('flag-hub');
    expect(flagHubFlag.name).toBe('flag-hub');
    expect(flagHubFlag.task).toBe('web-flag-hub-flag');
    expect(flagHubFlag.turnsOn).toMatch(/flag/i);
  });

  it('lazy-loads boot controller even before ring spec resolves and stops cleanly on teardown', async () => {
    const cleanupNoSpec = flagHubFlag.apply?.({
      spec: undefined,
      address: { ring: 'amber-reach', overrides: {}, flags: [FLAG_HUB_FLAG] },
      flags: [FLAG_HUB_FLAG],
    } as unknown as App);
    expect(typeof cleanupNoSpec).toBe('function');
    cleanupNoSpec?.();

    const cleanup = flagHubFlag.apply?.(fakeApp());
    expect(typeof cleanup).toBe('function');
    await import('../flag-hub/boot.ts');
    for (let i = 0; i < 6; i++) await Promise.resolve();
    cleanup?.();
    cleanup?.();
  });

  it('mounts the lightweight stub when not explicit, defers boot until Shift+F or open event, and cleans up listeners (#6564)', async () => {
    const winListeners = new Map<string, Set<EventListener>>();
    const docListeners = new Map<string, Set<EventListener>>();
    const dispatched: Array<{ type: string; detail?: unknown }> = [];
    vi.stubGlobal('window', {
      location: { pathname: '/', search: '', hash: '', origin: 'https://arcward.app' },
      addEventListener: (type: string, fn: EventListener) => {
        const set = winListeners.get(type) ?? new Set();
        set.add(fn);
        winListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        winListeners.get(type)?.delete(fn);
      },
    });
    vi.stubGlobal('document', {
      activeElement: null,
      body: { classList: { contains: () => false } },
      documentElement: { classList: { contains: () => false } },
      querySelector: () => null,
      addEventListener: (type: string, fn: EventListener) => {
        const set = docListeners.get(type) ?? new Set();
        set.add(fn);
        docListeners.set(type, set);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent: (ev: CustomEvent) => {
        dispatched.push({ type: ev.type, detail: ev.detail });
        return true;
      },
    });

    try {
      const implicitApp = {
        ...fakeApp(),
        address: { ring: 'amber-reach', overrides: {}, flags: [] },
        flags: [FLAG_HUB_FLAG],
      } as unknown as App;
      const stop = flagHubFlag.apply?.(implicitApp);
      await import('../flag-hub/stub.ts');
      await vi.waitFor(() => {
        expect(winListeners.get('keydown')?.size ?? 0).toBe(1);
        expect(docListeners.get('arcward:open-flag-hub')?.size ?? 0).toBe(1);
      });
      // Stub must not emit arcward:flag-hub before user interaction.
      expect(dispatched).toEqual([]);

      // Plain KeyF (Fly) must be ignored.
      const plainF = {
        code: 'KeyF',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        preventDefault: vi.fn(),
      } as unknown as Event;
      for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(plainF);
      expect(plainF.preventDefault).not.toHaveBeenCalled();

      // Open event triggers upgrade, loads boot.ts, and opens with showTrigger: false.
      const openEv = { type: 'arcward:open-flag-hub', preventDefault: vi.fn() } as unknown as Event;
      for (const fn of [...(docListeners.get('arcward:open-flag-hub') ?? [])]) fn(openEv);
      expect(openEv.preventDefault).toHaveBeenCalledOnce();
      await vi.waitFor(() => {
        expect(dispatched.some((e) => e.type === 'arcward:flag-hub')).toBe(true);
      });
      const last = dispatched.filter((e) => e.type === 'arcward:flag-hub').at(-1)?.detail as {
        visible?: boolean;
        showTrigger?: boolean;
      };
      expect(last?.visible).toBe(true);
      expect(last?.showTrigger).toBe(false);

      stop?.();
      stop?.();
      expect(winListeners.get('keydown')?.size ?? 0).toBe(0);
      expect(docListeners.get('arcward:open-flag-hub')?.size ?? 0).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
