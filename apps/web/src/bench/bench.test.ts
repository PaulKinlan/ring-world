import type { ObsContext, ObsRecord } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { BenchCollector, isSoftwareAdapterInfo } from './collect.ts';
import { BUILTIN_BENCH_SCENES, resolveBenchScene, scaleKeyframes } from './scenes.ts';

const ctx: ObsContext = {
  build: 'test',
  gen: '1-dev',
  address: 'seed:00000000000000ff',
  quality: 'high',
  gpu: 'Apple M3',
  session: 's1',
};

describe('BenchCollector', () => {
  it('aggregates weighted histograms, spans, counts, adapter info and errors', () => {
    const c = new BenchCollector();
    c.recordAdapter({ vendor: 'apple', architecture: 'metal-3', description: 'Apple M3 Pro' }, [
      'timestamp-query',
    ]);
    const records: ObsRecord[] = [
      {
        k: 'hist',
        n: 'render.frame',
        th: 'render',
        t: 1000,
        count: 100,
        p50: 1.0,
        p95: 2.0,
        p99: 3.0,
        max: 4.0,
      },
      {
        k: 'hist',
        n: 'render.frame',
        th: 'render',
        t: 6000,
        count: 300,
        p50: 2.0,
        p95: 4.0,
        p99: 5.0,
        max: 7.5,
      },
      {
        k: 'hist',
        n: 'gpu.sky',
        th: 'render',
        t: 6000,
        count: 200,
        p50: 0.5,
        p95: 0.9,
        p99: 1.1,
        max: 1.4,
      },
      {
        k: 'hist',
        n: 'sim.tickMs',
        th: 'sim',
        t: 6000,
        count: 300,
        p50: 0.2,
        p95: 0.4,
        p99: 0.6,
        max: 0.9,
      },
      { k: 'span', n: 'render.encode', th: 'render', t0: 100, d: 0.4 },
      { k: 'span', n: 'render.encode', th: 'render', t0: 116, d: 0.8 },
      { k: 'count', n: 'tiles.uploaded', th: 'render', t: 6000, v: 5 },
      { k: 'count', n: 'tiles.uploaded', th: 'render', t: 7000, v: 7 },
      { k: 'event', n: 'first-frame', th: 'main', t: 500, d: { ms: 245.6 } },
      { k: 'error', th: 'render', t: 6100, msg: 'sample warning' },
    ];
    c.write(records, ctx);

    const s = c.summary({
      scene: 'great-noon-walk',
      address: '/r/amber-hollow?class=great&t=0.5',
      quality: 'high',
      durationS: 10,
      elapsedMs: 10_200,
    });

    expect(s.isSoftwareAdapter).toBe(false);
    expect(s.timestamps).toBe(true);
    expect(s.firstFrameMs).toBe(245.6);
    expect(s.threads['render.frame']).toEqual({
      count: 400,
      p50: 1.75,
      p95: 3.5,
      p99: 4.5,
      max: 7.5,
    });
    expect(s.threads['sim.tickMs']).toEqual({
      count: 300,
      p50: 0.2,
      p95: 0.4,
      p99: 0.6,
      max: 0.9,
    });
    expect(s.passes['gpu.sky']).toEqual({
      count: 200,
      p50: 0.5,
      p95: 0.9,
      p99: 1.1,
      max: 1.4,
    });
    // Fallback to spans when no hist arrived for render.encode.
    expect(s.passes['render.encode']).toEqual({
      count: 2,
      p50: 0.4,
      p95: 0.8,
      p99: 0.8,
      max: 0.8,
    });
    expect(s.counts['render:tiles.uploaded']).toBe(12);
    expect(s.errors).toEqual(['[render] sample warning']);
  });

  it('identifies software adapters accurately', () => {
    expect(
      isSoftwareAdapterInfo({
        vendor: 'google',
        architecture: '',
        description: 'SwiftShader Device',
      }),
    ).toBe(true);
    expect(
      isSoftwareAdapterInfo({
        vendor: 'mesa',
        architecture: '',
        description: 'llvmpipe (LLVM 17)',
      }),
    ).toBe(true);
    expect(isSoftwareAdapterInfo({ vendor: '', architecture: '', description: '' })).toBe(true);
    expect(
      isSoftwareAdapterInfo({ vendor: 'apple', architecture: 'metal-3', description: 'Apple M3' }),
    ).toBe(false);
  });
});

describe('bench scenes', () => {
  it('defines all four M1 scenes with ascending keyframes', () => {
    expect(Object.keys(BUILTIN_BENCH_SCENES).sort()).toEqual([
      'great-dusk-climb',
      'great-noon-walk',
      'orbital-sunset-pan',
      'small-ring-arch',
    ]);
    for (const s of Object.values(BUILTIN_BENCH_SCENES)) {
      expect(s.keyframes.length).toBeGreaterThanOrEqual(2);
      expect(s.keyframes[0]?.atS).toBe(0);
      expect(s.keyframes[s.keyframes.length - 1]?.atS).toBe(s.durationS);
    }
  });

  it('scales keyframe timing proportionally for short CI runs', () => {
    const base = BUILTIN_BENCH_SCENES['great-noon-walk'];
    expect(base).toBeDefined();
    const scaled = scaleKeyframes(base?.keyframes ?? [], 6);
    expect(scaled[0]?.atS).toBe(0);
    expect(scaled[scaled.length - 1]?.atS).toBe(6);
    expect(scaled[2]?.atS).toBe(3);

    const resolved = resolveBenchScene(
      'great-noon-walk',
      '?bench=great-noon-walk&benchDuration=6&quality=low',
    );
    expect(resolved?.durationS).toBe(6);
    expect(resolved?.quality).toBe('low');
    expect(resolved?.keyframes[resolved.keyframes.length - 1]?.atS).toBe(6);
  });
});
