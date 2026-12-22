import {
  BLUEPRINT_GRID_M,
  BLUEPRINT_STEP_H_M,
  type Blueprint,
  emptyInputState,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  BUDGET_BUILDING_TICK_MS,
  createFlatGround,
  createWorld,
  getBuildingState,
  placeWorldBuildingPart,
  setBuildingGround,
  setRing,
  stepWorld,
} from '@arcward/sim';
import { validateSandboxBlueprint } from '../sandbox/blueprint-output.ts';

export function layout(): Blueprint {
  return {
    v: 1,
    footprintM: [16, 16],
    parts: Array.from({ length: 512 }, (_, i) => ({
      kind: 'stone-wall',
      s: i % 8,
      u: Math.floor(i / 8) % 8,
      h: Math.floor(i / 64),
      rot: 0,
    })),
  };
}

// Isolate the placement slice used by sidekick-build from unrelated sim systems and travel.
export function build(blueprint: Blueprint) {
  const ring = ringSpecFromName('build-perf', presets.small).spec;
  const world = createWorld(['building', 'sidekick', 'sidekick-build']);
  setRing(world, ring, { ts0: 1, s: 16, u: 100, h: 0 }, [0, 0]);
  setBuildingGround(world, createFlatGround(ring.circumferenceM));
  const start = performance.now();
  const checked = validateSandboxBlueprint(blueprint);
  const validation = performance.now() - start;
  if (!checked.ok || checked.blueprint.parts.length !== 512)
    throw new Error('Expected a full layout');
  const requests = checked.blueprint.parts.map(({ kind, s, u, h }) => ({
    kind,
    authorKind: 'agent' as const,
    author: 'agent:sidekick:pilot:bench',
    pos: {
      ts0: 1,
      s: 16 + s * BLUEPRINT_GRID_M,
      u: 100 + u * BLUEPRINT_GRID_M,
      h: h * BLUEPRINT_STEP_H_M,
    },
  }));
  let cursor = 0;
  const systems = [
    {
      name: 'build-perf',
      order: 0,
      tick() {
        const end = Math.min(cursor + 8, requests.length);
        while (cursor < end) {
          const request = requests[cursor];
          if (!request) throw new Error(`Missing placement ${cursor}`);
          const result = placeWorldBuildingPart(world, request);
          if (!result.placed) throw new Error(`Placement ${cursor}: ${result.reason}`);
          cursor++;
        }
      },
    },
  ];
  const ticks: number[] = [];
  const input = emptyInputState();
  const consumed = { x: 0, y: 0 };
  for (let i = 0; i < 64; i++) {
    const before = performance.now();
    stepWorld(world, systems, input, consumed);
    ticks.push(performance.now() - before);
  }
  const parts = getBuildingState(world).count;
  if (parts !== 512) throw new Error(`Only ${parts} parts committed`);
  return { ticks, parts, validation };
}

export function p95(values: number[]): number {
  if (!values.length || !values.every(Number.isFinite)) throw new Error('Invalid timing samples');
  return values.toSorted((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] as number;
}

export function assess(ms: {
  tick: number;
  validation: number;
  idle: number;
  stream: number;
  sandbox: number;
}) {
  const failures: string[] = [];
  if (ms.tick > BUDGET_BUILDING_TICK_MS) failures.push('tick');
  if (ms.validation >= 2) failures.push('validation');
  for (const phase of ['stream', 'sandbox'] as const) {
    if (ms[phase] - ms.idle > 1) failures.push(phase);
  }
  return failures;
}
