import { fromAbsS } from '@arcward/core';
import { groundFor, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { buildRing } from '../world.ts';
import { openStart, START_PITCH_RAD } from './start-view.ts';

const PRESETS = ['great', 'orbital', 'small', 'tuned', 'bishop'] as const;

describe('openStart', () => {
  for (const cls of PRESETS) {
    it(`finds an open, dry start with the view along the ring on a ${cls} ring`, () => {
      const { spec } = buildRing('amber-hollow', { ringClass: cls });
      const ctx = ringContext(spec);
      const ground = groundFor(ctx);
      const from = fromAbsS(0, spec.circumferenceM, 0, 0);
      const v = openStart(spec, ground, from, ctx.waterLevelM);
      expect(v.pos.h).toBeGreaterThan(ctx.waterLevelM);
      expect([0, Math.PI]).toContain(v.look[0]);
      expect(v.look[1]).toBeGreaterThanOrEqual(START_PITCH_RAD);
      // The ground along the view stays below a few degrees above eye level.
      expect(v.horizonRad).toBeLessThan((2 * Math.PI) / 180 + 1e-9);
      // Same ring, same start.
      expect(openStart(spec, ground, from, ctx.waterLevelM)).toEqual(v);
    });
  }
});
