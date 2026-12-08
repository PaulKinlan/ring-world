import { fromAbsS } from '@arcward/core';
import { resolvePlacement } from '@arcward/sim';
import { groundFor, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { buildRing } from '../world.ts';
import { findStartPlace, OPEN_RAD, openStart, START_PITCH_RAD } from './start-view.ts';

const PRESETS = ['great', 'orbital', 'small', 'tuned', 'bishop'] as const;

function ring(cls: (typeof PRESETS)[number]) {
  const { spec } = buildRing('amber-hollow', { ringClass: cls });
  const ctx = ringContext(spec);
  return { spec, ctx, ground: groundFor(ctx), from: fromAbsS(0, spec.circumferenceM, 0, 0) };
}

describe('openStart', () => {
  for (const cls of PRESETS) {
    it(`finds a dry start with an open view along the ring on a ${cls} ring`, () => {
      const { spec, ctx, ground, from } = ring(cls);
      const v = openStart(spec, ground, from, ctx.waterLevelM);
      expect(v.pos.h).toBeGreaterThan(ctx.waterLevelM);
      expect([0, Math.PI]).toContain(v.look[0]);
      expect(v.look[1]).toBeGreaterThanOrEqual(START_PITCH_RAD);
      expect(v.horizonRad).toBeLessThanOrEqual(OPEN_RAD);
      // sim puts the player exactly there, so the view tested is the view they get.
      const placed = resolvePlacement(
        ground,
        { ...v.pos, h: 0 },
        {
          circumferenceM: spec.circumferenceM,
          widthM: spec.widthM,
          waterLevelM: ctx.waterLevelM,
        },
      );
      expect(placed.exact).toBe(true);
      expect(placed.mode).toBe('walk');
      // Same ring, same start.
      expect(openStart(spec, ground, from, ctx.waterLevelM)).toEqual(v);
    });
  }
});

describe('findStartPlace', () => {
  it('gives the same start as the whole search, keeping a link look', async () => {
    const { spec, ctx, ground, from } = ring('small');
    const v = openStart(spec, ground, from, ctx.waterLevelM);
    const p = await findStartPlace(spec, { pos: from, look: [0, 0] }, false);
    expect(p.pos).toEqual({ ...v.pos, h: 0 });
    expect(p.look).toEqual(v.look);
    const kept = await findStartPlace(spec, { pos: from, look: [1, 0.5] }, true);
    expect(kept.look).toEqual([1, 0.5]);
  });

  it('yields to the page while it searches', async () => {
    const { spec, from } = ring('great');
    let ticks = 0;
    const tick = setInterval(() => ticks++, 0);
    await findStartPlace(spec, { pos: from, look: [0, 0] }, false);
    clearInterval(tick);
    expect(ticks).toBeGreaterThan(0);
  });
});
