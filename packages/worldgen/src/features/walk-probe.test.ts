import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { createCarveSet, gatherRegion } from '../water/carve/valley.ts';
import {
  probeAdjacentWaterM,
  probeStandableAbs,
  snapToStandableNear,
} from './probe.ts';
import {
  probeAdjacentWaterInSet,
  probeStandableInSet,
  snapToStandableNearInSet,
} from './walk-probe.ts';
import { featuresNear } from './walking.ts';

describe('walking feature disk-gather CarveSet parity', () => {
  it('matches probeStandableAbs, snapToStandableNear, and probeAdjacentWaterM bit-for-bit across CarveSet', () => {
    const carveSet = createCarveSet();
    for (const presetName of ['small', 'bishop', 'great'] as const) {
      const { spec } = ringSpecFromName(`walk-inset-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const centerS = presetName === 'great' ? 320_000 : 8_000;
      gatherRegion(ctx, centerS, 1400, -1400, 1400, carveSet);

      for (let i = 0; i < 24; i++) {
        const absS = centerS - 900 + i * 77;
        const u = ((i % 7) - 3) * 180;
        const refProbe = probeStandableAbs(ctx, absS, u);
        const inSetProbe = probeStandableInSet(ctx, carveSet, absS, u);
        expect(inSetProbe).toEqual(refProbe);

        const refSnap = snapToStandableNear(
          ctx,
          absS,
          u,
          centerS - 1100,
          centerS + 1100,
          -1200,
          1200,
          18,
        );
        const inSetSnap = snapToStandableNearInSet(
          ctx,
          carveSet,
          absS,
          u,
          centerS - 1100,
          centerS + 1100,
          -1200,
          1200,
          18,
        );
        expect(inSetSnap).toEqual(refSnap);

        const refWater = probeAdjacentWaterM(ctx, absS, u, 28);
        const inSetWater = probeAdjacentWaterInSet(ctx, carveSet, absS, u, 28);
        expect(Object.is(inSetWater, refWater)).toBe(true);
      }
    }
  });

  it('keeps featuresNear bit-exact across disk-gather misses, seam wraps, and fullRingWalk bounds', () => {
    const smallCtx = ringContext(ringSpecFromName('walk-fn-small', presets.small).spec);
    const greatCtx = ringContext(ringSpecFromName('walk-fn-great', presets.great).spec);
    const queries = [
      { ctx: smallCtx, pos: { ts0: 0, s: 8, u: 0, h: 10 }, r: 1200 },
      { ctx: smallCtx, pos: { ts0: smallCtx.tilesAround0 - 1, s: 48, u: -150, h: 10 }, r: 1000 },
      { ctx: greatCtx, pos: { ts0: 25_000, s: 25, u: 180, h: 10 }, r: 900 },
    ];

    expect(probeStandableInSet(smallCtx, null, 8_000, 0)).toEqual(
      probeStandableAbs(smallCtx, 8_000, 0),
    );

    for (const q of queries) {
      const outA = featuresNear(q.ctx, q.pos, q.r);
      const freshCtx = ringContext(q.ctx.spec);
      const outB = featuresNear(freshCtx, q.pos, q.r);
      expect(outA).toEqual(outB);
    }
  });
});
