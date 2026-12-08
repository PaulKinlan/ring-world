// The render worker's link to the worldgen workers (task m1-integration, issue #148).
// `@arcward/render` may not import `@arcward/worldgen`, so the page does the wiring:
// the render worker entry passes these hooks to `startRenderWorker`.
//
// - `init` carries one job port per worldgen worker: they become one JobPool.
// - Every `setRing` is broadcast to the pool before any job for that ring is sent.
// - Passes that take a pool (`setJobPool`, the terrain pass) get it.
// - The sky pass (`uploadOverview`) gets the real overview map: `genOverview` jobs split
//   into row bands over the pool, kept per ring so a device recovery can upload them again.
//   It is asked for only once a pass that takes it exists, so a page without the sky
//   spends no worldgen time on it.
// - Inland water on the arch (decision 2026-12-08-overview-inland-water): once the bands are
//   in, every province's river network is asked for at a priority below every tile, a few at
//   a time, and its lakes and great rivers are stamped onto the bands, which are uploaded
//   again at most every INLAND_WATER_FLUSH_MS.
import {
  type GenBroadcast,
  type GenJob,
  type GenResult,
  type OverviewData,
  PROTOCOL_VERSION,
  type RenderInit,
  type RenderPass,
  type RingKey,
  type RingSpec,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import { JobPool } from '@arcward/transport';
import {
  addNetworkToOverview,
  applyInlandWater,
  createOverviewInlandWater,
  type OverviewInlandWater,
  overviewProvinceOrder,
  overviewSize,
  type RingContext,
  ringContext,
  splitOverviewRows,
  unpackNetwork,
} from '@arcward/worldgen';

/** Jobs each worldgen worker may hold at once (as in the terrain workbench). */
export const MAX_IN_FLIGHT_PER_WORKER = 2;
/** Overview bands run before any tile: the arch is the first thing a player looks at. */
export const OVERVIEW_PRIORITY = -1e9;
/** River networks for the arch's inland water run after every tile. */
export const INLAND_WATER_PRIORITY = 1e15;
/** Network jobs for the arch kept in the pool at once, so tiles are never queued behind many. */
export const INLAND_WATER_IN_FLIGHT = 4;
/** Least time between uploads of bands that inland water changed. */
export const INLAND_WATER_FLUSH_MS = 2000;

/** What the link needs from a job pool; JobPool<GenJob, GenResult> fits. */
export interface GenPool {
  submit(job: GenJob, priority: number): { id: number; result: Promise<GenResult> };
  reprioritise(id: number, priority: number): void;
  cancel(id: number): void;
  broadcast(msg: GenBroadcast): void;
}

interface JobPoolTaker {
  setJobPool(pool: GenPool | null): void;
}
interface OverviewTaker {
  uploadOverview(data: OverviewData): void;
}

const takesPool = (p: RenderPass): p is RenderPass & JobPoolTaker =>
  typeof (p as Partial<JobPoolTaker>).setJobPool === 'function';
const takesOverview = (p: RenderPass): p is RenderPass & OverviewTaker =>
  typeof (p as Partial<OverviewTaker>).uploadOverview === 'function';

export interface WorldgenLink extends RenderWorkerHooks {
  /** The pool, once `init` has arrived with at least one worldgen port. */
  readonly pool: GenPool | null;
  /** Overview bands received for the current ring. */
  readonly overviewBands: number;
  /** Province networks added to the current ring's inland water, and how many there are. */
  readonly inlandWater: { added: number; total: number };
}

export interface WorldgenLinkOptions {
  /** For tests: make the pool from the ports. */
  makePool?: (ports: MessagePort[]) => GenPool;
}

export function linkWorldgen(opts: WorldgenLinkOptions = {}): WorldgenLink {
  const makePool =
    opts.makePool ??
    ((ports) =>
      new JobPool<GenJob, GenResult>(ports, { maxInFlightPerWorker: MAX_IN_FLIGHT_PER_WORKER }));
  let pool: GenPool | null = null;
  let workers = 0;
  let spec: RingSpec | null = null;
  let key: RingKey | null = null;
  let bands: OverviewData[] = [];
  /** The ring the current overview jobs (or bands) are for. */
  let requested: RingKey | null = null;
  let pending: number[] = [];
  let sky: OverviewTaker | null = null;
  let inland: OverviewInlandWater | null = null;
  let inlandOrder: number[] = [];
  let inlandNext = 0;
  let inlandPending: number[] = [];
  let inlandDirty = false;
  let inlandTimer: ReturnType<typeof setTimeout> | null = null;
  let inlandT0 = 0;
  /** Bumped on every start and stop, so answers for an older run are dropped. */
  let inlandGen = 0;

  const stopInland = (): void => {
    inlandGen++;
    if (pool) for (const id of inlandPending) pool.cancel(id);
    inlandPending = [];
    if (inlandTimer !== null) clearTimeout(inlandTimer);
    inlandTimer = null;
    inland = null;
    inlandOrder = [];
    inlandNext = 0;
    inlandDirty = false;
  };

  const flushInland = (): void => {
    inlandTimer = null;
    if (!inland || !inlandDirty) return;
    inlandDirty = false;
    for (const b of bands) if (applyInlandWater(inland, b)) sky?.uploadOverview(b);
  };

  const pumpInland = (ctx: RingContext, k: RingKey): void => {
    if (!pool || !inland) return;
    const gen = inlandGen;
    while (inlandPending.length < INLAND_WATER_IN_FLIGHT && inlandNext < inlandOrder.length) {
      const provinceId = inlandOrder[inlandNext] as number;
      const job: GenJob = { kind: 'genWaterNetwork', ringKey: k, provinceId };
      const { id, result } = pool.submit(job, INLAND_WATER_PRIORITY + inlandNext);
      inlandNext++;
      inlandPending.push(id);
      result.then(
        (res) => {
          if (gen !== inlandGen || !inland || res.kind !== 'waterNetwork') return;
          inlandPending = inlandPending.filter((p) => p !== id);
          if (addNetworkToOverview(ctx, inland, unpackNetwork(res.data))) {
            inlandDirty = true;
            inlandTimer ??= setTimeout(flushInland, INLAND_WATER_FLUSH_MS);
          }
          if (inland.added.size === inlandOrder.length) {
            obs.event('worldgen.overview-inland-water', {
              provinces: inlandOrder.length,
              ms: Math.round(performance.now() - inlandT0),
            });
          }
          pumpInland(ctx, k);
        },
        (e) => {
          if (gen !== inlandGen) return;
          inlandPending = inlandPending.filter((p) => p !== id);
          obs.error(e, { kind: 'worldgen.overview-inland-water' });
          pumpInland(ctx, k);
        },
      );
    }
  };
  const startInland = (s: RingSpec, k: RingKey, width: number, height: number): void => {
    stopInland();
    const ctx = ringContext(s);
    inland = createOverviewInlandWater(ctx, width, height);
    inlandOrder = overviewProvinceOrder(ctx, 0);
    inlandT0 = performance.now();
    pumpInland(ctx, k);
  };

  const requestOverview = (s: RingSpec, k: RingKey): void => {
    if (!pool || requested === k) return;
    for (const id of pending) pool.cancel(id);
    pending = [];
    bands = [];
    stopInland();
    requested = k;
    const [width, height] = overviewSize(s);
    const t0 = performance.now();
    const rows = splitOverviewRows(height, Math.max(1, workers));
    let left = rows.length;
    for (const r of rows) {
      const job: GenJob = { kind: 'genOverview', ringKey: k, width, height, rows: r };
      const { id, result } = pool.submit(job, OVERVIEW_PRIORITY);
      pending.push(id);
      result.then(
        (res) => {
          if (key !== k || res.kind !== 'overview') return;
          bands.push(res.data);
          if (inland) applyInlandWater(inland, res.data);
          sky?.uploadOverview(res.data);
          if (--left === 0) {
            pending = [];
            startInland(s, k, width, height);
            obs.event('worldgen.overview', {
              ms: Math.round(performance.now() - t0),
              width,
              height,
              bands: rows.length,
            });
          }
        },
        (e) => {
          if (key === k) obs.error(e, { kind: 'worldgen.overview' });
        },
      );
    }
  };

  const setRing = (s: RingSpec): void => {
    spec = s;
    key = ringKey(s);
    if (!pool) return;
    pool.broadcast({ v: PROTOCOL_VERSION, type: 'setRing', spec: s });
    if (sky) requestOverview(s, key);
    else if (requested !== key) {
      // Not wanted yet: drop the old ring's jobs and bands; onPasses asks when a sky exists.
      for (const id of pending) pool.cancel(id);
      pending = [];
      bands = [];
      stopInland();
      requested = null;
    }
  };

  return {
    get pool() {
      return pool;
    },
    get overviewBands() {
      return bands.length;
    },
    get inlandWater() {
      return { added: inland?.added.size ?? 0, total: inlandOrder.length };
    },
    onInit(init: RenderInit) {
      if (init.worldgen.length === 0) return;
      workers = init.worldgen.length;
      pool = makePool(init.worldgen);
      if (spec) setRing(spec);
    },
    onRing(s: RingSpec) {
      setRing(s);
    },
    onPasses(passes: readonly RenderPass[]) {
      sky = null;
      for (const p of passes) {
        if (takesPool(p)) p.setJobPool(pool);
        if (takesOverview(p)) sky = p;
      }
      // A new set of passes (first ring, or after a device recovery) starts with the
      // stand-in map: give it every band that has already arrived.
      if (!sky) return;
      for (const b of bands) sky.uploadOverview(b);
      if (spec && key) requestOverview(spec, key);
    },
  };
}
