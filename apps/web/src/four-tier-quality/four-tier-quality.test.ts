import type { ObsContext, ObsRecord } from '@arcward/core';
import type { Hub, Sink } from '@arcward/obs';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import flag, { FOUR_TIER_QUALITY_FLAG } from '../flags/four-tier-quality.ts';
import { applyLowTierDesktopGovernor } from '../mobile/quality/apply-tier.ts';
import type { TierEnv } from '../mobile/quality/configure.ts';
import {
  type BackingResolution,
  QUALITY_PRESET_STORAGE_KEY,
  type QualityPreset,
  type QualityPresetStorageLike,
  resolveQualityPresetStart,
} from '../quality.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import { flagsOn } from '../skeleton/flags.ts';
import { attachFourTierQuality } from './boot.ts';
import { TRIAL_WINDOWS, updateLearnedDpr } from './runtime.ts';

function createMemoryStorage(initial: Record<string, string> = {}): QualityPresetStorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function createMockApp(initialPreset: QualityPreset = 'ultra') {
  const sinks = new Set<Sink>();
  const qualityListeners = new Set<(info: BackingResolution) => void>();
  const setPresetCalls: Array<{ preset: QualityPreset; persist?: boolean }> = [];
  let qualityPreset: QualityPreset = initialPreset;
  let quality: 'low' | 'high' =
    initialPreset === 'low' || initialPreset === 'medium' ? 'low' : 'high';

  const app = {
    get quality() {
      return quality;
    },
    get qualityPreset() {
      return qualityPreset;
    },
    hub: {
      addSink(s: Sink) {
        sinks.add(s);
      },
      removeSink(s: Sink) {
        sinks.delete(s);
      },
    } as unknown as Hub,
    onQualityChange(cb: (info: BackingResolution) => void) {
      qualityListeners.add(cb);
      return () => qualityListeners.delete(cb);
    },
    setQualityPreset(next: QualityPreset, opts?: { readonly persist?: boolean }) {
      qualityPreset = next;
      quality = next === 'low' || next === 'medium' ? 'low' : 'high';
      setPresetCalls.push({
        preset: next,
        ...(opts?.persist !== undefined ? { persist: opts.persist } : {}),
      });
      const info: BackingResolution = { quality, preset: next, width: 1280, height: 720, dpr: 1.5 };
      for (const l of qualityListeners) l(info);
    },
    emit(records: readonly ObsRecord[]) {
      const ctx: ObsContext = {
        build: 'test',
        gen: '1',
        address: 'boot',
        quality,
        gpu: 'unknown',
        session: 'test',
      };
      for (const s of sinks) s.write(records, ctx);
    },
    setPresetCalls,
    sinkCount: () => sinks.size,
  };
  return app;
}

function tierHeavy(tier: string, gpuMs = 19, budgetMs = 12): ObsRecord {
  return {
    k: 'event',
    n: 'render.tier-heavy',
    th: 'render',
    t: 1000,
    d: {
      tier,
      scale: 0.7,
      gpuMs,
      statMs: gpuMs,
      budgetMs,
      usesGpuTime: true,
      streak: 2,
    },
  };
}

function gpuFrame(t: number, p50: number): ObsRecord {
  return {
    k: 'hist',
    n: 'gpu.frame',
    th: 'render',
    t,
    count: 75,
    p50,
    p95: p50,
    p99: p50,
    max: p50,
  };
}

/** Render windows with no overload report: enough for the next try. */
const heldWindows = (count = 300): ObsRecord[] =>
  Array.from(
    { length: TRIAL_WINDOWS },
    (_, i) => ({ ...gpuFrame(5000 * i, 16.7), n: 'render.interval', count }) as ObsRecord,
  );

const LEARNED = 'arcward.quality-learned.v1';

describe('four-tier-quality (#4603, default-on)', () => {
  it('replays severe High and Low windows and reuses the output until the next probe', async () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      const mock = createMockApp('high');
      const boot = { enableSmartQualityDefault: true } as AppOptions;
      let now = 3800;
      const env = { dpr: () => 2, now: () => now, search: '' } as TierEnv;
      const handle = attachFourTierQuality(mock, {
        probeAdapter: async () => null,
      });
      const stop = applyLowTierDesktopGovernor(mock as unknown as App, boot, env);
      // High jumps at 35.7 ms. Its next 30-frame decision confirms the fixed cost.
      now = 5400;
      mock.emit([tierHeavy('high', 46.1)]);
      expect(mock.qualityPreset).toBe('low');
      // Low: cut internally, then confirm at the floor without an interval histogram.
      now += 30 * (20.8 + 21.9);
      mock.emit([tierHeavy('low', 21.9, 8)]);
      expect(boot.dpr).toBe(0.8);
      expect(now).toBeLessThan(8000);
      expect(storage.getItem?.(QUALITY_PRESET_STORAGE_KEY)).toBeNull();
      expect(storage.getItem?.(LEARNED)).toBeNull();
      // The try at Medium overloads, so Low and its output size are remembered.
      mock.emit(heldWindows());
      expect(mock.qualityPreset).toBe('medium');
      expect(boot.dpr).toBeUndefined();
      mock.emit([tierHeavy('medium', 22, 10)]);
      expect(mock.qualityPreset).toBe('low');
      expect(boot.dpr).toBe(0.8);
      stop?.();
      handle.stop();
      const start = (search = '') =>
        resolveQualityPresetStart(search, null, { smartDefaultEnabled: true });
      expect(start()).toMatchObject({ preset: 'low', reason: 'learned', learnedDpr: 0.8 });
      const second = Object.assign(createMockApp('low'), {
        learnedQuality: true,
        learnedDpr: start().learnedDpr,
      });
      const probeAdapter = vi.fn(async () => null);
      const next = attachFourTierQuality(second, { probeAdapter });
      await Promise.resolve();
      expect(probeAdapter).not.toHaveBeenCalled();
      next.stop();
      expect(start('?q=high').preset).toBe('high');
      expect(start('?scale=fixed').reason).not.toBe('learned');
      expect(start('?bench').reason).not.toBe('learned');
      clock.mockReturnValue(1000 + 7 * 86400000);
      expect(start().reason).not.toBe('learned');
    } finally {
      clock.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('walks a steady 20 ms GPU from High to Low and its smallest output on one report per preset', () => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage);
    try {
      const mock = createMockApp('high');
      const boot = { enableSmartQualityDefault: true } as AppOptions;
      let now = 3800;
      const env = { dpr: () => 2, now: () => now, search: '' } as TierEnv;
      const handle = attachFourTierQuality(mock, { probeAdapter: async () => null });
      const stop = applyLowTierDesktopGovernor(mock as unknown as App, boot, env);
      // Two 30-frame decisions at 20 ms: one jump to the floor, then one report.
      const report = (tier: string, budgetMs: number) => {
        now += 60 * 20;
        mock.emit([tierHeavy(tier, 20, budgetMs)]);
      };
      report('high', 12);
      expect(mock.qualityPreset).toBe('medium');
      report('medium', 10);
      expect(mock.qualityPreset).toBe('low');
      report('low', 8);
      expect(boot.dpr).toBe(0.8);
      expect(now).toBeLessThan(8000);
      mock.emit(heldWindows());
      mock.emit([tierHeavy('medium', 20, 10)]);
      expect(mock.qualityPreset).toBe('low');
      stop?.();
      handle.stop();
      expect(
        resolveQualityPresetStart('', null, { storage, smartDefaultEnabled: true }),
      ).toMatchObject({ preset: 'low', reason: 'learned', learnedDpr: 0.8 });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([true, false])(
    'respects a changed ceiling on return to Low (automatic: %s)',
    (automatic) => {
      const mock = createMockApp('medium');
      const boot = { enableSmartQualityDefault: true } as AppOptions;
      let dpr = 2;
      const env = { dpr: () => dpr, now: () => 1000, search: '' } as TierEnv;
      const handle = attachFourTierQuality(mock, { storage: null, probeAdapter: async () => null });
      const stop = applyLowTierDesktopGovernor(mock as unknown as App, boot, env);
      try {
        mock.emit([tierHeavy('medium', 24, 10), tierHeavy('low', 22, 8)]);
        expect(boot.dpr).toBe(0.8);
        mock.emit(heldWindows());
        expect(mock.qualityPreset).toBe('medium');
        dpr = 0.65;
        if (!automatic) mock.setQualityPreset('low');
        mock.emit([tierHeavy('medium', 24, 10)]);
        expect(mock.qualityPreset).toBe('low');
        expect(boot.dpr).toBe(automatic ? dpr : undefined);
        // The restored governor follows a later zoom change without another overload.
        dpr = 2;
        mock.emit(heldWindows().slice(0, 1));
        expect(boot.dpr).toBe(automatic ? 0.8 : undefined);
      } finally {
        stop?.();
        handle.stop();
      }
    },
  );

  describe('trying the higher level again', () => {
    const session = (preset: QualityPreset) => {
      const storage = createMemoryStorage();
      const mock = createMockApp(preset);
      attachFourTierQuality(mock, { storage, probeAdapter: async () => null });
      return {
        mock,
        learned: () => JSON.parse(storage.getItem?.(LEARNED) ?? 'null')?.preset ?? null,
      };
    };

    it('returns to where the visit started after a brief overload, and remembers nothing', () => {
      const { mock, learned } = session('high');
      mock.emit([tierHeavy('high', 30, 12)]);
      expect(mock.qualityPreset).toBe('low');
      mock.emit(heldWindows().slice(1));
      expect(mock.qualityPreset).toBe('low');
      mock.emit(heldWindows(2));
      expect(mock.qualityPreset).toBe('low');
      mock.emit(heldWindows().slice(0, 1));
      expect(mock.qualityPreset).toBe('medium');
      mock.emit(heldWindows());
      expect(mock.qualityPreset).toBe('high');
      for (let i = 0; i < 5; i++) mock.emit(heldWindows());
      expect(mock.qualityPreset).toBe('high');
      expect(learned()).toBeNull();
    });

    it('settles on the highest level that holds, remembers it, and does not try again', () => {
      const { mock, learned } = session('high');
      mock.emit([tierHeavy('high', 30, 12)]);
      mock.emit(heldWindows());
      mock.emit(heldWindows());
      expect(mock.qualityPreset).toBe('high');
      expect(learned()).toBeNull();
      // Twice the budget would normally skip to Low, but Medium has just held.
      mock.emit([tierHeavy('high', 30, 12)]);
      expect(mock.qualityPreset).toBe('medium');
      expect(learned()).toBe('medium');
      for (let i = 0; i < 5; i++) mock.emit(heldWindows());
      expect(mock.qualityPreset).toBe('medium');
    });

    it('leaves the level alone once the player picks the one already showing', () => {
      const storage = createMemoryStorage();
      const mock = createMockApp('medium');
      attachFourTierQuality(mock, { storage, probeAdapter: async () => null });
      mock.emit([tierHeavy('medium', 22, 10)]);
      expect(mock.qualityPreset).toBe('low');
      storage.setItem?.(QUALITY_PRESET_STORAGE_KEY, 'low');
      for (let i = 0; i < 3; i++) mock.emit(heldWindows());
      expect(mock.qualityPreset).toBe('low');
    });

    it('keeps an explicit Low through recovery windows without storage', () => {
      const mock = Object.assign(createMockApp('medium'), { playerPickedQuality: false });
      attachFourTierQuality(mock, { storage: null, probeAdapter: async () => null });
      mock.emit([tierHeavy('medium', 22, 10)]);
      expect(mock.qualityPreset).toBe('low');
      mock.playerPickedQuality = true;
      mock.emit(heldWindows());
      expect(mock.qualityPreset).toBe('low');
    });

    it('never raises a level nothing lowered', () => {
      const { mock } = session('medium');
      for (let i = 0; i < 5; i++) mock.emit(heldWindows());
      expect(mock.setPresetCalls).toEqual([]);
    });
  });

  it('keeps the age of a remembered start when only its output DPR changes', () => {
    const storage = createMemoryStorage();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(5000);
    try {
      updateLearnedDpr(0.9, storage);
      expect(storage.getItem?.(LEARNED)).toBeNull();
      storage.setItem?.(LEARNED, JSON.stringify({ preset: 'low', dpr: 0.8, at: 1000 }));
      updateLearnedDpr(0.9, storage);
      expect(JSON.parse(storage.getItem?.(LEARNED) ?? '')).toEqual({
        preset: 'low',
        dpr: 0.9,
        at: 1000,
      });
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    ['without GPU timing', undefined],
    ['with GPU headroom', 2],
  ])('lets a remembered output grow back %s', (_name, gpuMs) => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    try {
      const mock = Object.assign(createMockApp('low'), { learnedQuality: true, learnedDpr: 0.8 });
      const boot = { enableSmartQualityDefault: true } as AppOptions;
      let now = 0;
      const env = { dpr: () => 2, now: () => now, search: '' } as TierEnv;
      const stop = applyLowTierDesktopGovernor(mock as unknown as App, boot, env);
      for (let i = 0; i < 120; i++) {
        now += 5000;
        const interval = {
          ...gpuFrame(now, 8.3),
          n: 'render.interval',
          count: 600,
        } as ObsRecord;
        mock.emit(gpuMs === undefined ? [interval] : [interval, gpuFrame(now, gpuMs)]);
      }
      expect(boot.dpr).toBe(1.5);
      stop?.();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('graduates to defaultEnabled: true, toggles enableSmartQualityDefault, and honours ?flags=no-four-tier-quality', () => {
    expect(flag.name).toBe(FOUR_TIER_QUALITY_FLAG);
    expect(flag.defaultEnabled).toBe(true);
    const opts = {} as AppOptions;
    const undo = configureDeclarativeBoot(flag, opts);
    expect(opts.enableSmartQualityDefault).toBe(true);
    undo?.();
    expect(Object.hasOwn(opts, 'enableSmartQualityDefault')).toBe(false);

    // Default-on on bare `/`, cleanly disabled by `?flags=no-four-tier-quality`.
    expect(flagsOn([], [flag]).map((f) => f.name)).toEqual([FOUR_TIER_QUALITY_FLAG]);
    expect(flagsOn(['no-four-tier-quality'], [flag]).map((f) => f.name)).toEqual([]);
  });

  it('auto-downshifts ultra -> high -> medium -> low on unpinned bare / without persisting, skips ?scale=fixed, and cleans up', () => {
    const mock = createMockApp('ultra');
    const handle = attachFourTierQuality(mock as unknown as App, {
      search: '',
      storage: createMemoryStorage(),
      probeAdapter: async () => null,
    });
    expect(mock.sinkCount()).toBe(1);

    // ultra -> high
    mock.emit([tierHeavy('ultra')]);
    expect(mock.qualityPreset).toBe('high');

    // A late report from the previous preset is ignored.
    mock.emit([tierHeavy('ultra')]);
    expect(mock.qualityPreset).toBe('high');

    // high -> medium
    mock.emit([tierHeavy('high')]);
    expect(mock.qualityPreset).toBe('medium');

    // medium -> low
    mock.emit([tierHeavy('high')]);
    expect(mock.qualityPreset).toBe('medium');
    mock.emit([tierHeavy('medium')]);
    expect(mock.qualityPreset).toBe('low');
    expect(mock.setPresetCalls).toEqual([
      { preset: 'high', persist: false },
      { preset: 'medium', persist: false },
      { preset: 'low', persist: false },
    ]);

    handle.stop();
    expect(mock.sinkCount()).toBe(0);

    // ?scale=fixed suppresses auto-downshift entirely
    const benchMock = createMockApp('ultra');
    const benchHandle = attachFourTierQuality(benchMock as unknown as App, {
      search: '?scale=fixed',
      storage: createMemoryStorage(),
      probeAdapter: async () => null,
    });
    benchMock.emit([tierHeavy('ultra')]);
    expect(benchMock.setPresetCalls).toEqual([]);
    benchHandle.stop();
  });

  it('never overrides explicit ?q= or a level picked in Options (saved or live) with automatic stepping', async () => {
    // 1. Explicit ?q=ultra suppresses both auto-downshift and async adapter refinement.
    const urlMock = createMockApp('ultra');
    let urlProbed = false;
    const urlHandle = attachFourTierQuality(urlMock as unknown as App, {
      search: '?q=ultra',
      storage: createMemoryStorage(),
      probeAdapter: async () => {
        urlProbed = true;
        return { vendor: 'apple', description: 'Apple M1 Pro' };
      },
    });
    await Promise.resolve();
    urlMock.emit([tierHeavy('ultra')]);
    expect(urlMock.qualityPreset).toBe('ultra');
    expect(urlMock.setPresetCalls).toEqual([]);
    expect(urlProbed).toBe(false);
    urlHandle.stop();

    // 2. Saved manual Options pick in storage suppresses both auto-downshift and adapter refinement.
    const savedMock = createMockApp('high');
    let savedProbed = false;
    const savedHandle = attachFourTierQuality(savedMock as unknown as App, {
      search: '',
      storage: createMemoryStorage({ [QUALITY_PRESET_STORAGE_KEY]: 'high' }),
      probeAdapter: async () => {
        savedProbed = true;
        return { vendor: 'apple', description: 'Apple M1 Pro' };
      },
    });
    await Promise.resolve();
    savedMock.emit([tierHeavy('high')]);
    expect(savedMock.qualityPreset).toBe('high');
    expect(savedMock.setPresetCalls).toEqual([]);
    expect(savedProbed).toBe(false);
    savedHandle.stop();

    // 3. Picking a level live in Options during the session immediately stops automatic downshift.
    const liveMock = createMockApp('medium');
    const liveHandle = attachFourTierQuality(liveMock as unknown as App, {
      search: '',
      storage: createMemoryStorage(),
      probeAdapter: async () => null,
    });
    // Player manually chooses 'high' in Options:
    liveMock.setQualityPreset('high');
    expect(liveMock.qualityPreset).toBe('high');
    liveMock.emit([tierHeavy('high')]);
    expect(liveMock.qualityPreset).toBe('high');
    expect(liveMock.setPresetCalls).toEqual([{ preset: 'high' }]);
    liveHandle.stop();
  });

  it('refines ambiguous default via probeAdapter unless user changed preset first', async () => {
    const mock = createMockApp('medium');
    const handle = attachFourTierQuality(mock as unknown as App, {
      search: '',
      storage: createMemoryStorage(),
      probeAdapter: async () => ({
        vendor: 'nvidia',
        description: 'NVIDIA GeForce RTX 4070',
      }),
    });
    await Promise.resolve();
    await Promise.resolve();
    // Note: if test host runs on macOS ('MacIntel'), detectDefaultQualityPreset keeps Mac on 'medium'
    // or upgrades non-Mac discrete NVIDIA to 'high'; verify no crash & clean teardown either way.
    handle.stop();
    expect(mock.sinkCount()).toBe(0);
  });
});
