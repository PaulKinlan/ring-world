import { emptyInputState } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { createWorld, setRing } from '../core/world.ts';
import { createFlatGround } from '../player/capsule.ts';
import {
  BUDGET_BUILDING_TICK_MS,
  BUILDING_GRID_M,
  BUILDING_STEP_H_M,
  getBuildingState,
  placeWorldBuildingPart,
  setBuildingGround,
} from './index.ts';

function buildWalls() {
  const ring = ringSpecFromName('build-perf', presets.small).spec;
  const world = createWorld(['building', 'sidekick', 'sidekick-build']);
  setRing(world, ring, { ts0: 1, s: 16, u: 100, h: 0 }, [0, 0]);
  setBuildingGround(world, createFlatGround(ring.circumferenceM));
  const state = getBuildingState(world);
  const requests = Array.from({ length: 512 }, (_, i) => ({
    kind: 'stone-wall' as const,
    authorKind: 'agent' as const,
    author: 'agent:sidekick:pilot:bench',
    pos: {
      ts0: 1,
      s: 16 + (i % 8) * BUILDING_GRID_M,
      u: 100 + (Math.floor(i / 8) % 8) * BUILDING_GRID_M,
      h: Math.floor(i / 64) * BUILDING_STEP_H_M,
    },
  }));
  let cursor = 0;
  const systems = [
    {
      name: 'build-perf',
      order: 0,
      tick() {
        for (const request of requests.slice(cursor, cursor + 8)) {
          const result = placeWorldBuildingPart(world, request);
          if (!result.placed) throw new Error(`Placement ${cursor}: ${result.reason}`);
          if (state.parts.seed[cursor] !== result.part?.seed || state.count !== cursor + 1) {
            throw new Error(`Stale instance at ${cursor}`);
          }
          cursor++;
        }
      },
    },
  ];
  const input = emptyInputState();
  const consumed = { x: 0, y: 0 };
  const ticks: number[] = [];
  for (let i = 0; i < 64; i++) {
    const before = performance.now();
    stepWorld(world, systems, input, consumed);
    ticks.push(performance.now() - before);
  }
  expect(state.count).toBe(512);
  expect(state.parts.patina[0]).toBeCloseTo(63 / 216_000, 9);
  expect(state.parts.patina[511]).toBe(0);
  expect(state.enclosedShelter.sheltered).toBe(false);
  return ticks;
}

it('publishes eight placements per tick through a full 8×8×8 layout', () => {
  buildWalls();
  const ticks = buildWalls().sort((a, b) => a - b);
  const p95 = ticks[Math.ceil(ticks.length * 0.95) - 1];
  console.log(`[building] 512 parts: p95 ${p95} ms, max ${ticks.at(-1)} ms`);
  // Real placement budget: 0.2 ms per tick.
  expect(p95).toBeLessThanOrEqual(10 * BUDGET_BUILDING_TICK_MS);
});
