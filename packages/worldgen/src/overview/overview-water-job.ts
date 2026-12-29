import type { GenJob, RingKey } from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import type { WaterNetwork } from '../water/network/tree.ts';
import { visitWaterOverlaps } from './visit-water-overlaps.ts';
import { waterOverlapWriter } from './water-overlaps.ts';

/** Worldgen owns the opaque water reply layout. Only overview callers request the sparse format. */
export function overviewWaterJob(ringKey: RingKey, provinceId: number) {
  const job: Extract<GenJob, { kind: 'genWaterNetwork' }> & { overview: true } = {
    kind: 'genWaterNetwork',
    ringKey,
    provinceId,
    overview: true,
  };
  return job;
}

export function packOverviewWater(
  ctx: RingContext,
  net: WaterNetwork,
  width: number,
  height: number,
): ArrayBuffer {
  const { emit, finish } = waterOverlapWriter(net.provinceId, width, height);
  visitWaterOverlaps(
    ctx.spec.widthM,
    {
      width,
      height,
      texelS: ctx.spec.circumferenceM / width,
      texelU: ctx.spec.widthM / height,
      emit,
    },
    net,
  );
  return finish();
}
