// Regression tests for cold-boot LoAF slicing (#6249): secondary worldgen worker pool yields,
// secondary boot attachments across animation frames + enqueueFlagMount, and main.ts deferral.
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import mainSrc from '../main.ts?raw';
import { scheduleSecondaryBootAttachments } from './secondary-boot.ts';
import { spawnWorldgenPool } from './worldgen-pool-spawn.ts';

function fakeChannel() {
  return {
    port1: { close: vi.fn() } as unknown as MessagePort,
    port2: { close: vi.fn() } as unknown as MessagePort,
  } as unknown as MessageChannel;
}

function fakeWorker() {
  return {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    postMessage: vi.fn(),
    terminate: vi.fn(),
  } as unknown as Worker;
}

describe('cold-boot LoAF slicing (#6249)', () => {
  it('spawns worldgen worker 0 synchronously and yields remaining pool workers across micro-slices', async () => {
    const genCount = 5;
    const spawnedIndices: number[] = [];
    const live: Worker[] = [];
    const stops: Array<() => void> = [];
    const gens = Array.from({ length: genCount }, fakeChannel);
    const obsPorts = Array.from({ length: genCount + 2 }, fakeChannel);

    const ready = spawnWorldgenPool({
      genCount,
      spawnWorker: (i) => {
        spawnedIndices.push(i);
        return fakeWorker();
      },
      live,
      stops,
      gens,
      obsPorts,
      flags: ['render-terrain'],
      isStopped: () => false,
      onWorkerError: () => () => {},
    });

    // Only worker 0 is spawned synchronously on frame 0.
    expect(spawnedIndices).toEqual([0]);
    expect(live).toHaveLength(1);

    await ready;
    expect(spawnedIndices).toEqual([0, 1, 2, 3, 4]);
    expect(live).toHaveLength(5);
    for (let i = 0; i < genCount; i++) {
      expect(live[i]?.postMessage).toHaveBeenCalledTimes(1);
    }
  });

  it('stops cleanly and closes untransferred worldgen ports when stopped early', async () => {
    const genCount = 4;
    let stopped = false;
    const live: Worker[] = [];
    const stops: Array<() => void> = [];
    const gens = Array.from({ length: genCount }, fakeChannel);
    const obsPorts = Array.from({ length: genCount + 2 }, fakeChannel);

    const ready = spawnWorldgenPool({
      genCount,
      spawnWorker: () => fakeWorker(),
      live,
      stops,
      gens,
      obsPorts,
      flags: [],
      isStopped: () => stopped,
      onWorkerError: () => () => {},
    });

    expect(live).toHaveLength(1);
    stopped = true;
    for (const s of stops) s();
    await ready;

    // Secondary workers were never spawned and their ports were closed cleanly.
    expect(live).toHaveLength(1);
    for (let i = 1; i < genCount; i++) {
      expect(gens[i]?.port2.close).toHaveBeenCalled();
      expect(obsPorts[i + 2]?.port2.close).toHaveBeenCalled();
    }
    expect(gens[0]?.port2.close).not.toHaveBeenCalled();
  });

  it('staggers secondary attachments across yielded frames and defers options observers until Options opens or customBindings exist (#6645)', async () => {
    const frameResolvers: Array<() => void> = [];
    const yieldFrame = () =>
      new Promise<void>((resolve) => {
        frameResolvers.push(resolve);
      });
    const queued: Array<() => void> = [];
    const enqueue = vi.fn((task: () => void) => {
      queued.push(task);
    });

    const stops: Array<() => void> = [];
    const lazyErrors: string[] = [];
    let hasDialog = false;
    let observerCallback: (() => void) | null = null;
    let observerDisconnected = false;
    const prevMutationObserver = globalThis.MutationObserver;
    const winListeners = new Map<string, Set<(ev: Event) => void>>();
    const fakeDoc = {
      body: {},
      querySelector: (sel: string) => (sel === 'dialog.aw-opt-dialog' && hasDialog ? {} : null),
    } as unknown as Document;
    const fakeWin = {
      localStorage: { getItem: () => null },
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
    } as unknown as Window;

    globalThis.MutationObserver = class {
      constructor(cb: () => void) {
        observerCallback = cb;
      }
      observe(): void {}
      disconnect(): void {
        observerDisconnected = true;
      }
    } as unknown as typeof MutationObserver;

    try {
      const done = scheduleSecondaryBootAttachments(
        {
          app: { flags: [], input: undefined } as unknown as App,
          isStopped: () => false,
          attachOptions: true,
          enableBareLaunchers: false,
          enableToolDock: false,
          craftNeedsModelsPass: false,
          modelsFlagActive: false,
          activeFlagNames: new Set(),
          explicitFlagNames: new Set(),
          openRenderPort: () => null,
          openSimPort: () => null,
          closePort: () => {},
          pushStop: (fn) => stops.push(fn),
          reportLazy: (_err, kind) => lazyErrors.push(kind),
          doc: fakeDoc,
          win: fakeWin,
        },
        { yieldFrame, enqueue },
      );

      // Frame 0: nothing queued before first yieldAnimationFrame().
      expect(frameResolvers).toHaveLength(1);
      expect(enqueue).not.toHaveBeenCalled();

      // First frame resolves: triggers next yieldAnimationFrame() for options watcher rather than stacking.
      frameResolvers.shift()?.();
      await Promise.resolve();
      expect(frameResolvers).toHaveLength(1);
      expect(enqueue).not.toHaveBeenCalled();

      // Second frame resolves: registers 1 lightweight watcher without loading any options chunks yet.
      frameResolvers.shift()?.();
      await done;
      await new Promise((r) => setTimeout(r, 15));
      expect(enqueue).not.toHaveBeenCalled();
      expect(observerCallback).not.toBeNull();
      expect(winListeners.get('arcward:postcard')?.size ?? 0).toBe(1);

      // Opening `dialog.aw-opt-dialog` disconnects the watcher and loads all 4 options extensions.
      hasDialog = true;
      (observerCallback as (() => void) | null)?.();
      expect(observerDisconnected).toBe(true);
      await vi.waitFor(
        () => {
          expect(enqueue).toHaveBeenCalledTimes(4);
        },
        { timeout: 5_000 },
      );
      expect(lazyErrors).toEqual([]);
      for (const s of stops) s();

      // Saved customBindings in localStorage hydrates bindings-editor immediately without loading the other 3 dialog sections.
      const customEnqueue = vi.fn();
      const customFrames: Array<() => void> = [];
      const customStops: Array<() => void> = [];
      hasDialog = false;
      const customWin = {
        ...fakeWin,
        localStorage: { getItem: () => '{"customBindings":{"forward":["KeyI"]}}' },
      } as unknown as Window;
      const customDone = scheduleSecondaryBootAttachments(
        {
          app: { flags: [], input: undefined } as unknown as App,
          isStopped: () => false,
          attachOptions: true,
          enableBareLaunchers: false,
          enableToolDock: false,
          craftNeedsModelsPass: false,
          modelsFlagActive: false,
          activeFlagNames: new Set(),
          explicitFlagNames: new Set(),
          openRenderPort: () => null,
          openSimPort: () => null,
          closePort: () => {},
          pushStop: (fn) => customStops.push(fn),
          reportLazy: (_err, kind) => lazyErrors.push(kind),
          doc: fakeDoc,
          win: customWin,
        },
        {
          yieldFrame: () =>
            new Promise<void>((resolve) => {
              customFrames.push(resolve);
            }),
          enqueue: customEnqueue,
        },
      );
      customFrames.shift()?.();
      await Promise.resolve();
      customFrames.shift()?.();
      await customDone;
      await vi.waitFor(
        () => {
          expect(customEnqueue).toHaveBeenCalledTimes(1);
        },
        { timeout: 5_000 },
      );
      for (const s of customStops) s();
    } finally {
      globalThis.MutationObserver = prevMutationObserver;
    }
  });

  it('defers non-critical main.ts DOM metadata and housekeeping off synchronous top-level evaluation', () => {
    expect(mainSrc).toContain("from './skeleton/frame-yield.ts'");
    expect(mainSrc).toContain('scheduleBootHousekeeping');
    const housekeepingIdx = mainSrc.indexOf('function scheduleBootHousekeeping');
    const bootPageIdx = mainSrc.indexOf('function bootPage');
    expect(housekeepingIdx).toBeGreaterThan(-1);
    expect(bootPageIdx).toBeGreaterThan(housekeepingIdx);
    const topLevelTail = mainSrc.slice(bootPageIdx);
    expect(topLevelTail).toContain('yieldToMain().then(bootPage)');
  });
});
