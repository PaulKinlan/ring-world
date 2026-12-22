import { emptyInputState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { createWorld, setRing } from '../core/world.ts';
import { createFlatGround } from '../player/capsule.ts';
import {
  BUDGET_BUILDING_TICK_MS,
  BUILDING_GRID_M,
  BUILDING_STEP_H_M,
  getBuildingLog,
  getBuildingState,
  placeWorldBuildingPart,
  setBuildingGround,
} from './index.ts';

function prepareLastTick() {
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
        const end = cursor + 8;
        while (cursor < end) {
          const request = requests[cursor];
          if (!request) throw new Error(`Missing placement ${cursor}`);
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
  const step = () => stepWorld(world, systems, input, consumed);
  for (let i = 0; i < 63; i++) step();
  expect(state.count).toBe(504);
  return { step, state };
}

it('refreshes earlier slots after a dirty edit or tick rewind during placement', () => {
  const ring = ringSpecFromName('build-perf', presets.small).spec;
  const world = createWorld(['building']);
  setRing(world, ring, { ts0: 1, s: 16, u: 100, h: 0 }, [0, 0]);
  setBuildingGround(world, createFlatGround(ring.circumferenceM));
  const state = getBuildingState(world);
  const log = getBuildingLog(world);
  const place = (s: number) => {
    const result = placeWorldBuildingPart(world, {
      kind: 'stone-wall',
      pos: { ts0: 1, s, u: 100, h: 0 },
    });
    if (!result.part) throw new Error(result.reason);
    return result.part;
  };
  place(16);
  place(18);
  world.tick = 108_000;
  const third = place(20);
  expect(state.parts.patina[0]).toBe(0.5);
  log.parts.reverse();
  log.dirty = true;
  place(22);
  expect(state.parts.seed[0]).toBe(third.seed);
  world.tick = 0;
  place(24);
  expect(state.parts.patina[2]).toBe(0);
});

it('publishes eight placements per tick through a full 8×8×8 layout', async () => {
  const rounds = 3;
  const warmups = 1;
  const builds = Array.from({ length: rounds + warmups }, prepareLastTick);
  let index = 0;
  const result = await measureBudget(() => builds[index++]?.step(), { rounds, warmups });
  for (const { state } of builds) {
    expect(state.count).toBe(512);
    expect(state.parts.patina[0]).toBeCloseTo(63 / 216_000, 9);
    expect(state.parts.patina[511]).toBe(0);
    expect(state.enclosedShelter.sheltered).toBe(false);
  }
  console.log(
    `[building] placements 505–512: ${result.ms} ms raw, ${result.normalisedMs} ms normalised`,
  );
  // Real placement budget: 0.2 ms per tick.
  expect(result.normalisedMs).toBeLessThanOrEqual(10 * BUDGET_BUILDING_TICK_MS);
});
