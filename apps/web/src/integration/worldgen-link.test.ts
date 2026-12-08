import type {
  GenBroadcast,
  GenJob,
  GenResult,
  OverviewData,
  RenderInit,
  RenderPass,
} from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import {
  discoverJobHandlers,
  overviewProvinceAt,
  overviewStartColumn,
  ringContext,
} from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type GenPool,
  INLAND_WATER_FLUSH_MS,
  INLAND_WATER_IN_FLIGHT,
  INLAND_WATER_PRIORITY,
  INLAND_WATER_SLICE_BUDGET_MS,
  linkWorldgen,
  OVERVIEW_PRIORITY,
} from './worldgen-link.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function fakePool() {
  const sent: Array<{ job: GenJob; priority: number; resolve: (r: GenResult) => void }> = [];
  const log: string[] = [];
  const cancelled: number[] = [];
  const pool: GenPool = {
    submit(job, priority) {
      log.push(`submit:${job.kind}`);
      let resolve!: (r: GenResult) => void;
      const result = new Promise<GenResult>((r) => {
        resolve = r;
      });
      sent.push({ job, priority, resolve });
      return { id: sent.length - 1, result };
    },
    reprioritise() {},
    cancel(id) {
      cancelled.push(id);
    },
    broadcast(msg: GenBroadcast) {
      log.push(`broadcast:${msg.type}`);
    },
  };
  return { pool, sent, log, cancelled };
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

const spec = ringSpecFromName('amber-hollow', presets.great).spec;

describe('linkWorldgen', () => {
  const sky = (uploads: OverviewData[] = []) =>
    ({
      name: 'sky',
      uploadOverview: (d: OverviewData) => uploads.push(d),
    }) as unknown as RenderPass;

  it('broadcasts the ring before asking for the overview, split over the workers', () => {
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(3));
    link.onRing?.(spec);
    expect(f.log).toEqual(['broadcast:setRing']);
    link.onPasses?.([sky()], spec);
    expect(f.log[0]).toBe('broadcast:setRing');
    expect(f.sent.length).toBe(3);
    for (const s of f.sent) {
      expect(s.priority).toBe(OVERVIEW_PRIORITY);
      expect(s.job).toMatchObject({ kind: 'genOverview', ringKey: ringKey(spec) });
    }
  });

  it('a ring that arrives before init is broadcast once the pool exists', () => {
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onRing?.(spec);
    expect(f.log).toEqual([]);
    link.onInit?.(init(2));
    expect(f.log).toEqual(['broadcast:setRing']);
  });

  it('asks for no overview while no pass takes one', () => {
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(2));
    link.onRing?.(spec);
    link.onPasses?.([{ name: 'terrain', setJobPool() {} } as unknown as RenderPass], spec);
    expect(f.sent).toEqual([]);
  });

  it('hands the pool to passes that take one and the overview to the sky, again after recovery', async () => {
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(2));
    link.onRing?.(spec);
    const pools: unknown[] = [];
    const uploads: OverviewData[] = [];
    const terrain = {
      name: 'terrain',
      setJobPool: (p: unknown) => pools.push(p),
    } as unknown as RenderPass;
    const sky = {
      name: 'sky',
      uploadOverview: (d: OverviewData) => uploads.push(d),
    } as unknown as RenderPass;
    link.onPasses?.([sky, terrain], spec);
    expect(pools).toEqual([f.pool]);
    expect(f.sent.length).toBe(2);
    for (const s of f.sent) s.resolve(band(s.job));
    await Promise.resolve();
    await Promise.resolve();
    expect(uploads.length).toBe(2);
    expect(link.overviewBands).toBe(2);
    // Device recovery: new passes get every band again.
    const uploads2: OverviewData[] = [];
    const sky2 = {
      name: 'sky',
      uploadOverview: (d: OverviewData) => uploads2.push(d),
    } as unknown as RenderPass;
    link.onPasses?.([sky2], spec);
    expect(uploads2.length).toBe(2);
    // ...without asking worldgen for the overview again.
    expect(f.sent.filter((s) => s.job.kind === 'genOverview').length).toBe(2);
  });

  it('stamps the networks that arrive, keeps four asked for, uploads at most every 2 s, and drops late answers', async () => {
    vi.useFakeTimers();
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(1));
    const bishop = ringSpecFromName('amber-hollow', presets.bishop).spec;
    const ctx = ringContext(bishop);
    const water = discoverJobHandlers().get('genWaterNetwork');
    if (!water) throw new Error('no genWaterNetwork handler');
    link.onRing?.(bishop);
    const uploads: OverviewData[] = [];
    link.onPasses?.([sky(uploads)], bishop);
    for (const s of f.sent.slice()) s.resolve(band(s.job));
    const flush = async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve();
    };
    await flush();
    const afterBands = uploads.length;
    const answered = new Set<number>();
    // Answer networks until some lake shows (the bishop ring has many).
    for (let round = 0; round < 80 && uploads.length === afterBands; round++) {
      const open = f.sent
        .map((s, id) => ({ s, id }))
        .filter(({ s, id }) => s.job.kind === 'genWaterNetwork' && !answered.has(id));
      expect(open.length).toBe(INLAND_WATER_IN_FLIGHT);
      for (const { s, id } of open) {
        answered.add(id);
        const out = water.handle(ctx, s.job);
        if (out instanceof Promise) throw new Error('expected a sync handler');
        s.resolve(out.result);
      }
      await flush();
      vi.advanceTimersByTime(0);
      // Nothing is uploaded again before 2 s have passed.
      expect(uploads.length).toBe(afterBands);
      vi.advanceTimersByTime(INLAND_WATER_FLUSH_MS);
    }
    expect(uploads.length).toBeGreaterThan(afterBands);
    const stamped = uploads.slice(afterBands);
    expect(stamped.some((b) => b.albedo.some((v, i) => i % 4 === 3 && v === 255))).toBe(true);
    expect(link.inlandWater.added).toBe(answered.size);
    // A ring change: answers still out are dropped, nothing more is stamped.
    const open = f.sent.filter((s, id) => s.job.kind === 'genWaterNetwork' && !answered.has(id));
    link.onRing?.(spec);
    for (const s of open) {
      const out = water.handle(ctx, s.job);
      if (!(out instanceof Promise)) s.resolve(out.result);
    }
    await flush();
    vi.advanceTimersByTime(INLAND_WATER_FLUSH_MS);
    expect(link.inlandWater.added).toBe(0);
    vi.useRealTimers();
  });

  it('then asks for every province network below every tile, a few at a time, and stops with the ring', async () => {
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(2));
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    link.onRing?.(small);
    const uploads: OverviewData[] = [];
    link.onPasses?.([sky(uploads)], small);
    for (const s of f.sent.slice()) s.resolve(band(s.job));
    await Promise.resolve();
    await Promise.resolve();
    const nets = f.sent.filter((s) => s.job.kind === 'genWaterNetwork');
    expect(nets.length).toBe(INLAND_WATER_IN_FLIGHT);
    for (const n of nets) expect(n.priority).toBeGreaterThanOrEqual(INLAND_WATER_PRIORITY);
    expect(link.inlandWater.added).toBe(0);
    expect(link.inlandWater.total).toBeGreaterThan(1000);
    // A new ring cancels the networks still asked for.
    const before = f.cancelled.length;
    link.onRing?.(spec);
    expect(f.cancelled.length - before).toBe(INLAND_WATER_IN_FLIGHT);
    expect(link.inlandWater.total).toBe(0);
  });

  it('drops bands of a ring that is no longer current and cancels its jobs', async () => {
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(1));
    link.onRing?.(spec);
    const uploads: OverviewData[] = [];
    link.onPasses?.([sky(uploads)], spec);
    const first = f.sent[0];
    const other = ringSpecFromName('amber-hollow', presets.small).spec;
    link.onRing?.(other);
    expect(f.cancelled).toEqual([0]);
    // The new ring's overview is asked for at once, because a sky exists.
    expect(f.sent.length).toBe(2);
    first?.resolve(band(first.job));
    await Promise.resolve();
    await Promise.resolve();
    expect(uploads).toEqual([]);
  });

  it('orders initial inland-water requests outward from getFocusS()', async () => {
    const f = fakePool();
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const focusS = small.circumferenceM * 0.62;
    const link = linkWorldgen({ makePool: () => f.pool, getFocusS: () => focusS });
    link.onInit?.(init(1));
    link.onRing?.(small);
    link.onPasses?.([sky()], small);
    for (const s of f.sent.slice()) s.resolve(band(s.job));
    await Promise.resolve();
    await Promise.resolve();
    const nets = f.sent.filter((s) => s.job.kind === 'genWaterNetwork');
    const startCol = overviewStartColumn(small, focusS);
    expect(nets.map((n) => (n.job.kind === 'genWaterNetwork' ? n.job.provinceId : -1))).toEqual(
      Array.from({ length: INLAND_WATER_IN_FLIGHT }, (_, i) =>
        overviewProvinceAt(small, startCol, i),
      ),
    );
  });

  it('keeps pumping subsequent provinces when a packed water buffer is malformed', async () => {
    vi.useFakeTimers();
    const f = fakePool();
    const bishop = ringSpecFromName('amber-hollow', presets.bishop).spec;
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(1));
    link.onRing?.(bishop);
    link.onPasses?.([sky()], bishop);
    for (const s of f.sent.slice()) s.resolve(band(s.job));
    await Promise.resolve();
    await Promise.resolve();
    const firstNet = f.sent.find((s) => s.job.kind === 'genWaterNetwork');
    const beforeCount = f.sent.length;
    firstNet?.resolve({
      kind: 'waterNetwork',
      ringKey: ringKey(bishop),
      provinceId: 0,
      data: new ArrayBuffer(8),
      byteLength: 8,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(f.sent.length).toBe(beforeCount);
    vi.advanceTimersByTime(0);
    expect(f.sent.length).toBe(beforeCount + 1);
    expect(link.inlandWater.added).toBe(0);
  });

  it('defers draining to a timer task so promise bursts share the slice budget and yield', async () => {
    vi.useFakeTimers();
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(1));
    const bishop = ringSpecFromName('amber-hollow', presets.bishop).spec;
    const ctx = ringContext(bishop);
    const water = discoverJobHandlers().get('genWaterNetwork');
    if (!water) throw new Error('no genWaterNetwork handler');
    link.onRing?.(bishop);
    link.onPasses?.([sky()], bishop);
    for (const s of f.sent.slice()) s.resolve(band(s.job));
    for (let i = 0; i < 4; i++) await Promise.resolve();
    const open = f.sent.filter((s) => s.job.kind === 'genWaterNetwork');
    expect(open.length).toBe(INLAND_WATER_IN_FLIGHT);
    const beforeCount = f.sent.length;
    for (const s of open) {
      const out = water.handle(ctx, s.job);
      if (out instanceof Promise) throw new Error('expected a sync handler');
      s.resolve(out.result);
    }
    for (let i = 0; i < 4; i++) await Promise.resolve();
    // All burst completions coalesce in the queue rather than draining inline per microtask.
    expect(link.inlandWater.added).toBe(0);
    let nowMs = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      nowMs += INLAND_WATER_SLICE_BUDGET_MS + 0.1;
      return nowMs;
    });
    for (let i = 1; i < INLAND_WATER_IN_FLIGHT; i++) {
      vi.advanceTimersToNextTimer();
      expect(link.inlandWater.added).toBe(i);
      expect(f.sent.length).toBe(beforeCount);
    }
    vi.advanceTimersToNextTimer();
    expect(link.inlandWater.added).toBe(INLAND_WATER_IN_FLIGHT);
    expect(f.sent.length).toBe(beforeCount + INLAND_WATER_IN_FLIGHT);
  });

  it('does nothing without worldgen ports', () => {
    const link = linkWorldgen({
      makePool: () => {
        throw new Error('no pool expected');
      },
    });
    link.onInit?.(init(0));
    link.onRing?.(spec);
    expect(link.pool).toBeNull();
  });
});
