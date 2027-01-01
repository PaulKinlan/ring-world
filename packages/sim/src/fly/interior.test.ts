import { INPUT_BUTTONS, type RingSpec } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input } from '../core/test-fixtures.ts';
import { createWorld, setRing } from '../core/world.ts';
import { createFlatGround } from '../player/capsule.ts';
import { setPlayerGround } from '../player/system.ts';
import { MAX_SPEED_LOG10 } from './fly.ts';
import {
  boundedStep,
  boundedStepAbs,
  clampInside,
  INTERIOR_CLEARANCE_M,
  interiorBoundsInto,
} from './interior.ts';

const cylinder = ringSpecFromName('interior-closed', cylinderPresets.closedCylinder).spec;
const open: RingSpec = { ...cylinder, ends: 'rim' };
const maxAbsU = cylinder.widthM / 2 - INTERIOR_CLEARANCE_M;
const maxH = cylinder.radiusM - INTERIOR_CLEARANCE_M;
const systems = discoverSystems();
const consumed = { x: 0, y: 0 };

function worldAt(
  ring: RingSpec,
  flags: string[],
  u: number,
  h: number,
  look: readonly [number, number],
) {
  const world = createWorld(flags);
  setRing(world, ring, { ts0: 0, s: 0, u, h }, look);
  setPlayerGround(world, createFlatGround(ring.circumferenceM, 0));
  return world;
}

describe('closed cylinder interior bounds', () => {
  it('bounds a capped cylinder and leaves an open ring unbounded', () => {
    const out = { maxAbsU: 0, maxH: 0 };
    expect(interiorBoundsInto(cylinder, out)).toEqual({ maxAbsU, maxH });
    expect(interiorBoundsInto(open, out)).toEqual({ maxAbsU: Infinity, maxH: Infinity });
    const tiny: RingSpec = { ...cylinder, radiusM: 1, widthM: 2 };
    expect(interiorBoundsInto(tiny, out)).toEqual({ maxAbsU: 0, maxH: 0 });
  });

  it('cuts a step at the bound and never pulls in a view that starts beyond it', () => {
    expect(boundedStep(5, 3, 10)).toBe(3);
    expect(boundedStep(5, 8, 10)).toBe(5);
    expect(boundedStep(12, 1, 10)).toBe(0);
    expect(boundedStep(12, -1, 10)).toBe(-1);
    expect(boundedStepAbs(-5, -8, 10)).toBe(-5);
    expect(boundedStepAbs(-12, 1, 10)).toBe(1);
    const pos = { ts0: 0, s: 0, u: -20, h: 30 };
    clampInside(pos, { maxAbsU: 10, maxH: 15 });
    expect(pos).toEqual({ ts0: 0, s: 0, u: -10, h: 15 });
  });

  for (const flags of [['fly'], ['fly', 'traversal-feel']]) {
    it(`stops flight at the end caps and the axis with ${flags.join(' + ')}`, () => {
      for (const side of [1, -1]) {
        const world = worldAt(cylinder, flags, 0, 500, [(side * Math.PI) / 2, 0]);
        world.fly.speedLog10 = MAX_SPEED_LOG10;
        for (let i = 0; i < 60; i++) stepWorld(world, systems, input({ moveY: 1 }), consumed);
        expect(world.view.pos.u).toBeCloseTo(side * maxAbsU, 6);
      }
      const world = worldAt(cylinder, flags, 0, 500, [0, 0]);
      world.fly.speedLog10 = MAX_SPEED_LOG10;
      for (let i = 0; i < 60; i++) {
        stepWorld(world, systems, input({ buttons: INPUT_BUTTONS.jump }), consumed);
      }
      expect(world.view.pos.h).toBeCloseTo(maxH, 6);
    });

    it(`lets flight leave an open ring of the same size with ${flags.join(' + ')}`, () => {
      const world = worldAt(open, flags, 0, 500, [Math.PI / 2, 0]);
      world.fly.speedLog10 = MAX_SPEED_LOG10;
      for (let i = 0; i < 60; i++) stepWorld(world, systems, input({ moveY: 1 }), consumed);
      expect(world.view.pos.u).toBeGreaterThan(open.widthM);
    });

    it(`never pulls in a view left outside the bounds with ${flags.join(' + ')}`, () => {
      const outsideU = maxAbsU + 20;
      const world = worldAt(cylinder, flags, outsideU, 500, [Math.PI / 2, 0]);
      world.fly.speedLog10 = 0;
      for (let i = 0; i < 10; i++) stepWorld(world, systems, input({ moveY: 1 }), consumed);
      expect(world.view.pos.u).toBeCloseTo(outsideU, 9);
      for (let i = 0; i < 30; i++) stepWorld(world, systems, input({ moveY: -1 }), consumed);
      expect(world.view.pos.u).toBeLessThan(outsideU);
      expect(world.view.pos.u).toBeGreaterThan(maxAbsU);

      const outsideH = maxH + 1;
      const above = worldAt(cylinder, flags, 0, outsideH, [0, 0]);
      above.fly.speedLog10 = 0;
      for (let i = 0; i < 10; i++) {
        stepWorld(above, systems, input({ buttons: INPUT_BUTTONS.jump }), consumed);
      }
      expect(above.view.pos.h).toBeCloseTo(outsideH, 9);
      for (let i = 0; i < 30; i++) {
        stepWorld(above, systems, input({ buttons: INPUT_BUTTONS.crouch }), consumed);
      }
      expect(above.view.pos.h).toBeLessThan(outsideH);
      expect(above.view.pos.h).toBeGreaterThan(maxH);
    });
  }
});
