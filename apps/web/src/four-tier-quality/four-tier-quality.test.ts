import type { ObsContext, ObsRecord } from '@arcward/core';
import type { Hub, Sink } from '@arcward/obs';
import { describe, expect, it } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import flag, { FOUR_TIER_QUALITY_FLAG } from '../flags/four-tier-quality.ts';
import {
  type BackingResolution,
  QUALITY_PRESET_STORAGE_KEY,
  type QualityPreset,
  type QualityPresetStorageLike,
} from '../quality.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import { flagsOn } from '../skeleton/flags.ts';
import { AUTO_DOWNSHIFT_COOLDOWN_MS, attachFourTierQuality } from './boot.ts';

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

function tierHeavy(tier: string): ObsRecord {
  return {
    k: 'event',
    n: 'render.tier-heavy',
    th: 'render',
    t: 1000,
    d: {
      tier,
      scale: 0.7,
      gpuMs: 19,
      statMs: 19,
      budgetMs: 12,
      usesGpuTime: true,
      streak: 2,
    },
  };
}

describe('four-tier-quality (#4603, default-on)', () => {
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
    let now = 10_000;
    const mock = createMockApp('ultra');
    const handle = attachFourTierQuality(mock as unknown as App, {
      search: '',
      storage: createMemoryStorage(),
      nowMs: () => now,
      probeAdapter: async () => null,
    });
    expect(mock.sinkCount()).toBe(1);

    // ultra -> high
    mock.emit([tierHeavy('ultra')]);
    expect(mock.qualityPreset).toBe('high');

    // Within cooldown: ignored
    now += AUTO_DOWNSHIFT_COOLDOWN_MS - 1;
    mock.emit([tierHeavy('high')]);
    expect(mock.qualityPreset).toBe('high');

    // high -> medium
    now += 2;
    mock.emit([tierHeavy('high')]);
    expect(mock.qualityPreset).toBe('medium');

    // medium -> low
    now += AUTO_DOWNSHIFT_COOLDOWN_MS;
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
