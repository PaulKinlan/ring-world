// Inland water on the overview, for whole rings, in Chromium (where the timings mean something).
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { generateWaterNetwork } from '../water/network/network.ts';
import {
  addNetworkToOverview,
  applyInlandWater,
  createOverviewInlandWater,
  overviewProvinceOrder,
} from './inland-water.ts';
import { generateOverview, overviewSize } from './overview.ts';

describe('inland water on the overview (Chromium)', () => {
  it('adds every province of a ring and shows its large lakes', () => {
    // The small ring (2,358 provinces, 12 s here) is measured in the log, not on every run.
    for (const preset of ['bishop', 'tuned'] as const) {
      const ctx = ringContext(ringSpecFromName('amber-reach', presets[preset]).spec);
      const [width, height] = overviewSize(ctx.spec);
      const data = generateOverview(ctx, width, height);
      let seaBefore = 0;
      for (let i = 3; i < data.albedo.length; i += 4) if (data.albedo[i] === 255) seaBefore++;
      const w = createOverviewInlandWater(ctx, width, height);
      const order = overviewProvinceOrder(ctx, 0);
      expect(new Set(order).size).toBe(order.length);
      const t0 = performance.now();
      let touched = 0;
      for (const id of order)
        if (addNetworkToOverview(ctx, w, generateWaterNetwork(ctx, id))) touched++;
      const ms = performance.now() - t0;
      expect(applyInlandWater(w, data)).toBe(true);
      let seaAfter = 0;
      for (let i = 3; i < data.albedo.length; i += 4) if (data.albedo[i] === 255) seaAfter++;
      console.log(
        `[overview-water] ${preset}: ${order.length} provinces (${touched} with water) in ${(ms / 1000).toFixed(1)} s, ${(ms / order.length).toFixed(1)} ms each; water texels ${seaBefore} -> ${seaAfter} of ${width * height}`,
      );
      expect(seaAfter).toBeGreaterThan(seaBefore);
    }
  }, 600_000);
});
