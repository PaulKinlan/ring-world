// The water service (design 35, "The water query"; task worldgen-water-carve): what water
// is at any place, as generated. Sim, survey, audio and life ask a `Water`, never worldgen.
import { WATER_KIND_IDS, type Water, type WaterKind, type WaterSample } from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import { groundAndWaterAt } from '../terrain/layers.ts';
import { emptyWaterInfo } from './carve/valley.ts';

const KIND_BY_ID: readonly WaterKind[] = (() => {
  const out: WaterKind[] = [];
  for (const [k, id] of Object.entries(WATER_KIND_IDS)) out[id] = k as WaterKind;
  return out;
})();

/**
 * A `Water` for one ring. `waterAt(ts0, s, u)` places as `Ground.heightAt` does. Depth is
 * measured from the carved ground (`Ground.heightAt` at the same place) to the surface.
 * For `'none'`, `surfaceM` is not meaningful (NaN).
 */
export function createWater(ctx: RingContext): Water {
  if (!ctx || typeof ctx !== 'object' || Array.isArray(ctx)) {
    throw new RangeError('createWater: invalid RingContext');
  }
  const info = emptyWaterInfo();
  const dry = (): WaterSample => ({
    kind: 'none',
    surfaceM: Number.NaN,
    depthM: 0,
    flowS: 0,
    flowU: 0,
  });
  return {
    waterAt(ts0: number, s: number, u: number): WaterSample {
      if (!Number.isFinite(ts0) || !Number.isFinite(s) || !Number.isFinite(u)) return dry();
      const ground = groundAndWaterAt(ctx, ts0, s, u, info);
      const kind = KIND_BY_ID[info.kind] ?? 'none';
      if (kind === 'none' || !Number.isFinite(ground) || !Number.isFinite(info.surfaceM)) {
        return dry();
      }
      const depth = Math.max(0, info.surfaceM - ground);
      const flowS = Number.isFinite(info.flowS) ? info.flowS : 0;
      const flowU = Number.isFinite(info.flowU) ? info.flowU : 0;
      return {
        kind,
        surfaceM: info.surfaceM === 0 ? 0 : info.surfaceM,
        depthM: depth === 0 ? 0 : depth,
        flowS: flowS === 0 ? 0 : flowS,
        flowU: flowU === 0 ? 0 : flowU,
      };
    },
  };
}
