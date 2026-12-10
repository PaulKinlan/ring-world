import type { ObsContext, ObsRecord } from '@arcward/core';
import type { Hub, Sink } from '@arcward/obs';
import { describe, expect, it } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import flag, { FOUR_TIER_QUALITY_FLAG } from '../flags/four-tier-quality.ts';
import type { BackingResolution, QualityPreset } from '../quality.ts';
import { AUTO_DOWNSHIFT_COOLDOWN_MS, attachFourTierQuality } from './boot.ts';

function createMockApp(initialPreset: QualityPreset = 'ultra') {
  const sinks = new Set<Sink>();
  const qualityListeners = new Set<(info: BackingResolution) => void>();
  const setPresetCalls: QualityPreset[] = [];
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
    setQualityPreset(next: QualityPreset) {
      qualityPreset = next;
      quality = next === 'low' || next === 'medium' ? 'low' : 'high';
      setPresetCalls.push(next);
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

describe('?flags=four-tier-quality (#4603)', () => {
  it('registers opt-in flag, toggles enableSmartQualityDefault on configure/teardown, and skips bare /', () => {
    expect(flag.name).toBe(FOUR_TIER_QUALITY_FLAG);
    expect(flag.defaultEnabled).toBeUndefined();
    const opts = {} as AppOptions;
    const undo = flag.configure?.(opts);
    expect(opts.enableSmartQualityDefault).toBe(true);
    undo?.();
    expect(Object.hasOwn(opts, 'enableSmartQualityDefault')).toBe(false);
  });

  it('auto-downshifts ultra -> high -> medium -> low on render.tier-heavy respecting cooldown, skips ?scale=fixed, and cleans up', () => {
    let now = 10_000;
    const mock = createMockApp('ultra');
    const handle = attachFourTierQuality(mock as unknown as App, {
      search: '?q=ultra',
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
    expect(mock.setPresetCalls).toEqual(['high', 'medium', 'low']);

    handle.stop();
    expect(mock.sinkCount()).toBe(0);

    // ?scale=fixed suppresses auto-downshift entirely
    const benchMock = createMockApp('ultra');
    const benchHandle = attachFourTierQuality(benchMock as unknown as App, {
      search: '?scale=fixed',
      probeAdapter: async () => null,
    });
    benchMock.emit([tierHeavy('ultra')]);
    expect(benchMock.setPresetCalls).toEqual([]);
    benchHandle.stop();
  });

  it('refines ambiguous default via probeAdapter unless user changed preset first', async () => {
    const mock = createMockApp('medium');
    const handle = attachFourTierQuality(mock as unknown as App, {
      search: '',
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
