// Unit tests for M3 interactive non-combat local herds & flocks, canonical seasonal migration
// alignment, live sim-ecology auto-link, and O'Neill Option B terrestrial glass exclusion
// (`packages/sim/src/fauna/{state,types,public}.ts`).
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createWorld } from '../core/world.ts';
import { ECOLOGY_SIM_FLAG, stepEcologySim } from '../ecology/public.ts';
import {
  FAUNA_BECKON_STANDOFF_M,
  getFaunaState,
  queryNearbyFauna,
  SIM_FAUNA_FLAG,
  stepFauna,
  triggerFaunaCall,
} from './public.ts';

function setupFaunaWorld(flags: string[] = [SIM_FAUNA_FLAG]) {
  const spec = ringSpecFromName('m3-fauna-meadow', { ringClass: 'bishop' }).spec;
  const world = createWorld(flags);
  world.ring = spec;
  world.view.pos.ts0 = 20;
  world.view.pos.s = 16;
  world.view.pos.u = 0;
  world.view.pos.h = 12;
  return { world, spec };
}

describe('M3 Living Ring Interactive Non-Combat Herds & Seasonal Alignment (packages/sim/src/fauna)', () => {
  it('auto-links live ?flags=ecology grid and exposes canonical SeasonCycle phase & quarter', () => {
    const { world } = setupFaunaWorld([SIM_FAUNA_FLAG, ECOLOGY_SIM_FLAG]);
    // Step ecology once to initialize the ring-wide EcologyGrid, then step fauna.
    stepEcologySim(world);
    stepFauna(world, 1 / 60);

    const snap = getFaunaState(world);
    expect(snap).not.toBeNull();
    expect(snap?.ecologyLinked).toBe(true);
    expect(snap?.seasonPhase).toBeGreaterThanOrEqual(0);
    expect(snap?.seasonPhase).toBeLessThan(1);
    expect(['spring-bloom', 'summer-peak', 'autumn-drift', 'winter-refuge']).toContain(
      snap?.seasonQuarter,
    );

    // Without ?flags=ecology, ecologyLinked stays cleanly false.
    const { world: solo } = setupFaunaWorld([SIM_FAUNA_FLAG]);
    stepFauna(solo, 1 / 60);
    expect(getFaunaState(solo)?.ecologyLinked).toBe(false);
  });

  it('supports non-combat beckon, soothe & scatter calls while respecting 12 m player standoff', () => {
    const { world } = setupFaunaWorld([SIM_FAUNA_FLAG]);
    stepFauna(world, 1 / 60);

    const nearby = queryNearbyFauna(world, 16);
    expect(nearby.length).toBeGreaterThan(0);

    // Distances are strictly sorted ascending & all fields are finite.
    for (let i = 0; i < nearby.length; i++) {
      const h = nearby[i];
      expect(Number.isFinite(h?.distanceM)).toBe(true);
      expect(Number.isFinite(h?.bearingRad)).toBe(true);
      expect(h?.creatureCount).toBeGreaterThan(0);
      if (i > 0) {
        expect(h?.distanceM ?? 0).toBeGreaterThanOrEqual(nearby[i - 1]?.distanceM ?? 0);
      }
    }

    // 1. Scatter nearby herds, then immediately soothe them back to calm.
    const scattered = triggerFaunaCall(world, world.view.pos, 'scatter', 400);
    expect(scattered).toBeGreaterThan(0);
    expect(getFaunaState(world)?.scatterCount).toBe(scattered);
    expect(queryNearbyFauna(world, 16).some((h) => h.startled)).toBe(true);

    const soothed = triggerFaunaCall(world, world.view.pos, 'soothe', 400);
    expect(soothed).toBe(scattered);
    expect(getFaunaState(world)?.sootheCount).toBe(soothed);
    expect(queryNearbyFauna(world, 16).every((h) => !h.startled)).toBe(true);

    // 2. Beckon draws nearby herds closer without ever breaching the 12 m safe standoff radius.
    const beforeClosest = queryNearbyFauna(world, 16).find(
      (h) => h.distanceM > FAUNA_BECKON_STANDOFF_M + 6,
    );
    const beckoned = triggerFaunaCall(world, world.view.pos, 'beckon', 400);
    expect(beckoned).toBeGreaterThan(0);
    expect(getFaunaState(world)?.beckonCount).toBe(beckoned);
    expect(queryNearbyFauna(world, 16).some((h) => h.beckoned)).toBe(true);

    // Step 40 ticks (~4 s simulated) and verify beckoned herd moves gently closer while honoring standoff.
    for (let t = 0; t < 40; t++) {
      world.tick++;
      world.clock.timeS += 0.1;
      stepFauna(world, 0.1);
    }
    if (beforeClosest) {
      const after = queryNearbyFauna(world, 32).find(
        (h) => h.herdIndex === beforeClosest.herdIndex,
      );
      if (after) {
        expect(after.distanceM).toBeLessThanOrEqual(beforeClosest.distanceM + 0.5);
        expect(after.distanceM).toBeGreaterThanOrEqual(FAUNA_BECKON_STANDOFF_M - 1.5);
      }
    }
  });

  it('prevents terrestrial herds from spawning on O’Neill Option B recessed glass strips (even 6 & odd 3 bands)', () => {
    for (const bands of [6, 3]) {
      const spec = {
        ...ringSpecFromName(`m3-oneill-fauna-${bands}`, cylinderPresets.islandThree).spec,
        ends: 'caps' as const,
        bands,
        generator: 'oneill-banded-v1' as const,
      };
      const C = spec.circumferenceM;
      const windowCenterS = (3 * C) / 12; // Center of Band 1 (Window Strip [1/6, 2/6))

      const world = createWorld([SIM_FAUNA_FLAG]);
      world.ring = spec;
      world.view.pos.ts0 = Math.floor(windowCenterS / TILE_BASE_M);
      world.view.pos.s = windowCenterS - world.view.pos.ts0 * TILE_BASE_M;
      world.view.pos.u = 0;
      world.view.pos.h = 12;

      stepFauna(world, 1 / 60);
      const nearby = queryNearbyFauna(world, 32);
      const pairs = bands % 2 === 0 ? bands / 2 : bands;
      for (const h of nearby) {
        if (h.bodyPlan === 'glider') continue;
        // Any nearby surface-bound herd must live on a Land Strip, NEVER inside the Window Strip!
        const herdS = windowCenterS + Math.cos(h.bearingRad) * h.distanceM;
        const pairPhase = floorMod(floorMod(herdS / C, 1) * pairs, 1);
        expect(pairPhase).toBeLessThan(0.5);
      }
    }
  });
});
