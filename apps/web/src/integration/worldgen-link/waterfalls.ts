import type { GenJob, RingKey, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorldgen, WorldgenSource } from '../worldgen-lazy.ts';
import {
  type CachedWaterfallFeature,
  type CachedWaterfallProvince,
  type GenPool,
  WATERFALL_KIND_DRY_CASCADE,
  WATERFALL_KIND_RIM_CASCADE,
  WATERFALLS_IN_FLIGHT,
  WATERFALLS_MAX_PROVINCES,
  WATERFALLS_NETWORK_PRIORITY,
  WATERFALLS_PROVINCE_WINDOW,
  type WaterfallsFeatureTaker,
} from './types.ts';

// D8 flow directions matching `packages/worldgen/src/water/network/tree.ts` (`DOWN_DI`, `DOWN_DJ`).
const WATERFALL_DOWN_DI = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const WATERFALL_DOWN_DJ = [0, 1, 1, 1, 0, -1, -1, -1] as const;
const WATERFALL_PACKED_HEADER_BYTES = 64;
const WATERFALL_FEATURE_COUNT_OFFSET = 44;
const WATERFALL_PROVINCE_ID_OFFSET = 4;

function extractPackedWaterfallProvince(
  unpackNetwork: RenderWorldgen['unpackNetwork'],
  buf: ArrayBuffer,
  fallbackProvinceId: number,
): CachedWaterfallProvince | null {
  if (buf.byteLength < WATERFALL_PACKED_HEADER_BYTES) return null;
  const view = new DataView(buf);
  const featureCount = view.getUint32(WATERFALL_FEATURE_COUNT_OFFSET, true);
  if (featureCount === 0) {
    return {
      provinceId: view.getUint32(WATERFALL_PROVINCE_ID_OFFSET, true),
      originS: 0,
      originU: 0,
      cellM: 0,
      features: [],
    };
  }
  const net = unpackNetwork(buf);
  const n = net.nx * net.ny;
  const features: CachedWaterfallFeature[] = new Array(net.features.length);
  for (let i = 0; i < net.features.length; i++) {
    const f = net.features[i];
    if (!f) continue;
    const c = f.cell;
    let lipH: number | null = null;
    let flowDirS = 0;
    let flowDirU = 0;
    let hasFlowDir = false;
    if (c >= 0 && c < n) {
      const dir = net.down[c] ?? 255;
      let downCell = -1;
      if (dir < 8) {
        const di = WATERFALL_DOWN_DI[dir] as number;
        const dj = WATERFALL_DOWN_DJ[dir] as number;
        flowDirS = di;
        flowDirU = dj;
        hasFlowDir = true;
        const cx = (c % net.nx) + di;
        const cy = Math.floor(c / net.nx) + dj;
        if (cx >= 0 && cx < net.nx && cy >= 0 && cy < net.ny) {
          downCell = cy * net.nx + cx;
        }
      }
      const isRim = f.kind === WATERFALL_KIND_RIM_CASCADE || f.kind === WATERFALL_KIND_DRY_CASCADE;
      const groundH = net.groundM[c] as number;
      if (isRim) {
        if (Number.isFinite(groundH)) lipH = groundH + f.dropM;
      } else {
        const downLevel = downCell >= 0 ? (net.levelM[downCell] as number) : Number.NaN;
        const cellLevel = net.levelM[c] as number;
        const footH = Number.isFinite(downLevel)
          ? downLevel
          : Number.isFinite(cellLevel)
            ? cellLevel
            : groundH;
        if (Number.isFinite(footH)) lipH = footH + f.dropM;
      }
    }
    features[i] = {
      kind: f.kind,
      cell: f.cell,
      sRelM: f.sRelM,
      uRelM: f.uRelM,
      dropM: f.dropM,
      dischargeM3s: f.dischargeM3s,
      lipH,
      flowDirS,
      flowDirU,
      hasFlowDir,
    };
  }
  return {
    provinceId: Number.isFinite(net.provinceId) ? net.provinceId : fallbackProvinceId,
    originS: net.originS,
    originU: net.originU,
    cellM: net.cellM,
    features,
  };
}

interface WaterfallsStreamerHost {
  getPool(): GenPool | null;
  getSpec(): RingSpec | null;
  getKey(): RingKey | null;
  getTakers(): readonly WaterfallsFeatureTaker[];
  resolveFocusS(spec: RingSpec): number;
  readonly wgSource: WorldgenSource;
  withWorldgen(fn: (wg: RenderWorldgen) => void): void;
  onNetworkBuffer(ringKey: RingKey, provinceId: number, data: ArrayBuffer): void;
}

interface WaterfallsStreamer {
  syncFocus(): void;
  cancelJobs(): void;
  stop(clearTakers: boolean): void;
  replayToTakers(spec: RingSpec, takers: readonly WaterfallsFeatureTaker[]): void;
}

/** Streams nearby province water networks to `WaterfallsPass` takers around camera focus. */
export function createWaterfallsStreamer(host: WaterfallsStreamerHost): WaterfallsStreamer {
  const waterfallsLoaded = new Map<number, CachedWaterfallProvince>();
  const waterfallsPending = new Map<number, number>();
  let waterfallsQueue: number[] = [];
  let waterfallsFocusCol = -1;
  let waterfallsGen = 0;

  const pushWaterfallProvinceToTakers = (
    targetSpec: RingSpec,
    entry: CachedWaterfallProvince,
    takers: readonly WaterfallsFeatureTaker[],
  ): void => {
    if (entry.features.length === 0 || takers.length === 0) return;
    const opts = {
      provinceId: entry.provinceId,
      originS: entry.originS,
      originU: entry.originU,
      ringCircumferenceM: targetSpec.circumferenceM,
      halfWidthM: targetSpec.widthM * 0.5,
      cellM: entry.cellM,
      features: entry.features,
      resolveLipH: (_ts0: number, _s: number, _u: number, feat: CachedWaterfallFeature): number => {
        if (feat.lipH !== null && Number.isFinite(feat.lipH)) return feat.lipH;
        const isRim =
          feat.kind === WATERFALL_KIND_RIM_CASCADE || feat.kind === WATERFALL_KIND_DRY_CASCADE;
        return isRim ? 2600 + feat.dropM : Math.max(feat.dropM + 2, feat.dropM * 1.1);
      },
      resolveFlowDir: (
        _ts0: number,
        _s: number,
        u: number,
        feat: CachedWaterfallFeature,
      ): readonly [number, number] => {
        if (feat.hasFlowDir) return [feat.flowDirS, feat.flowDirU];
        const signU = u === 0 ? 1 : -Math.sign(u);
        return [0.85, signU * 0.52];
      },
    };
    for (const wf of takers) {
      try {
        wf.upsertProvinceFeatures(opts);
      } catch (err) {
        obs.error(err, { kind: 'render.waterfalls.upsert' });
      }
    }
  };

  const cacheWaterfallProvince = (targetSpec: RingSpec, entry: CachedWaterfallProvince): void => {
    waterfallsLoaded.delete(entry.provinceId);
    waterfallsLoaded.set(entry.provinceId, entry);
    pushWaterfallProvinceToTakers(targetSpec, entry, host.getTakers());
    while (waterfallsLoaded.size > WATERFALLS_MAX_PROVINCES) {
      const oldest = waterfallsLoaded.keys().next().value;
      if (oldest === undefined) break;
      waterfallsLoaded.delete(oldest);
      for (const wf of host.getTakers()) {
        try {
          wf.removeProvinceFeatures?.(oldest);
        } catch (err) {
          obs.error(err, { kind: 'render.waterfalls.remove' });
        }
      }
    }
  };

  const cancelJobs = (): void => {
    waterfallsGen++;
    const pool = host.getPool();
    if (pool) {
      for (const id of waterfallsPending.values()) pool.cancel(id);
    }
    waterfallsPending.clear();
    waterfallsQueue = [];
    waterfallsFocusCol = -1;
  };

  const stop = (clearTakers: boolean): void => {
    cancelJobs();
    waterfallsLoaded.clear();
    if (clearTakers) {
      for (const wf of host.getTakers()) {
        try {
          wf.clearFeatures?.();
        } catch (err) {
          obs.error(err, { kind: 'render.waterfalls.clear' });
        }
      }
    }
  };

  const pumpWaterfalls = (): void => {
    const pool = host.getPool();
    const spec = host.getSpec();
    const key = host.getKey();
    const takers = host.getTakers();
    if (!pool || !spec || !key || takers.length === 0) return;
    const gen = waterfallsGen;
    const k = key;
    const activeSpec = spec;
    while (waterfallsPending.size < WATERFALLS_IN_FLIGHT && waterfallsQueue.length > 0) {
      const provinceId = waterfallsQueue.shift() as number;
      if (waterfallsLoaded.has(provinceId) || waterfallsPending.has(provinceId)) continue;
      const job: GenJob = { kind: 'genWaterNetwork', ringKey: k, provinceId };
      const { id, result } = pool.submit(job, WATERFALLS_NETWORK_PRIORITY);
      waterfallsPending.set(provinceId, id);
      result.then(
        (res) => {
          if (gen !== waterfallsGen || host.getKey() !== k) return;
          waterfallsPending.delete(provinceId);
          if (res.kind !== 'waterNetwork') {
            obs.error(new Error(`unexpected genWaterNetwork result kind: ${res.kind}`), {
              kind: 'render.waterfalls.network',
            });
            pumpWaterfalls();
            return;
          }
          try {
            const wg = host.wgSource.now();
            const parsed = wg
              ? extractPackedWaterfallProvince(wg.unpackNetwork, res.data, provinceId)
              : null;
            if (parsed) cacheWaterfallProvince(activeSpec, parsed);
          } catch (err) {
            obs.error(err, { kind: 'render.waterfalls.unpack' });
          }
          host.onNetworkBuffer(k, provinceId, res.data);
          pumpWaterfalls();
        },
        (err) => {
          if (gen !== waterfallsGen) return;
          waterfallsPending.delete(provinceId);
          obs.error(err, { kind: 'render.waterfalls.network' });
          pumpWaterfalls();
        },
      );
    }
  };

  const syncFocus = (): void => {
    const pool = host.getPool();
    const spec = host.getSpec();
    const key = host.getKey();
    if (!pool || !spec || !key || host.getTakers().length === 0) return;
    const wg = host.wgSource.now();
    if (!wg) {
      host.withWorldgen(syncFocus);
      return;
    }
    const focusS = host.resolveFocusS(spec);
    const startCol = wg.overviewStartColumn(spec, focusS);
    if (startCol === waterfallsFocusCol) return;
    waterfallsFocusCol = startCol;
    const total = wg.overviewProvinceCount(spec);
    const windowCount = Math.min(total, WATERFALLS_PROVINCE_WINDOW);
    const nextQueue: number[] = [];
    for (let i = 0; i < windowCount; i++) {
      const provinceId = wg.overviewProvinceAt(spec, startCol, i);
      const existing = waterfallsLoaded.get(provinceId);
      if (existing) {
        // Refresh LRU position so currently nearby provinces stay resident.
        waterfallsLoaded.delete(provinceId);
        waterfallsLoaded.set(provinceId, existing);
        continue;
      }
      if (!waterfallsPending.has(provinceId)) {
        nextQueue.push(provinceId);
      }
    }
    waterfallsQueue = nextQueue;
    pumpWaterfalls();
  };

  return {
    syncFocus,
    cancelJobs,
    stop,
    replayToTakers(targetSpec, takers): void {
      for (const entry of waterfallsLoaded.values()) {
        pushWaterfallProvinceToTakers(targetSpec, entry, takers);
      }
      waterfallsFocusCol = -1;
      syncFocus();
    },
  };
}
