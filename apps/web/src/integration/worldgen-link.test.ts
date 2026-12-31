import {
  CRAFT_FLAG,
  type GenBroadcast,
  type GenJob,
  type GenResult,
  type OverviewData,
  type Planting,
  PROTOCOL_VERSION,
  type RenderInit,
  type RenderPass,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { renderGroves } from '@arcward/render';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import {
  baseHeightAt,
  discoverJobHandlers,
  GROVE_FULL_S,
  generatorForSpec,
  groveFit,
  groveLineages,
  overviewProvinceAt,
  overviewStartColumn,
  ringContext,
} from '@arcward/worldgen';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { attachCraftLookaheadRenderBridge } from '../craft/lookahead.ts';
import { lazyRenderWorldgen } from './worldgen-lazy.ts';
import {
  createWorldgenHeightSampler,
  type GenPool,
  INLAND_WATER_FLUSH_MS,
  INLAND_WATER_IN_FLIGHT,
  INLAND_WATER_PRIORITY,
  INLAND_WATER_SLICE_BUDGET_MS,
  linkWorldgen,
  OVERVIEW_BAND_MAX_RETRIES,
  OVERVIEW_CACHE_MAX_RINGS,
  OVERVIEW_PRIORITY,
  type OverviewTexelPatch,
  WATER_CACHE_MIN_SLOTS,
  WATER_FAR_FADE_END_M,
  WATER_MAX_TILE_LEVEL,
  WATER_SUPPRESS_FLAT_BEFORE_M,
  WATERFALLS_IN_FLIGHT,
  WATERFALLS_MAX_PROVINCES,
  WATERFALLS_NETWORK_PRIORITY,
  WATERFALLS_PROVINCE_WINDOW,
  type WorldgenHeightSampler,
} from './worldgen-link.ts';

// The existing suites exercise the loaded path synchronously; the lazy (not yet loaded) path
// has its own suite in `worldgen-lazy.test.ts` (#6538).
beforeAll(async () => {
  await lazyRenderWorldgen.load();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function fakePool() {
  const sent: Array<{
    job: GenJob;
    priority: number;
    resolve: (r: GenResult) => void;
    reject: (e: unknown) => void;
  }> = [];
  const log: string[] = [];
  const cancelled: number[] = [];
  const pool: GenPool = {
    submit(job, priority) {
      log.push(`submit:${job.kind}`);
      let resolve!: (r: GenResult) => void;
      let reject!: (e: unknown) => void;
      const result = new Promise<GenResult>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      sent.push({ job, priority, resolve, reject });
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

  it('wires only additions on staged mounts, but refreshes dependencies and ring state', async () => {
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(1));
    link.onRing?.(spec);
    const setGroundSampler = vi.fn();
    const setHeightSampler = vi.fn();
    const setJobPool = vi.fn();
    const setSurfaceProvince = vi.fn();
    const setSuppressFlatWaterBeforeM = vi.fn();
    const terrain = {
      name: 'terrain',
      setGroundSampler,
      setHeightSampler,
      setJobPool,
      setSurfaceProvince,
      setSuppressFlatWaterBeforeM,
    } as unknown as RenderPass;
    const first: OverviewData[] = [];
    const next: OverviewData[] = [];
    const original = sky(first);
    link.onPasses?.([terrain, original], spec);
    for (const s of f.sent) s.resolve(band(s.job));
    await Promise.resolve();
    await Promise.resolve();
    const late = sky(next);
    const water = { name: 'water', upsertTile: vi.fn() } as unknown as RenderPass;
    link.onPasses?.([late, terrain, original, water], spec);
    expect(first).toHaveLength(1);
    expect(next).toEqual(first);
    expect(setGroundSampler).toHaveBeenCalledTimes(1);
    expect(setHeightSampler).toHaveBeenCalledTimes(1);
    expect(setJobPool).toHaveBeenCalledTimes(1);
    expect(setSurfaceProvince).toHaveBeenCalledTimes(1);
    expect(setSuppressFlatWaterBeforeM).toHaveBeenLastCalledWith(WATER_SUPPRESS_FLAT_BEFORE_M);
    const other = ringSpecFromName('other', presets.small).spec;
    link.onRing?.(other);
    link.onPasses?.([late, terrain, original, water, sky()], other);
    expect(setGroundSampler).toHaveBeenCalledTimes(2);
    expect(setJobPool).toHaveBeenCalledTimes(2);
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

  it('caches up to OVERVIEW_CACHE_MAX_RINGS completed overviews with LRU eviction and replays without resubmitting', async () => {
    const events: Array<{ name: string; data: Record<string, unknown> | undefined }> = [];
    vi.spyOn(obs, 'event').mockImplementation((name, data) => {
      events.push({ name, data });
    });
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    const ringA = ringSpecFromName('amber-hollow', presets.great).spec;
    const ringB = ringSpecFromName('amber-hollow', presets.orbital).spec;
    const ringC = ringSpecFromName('amber-hollow', presets.small).spec;
    const uploads: OverviewData[] = [];
    link.onInit?.(init(2));
    link.onRing?.(ringA);
    link.onPasses?.([sky(uploads)], ringA);
    for (const s of f.sent.slice()) s.resolve(band(s.job));
    await Promise.resolve();
    await Promise.resolve();
    expect(link.overviewCacheSize).toBe(1);

    // Load ring B -> both A and B are resident.
    link.onRing?.(ringB);
    for (const s of f.sent.filter((x) => x.job.kind === 'genOverview').slice(2)) {
      s.resolve(band(s.job));
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(OVERVIEW_CACHE_MAX_RINGS).toBe(2);
    expect(link.overviewCacheSize).toBe(2);
    const overviewJobsAfterB = f.sent.filter((x) => x.job.kind === 'genOverview').length;
    expect(overviewJobsAfterB).toBe(4);

    // Switch back to A -> instant replay from LRU cache, promotes A ahead of B.
    uploads.length = 0;
    link.onRing?.(ringA);
    expect(uploads.length).toBe(2);
    expect(uploads.every((u) => u.ringKey === ringKey(ringA))).toBe(true);
    expect(link.overviewBands).toBe(2);
    expect(f.sent.filter((x) => x.job.kind === 'genOverview').length).toBe(overviewJobsAfterB);
    expect(events.at(-1)).toMatchObject({
      name: 'worldgen.overview',
      data: { bands: 2, cached: true, ms: 0, retried: 0 },
    });

    // Load ring C -> evicts least-recently-used B while retaining A.
    link.onRing?.(ringC);
    for (const s of f.sent.filter((x) => x.job.kind === 'genOverview').slice(4)) {
      s.resolve(band(s.job));
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(link.overviewCacheSize).toBe(2);

    // A still hits cache; B was evicted and re-submits genOverview.
    uploads.length = 0;
    link.onRing?.(ringA);
    expect(uploads.length).toBe(2);
    expect(f.sent.filter((x) => x.job.kind === 'genOverview').length).toBe(6);

    link.onRing?.(ringB);
    expect(f.sent.filter((x) => x.job.kind === 'genOverview').length).toBe(8);
  });

  it('preserves folded inland water and skips completed provinces while retrying cancelled ones on cache hit', async () => {
    vi.useFakeTimers();
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    const bishop = ringSpecFromName('amber-hollow', presets.bishop).spec;
    const other = ringSpecFromName('amber-hollow', presets.small).spec;
    const ctx = ringContext(bishop);
    const water = discoverJobHandlers().get('genWaterNetwork');
    if (!water) throw new Error('no genWaterNetwork handler');
    const uploads: OverviewData[] = [];
    link.onInit?.(init(1));
    link.onRing?.(bishop);
    link.onPasses?.([sky(uploads)], bishop);
    f.sent[0]?.resolve(band(f.sent[0].job));
    for (let i = 0; i < 4; i++) await Promise.resolve();

    const initialNets = f.sent.filter((s) => s.job.kind === 'genWaterNetwork');
    const first = initialNets[0];
    if (first?.job.kind !== 'genWaterNetwork') throw new Error('missing water job');
    const doneProvince = first.job.provinceId;
    const pendingProvince =
      initialNets[1]?.job.kind === 'genWaterNetwork' ? initialNets[1].job.provinceId : -1;
    const computed = water.handle(ctx, first.job);
    if (computed instanceof Promise) throw new Error('expected sync handler');
    first.resolve(computed.result);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    vi.advanceTimersByTime(0);
    expect(link.inlandWater.added).toBe(1);

    // Switch away before the 2 s flush timer expires, then return to bishop.
    link.onRing?.(other);
    const netCountBeforeReturn = f.sent.filter((s) => s.job.kind === 'genWaterNetwork').length;
    uploads.length = 0;
    link.onRing?.(bishop);
    expect(uploads.length).toBe(1);
    expect(link.inlandWater.added).toBe(1);
    const resumedIds = f.sent
      .filter((s) => s.job.kind === 'genWaterNetwork')
      .slice(netCountBeforeReturn)
      .map((s) => (s.job.kind === 'genWaterNetwork' ? s.job.provinceId : -1));
    expect(resumedIds).not.toContain(doneProvince);
    expect(resumedIds).toContain(pendingProvince);
  });

  it('retries a rejected overview band once, then completes, caches, and emits telemetry on recovery', async () => {
    const errors: unknown[] = [];
    const events: Array<{ name: string; data: Record<string, unknown> | undefined }> = [];
    vi.spyOn(obs, 'error').mockImplementation((e) => {
      errors.push(e);
    });
    vi.spyOn(obs, 'event').mockImplementation((name, data) => {
      events.push({ name, data });
    });
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    const uploads: OverviewData[] = [];
    link.onInit?.(init(2));
    link.onRing?.(spec);
    link.onPasses?.([sky(uploads)], spec);
    expect(OVERVIEW_BAND_MAX_RETRIES).toBe(1);

    const [b0, b1] = f.sent;
    b0?.reject(new Error('transient worker crash'));
    b1?.resolve(band(b1.job));
    for (let i = 0; i < 4; i++) await Promise.resolve();
    const overviewJobs = f.sent.filter((s) => s.job.kind === 'genOverview');
    expect(overviewJobs.length).toBe(3);
    expect(overviewJobs[2]?.priority).toBe(OVERVIEW_PRIORITY);
    expect(overviewJobs[2]?.job).toEqual(b0?.job);
    expect(errors).toEqual([]);
    expect(events).toEqual([]);

    overviewJobs[2]?.resolve(band(overviewJobs[2].job));
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(uploads.length).toBe(2);
    expect(link.overviewCacheSize).toBe(1);
    expect(f.sent.filter((s) => s.job.kind === 'genWaterNetwork').length).toBe(
      INLAND_WATER_IN_FLIGHT,
    );
    expect(events.at(-1)).toMatchObject({
      name: 'worldgen.overview',
      data: { bands: 2, cached: false, retried: 1 },
    });
  });

  it('stops after one failed retry, logs the error, completes telemetry, and skips caching incomplete overviews', async () => {
    const errors: unknown[] = [];
    const events: Array<{ name: string; data: Record<string, unknown> | undefined }> = [];
    vi.spyOn(obs, 'error').mockImplementation((e) => {
      errors.push(e);
    });
    vi.spyOn(obs, 'event').mockImplementation((name, data) => {
      events.push({ name, data });
    });
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    const other = ringSpecFromName('amber-hollow', presets.small).spec;
    link.onInit?.(init(2));
    link.onRing?.(spec);
    link.onPasses?.([sky()], spec);

    f.sent[0]?.reject(new Error('fail 1'));
    f.sent[1]?.resolve(band(f.sent[1].job));
    for (let i = 0; i < 4; i++) await Promise.resolve();
    f.sent[2]?.reject(new Error('fail 2'));
    for (let i = 0; i < 4; i++) await Promise.resolve();

    expect(f.sent.filter((s) => s.job.kind === 'genOverview').length).toBe(3);
    expect(errors.length).toBe(1);
    expect(link.overviewCacheSize).toBe(0);
    expect(events.at(-1)).toMatchObject({
      name: 'worldgen.overview',
      data: { bands: 1, failed: 1, cached: false, retried: 1 },
    });
    // Switching away and back retries fresh instead of replaying a partial overview.
    link.onRing?.(other);
    const beforeReturn = f.sent.filter((s) => s.job.kind === 'genOverview').length;
    link.onRing?.(spec);
    expect(f.sent.filter((s) => s.job.kind === 'genOverview').length).toBe(beforeReturn + 2);
  });

  it('does not retry stale rejections across A -> B -> A switches and cancels active retry jobs', async () => {
    const errors: unknown[] = [];
    vi.spyOn(obs, 'error').mockImplementation((e) => {
      errors.push(e);
    });
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    const other = ringSpecFromName('amber-hollow', presets.small).spec;
    link.onInit?.(init(1));
    link.onRing?.(spec);
    link.onPasses?.([sky()], spec);
    const staleFirst = f.sent[0];
    // Rapid A -> B -> A before staleFirst rejects.
    link.onRing?.(other);
    link.onRing?.(spec);
    const currentJob = f.sent[2];
    staleFirst?.reject(new Error('cancelled'));
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(errors).toEqual([]);
    expect(f.sent.length).toBe(3);

    // Reject current job to schedule retry (id 3), then switch rings and assert id 3 is cancelled.
    currentJob?.reject(new Error('transient'));
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(f.sent.length).toBe(4);
    link.onRing?.(other);
    expect(f.cancelled).toContain(3);
  });

  it('fans live and 2-ring-cached overview bands out to every pass implementing uploadOverview', async () => {
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    const ringA = ringSpecFromName('amber-hollow', presets.great).spec;
    const ringB = ringSpecFromName('amber-hollow', presets.small).spec;
    const skyUploads: OverviewData[] = [];
    const skirtUploads: OverviewData[] = [];
    link.onInit?.(init(2));
    link.onRing?.(ringA);
    link.onPasses?.([sky(skyUploads), sky(skirtUploads)], ringA);
    for (const s of f.sent.slice()) s.resolve(band(s.job));
    await Promise.resolve();
    await Promise.resolve();
    expect(skyUploads.length).toBe(2);
    expect(skirtUploads.length).toBe(2);

    link.onRing?.(ringB);
    skyUploads.length = 0;
    skirtUploads.length = 0;
    link.onRing?.(ringA);
    expect(skyUploads.length).toBe(2);
    expect(skirtUploads.length).toBe(2);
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

  it('cancels prior overview jobs and timers when onInit is called again', () => {
    const first = fakePool();
    const second = fakePool();
    let calls = 0;
    const link = linkWorldgen({
      makePool: () => (++calls === 1 ? first.pool : second.pool),
    });
    link.onInit?.(init(2));
    link.onRing?.(spec);
    link.onPasses?.([sky()], spec);
    expect(first.sent.length).toBe(2);
    expect(first.cancelled.length).toBe(0);

    link.onInit?.(init(2));
    expect(first.cancelled.length).toBe(2);
    expect(second.sent.length).toBe(2);
  });

  it('emits boot.overview_ready_ms and boot.terrain_ready_ms once and restores pool.submit (#182)', async () => {
    const events: Array<{ name: string; data?: Record<string, unknown> }> = [];
    vi.spyOn(obs, 'event').mockImplementation((name, data) => {
      events.push({ name, data });
    });
    const f = fakePool();
    const origSubmit = f.pool.submit;
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(2));
    link.onRing?.(spec);
    let terrainPool: GenPool | null = null;
    const terrain = {
      name: 'terrain',
      setJobPool: (p: GenPool | null) => {
        terrainPool = p;
      },
    } as unknown as RenderPass;
    const sky = { name: 'sky', uploadOverview() {} } as unknown as RenderPass;
    link.onPasses?.([sky, terrain], spec);
    expect(terrainPool).toBe(f.pool);

    // Complete overview bands -> emits boot.overview_ready_ms once.
    const overviewJobs = f.sent.filter((s) => s.job.kind === 'genOverview');
    expect(overviewJobs.length).toBe(2);
    for (const s of overviewJobs) s.resolve(band(s.job));
    await Promise.resolve();
    await Promise.resolve();
    const ovEvents = events.filter((e) => e.name === 'boot.overview_ready_ms');
    expect(ovEvents).toHaveLength(1);
    expect(ovEvents[0]?.data?.cached).toBe(false);
    expect(ovEvents[0]?.data?.bands).toBe(2);

    // Submit two terrain tiles -> first completion emits boot.terrain_ready_ms once and restores submit.
    const rKey = ringKey(spec);
    const t1 = (terrainPool as unknown as GenPool).submit(
      { kind: 'genTile', ringKey: rKey, key: { level: 12, ts: 0, tu: 0 } },
      1,
    );
    const t2 = (terrainPool as unknown as GenPool).submit(
      { kind: 'genTile', ringKey: rKey, key: { level: 11, ts: 0, tu: 0 } },
      2,
    );
    const tileEntries = f.sent.filter((s) => s.job.kind === 'genTile');
    expect(tileEntries).toHaveLength(2);
    tileEntries[0]?.resolve({ kind: 'tile' } as unknown as GenResult);
    tileEntries[1]?.resolve({ kind: 'tile' } as unknown as GenResult);
    await Promise.all([t1.result, t2.result]);
    await Promise.resolve();

    const terrainEvents = events.filter((e) => e.name === 'boot.terrain_ready_ms');
    expect(terrainEvents).toHaveLength(1);
    expect(terrainEvents[0]?.data?.level).toBe(12);
    expect(f.pool.submit).toBe(origSubmit);
  });

  it('forwards wet terrain tiles to WaterPass and enables terrain seabed preservation (#735)', async () => {
    const f = fakePool();
    const origSubmit = f.pool.submit;
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(1));
    link.onRing?.(spec);
    const rKey = ringKey(spec);

    let terrainPool: GenPool | null = null;
    let suppressBefore = 0;
    const upserted: Array<{ level: number; ts: number; tu: number; ringKey: string }> = [];
    const removed: Array<{ level: number; ts: number; tu: number }> = [];
    const terrain = {
      name: 'terrain',
      setSuppressFlatWaterBeforeM(m: number) {
        suppressBefore = m;
      },
      setJobPool(p: GenPool | null) {
        terrainPool = p;
      },
    } as unknown as RenderPass;
    const water = {
      name: 'water',
      upsertTile(tile: { key: { level: number; ts: number; tu: number }; ringKey: string }) {
        upserted.push({
          level: tile.key.level,
          ts: tile.key.ts,
          tu: tile.key.tu,
          ringKey: tile.ringKey,
        });
        return true;
      },
      removeTile(k: { level: number; ts: number; tu: number }) {
        removed.push(k);
        return true;
      },
    } as unknown as RenderPass;

    link.onPasses?.([terrain, water], spec);
    expect(suppressBefore).toBe(WATER_SUPPRESS_FLAT_BEFORE_M);
    expect(terrainPool).toBe(f.pool);

    const submitTile = (
      tileKey: { level: number; ts: number; tu: number },
      ring: string,
      wet: boolean,
    ) => {
      const handle = (terrainPool as unknown as GenPool).submit(
        { kind: 'genTile', ringKey: ring, key: tileKey },
        1,
      );
      const entry = f.sent[f.sent.length - 1];
      entry?.resolve({
        kind: 'tile',
        data: {
          key: tileKey,
          ringKey: ring,
          ...(wet ? { waterSurface: new Float32Array(4) } : {}),
        },
      } as unknown as GenResult);
      return handle.result;
    };

    // Dry tile (no waterSurface), coarse tile (> WATER_MAX_TILE_LEVEL), and stale-ring wet tile are skipped;
    // resident wet parent (level 1, 0, 0) is forwarded, then pruned once all 4 level-0 children arrive.
    await Promise.all([
      submitTile({ level: 0, ts: 9, tu: 0 }, rKey, false),
      submitTile({ level: WATER_MAX_TILE_LEVEL + 1, ts: 0, tu: 0 }, rKey, true),
      submitTile({ level: 0, ts: 3, tu: 0 }, 'other-ring', true),
      submitTile({ level: 1, ts: 0, tu: 0 }, rKey, true),
    ]);
    await Promise.resolve();

    expect(upserted).toEqual([{ level: 1, ts: 0, tu: 0, ringKey: rKey }]);
    expect(removed).toEqual([]);

    // An unrelated deferred mount must not lose the resident parent.
    link.onPasses?.([terrain, water, { name: 'post' } as RenderPass], spec);
    // Deliver all 4 level-0 children of (1, 0, 0) (2 wet, 2 dry) -> parent is evicted via removeTile.
    await Promise.all([
      submitTile({ level: 0, ts: 0, tu: 0 }, rKey, true),
      submitTile({ level: 0, ts: 1, tu: 0 }, rKey, false),
      submitTile({ level: 0, ts: 0, tu: 1 }, rKey, true),
      submitTile({ level: 0, ts: 1, tu: 1 }, rKey, false),
    ]);
    await Promise.resolve();

    expect(upserted).toEqual([
      { level: 1, ts: 0, tu: 0, ringKey: rKey },
      { level: 0, ts: 0, tu: 0, ringKey: rKey },
      { level: 0, ts: 0, tu: 1, ringKey: rKey },
    ]);
    expect(removed).toEqual([{ level: 1, ts: 0, tu: 0 }]);

    // A late-arriving parent already covered by all 4 fresh children is not re-upserted.
    await submitTile({ level: 1, ts: 0, tu: 0 }, rKey, true);
    await Promise.resolve();
    expect(upserted).toHaveLength(3);

    // After >= WATER_CACHE_MIN_SLOTS newer wet uploads (potentially evicting area A from WaterPass's
    // GPU LRU cache), revisiting parent (1, 0, 0) must re-upload instead of staying suppressed.
    for (let i = 0; i < WATER_CACHE_MIN_SLOTS; i++) {
      await submitTile({ level: 0, ts: 100 + i, tu: 0 }, rKey, true);
    }
    await Promise.resolve();
    const beforeRevisit = upserted.length;
    await submitTile({ level: 1, ts: 0, tu: 0 }, rKey, true);
    await Promise.resolve();
    expect(upserted).toHaveLength(beforeRevisit + 1);
    expect(upserted[upserted.length - 1]).toEqual({ level: 1, ts: 0, tu: 0, ringKey: rKey });

    // Switching back to a pass list without WaterPass restores pool.submit and resets flat-water suppression.
    link.onPasses?.([terrain], spec);
    expect(suppressBefore).toBe(0);
    expect(f.pool.submit).toBe(origSubmit);
  });

  it('streams nearby province genWaterNetwork features to WaterfallsPass, connects WaterPass rapids tuning, replays on recovery, and enforces LRU eviction (#752)', async () => {
    const smallSpec = ringSpecFromName('amber-hollow', presets.small).spec;
    const smallKey = ringKey(smallSpec);
    const waterHandler = discoverJobHandlers().get('genWaterNetwork');
    if (!waterHandler) throw new Error('no genWaterNetwork handler');
    const wgCtx = ringContext(smallSpec);

    const f = fakePool();
    let focusS = 0;
    const link = linkWorldgen({ makePool: () => f.pool, getFocusS: () => focusS });
    link.onInit?.(init(2));
    link.onRing?.(smallSpec);

    const upserted: Array<{
      provinceId: number;
      featureCount: number;
      lipHs: number[];
      flowDirs: Array<readonly [number, number]>;
    }> = [];
    const removed: number[] = [];
    let cleared = 0;
    const connectedWater: unknown[] = [];

    const waterPass = {
      name: 'water',
      upsertTile: () => true,
      setRapidsTuning: vi.fn(),
    } as unknown as RenderPass;

    const waterfallsPass = {
      name: 'waterfalls',
      upsertProvinceFeatures(opts: {
        provinceId: number;
        features: readonly { kind: number; cell: number; dropM: number }[];
        resolveLipH?: (ts0: number, s: number, u: number, feat: unknown) => number;
        resolveFlowDir?: (
          ts0: number,
          s: number,
          u: number,
          feat: unknown,
        ) => readonly [number, number];
      }) {
        const lipHs = opts.features.map((feat) => opts.resolveLipH?.(0, 0, 0, feat) ?? Number.NaN);
        const flowDirs = opts.features.map(
          (feat) => opts.resolveFlowDir?.(0, 0, 0, feat) ?? ([0, 0] as const),
        );
        upserted.push({
          provinceId: opts.provinceId,
          featureCount: opts.features.length,
          lipHs,
          flowDirs,
        });
        return opts.features.length;
      },
      removeProvinceFeatures(provinceId: number) {
        removed.push(provinceId);
        return true;
      },
      clearFeatures() {
        cleared++;
      },
      connectWaterPass(wp: unknown) {
        connectedWater.push(wp);
      },
    } as unknown as RenderPass;

    let terrainPool: GenPool | null = null;
    const terrainPass = {
      name: 'terrain',
      setJobPool(p: GenPool | null) {
        terrainPool = p;
      },
    } as unknown as RenderPass;

    link.onPasses?.([terrainPass, waterPass, waterfallsPass], smallSpec);

    // 1. WaterfallsPass is immediately connected to WaterPass rapids tuning.
    expect(connectedWater).toEqual([waterPass]);

    // 2. Nearby province genWaterNetwork jobs are submitted immediately at WATERFALLS_NETWORK_PRIORITY
    //    without waiting for SkyPass/overview bands, capped at WATERFALLS_IN_FLIGHT in flight.
    const initialWaterJobs = f.sent.filter((s) => s.job.kind === 'genWaterNetwork');
    expect(initialWaterJobs).toHaveLength(WATERFALLS_IN_FLIGHT);
    for (const entry of initialWaterJobs) {
      expect(entry.priority).toBe(WATERFALLS_NETWORK_PRIORITY);
    }

    // Drain the full initial nearby province window using the REAL worldgen genWaterNetwork handler.
    const resolved = new Set<number>();
    for (let step = 0; step < WATERFALLS_PROVINCE_WINDOW + 8; step++) {
      const open = f.sent
        .map((s, id) => ({ s, id }))
        .filter(({ s, id }) => s.job.kind === 'genWaterNetwork' && !resolved.has(id));
      if (open.length === 0) break;
      for (const { s, id } of open) {
        resolved.add(id);
        const res = waterHandler.handle(wgCtx, s.job);
        if (res instanceof Promise) throw new Error('expected sync handler');
        s.resolve(res.result);
      }
      await Promise.resolve();
      await Promise.resolve();
    }

    expect(resolved.size).toBe(WATERFALLS_PROVINCE_WINDOW);
    expect(upserted.length).toBeGreaterThan(0);
    for (const u of upserted) {
      expect(u.featureCount).toBeGreaterThan(0);
      for (const h of u.lipHs) expect(Number.isFinite(h)).toBe(true);
      for (const [ds, du] of u.flowDirs) {
        expect(Number.isFinite(ds) && Number.isFinite(du)).toBe(true);
      }
    }

    const beforeRecovery = upserted.length;
    const upsertProvinceFeatures = vi.fn();
    const connectWaterPass = vi.fn();
    const late = {
      name: 'late',
      upsertProvinceFeatures,
      connectWaterPass,
    } as unknown as RenderPass;
    link.onPasses?.([terrainPass, waterPass, waterfallsPass, late], smallSpec);
    expect(connectedWater).toEqual([waterPass]);
    expect(upserted).toHaveLength(beforeRecovery);
    expect(connectWaterPass).toHaveBeenCalledWith(waterPass);
    expect(upsertProvinceFeatures).toHaveBeenCalledTimes(beforeRecovery);

    // 3. Recovery replays cached nearby provinces immediately.
    link.onPasses?.([terrainPass, waterPass, waterfallsPass], smallSpec);
    expect(upserted.length).toBe(beforeRecovery * 2);

    // 4. Flying to new columns triggers re-windowing on tile completion and LRU-evicts past WATERFALLS_MAX_PROVINCES.
    const startCol0 = overviewStartColumn(smallSpec, 0);
    const firstProvId = overviewProvinceAt(smallSpec, startCol0, 0);
    focusS = smallSpec.circumferenceM * 0.5;
    const tileHandle = (terrainPool as unknown as GenPool).submit(
      { kind: 'genTile', ringKey: smallKey, key: { level: 0, ts: 100, tu: 0 } },
      1,
    );
    f.sent[f.sent.length - 1]?.resolve({
      kind: 'tile',
      data: { key: { level: 0, ts: 100, tu: 0 }, ringKey: smallKey },
    } as unknown as GenResult);
    await tileHandle.result;
    await Promise.resolve();

    for (let step = 0; step < WATERFALLS_PROVINCE_WINDOW + 8; step++) {
      const open = f.sent
        .map((s, id) => ({ s, id }))
        .filter(({ s, id }) => s.job.kind === 'genWaterNetwork' && !resolved.has(id));
      if (open.length === 0) break;
      for (const { s, id } of open) {
        resolved.add(id);
        // Use a minimal valid 64-byte empty packed network header so LRU eviction runs fast.
        const pid = s.job.kind === 'genWaterNetwork' ? s.job.provinceId : 0;
        const emptyBuf = new ArrayBuffer(64);
        const dv = new DataView(emptyBuf);
        dv.setUint8(0, 1);
        dv.setUint32(4, pid, true);
        s.resolve({
          kind: 'waterNetwork',
          ringKey: smallKey,
          provinceId: pid,
          data: emptyBuf,
          byteLength: emptyBuf.byteLength,
        });
      }
      await Promise.resolve();
      await Promise.resolve();
    }

    expect(resolved.size).toBeGreaterThan(WATERFALLS_MAX_PROVINCES);
    expect(removed.length).toBe(resolved.size - WATERFALLS_MAX_PROVINCES);
    expect(removed[0]).toBe(firstProvId);

    // 5. Ring switch clears features on WaterfallsPass and cancels in-flight jobs.
    const otherSpec = ringSpecFromName('emerald-reach', presets.small).spec;
    link.onRing?.(otherSpec);
    expect(cleared).toBe(1);
    const afterSwitchJobs = f.sent.filter(
      (s) => s.job.kind === 'genWaterNetwork' && s.job.ringKey === ringKey(otherSpec),
    );
    expect(afterSwitchJobs).toHaveLength(WATERFALLS_IN_FLIGHT);
  });

  it('frees waterfalls/inland job slots on unexpected result kind and isolates throwing uploadOverview takers (#1034)', async () => {
    const smallSpec = ringSpecFromName('amber-hollow', presets.small).spec;
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(2));
    link.onRing?.(smallSpec);

    const wfPass = {
      name: 'waterfalls',
      upsertProvinceFeatures: () => 0,
    } as unknown as RenderPass;
    link.onPasses?.([wfPass], smallSpec);

    // Resolve all initial WATERFALLS_IN_FLIGHT jobs with a wrong result kind:
    // slots must be freed and subsequent provinces must still be pumped.
    const initialCount = f.sent.filter((s) => s.job.kind === 'genWaterNetwork').length;
    expect(initialCount).toBe(WATERFALLS_IN_FLIGHT);
    for (const entry of f.sent.slice(0, initialCount)) {
      entry.resolve({ kind: 'tile', data: {} } as unknown as GenResult);
    }
    await Promise.resolve();
    await Promise.resolve();
    const afterUnexpected = f.sent.filter((s) => s.job.kind === 'genWaterNetwork').length;
    expect(afterUnexpected).toBeGreaterThan(initialCount);

    // Throwing overview taker on onPasses / cache replay must not block subsequent takers.
    const receivedBySecond: OverviewData[] = [];
    const badSky = {
      name: 'bad-sky',
      uploadOverview() {
        throw new Error('boom');
      },
    } as unknown as RenderPass;
    const goodSky = {
      name: 'good-sky',
      uploadOverview(b: OverviewData) {
        receivedBySecond.push(b);
      },
    } as unknown as RenderPass;
    link.onPasses?.([badSky, goodSky], smallSpec);
    const overviewJobs = f.sent.filter((s) => s.job.kind === 'genOverview');
    expect(overviewJobs.length).toBeGreaterThan(0);
    for (const entry of overviewJobs) {
      if (entry.job.kind === 'genOverview') {
        entry.resolve(band(entry.job));
      }
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(receivedBySecond.length).toBe(overviewJobs.length);

    // Unexpected result kind on inland-water genWaterNetwork jobs must free slots and keep pumping.
    const inlandJobs = f.sent.filter(
      (s) => s.job.kind === 'genWaterNetwork' && s.priority >= INLAND_WATER_PRIORITY,
    );
    expect(inlandJobs).toHaveLength(INLAND_WATER_IN_FLIGHT);
    for (const entry of inlandJobs) {
      entry.resolve({ kind: 'tile', data: {} } as unknown as GenResult);
    }
    await Promise.resolve();
    await Promise.resolve();
    const inlandJobsAfter = f.sent.filter(
      (s) => s.job.kind === 'genWaterNetwork' && s.priority >= INLAND_WATER_PRIORITY,
    );
    expect(inlandJobsAfter.length).toBeGreaterThan(inlandJobs.length);

    // Re-running onPasses replays cached bands to goodSky even though badSky throws.
    receivedBySecond.length = 0;
    expect(() => link.onPasses?.([badSky, goodSky], smallSpec)).not.toThrow();
    expect(receivedBySecond.length).toBe(overviewJobs.length);
  });

  it('syncs 14-16.1 km water far-fade (up to L6) and wires TerrainPass tileSource into GroundCoverPass (#1068)', async () => {
    expect(WATER_SUPPRESS_FLAT_BEFORE_M).toBe(14_000);
    expect(WATER_FAR_FADE_END_M).toBe(16_100);
    expect(WATER_MAX_TILE_LEVEL).toBe(6);

    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const rKey = ringKey(spec);
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(1));
    link.onRing?.(spec);

    const sharedSource = {
      heightView: {},
      slopeView: {},
      materialView: {},
      lookupSlot: () => null,
    };
    let terrainPool: GenPool | null = null;
    let suppressBefore = 0;
    let farFadeArgs: [number, number] | null = null;
    const upsertedLevels: number[] = [];
    const receivedSources: unknown[] = [];

    const terrain = {
      name: 'terrain',
      getTerrainTileSource: () => sharedSource,
      setSuppressFlatWaterBeforeM(m: number) {
        suppressBefore = m;
      },
      setJobPool(p: GenPool | null) {
        terrainPool = p;
      },
    } as unknown as RenderPass;
    const water = {
      name: 'water',
      upsertTile(tile: { key: { level: number } }) {
        upsertedLevels.push(tile.key.level);
        return true;
      },
      setFarFade(startM: number, endM: number) {
        farFadeArgs = [startM, endM];
      },
    } as unknown as RenderPass;
    const badGroundCover = {
      name: 'bad-groundcover',
      setTerrainSource() {
        throw new Error('gc-boom');
      },
    } as unknown as RenderPass;
    const groundCover = {
      name: 'groundcover',
      setTerrainSource(src: unknown) {
        receivedSources.push(src);
      },
    } as unknown as RenderPass;

    expect(() =>
      link.onPasses?.([terrain, water, badGroundCover, groundCover], spec),
    ).not.toThrow();
    expect(suppressBefore).toBe(14_000);
    expect(farFadeArgs).toEqual([14_000, 16_100]);
    expect(receivedSources).toEqual([sharedSource]);

    // Level 5 and level 6 wet tiles are forwarded to WaterPass while level 7 is still skipped.
    const submitWet = (level: number) => {
      const handle = (terrainPool as unknown as GenPool).submit(
        { kind: 'genTile', ringKey: rKey, key: { level, ts: 0, tu: 0 } },
        1,
      );
      f.sent[f.sent.length - 1]?.resolve({
        kind: 'tile',
        data: { key: { level, ts: 0, tu: 0 }, ringKey: rKey, waterSurface: new Float32Array(4) },
      } as unknown as GenResult);
      return handle.result;
    };
    await Promise.all([submitWet(5), submitWet(6), submitWet(7)]);
    await Promise.resolve();
    expect(upsertedLevels).toEqual([5, 6]);

    // If TerrainPass is absent, GroundCoverPass receives null (clean fallback) without throwing.
    link.onPasses?.([groundCover], spec);
    expect(receivedSources).toEqual([sharedSource, null]);
    // A deferred provider changes the dependency of an already mounted consumer.
    link.onPasses?.([groundCover, terrain], spec);
    link.onPasses?.([groundCover, terrain, water], spec);
    expect(receivedSources).toEqual([sharedSource, null, sharedSource]);
  });

  it('keeps overview-plants inert by default, tints non-destructively when enabled, and falls back on tinter errors (#1181)', async () => {
    const smallSpec = ringSpecFromName('amber-hollow', presets.small).spec;
    const f = fakePool();
    const tintCalls: Array<{
      reused: boolean;
      dirtyRows: readonly [number, number] | undefined;
    }> = [];
    const clearSpy = vi.fn();
    let shouldThrow = false;
    const factory = vi.fn(() => ({
      tintBand(
        _s: typeof smallSpec,
        base: Readonly<OverviewData>,
        target?: OverviewData,
        dirtyRows?: readonly [number, number],
      ) {
        if (shouldThrow) throw new Error('tinter-boom');
        const reused = target !== undefined;
        tintCalls.push({ reused, dirtyRows });
        const out: OverviewData = reused
          ? target
          : {
              ringKey: base.ringKey,
              width: base.width,
              height: base.height,
              rows: [base.rows[0], base.rows[1]],
              albedo: base.albedo.slice(),
              heights: base.heights,
            };
        // Mark byte 0 to distinguish tinted mirror from pristine base without mutating base.
        out.albedo[0] = 77;
        return { band: out, changed: true };
      },
      clear: clearSpy,
    }));

    const link = linkWorldgen({
      makePool: () => f.pool,
      createOverviewPlantsTinter: factory,
    });
    expect(link.overviewPlantsEnabled).toBe(false);

    const uploads: OverviewData[] = [];
    link.onInit?.(init(1));
    link.onRing?.(smallSpec);
    link.onPasses?.([sky(uploads)], smallSpec);

    const overviewJob = f.sent.find((s) => s.job.kind === 'genOverview');
    expect(overviewJob).toBeDefined();
    if (overviewJob?.job.kind !== 'genOverview') throw new Error('unreachable');
    const baseResult = band(overviewJob.job);
    if (baseResult.kind !== 'overview') throw new Error('unreachable');
    const baseBand = baseResult.data;
    overviewJob.resolve(baseResult);
    await Promise.resolve();
    await Promise.resolve();

    // Flag off: zero tinter instantiations and base band uploaded verbatim.
    expect(factory).not.toHaveBeenCalled();
    expect(uploads).toHaveLength(1);
    expect(uploads[0]).toBe(baseBand);
    expect(baseBand.albedo[0]).toBe(0);

    // Enabling overview-plants immediately tints & re-uploads without mutating baseBand.
    link.setOverviewPlantsEnabled(true);
    expect(link.overviewPlantsEnabled).toBe(true);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(uploads).toHaveLength(2);
    expect(uploads[1]).not.toBe(baseBand);
    expect(uploads[1]?.albedo[0]).toBe(77);
    expect(baseBand.albedo[0]).toBe(0);
    expect(tintCalls[0]).toEqual({ reused: false, dirtyRows: undefined });

    // Device recovery (onPasses) replays the reused tinted mirror.
    link.onPasses?.([sky(uploads)], smallSpec);
    expect(uploads).toHaveLength(3);
    expect(uploads[2]).toBe(uploads[1]);
    expect(tintCalls[1]).toEqual({ reused: true, dirtyRows: undefined });

    // Disabling overview-plants clears tinter cache and restores pristine baseBand.
    link.setOverviewPlantsEnabled(false);
    expect(link.overviewPlantsEnabled).toBe(false);
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(uploads).toHaveLength(4);
    expect(uploads[3]).toBe(baseBand);

    // If tinter throws while enabled, link logs via obs.error and falls back to baseBand cleanly.
    const errSpy = vi.spyOn(obs, 'error').mockImplementation(() => {});
    shouldThrow = true;
    expect(() => link.setOverviewPlantsEnabled(true)).not.toThrow();
    expect(errSpy).toHaveBeenCalled();
    expect(uploads).toHaveLength(5);
    expect(uploads[4]).toBe(baseBand);
  });

  it('lazily imports overview-plants/tinter.ts only when enabled and respects off-toggle before resolve (#4765)', async () => {
    const smallSpec = ringSpecFromName('amber-hollow', presets.small).spec;
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    const uploads: OverviewData[] = [];

    link.onInit?.(init(1));
    link.onRing?.(smallSpec);
    link.onPasses?.([sky(uploads)], smallSpec);

    const overviewJob = f.sent.find((s) => s.job.kind === 'genOverview');
    expect(overviewJob).toBeDefined();
    if (overviewJob?.job.kind !== 'genOverview') throw new Error('unreachable');
    const baseResult = band(overviewJob.job);
    if (baseResult.kind !== 'overview') throw new Error('unreachable');
    const baseBand = baseResult.data;
    baseBand.heights.fill(120);
    for (let i = 0; i < baseBand.albedo.length; i += 4) {
      baseBand.albedo[i] = 110;
      baseBand.albedo[i + 1] = 95;
      baseBand.albedo[i + 2] = 75;
      baseBand.albedo[i + 3] = 0;
    }
    const baseSnapshot = baseBand.albedo.slice();

    overviewJob.resolve(baseResult);
    await Promise.resolve();
    await Promise.resolve();
    expect(uploads).toEqual([baseBand]);

    // Enabling triggers lazy dynamic import of `overview-plants/tinter.ts` and upgrades baseBand.
    link.setOverviewPlantsEnabled(true);
    await vi.waitFor(() => {
      expect(uploads.length).toBeGreaterThanOrEqual(2);
    });
    const tinted = uploads.at(-1);
    expect(tinted).toBeDefined();
    expect(tinted).not.toBe(baseBand);
    expect(baseBand.albedo).toEqual(baseSnapshot);

    // Toggling back off cancels any subsequent tint uploads cleanly.
    link.setOverviewPlantsEnabled(false);
    expect(uploads.at(-1)).toBe(baseBand);

    // Mid-load disable on a fresh link prevents lazy tinter arrival from overwriting baseBand.
    const f2 = fakePool();
    const link2 = linkWorldgen({ makePool: () => f2.pool });
    const uploads2: OverviewData[] = [];
    link2.onInit?.(init(1));
    link2.onRing?.(smallSpec);
    link2.onPasses?.([sky(uploads2)], smallSpec);
    const job2 = f2.sent.find((s) => s.job.kind === 'genOverview');
    if (job2?.job.kind !== 'genOverview') throw new Error('unreachable');
    const base2 = band(job2.job);
    if (base2.kind !== 'overview') throw new Error('unreachable');
    job2.resolve(base2);
    await Promise.resolve();
    await Promise.resolve();
    expect(uploads2).toEqual([base2.data]);

    link2.setOverviewPlantsEnabled(true);
    link2.setOverviewPlantsEnabled(false);
    await vi.dynamicImportSettled();
    // Only pristine base bands (never tinted) were uploaded after mid-load disable.
    expect(uploads2).toHaveLength(2);
    expect(uploads2[0]).toBe(base2.data);
    expect(uploads2[1]).toBe(base2.data);
  });

  it('keeps craft look-ahead inert when ?flags=craft is off, and shifts focus + routes wet prefetch when enabled (#1101)', async () => {
    const smallSpec = ringSpecFromName('amber-hollow', presets.small).spec;
    const baseCol = overviewStartColumn(smallSpec, 0);
    // Find first column transition so a 6,000 m predictive lead crosses a province boundary.
    let edgeS = 0;
    while (edgeS < smallSpec.circumferenceM && overviewStartColumn(smallSpec, edgeS) === baseCol) {
      edgeS += 1_000;
    }
    const startS = Math.max(0, edgeS - 1_500);
    const startCol = overviewStartColumn(smallSpec, startS);
    const fastCol = overviewStartColumn(smallSpec, (startS + 6_000) % smallSpec.circumferenceM);
    expect(fastCol).not.toBe(startCol);

    const makeTelemetryMsg = (
      tier: 'flycycle' | 'ship' | 'none',
      mounted: boolean,
      velS: number,
    ) => ({
      v: PROTOCOL_VERSION,
      type: 'setCraftState' as const,
      tier,
      mounted,
      speedMps: Math.abs(velS),
      velS,
      velU: 0,
      velH: 0,
      altAglM: 35,
      energy: 1,
      boostActive: true,
      overWater: false,
      grounded: false,
      airDensity: 1,
      effectiveG: 1,
      rollRad: 0,
      reducedMotion: false,
    });

    // 1. Default flags (craft OFF): zero focus shift, zero prefetch submissions.
    const fOff = fakePool();
    const linkOff = linkWorldgen({ makePool: () => fOff.pool, getFocusS: () => startS });
    const waterfallsPass = {
      name: 'waterfalls',
      upsertProvinceFeatures: () => 0,
    } as unknown as RenderPass;
    linkOff.onInit?.({ ...init(1), flags: [] } as unknown as RenderInit);
    linkOff.onRing?.(smallSpec);
    linkOff.onPasses?.([waterfallsPass], smallSpec);
    linkOff.setCraftLookaheadTelemetry(makeTelemetryMsg('ship', true, 800));
    expect(linkOff.craftLookaheadEnabled).toBe(false);
    expect(
      fOff.sent
        .filter((s) => s.job.kind === 'genWaterNetwork')
        .map((s) => (s.job as Extract<GenJob, { kind: 'genWaterNetwork' }>).provinceId)[0],
    ).toBe(overviewProvinceAt(smallSpec, startCol, 0));
    expect(linkOff.syncCraftPrefetch([{ key: { level: 3, ts: 2, tu: 0 }, forwardM: 1000 }])).toBe(
      0,
    );

    // 2. ?flags=craft ON: render bridge shifts waterfall focus ahead, dispatches bounded prefetch,
    //    routes prefetched wet tiles into WaterPass, and cancels on ring switch.
    const fOn = fakePool();
    const listeners = new Set<(ev: MessageEvent) => void>();
    const fakeScope = {
      addEventListener(_type: 'message', fn: (ev: MessageEvent) => void) {
        listeners.add(fn);
      },
      removeEventListener(_type: 'message', fn: (ev: MessageEvent) => void) {
        listeners.delete(fn);
      },
    };
    const linkOn = linkWorldgen({ makePool: () => fOn.pool, getFocusS: () => startS });
    const detach = attachCraftLookaheadRenderBridge(fakeScope, linkOn);
    const upsertedWet: string[] = [];
    const waterPass = {
      name: 'water',
      upsertTile(tile: { key: { level: number; ts: number; tu: number } }) {
        upsertedWet.push(`${tile.key.level}/${tile.key.ts}/${tile.key.tu}`);
        return true;
      },
    } as unknown as RenderPass;

    linkOn.onInit?.({ ...init(1), flags: [CRAFT_FLAG] } as unknown as RenderInit);
    expect(linkOn.craftLookaheadEnabled).toBe(true);
    linkOn.onRing?.(smallSpec);
    linkOn.onPasses?.([waterPass, waterfallsPass], smallSpec);

    const beforeWaterNets = fOn.sent.length;
    for (const fn of listeners) {
      fn({ data: makeTelemetryMsg('ship', true, 800) } as MessageEvent);
    }
    // Resolving one initial waterfall slot frees a worker and pumps from the shifted fastCol queue.
    const initialNet = fOn.sent.find(
      (s): s is typeof s & { job: Extract<GenJob, { kind: 'genWaterNetwork' }> } =>
        s.job.kind === 'genWaterNetwork',
    );
    expect(initialNet).toBeDefined();
    initialNet?.resolve({
      kind: 'waterNetwork',
      ringKey: initialNet.job.ringKey,
      provinceId: initialNet.job.provinceId,
      data: new ArrayBuffer(0),
      byteLength: 0,
    });
    await Promise.resolve();
    await Promise.resolve();
    const shiftedProvinces = fOn.sent
      .slice(beforeWaterNets)
      .filter((s) => s.job.kind === 'genWaterNetwork')
      .map((s) => (s.job as Extract<GenJob, { kind: 'genWaterNetwork' }>).provinceId);
    expect(shiftedProvinces[0]).toBe(overviewProvinceAt(smallSpec, fastCol, 0));

    // Prefetch submits genTile, routes wet completion to WaterPass, and skips duplicate syncs.
    expect(linkOn.syncCraftPrefetch([{ key: { level: 3, ts: 4, tu: 0 }, forwardM: 1200 }])).toBe(1);
    const tileJob = fOn.sent.find(
      (s) => s.job.kind === 'genTile' && s.job.key.ts === 4 && s.job.key.level === 3,
    );
    expect(tileJob).toBeDefined();
    tileJob?.resolve({
      kind: 'tile',
      data: {
        key: { level: 3, ts: 4, tu: 0 },
        ringKey: ringKey(smallSpec),
        waterSurface: new Float32Array(4),
      },
    } as unknown as GenResult);
    await Promise.resolve();
    await Promise.resolve();
    expect(upsertedWet).toEqual(['3/4/0']);
    expect(linkOn.syncCraftPrefetch([{ key: { level: 3, ts: 4, tu: 0 }, forwardM: 1200 }])).toBe(0);

    // Queued pending prefetch cancels cleanly on setRing / ring switch.
    expect(linkOn.syncCraftPrefetch([{ key: { level: 3, ts: 5, tu: 0 }, forwardM: 2400 }])).toBe(1);
    expect(linkOn.craftPrefetchStats.inFlight).toBe(1);
    const cancelsBefore = fOn.cancelled.length;
    for (const fn of listeners) {
      fn({ data: { v: PROTOCOL_VERSION, type: 'setRing', spec: spec } } as MessageEvent);
    }
    expect(fOn.cancelled.length).toBeGreaterThan(cancelsBefore);
    expect(linkOn.craftPrefetchStats.inFlight).toBe(0);
    detach();
  });

  it('wires real @arcward/worldgen terrain height into all ground/height sampler passes while preserving TerrainPass resident height on hero-landmarks', () => {
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(1));
    link.onRing?.(spec);

    let capturedRimSpires: WorldgenHeightSampler | null = null;
    let capturedButterflies: WorldgenHeightSampler | null = null;
    let heroLandmarksCalls = 0;
    const terrainPass = {
      name: 'terrain',
      sampleResidentHeight: () => 42,
    } as unknown as RenderPass;
    const heroLandmarksPass = {
      name: 'hero-landmarks',
      setGroundSampler() {
        heroLandmarksCalls++;
      },
    } as unknown as RenderPass;
    const rimSpiresPass = {
      name: 'rim-spires',
      setGroundSampler(fn: WorldgenHeightSampler) {
        capturedRimSpires = fn;
      },
    } as unknown as RenderPass;
    const butterfliesPass = {
      name: 'meadow-butterflies',
      setHeightSampler(fn: WorldgenHeightSampler) {
        capturedButterflies = fn;
      },
    } as unknown as RenderPass;
    const throwingPass = {
      name: 'broken-sampler-taker',
      setGroundSampler() {
        throw new Error('boom');
      },
      setHeightSampler() {
        throw new Error('boom-h');
      },
    } as unknown as RenderPass;
    const errSpy = vi.spyOn(obs, 'error').mockImplementation(() => {});

    link.onPasses?.(
      [terrainPass, heroLandmarksPass, throwingPass, rimSpiresPass, butterfliesPass],
      spec,
    );
    // HeroLandmarksPass keeps its resident TerrainPass sampler (#3205) when TerrainPass is present.
    expect(heroLandmarksCalls).toBe(0);
    expect(capturedRimSpires).toBeTypeOf('function');
    expect(capturedButterflies).toBeTypeOf('function');
    expect(capturedRimSpires).toBe(capturedButterflies);
    expect(errSpy).toHaveBeenCalledTimes(2);

    // Without a TerrainPass providing sampleResidentHeight, hero-landmarks also gets wired cleanly.
    link.onPasses?.([heroLandmarksPass], spec);
    expect(heroLandmarksCalls).toBe(1);

    // 1. Default ring-v1: both 4-arg (ts0, sOffsetM, uM) and 3-arg (absS, uM) match baseHeightAt
    //    exactly, including negative/overflowing neighbor offsets (+/- 32 m) and wrap around C.
    const ringCtx = ringContext(spec);
    const groundFn = capturedRimSpires as unknown as WorldgenHeightSampler;
    const heightFn = capturedButterflies as unknown as WorldgenHeightSampler;
    const expectedRing = baseHeightAt(ringCtx, 12, 18.5, 420);
    expect(groundFn(spec, 12, 18.5, 420)).toBe(expectedRing);
    expect(heightFn(spec, 12 * 64 + 18.5, 420)).toBe(expectedRing);
    expect(groundFn(spec, 12, -32, 420)).toBe(baseHeightAt(ringCtx, 11, 32, 420));
    expect(heightFn(spec, -32, 420)).toBe(baseHeightAt(ringCtx, ringCtx.tilesAround0 - 1, 32, 420));

    // 2. Non-default pluggable generators match generator.heightAt bit-for-bit across both signatures.
    const badlandsSpec = { ...spec, generator: 'badlands-hoodoos-v1' as const };
    const badlandsCtx = ringContext(badlandsSpec);
    const badlandsGen = generatorForSpec(badlandsSpec);
    const expectedBadlands = badlandsGen.heightAt(badlandsCtx, 5, 24, -180);
    expect(groundFn(badlandsSpec, 5, 24, -180)).toBe(expectedBadlands);
    expect(heightFn(badlandsSpec, 5 * 64 + 24, -180)).toBe(expectedBadlands);

    const oneillSpec = {
      ...ringSpecFromName('island-three', presets.small).spec,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const oneillCtx = ringContext(oneillSpec);
    const oneillGen = generatorForSpec(oneillSpec);
    const expectedOneillLand = oneillGen.heightAt(oneillCtx, 4, 16, 0);
    expect(groundFn(oneillSpec, 4, 16, 0)).toBe(expectedOneillLand);
    expect(heightFn(oneillSpec, 4 * 64 + 16, 0)).toBe(expectedOneillLand);

    // 3. Invalid inputs return NaN safely without throwing.
    const standalone = createWorldgenHeightSampler();
    expect(Number.isNaN(standalone.sample(spec, Number.NaN, 0))).toBe(true);
    expect(Number.isNaN(standalone.sample(spec, 0, Number.NaN, 0))).toBe(true);
    standalone.reset();
    expect(standalone.sample(badlandsSpec, 5, 24, -180)).toBe(expectedBadlands);
  });

  it('dispatches patchOverview only when every overview taker supports it and isolates throwing takers (#5202)', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const link = linkWorldgen({ makePool: () => fakePool().pool });
    const patches = [{ x: 12, y: 4, rgb: [40, 180, 60] as const }];

    // No takers registered -> false.
    expect(link.patchOverview(patches)).toBe(false);

    // Mixed takers (one missing patchOverview) -> false, without calling the other taker.
    let patchedA = 0;
    const takerWithPatch = {
      name: 'sky',
      uploadOverview() {},
      patchOverview() {
        patchedA++;
        return true;
      },
    } as unknown as RenderPass;
    const takerWithoutPatch = {
      name: 'legacy-sky',
      uploadOverview() {},
    } as unknown as RenderPass;
    link.onPasses?.([takerWithPatch, takerWithoutPatch], spec);
    expect(link.patchOverview(patches)).toBe(false);
    expect(patchedA).toBe(0);

    // All takers implement patchOverview -> dispatches to every taker and returns true.
    let patchedB = 0;
    const secondWithPatch = {
      name: 'horizon-skirt',
      uploadOverview() {},
      patchOverview() {
        patchedB++;
        return true;
      },
    } as unknown as RenderPass;
    link.onPasses?.([takerWithPatch, secondWithPatch], spec);
    expect(link.patchOverview(patches)).toBe(true);
    expect(patchedA).toBe(1);
    expect(patchedB).toBe(1);

    // A throwing or declining taker returns false while still running remaining takers safely.
    const throwingTaker = {
      name: 'bad-sky',
      uploadOverview() {},
      patchOverview() {
        throw new Error('patch boom');
      },
    } as unknown as RenderPass;
    link.onPasses?.([throwingTaker, secondWithPatch], spec);
    expect(link.patchOverview(patches)).toBe(false);
    expect(patchedB).toBe(2);
  });
});

describe('linkWorldgen planted groves on the arch (#5133)', () => {
  it('re-uploads only the band a grove marks, and the plain band once the grove is gone', async () => {
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const k = ringKey(small);
    const ctx = ringContext(small);
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    const uploads: OverviewData[] = [];
    link.onInit?.(init(2));
    link.onRing?.(small);
    link.onPasses?.(
      [
        {
          name: 'sky',
          uploadOverview: (d: OverviewData) => uploads.push(d),
        } as unknown as RenderPass,
      ],
      small,
    );
    for (const s of f.sent.slice()) if (s.job.kind === 'genOverview') s.resolve(band(s.job));
    await Promise.resolve();
    await Promise.resolve();
    const plainBands = uploads.slice();
    expect(plainBands.length).toBe(2);

    // The best-fitting tree on a lattice, grown well past full size.
    let best: { p: Planting; score: number } | null = null;
    const trees = groveLineages(ctx).filter((l) => l.isTree);
    for (let i = 0; i < 120 && (!best || best.score < 0.95); i++) {
      const pos = {
        ts0: Math.floor(((i * 0.618034) % 1) * ctx.tilesAround0),
        s: 17,
        u: (((i * 0.3819) % 1) * 1.2 - 0.6) * ctx.halfWidthM,
      };
      for (const l of trees) {
        const score = groveFit(ctx, l, pos).score;
        if (!best || score > best.score) {
          best = { p: { id: `a${i}`, speciesIndex: l.speciesIndex, pos, plantedAtS: 0 }, score };
        }
      }
    }
    if (!best) throw new Error('no tree');

    uploads.length = 0;
    renderGroves.set({ ringKey: k, plantings: [best.p], ringTimeS: GROVE_FULL_S * 2 });
    expect(uploads.length).toBe(1);
    const marked = uploads[0] as OverviewData;
    const base = plainBands.find((b) => b.rows[0] === marked.rows[0]) as OverviewData;
    expect(marked).not.toBe(base);
    expect(base.albedo.every((v) => v === 0)).toBe(true);
    expect(marked.albedo.some((v) => v !== 0)).toBe(true);

    uploads.length = 0;
    renderGroves.set({ ringKey: k, plantings: [], ringTimeS: GROVE_FULL_S * 2 });
    expect(uploads).toEqual([base]);
    renderGroves.clear();
  });

  it('patches only changed/removed grove texels via safePatchOverview with zero full-band re-uploads (#5279)', async () => {
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const k = ringKey(small);
    const ctx = ringContext(small);
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    const uploads: OverviewData[] = [];
    const skyPatches: (readonly OverviewTexelPatch[])[] = [];
    const skirtPatches: (readonly OverviewTexelPatch[])[] = [];

    link.onInit?.(init(2));
    link.onRing?.(small);
    link.onPasses?.(
      [
        {
          name: 'sky',
          uploadOverview: (d: OverviewData) => uploads.push(d),
          patchOverview: (patches: readonly OverviewTexelPatch[]) => {
            skyPatches.push(patches);
            return true;
          },
        } as unknown as RenderPass,
        {
          name: 'horizon-skirt',
          uploadOverview: () => {},
          patchOverview: (patches: readonly OverviewTexelPatch[]) => {
            skirtPatches.push(patches);
            return true;
          },
        } as unknown as RenderPass,
      ],
      small,
    );
    // Give base bands non-zero RGB so restore-on-remove proves `before` restores base colour.
    for (const s of f.sent.slice()) {
      if (s.job.kind === 'genOverview') {
        const res = band(s.job);
        if (res.kind === 'overview') {
          for (let i = 0; i < res.data.albedo.length; i += 4) {
            res.data.albedo[i] = 140;
            res.data.albedo[i + 1] = 120;
            res.data.albedo[i + 2] = 90;
            res.data.albedo[i + 3] = 0;
          }
        }
        s.resolve(res);
      }
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(uploads.length).toBe(2);

    let best: { p: Planting; score: number } | null = null;
    const trees = groveLineages(ctx).filter((l) => l.isTree);
    for (let i = 0; i < 120 && (!best || best.score < 0.95); i++) {
      const pos = {
        ts0: Math.floor(((i * 0.618034) % 1) * ctx.tilesAround0),
        s: 17,
        u: (((i * 0.3819) % 1) * 1.2 - 0.6) * ctx.halfWidthM,
      };
      for (const l of trees) {
        const score = groveFit(ctx, l, pos).score;
        if (!best || score > best.score) {
          best = { p: { id: `p${i}`, speciesIndex: l.speciesIndex, pos, plantedAtS: 0 }, score };
        }
      }
    }
    if (!best) throw new Error('no tree');

    // 1. Planting a full-grown grove -> patches only changed texels, 0 full-band uploads.
    uploads.length = 0;
    skyPatches.length = 0;
    skirtPatches.length = 0;
    renderGroves.set({ ringKey: k, plantings: [best.p], ringTimeS: GROVE_FULL_S * 2 });
    expect(uploads.length).toBe(0);
    expect(skyPatches.length).toBe(1);
    expect(skirtPatches.length).toBe(1);
    const added = skyPatches[0] as readonly OverviewTexelPatch[];
    expect(added.length).toBeGreaterThan(0);
    expect(skirtPatches[0]).toEqual(added);
    for (const t of added) {
      expect(t.rgb).not.toEqual([140, 120, 90]);
    }

    // 2. Unchanged time tick -> 0 patchOverview calls and 0 uploadOverview calls.
    skyPatches.length = 0;
    skirtPatches.length = 0;
    renderGroves.set({ ringKey: k, plantings: [best.p], ringTimeS: GROVE_FULL_S * 3 });
    expect(uploads.length).toBe(0);
    expect(skyPatches.length).toBe(0);
    expect(skirtPatches.length).toBe(0);

    // 3. Removing the grove -> patches exact `before` RGB back, 0 full-band uploads.
    renderGroves.set({ ringKey: k, plantings: [], ringTimeS: GROVE_FULL_S * 3 });
    expect(uploads.length).toBe(0);
    expect(skyPatches.length).toBe(1);
    expect(skirtPatches.length).toBe(1);
    const restored = skyPatches[0] as readonly OverviewTexelPatch[];
    expect(restored.length).toBe(added.length);
    for (const t of restored) {
      expect(t.rgb).toEqual([140, 120, 90]);
    }

    // 4. Subsequent empty update -> 0 calls.
    skyPatches.length = 0;
    skirtPatches.length = 0;
    renderGroves.set({ ringKey: k, plantings: [], ringTimeS: GROVE_FULL_S * 4 });
    expect(uploads.length).toBe(0);
    expect(skyPatches.length).toBe(0);
    expect(skirtPatches.length).toBe(0);

    renderGroves.clear();
  });

  it('falls back to full-band upload when any taker declines patchOverview, then patches cleanly once accepted (#5279)', async () => {
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const k = ringKey(small);
    const ctx = ringContext(small);
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    const uploads: OverviewData[] = [];
    const skyPatches: (readonly OverviewTexelPatch[])[] = [];
    let skirtReady = false;

    link.onInit?.(init(2));
    link.onRing?.(small);
    link.onPasses?.(
      [
        {
          name: 'sky',
          uploadOverview: (d: OverviewData) => uploads.push(d),
          patchOverview: (patches: readonly OverviewTexelPatch[]) => {
            skyPatches.push(patches);
            return true;
          },
        } as unknown as RenderPass,
        {
          name: 'horizon-skirt',
          uploadOverview: () => {},
          patchOverview: () => skirtReady,
        } as unknown as RenderPass,
      ],
      small,
    );
    for (const s of f.sent.slice()) if (s.job.kind === 'genOverview') s.resolve(band(s.job));
    await Promise.resolve();
    await Promise.resolve();
    expect(uploads.length).toBe(2);

    let best: { p: Planting; score: number } | null = null;
    const trees = groveLineages(ctx).filter((l) => l.isTree);
    for (let i = 0; i < 120 && (!best || best.score < 0.95); i++) {
      const pos = {
        ts0: Math.floor(((i * 0.618034) % 1) * ctx.tilesAround0),
        s: 17,
        u: (((i * 0.3819) % 1) * 1.2 - 0.6) * ctx.halfWidthM,
      };
      for (const l of trees) {
        const score = groveFit(ctx, l, pos).score;
        if (!best || score > best.score) {
          best = { p: { id: `fb${i}`, speciesIndex: l.speciesIndex, pos, plantedAtS: 0 }, score };
        }
      }
    }
    if (!best) throw new Error('no tree');

    // Skirt declines -> falls back to full-band upload for the 1 affected band.
    uploads.length = 0;
    skyPatches.length = 0;
    renderGroves.set({ ringKey: k, plantings: [best.p], ringTimeS: GROVE_FULL_S * 2 });
    expect(skyPatches.length).toBe(1);
    expect(uploads.length).toBe(1);

    // Now skirt accepts -> removing the grove patches texels with 0 full-band uploads.
    skirtReady = true;
    uploads.length = 0;
    skyPatches.length = 0;
    renderGroves.set({ ringKey: k, plantings: [], ringTimeS: GROVE_FULL_S * 2 });
    expect(uploads.length).toBe(0);
    expect(skyPatches.length).toBe(1);
    expect((skyPatches[0] as readonly OverviewTexelPatch[]).length).toBeGreaterThan(0);

    renderGroves.clear();
  });

  it('tracks groves applied during initial band upload so removing them uses safePatchOverview (#5279)', async () => {
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const k = ringKey(small);
    const ctx = ringContext(small);
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    const uploads: OverviewData[] = [];
    const patches: (readonly OverviewTexelPatch[])[] = [];

    let best: { p: Planting; score: number } | null = null;
    const trees = groveLineages(ctx).filter((l) => l.isTree);
    for (let i = 0; i < 120 && (!best || best.score < 0.95); i++) {
      const pos = {
        ts0: Math.floor(((i * 0.618034) % 1) * ctx.tilesAround0),
        s: 17,
        u: (((i * 0.3819) % 1) * 1.2 - 0.6) * ctx.halfWidthM,
      };
      for (const l of trees) {
        const score = groveFit(ctx, l, pos).score;
        if (!best || score > best.score) {
          best = { p: { id: `init${i}`, speciesIndex: l.speciesIndex, pos, plantedAtS: 0 }, score };
        }
      }
    }
    if (!best) throw new Error('no tree');

    // Grove already exists before overview bands arrive.
    renderGroves.set({ ringKey: k, plantings: [best.p], ringTimeS: GROVE_FULL_S * 2 });
    link.onInit?.(init(2));
    link.onRing?.(small);
    link.onPasses?.(
      [
        {
          name: 'sky',
          uploadOverview: (d: OverviewData) => uploads.push(d),
          patchOverview: (list: readonly OverviewTexelPatch[]) => {
            patches.push(list);
            return true;
          },
        } as unknown as RenderPass,
      ],
      small,
    );
    for (const s of f.sent.slice()) {
      if (s.job.kind === 'genOverview') {
        const res = band(s.job);
        if (res.kind === 'overview') {
          for (let i = 0; i < res.data.albedo.length; i += 4) {
            res.data.albedo[i] = 100;
            res.data.albedo[i + 1] = 110;
            res.data.albedo[i + 2] = 120;
            res.data.albedo[i + 3] = 0;
          }
        }
        s.resolve(res);
      }
    }
    await Promise.resolve();
    await Promise.resolve();
    expect(uploads.length).toBe(2);

    // Removing the pre-existing grove patches exact base RGB back with 0 full-band uploads.
    uploads.length = 0;
    patches.length = 0;
    renderGroves.set({ ringKey: k, plantings: [], ringTimeS: GROVE_FULL_S * 2 });
    expect(uploads.length).toBe(0);
    expect(patches.length).toBe(1);
    const restored = patches[0] as readonly OverviewTexelPatch[];
    expect(restored.length).toBeGreaterThan(0);
    for (const t of restored) {
      expect(t.rgb).toEqual([100, 110, 120]);
    }
    renderGroves.clear();
  });

  it('pushes ring FloraGrammar palettes and RingProvinceMutation to passes on non-canonical rings while preserving canonical amber-hollow (#6342)', async () => {
    const amber = ringSpecFromName('amber-hollow', presets.small).spec;
    const alien = ringSpecFromName('crimson-orbit', presets.small).spec;
    const floraCalls: Array<readonly unknown[] | Record<string, unknown> | null> = [];
    const surfaceCalls: Array<{
      styleOrId: string | undefined;
      opts: { mutation?: unknown; provinceMutations?: boolean } | undefined;
    }> = [];
    const groundCoverCalls: Array<{
      grammars: readonly unknown[] | null;
      mutation: unknown;
      provinceStyleId: string | undefined;
    }> = [];
    const treesPass = {
      name: 'trees',
      setFloraGrammars(g: readonly unknown[] | Record<string, unknown> | null) {
        floraCalls.push(g);
      },
    } as unknown as RenderPass;
    const terrainPass = {
      name: 'terrain',
      setSurfaceProvince(
        styleOrId?: string,
        opts?: { mutation?: unknown; provinceMutations?: boolean },
      ) {
        surfaceCalls.push({ styleOrId, opts });
      },
    } as unknown as RenderPass;
    const groundCoverPass = {
      name: 'groundcover',
      setBiospherePalette(
        grammars: readonly unknown[] | null,
        mutation?: unknown,
        provinceStyleId?: string,
      ) {
        groundCoverCalls.push({ grammars, mutation, provinceStyleId });
      },
    } as unknown as RenderPass;

    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool });
    link.onInit?.(init(1));
    link.onPasses?.([treesPass, terrainPass, groundCoverPass], amber);
    link.onRing?.(amber);

    expect(floraCalls.at(-1)).toBeNull();
    expect(groundCoverCalls.at(-1)).toEqual({
      grammars: null,
      mutation: null,
      provinceStyleId: undefined,
    });
    expect(surfaceCalls.at(-1)).toEqual({
      styleOrId: undefined,
      opts: { mutation: null },
    });

    // Non-canonical ring activates ring-seeded FloraGrammar palettes + mutated 19-layer PBR province + GroundCoverPass palette (#6609).
    floraCalls.length = 0;
    surfaceCalls.length = 0;
    groundCoverCalls.length = 0;
    link.onRing?.(alien);
    expect(floraCalls).toHaveLength(1);
    const grammars = floraCalls[0] as ReadonlyArray<{ archetype: string; frondCardId: string }>;
    expect(grammars.length).toBeGreaterThan(0);
    expect(groundCoverCalls).toHaveLength(1);
    expect(groundCoverCalls[0]?.grammars).toBe(grammars);
    expect(groundCoverCalls[0]?.mutation).not.toBeNull();
    expect(typeof groundCoverCalls[0]?.provinceStyleId).toBe('string');
    expect(surfaceCalls).toHaveLength(1);
    expect(typeof surfaceCalls[0]?.styleOrId).toBe('string');
    expect(surfaceCalls[0]?.opts?.provinceMutations).toBe(true);
    expect(surfaceCalls[0]?.opts?.mutation).not.toBeNull();

    // Device recovery / onPasses re-attachment pushes the same cached alien profile immediately.
    floraCalls.length = 0;
    surfaceCalls.length = 0;
    groundCoverCalls.length = 0;
    link.onPasses?.([treesPass, terrainPass, groundCoverPass], alien);
    expect(floraCalls[0]).toBe(grammars);
    expect(groundCoverCalls[0]?.grammars).toBe(grammars);
    expect(surfaceCalls[0]?.opts?.provinceMutations).toBe(true);

    // Switching back to canonical amber-hollow resets cleanly to defaults.
    floraCalls.length = 0;
    surfaceCalls.length = 0;
    groundCoverCalls.length = 0;
    link.onRing?.(amber);
    expect(floraCalls.at(-1)).toBeNull();
    expect(groundCoverCalls.at(-1)).toEqual({
      grammars: null,
      mutation: null,
      provinceStyleId: undefined,
    });
    expect(surfaceCalls.at(-1)).toEqual({ styleOrId: undefined, opts: { mutation: null } });

    // ?flags=tree-of-life enables biosphere + province mutations on amber-hollow; ?flags=no-province-mutations suppresses mutations.
    floraCalls.length = 0;
    surfaceCalls.length = 0;
    groundCoverCalls.length = 0;
    link.onInit?.({ ...init(1), flags: ['tree-of-life'] } as unknown as RenderInit);
    expect(floraCalls.at(-1)).not.toBeNull();
    expect(groundCoverCalls.at(-1)?.grammars).not.toBeNull();
    expect(groundCoverCalls.at(-1)?.mutation).not.toBeNull();
    expect(surfaceCalls.at(-1)?.opts?.provinceMutations).toBe(true);

    floraCalls.length = 0;
    surfaceCalls.length = 0;
    groundCoverCalls.length = 0;
    link.onInit?.({
      ...init(1),
      flags: ['tree-of-life', 'no-province-mutations'],
    } as unknown as RenderInit);
    expect(floraCalls.at(-1)).not.toBeNull();
    expect(groundCoverCalls.at(-1)?.grammars).not.toBeNull();
    expect(groundCoverCalls.at(-1)?.mutation).toBeNull();
    expect(surfaceCalls.at(-1)?.opts).toEqual({ mutation: null, provinceMutations: false });
  });

  it('dispatches genOverview immediately on setRing before onPasses when sky flags are present and uploads completed bands on Frame 1 without duplicate jobs (#6358)', async () => {
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool, opfsCache: null });
    const uploads: OverviewData[] = [];
    const skirtUploads: OverviewData[] = [];
    const pools: unknown[] = [];
    const skyPass = (out: OverviewData[]) =>
      ({ name: 'sky', uploadOverview: (d: OverviewData) => out.push(d) }) as unknown as RenderPass;

    link.onInit?.({ ...init(2), flags: ['atmo-hifi'] } as unknown as RenderInit);
    link.onRing?.(spec);

    // Overview generation begins immediately during GPU/shader setup before onPasses fires.
    expect(f.log).toEqual(['broadcast:setRing', 'submit:genOverview', 'submit:genOverview']);
    const earlyJobs = f.sent.filter((s) => s.job.kind === 'genOverview');
    expect(earlyJobs).toHaveLength(2);

    // First band completes before onPasses arrives; second band finishes afterwards.
    earlyJobs[0]?.resolve(band(earlyJobs[0].job));
    await Promise.resolve();
    await Promise.resolve();
    expect(uploads).toHaveLength(0);
    expect(link.overviewBands).toBe(1);

    const terrain = {
      name: 'terrain',
      setJobPool: (p: unknown) => pools.push(p),
    } as unknown as RenderPass;
    link.onPasses?.([skyPass(uploads), terrain], spec);
    expect(pools).toEqual([f.pool]);
    // Completed band uploads immediately on Frame 1 with zero duplicate genOverview submissions.
    expect(uploads).toHaveLength(1);
    expect(f.sent.filter((s) => s.job.kind === 'genOverview')).toHaveLength(2);

    earlyJobs[1]?.resolve(band(earlyJobs[1].job));
    await Promise.resolve();
    await Promise.resolve();
    expect(uploads).toHaveLength(2);
    expect(link.overviewBands).toBe(2);

    // Subsequent onPasses (e.g. Stage-2 skirt mount or device recovery) replays all bands with 0 duplicates.
    link.onPasses?.([skyPass(uploads), skyPass(skirtUploads), terrain], spec);
    expect(skirtUploads).toHaveLength(2);
    expect(f.sent.filter((s) => s.job.kind === 'genOverview')).toHaveLength(2);
  });

  it('starts early genOverview when onRing arrives before onInit with sky flags (#6358)', () => {
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool, opfsCache: null });
    link.onRing?.(spec);
    expect(f.sent).toEqual([]);

    link.onInit?.({ ...init(2), flags: ['render-sky'] } as unknown as RenderInit);
    expect(f.log).toEqual(['broadcast:setRing', 'submit:genOverview', 'submit:genOverview']);
    expect(f.sent.every((s) => s.job.kind === 'genOverview')).toBe(true);
  });

  it('cancels stale early genOverview jobs on ring switch before onPasses (#6358)', async () => {
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool, opfsCache: null });
    const ringA = ringSpecFromName('amber-hollow', presets.bishop).spec;
    const ringB = ringSpecFromName('crimson-orbit', presets.small).spec;
    const uploads: OverviewData[] = [];
    const skyPass = {
      name: 'sky',
      uploadOverview: (d: OverviewData) => uploads.push(d),
    } as unknown as RenderPass;

    link.onInit?.({ ...init(2), flags: ['atmo-hifi'] } as unknown as RenderInit);
    link.onRing?.(ringA);
    const jobsA = f.sent.slice();
    expect(jobsA).toHaveLength(2);

    link.onRing?.(ringB);
    expect(f.cancelled).toEqual([0, 1]);
    const jobsB = f.sent.slice(2);
    expect(jobsB).toHaveLength(2);

    // Late answer from ringA is ignored; ringB bands upload on onPasses.
    jobsA[0]?.resolve(band(jobsA[0].job));
    for (const j of jobsB) j.resolve(band(j.job));
    await Promise.resolve();
    await Promise.resolve();

    link.onPasses?.([skyPass], ringB);
    expect(uploads).toHaveLength(2);
    for (const u of uploads) expect(u.ringKey).toBe(ringKey(ringB));
  });

  it('suppresses early overview without sky flags and cancels early jobs if onPasses has zero overview takers (#6358)', () => {
    const f = fakePool();
    const link = linkWorldgen({ makePool: () => f.pool, opfsCache: null });
    link.onInit?.({ ...init(2), flags: ['terrain'] } as unknown as RenderInit);
    link.onRing?.(spec);
    expect(f.sent).toEqual([]);

    link.onInit?.({ ...init(2), flags: ['atmo-hifi'] } as unknown as RenderInit);
    link.onRing?.(spec);
    expect(f.sent).toHaveLength(2);

    link.onPasses?.([{ name: 'terrain', setJobPool() {} } as unknown as RenderPass], spec);
    expect(f.cancelled).toEqual([0, 1]);
    expect(link.overviewBands).toBe(0);
  });
});
