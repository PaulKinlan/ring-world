// Unit tests for velocity-predictive craft LOD look-ahead & streaming prefetch (#1101, Refs #331).
// Uses @arcward/perfkit `measureBudget` for normalised timing verification.
import { type CraftTelemetry, TILE_BASE_M, tileKeyString } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import {
  CRAFT_LOOKAHEAD_MAX_DIST_M,
  CRAFT_LOOKAHEAD_MAX_TILES,
  CRAFT_LOOKAHEAD_MIN_SPEED_MPS,
  type CraftPrefetchSlot,
  computeCraftLookaheadInto,
  createCraftLookaheadVector,
  planCraftPrefetchTilesInto,
  selectCraftPrefetchLod,
  velocityBiasedTilePriority,
} from './lookahead.ts';

const RING = {
  circumferenceM: 64 * 100_000, // 6,400 km
  widthM: 50_000,
};

const GREAT_RING = {
  circumferenceM: TILE_BASE_M * 15_000_000_000, // ~960M km
  widthM: 1_600_000,
};

function makeTelemetry(overrides: Partial<CraftTelemetry> = {}): CraftTelemetry {
  return {
    tier: 'flycycle',
    mounted: true,
    speedMps: 0,
    velS: 0,
    velU: 0,
    velH: 0,
    altAglM: 10,
    energy: 1,
    boostActive: false,
    overWater: false,
    grounded: false,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0,
    reducedMotion: false,
    ...overrides,
  };
}

function allocSlots(n = CRAFT_LOOKAHEAD_MAX_TILES): CraftPrefetchSlot[] {
  return Array.from({ length: n }, () => ({ level: 0, ts: 0, tu: 0, forwardM: 0 }));
}

describe('craft velocity-predictive LOD look-ahead (#1101)', () => {
  it('stays completely inert when ?flags=craft is off, unmounted, or below minimum cruise speed', () => {
    const out = createCraftLookaheadVector();
    const slots = allocSlots();

    // Flag off -> exact identity priority & 0 prefetch tiles even at 500 m/s.
    computeCraftLookaheadInto(
      makeTelemetry({ tier: 'ship', velS: 500, speedMps: 500 }),
      RING,
      false,
      out,
    );
    expect(out.active).toBe(false);
    expect(velocityBiasedTilePriority(123.45, 800, 0, out)).toBe(123.45);
    expect(planCraftPrefetchTilesInto({ ts0: 10, s: 0, u: 0 }, out, RING, slots)).toBe(0);

    // Unmounted walking (`tier: 'none'`) -> inert.
    computeCraftLookaheadInto(
      makeTelemetry({ tier: 'none', mounted: false, velS: 100, speedMps: 100 }),
      RING,
      true,
      out,
    );
    expect(out.active).toBe(false);

    // Slow hover below threshold (`24 m/s < 25 m/s`) -> exact default radial streaming.
    computeCraftLookaheadInto(
      makeTelemetry({ tier: 'flycycle', velS: CRAFT_LOOKAHEAD_MIN_SPEED_MPS - 1 }),
      RING,
      true,
      out,
    );
    expect(out.active).toBe(false);
    expect(velocityBiasedTilePriority(75, 500, 0, out)).toBe(75);
  });

  it('biases forward-cone tile priorities ahead of trailing tiles while preserving fallback root priority', () => {
    const out = createCraftLookaheadVector();
    computeCraftLookaheadInto(
      makeTelemetry({
        tier: 'ship',
        velS: 420,
        velU: 0,
        speedMps: 420,
        altAglM: 300,
        boostActive: true,
      }),
      RING,
      true,
      out,
    );
    expect(out.active).toBe(true);
    expect(out.dirS).toBeCloseTo(1, 5);
    expect(out.leadDistanceM).toBeGreaterThan(2_000);
    expect(out.leadDistanceM).toBeLessThanOrEqual(CRAFT_LOOKAHEAD_MAX_DIST_M);

    const base = 600;
    const aheadPrio = velocityBiasedTilePriority(base, 1800, 50, out);
    const sidePrio = velocityBiasedTilePriority(base, 0, 1800, out);
    const behindPrio = velocityBiasedTilePriority(base, -1800, 0, out);

    // Lower JobPool priority runs first: ahead < side < behind.
    expect(aheadPrio).toBeLessThan(sidePrio);
    expect(sidePrio).toBe(base);
    expect(behindPrio).toBeGreaterThan(sidePrio);

    // Hole-filling coarse fallback roots (< -5000) are never disturbed.
    expect(velocityBiasedTilePriority(-10_500, 1800, 0, out)).toBe(-10_500);
    expect(velocityBiasedTilePriority(-10_500, -1800, 0, out)).toBe(-10_500);
  });

  it('plans deduplicated forward corridor tiles wrapping cleanly across the s = 0 seam on great rings', () => {
    const out = createCraftLookaheadVector();
    computeCraftLookaheadInto(
      makeTelemetry({ tier: 'flycycle', velS: 80, velU: 15, speedMps: 81.4, altAglM: 12 }),
      GREAT_RING,
      true,
      out,
    );
    expect(out.active).toBe(true);
    expect(out.targetLodLevel).toBe(selectCraftPrefetchLod(81.4, 12));

    const slots = allocSlots(12);
    const seen = new Set<string>();
    const lastTileTs0 = GREAT_RING.circumferenceM / TILE_BASE_M - 1;
    const count = planCraftPrefetchTilesInto(
      { ts0: lastTileTs0, s: 56, u: 0 },
      out,
      GREAT_RING,
      slots,
      12,
      seen,
    );
    expect(count).toBeGreaterThan(2);
    expect(count).toBeLessThanOrEqual(12);

    // Every planned tile key is unique, finite, and wrapped across the s = 0 seam to small positive ts.
    const unique = new Set<string>();
    let wrappedToLowTs = false;
    for (let i = 0; i < count; i++) {
      const s = slots[i];
      if (!s) continue;
      expect(Number.isInteger(s.level)).toBe(true);
      expect(Number.isInteger(s.ts)).toBe(true);
      expect(Number.isInteger(s.tu)).toBe(true);
      expect(s.ts).toBeGreaterThanOrEqual(0);
      if (s.ts < 100) wrappedToLowTs = true;
      const k = tileKeyString({ level: s.level, ts: s.ts, tu: s.tu });
      expect(unique.has(k)).toBe(false);
      unique.add(k);
    }
    expect(wrappedToLowTs).toBe(true);
  });

  it('guards NaN and Infinity telemetry inputs cleanly', () => {
    const out = createCraftLookaheadVector();
    computeCraftLookaheadInto(
      makeTelemetry({
        tier: 'ship',
        velS: Number.NaN,
        velU: Number.POSITIVE_INFINITY,
        altAglM: Number.NaN,
      }),
      RING,
      true,
      out,
    );
    expect(out.active).toBe(false);
    expect(velocityBiasedTilePriority(100, Number.NaN, 0, out)).toBe(100);
  });

  it('runs look-ahead vector + priority bias + 12-tile corridor planning well under 0.05 ms/frame', async () => {
    const out = createCraftLookaheadVector();
    const slots = allocSlots(12);
    const seen = new Set<string>();
    const tel = makeTelemetry({
      tier: 'ship',
      velS: 450,
      velU: -60,
      speedMps: 454,
      altAglM: 400,
      boostActive: true,
    });

    const m = await measureBudget(
      () => {
        for (let i = 0; i < 20; i++) {
          computeCraftLookaheadInto(tel, RING, true, out);
          planCraftPrefetchTilesInto({ ts0: 1000 + i, s: 12, u: 50 }, out, RING, slots, 12, seen);
          for (let j = 0; j < 12; j++) {
            velocityBiasedTilePriority(500 + j * 10, 400 + j * 150, -30, out);
          }
        }
      },
      { warmups: 2, rounds: 5 },
    );
    const perFrameMs = m.normalisedMs / 20;
    console.info(
      `[craft-lookahead #1101] per-frame=${(perFrameMs * 1000).toFixed(2)} us normalised (factor=${m.runnerFactor.toFixed(2)}, budget=50 us)`,
    );
    // Real budget: < 0.05 ms per frame; CI fails only at 10x = 0.50 ms (AGENTS.md rule 9).
    expect(perFrameMs).toBeLessThan(0.5);
  });
});
