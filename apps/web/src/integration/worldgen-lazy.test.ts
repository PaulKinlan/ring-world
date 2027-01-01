import type {
  GenBroadcast,
  GenJob,
  GenResult,
  OverviewData,
  RenderInit,
  RenderPass,
  RingSpec,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { overviewSize, splitOverviewRows } from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorldgenHeightSampler } from './worldgen-height-sampler.ts';
import {
  lazyRenderWorldgen,
  type RenderWorldgen,
  renderOverviewRows,
  renderOverviewSize,
  type WorldgenSource,
} from './worldgen-lazy.ts';
import { type GenPool, linkWorldgen, type WorldgenHeightSampler } from './worldgen-link.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** A worldgen source the test lands by hand, counting how often a load was asked for. */
function deferredSource() {
  let current: RenderWorldgen | null = null;
  let resolve!: (wg: RenderWorldgen) => void;
  const promise = new Promise<RenderWorldgen>((r) => {
    resolve = r;
  });
  let loads = 0;
  const source: WorldgenSource = {
    now: () => current,
    load: () => {
      loads++;
      return promise;
    },
  };
  return {
    source,
    get loads() {
      return loads;
    },
    async land(): Promise<void> {
      const real = await lazyRenderWorldgen.load();
      current = real;
      resolve(real);
      for (let i = 0; i < 6; i++) await Promise.resolve();
    },
  };
}

function fakePool() {
  const sent: Array<{ job: GenJob; priority: number; resolve: (r: GenResult) => void }> = [];
  const pool: GenPool = {
    submit(job, priority) {
      let resolve!: (r: GenResult) => void;
      const result = new Promise<GenResult>((res) => {
        resolve = res;
      });
      sent.push({ job, priority, resolve });
      return { id: sent.length - 1, result };
    },
    reprioritise() {},
    cancel() {},
    broadcast(_msg: GenBroadcast) {},
  };
  return { pool, sent };
}

const init = (ports: number) =>
  ({ worldgen: Array.from({ length: ports }, () => ({}) as MessagePort) }) as unknown as RenderInit;

function band(job: GenJob): GenResult {
  if (job.kind !== 'genOverview') throw new Error('not an overview job');
  const rows = job.rows[1] - job.rows[0];
  const data: OverviewData = {
    ringKey: job.ringKey,
    width: job.width,
    height: job.height,
    rows: job.rows,
    albedo: new Uint8Array(job.width * rows * 4),
    heights: new Float32Array(job.width * rows),
  };
  return { kind: 'overview', data };
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe('render-worker worldgen-free helpers (#6538)', () => {
  it('matches worldgen overviewSize and splitOverviewRows for every preset and band count', () => {
    const specs: RingSpec[] = Object.values(presets).map(
      (p) => ringSpecFromName('amber-hollow', p).spec,
    );
    specs.push({ ...specs[0], radiusM: 2e7, widthM: 6e5 } as RingSpec);
    specs.push({ ...specs[0], radiusM: 1e10, widthM: 1e8 } as RingSpec);
    for (const s of specs) {
      expect(renderOverviewSize(s)).toEqual(overviewSize(s));
      const [, height] = overviewSize(s);
      for (let bands = 1; bands <= 80; bands++) {
        expect(renderOverviewRows(height, bands)).toEqual(splitOverviewRows(height, bands));
      }
    }
    expect(() => renderOverviewSize({ ...specs[0], radiusM: 0 } as RingSpec)).toThrow(RangeError);
    expect(() => renderOverviewRows(0, 2)).toThrow(RangeError);
    expect(() => renderOverviewRows(32, 0)).toThrow(RangeError);
  });

  it('loads the worldgen surface once and then answers synchronously', async () => {
    const a = await lazyRenderWorldgen.load();
    const b = await lazyRenderWorldgen.load();
    expect(a).toBe(b);
    expect(lazyRenderWorldgen.now()).toBe(a);
    expect(typeof a.baseHeightAt).toBe('function');
  });

  it('height sampler answers NaN until worldgen lands, then real heights', async () => {
    const d = deferredSource();
    const sampler = createWorldgenHeightSampler(d.source);
    const ring = ringSpecFromName('amber-hollow', presets.great).spec;
    expect(Number.isNaN(sampler.sample(ring, 1234, 10))).toBe(true);
    await d.land();
    expect(Number.isFinite(sampler.sample(ring, 1234, 10))).toBe(true);
  });
});

describe('linkWorldgen with worldgen not loaded yet (#6538)', () => {
  const ring = ringSpecFromName('amber-hollow', presets.small).spec;

  it('hands ground/height samplers to passes only once worldgen lands', async () => {
    const d = deferredSource();
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool, worldgen: d.source, opfsCache: null });
    link.onInit?.(init(1));
    link.onRing?.(ring);
    const got: WorldgenHeightSampler[] = [];
    const grounded = {
      name: 'grounded',
      setGroundSampler: (fn: WorldgenHeightSampler) => got.push(fn),
      setHeightSampler: (fn: WorldgenHeightSampler) => got.push(fn),
    } as unknown as RenderPass;
    link.onPasses?.([grounded], ring);
    const lateSampler = vi.fn();
    const late = { name: 'late', setHeightSampler: lateSampler } as unknown as RenderPass;
    link.onPasses?.([grounded, late], ring);
    expect(lateSampler).not.toHaveBeenCalled();
    expect(got).toEqual([]);
    expect(d.loads).toBe(1);
    await d.land();
    expect(got.length).toBe(2);
    expect(lateSampler).toHaveBeenCalledTimes(1);
    for (const fn of got) expect(Number.isFinite(fn(ring, 500, 0))).toBe(true);
    // A later pass list (device recovery) is wired synchronously.
    link.onPasses?.([grounded, late], ring);
    expect(got.length).toBe(4);
    expect(lateSampler).toHaveBeenCalledTimes(2);
  });

  it('fetches worldgen a tick after a pass list that needs none, never during it', async () => {
    vi.useFakeTimers();
    const d = deferredSource();
    const link = linkWorldgen({ worldgen: d.source, opfsCache: null });
    link.onRing?.(ring);
    link.onPasses?.([{ name: 'sky' } as unknown as RenderPass], ring);
    expect(d.loads).toBe(0);
    vi.advanceTimersByTime(0);
    expect(d.loads).toBe(1);
    // Later pass lists do not schedule another fetch.
    link.onPasses?.([{ name: 'sky' } as unknown as RenderPass], ring);
    vi.advanceTimersByTime(0);
    expect(d.loads).toBe(1);
  });

  it('dispatches the overview without worldgen and starts inland water once it lands', async () => {
    const d = deferredSource();
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool, worldgen: d.source, opfsCache: null });
    link.onInit?.(init(2));
    link.onRing?.(ring);
    const uploads: OverviewData[] = [];
    link.onPasses?.(
      [
        {
          name: 'sky',
          uploadOverview: (b: OverviewData) => uploads.push(b),
        } as unknown as RenderPass,
      ],
      ring,
    );
    const overviewJobs = f.sent.filter((s) => s.job.kind === 'genOverview');
    expect(overviewJobs.length).toBe(2);
    for (const s of overviewJobs) s.resolve(band(s.job));
    await flush();
    expect(uploads.length).toBe(2);
    expect(f.sent.some((s) => s.job.kind === 'genWaterNetwork')).toBe(false);
    expect(link.inlandWater.total).toBe(0);
    await d.land();
    expect(f.sent.filter((s) => s.job.kind === 'genWaterNetwork').length).toBeGreaterThan(0);
    expect(link.inlandWater.total).toBeGreaterThan(0);
  });

  it('drops a deferred inland-water start when the ring changes before worldgen lands', async () => {
    const d = deferredSource();
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool, worldgen: d.source, opfsCache: null });
    link.onInit?.(init(1));
    link.onRing?.(ring);
    link.onPasses?.([{ name: 'sky', uploadOverview() {} } as unknown as RenderPass], ring);
    for (const s of f.sent.slice()) s.resolve(band(s.job));
    await flush();
    link.onPasses?.([], ring);
    await d.land();
    expect(f.sent.some((s) => s.job.kind === 'genWaterNetwork')).toBe(false);
  });

  it('applies a non-canonical ring biosphere to terrain only once worldgen lands', async () => {
    const d = deferredSource();
    const link = linkWorldgen({ worldgen: d.source, opfsCache: null });
    const calls: Array<string | undefined> = [];
    const terrain = {
      name: 'terrain',
      setSurfaceProvince: (style?: string) => calls.push(style),
    } as unknown as RenderPass;
    const other = ringSpecFromName('glass-meridian', presets.great).spec;
    link.onRing?.(other);
    link.onPasses?.([terrain], other);
    expect(calls).toEqual([]);
    expect(d.loads).toBe(1);
    await d.land();
    expect(calls.length).toBeGreaterThan(0);
    expect(typeof calls[calls.length - 1]).toBe('string');
  });

  it('shows the canonical ring look at once, and opts into the tree of life after worldgen lands', async () => {
    const canonical = ringSpecFromName('amber-hollow', presets.great).spec;
    const terrainLog = () => {
      const calls: Array<string | undefined> = [];
      const pass = {
        name: 'terrain',
        setSurfaceProvince: (style?: string) => calls.push(style),
      } as unknown as RenderPass;
      return { calls, pass };
    };
    // No flags: canonical look immediately, and the biosphere never asks for worldgen.
    const plain = deferredSource();
    const t1 = terrainLog();
    const link1 = linkWorldgen({ worldgen: plain.source, opfsCache: null });
    link1.onRing?.(canonical);
    link1.onPasses?.([t1.pass], canonical);
    expect(t1.calls).toEqual([undefined]);
    expect(plain.loads).toBe(0);
    // `?flags=tree-of-life`: canonical first, then the ring's biosphere once worldgen lands.
    const opted = deferredSource();
    const t2 = terrainLog();
    const link2 = linkWorldgen({ worldgen: opted.source, opfsCache: null });
    link2.onInit?.({ worldgen: [], flags: ['tree-of-life'] } as unknown as RenderInit);
    link2.onRing?.(canonical);
    link2.onPasses?.([t2.pass], canonical);
    expect(t2.calls).toEqual([undefined]);
    expect(opted.loads).toBe(1);
    await opted.land();
    expect(typeof t2.calls[t2.calls.length - 1]).toBe('string');
  });
});
