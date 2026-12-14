import { INPUT_BUTTONS, type RingSpec, rotatingFrameAcceleration } from '@arcward/core';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { input } from '../core/test-fixtures.ts';
import { createWorld, setMode, setRing, teleport } from '../core/world.ts';
import { createCraftState, stepCraft } from '../craft/step.ts';
import { system as fly } from '../fly/system.ts';
import {
  createFlatGround,
  EYE_HEIGHT_M,
  JUMP_VELOCITY_MPS,
  STANDARD_GRAVITY_MPS2,
} from '../player/capsule.ts';
import { system as player, setPlayerGround } from '../player/system.ts';
import { createGliderState, stepThermalGlide } from '../thermals/glide.ts';
import type { ThermalSample } from '../thermals/types.ts';

const SYSTEMS = [fly, player] as const;

const ZERO_THERMAL: ThermalSample = {
  liftMps: 0,
  surgeS: 0,
  surgeU: 0,
  terminatorLiftMps: 0,
  spireLiftMps: 0,
  cascadeLiftMps: 0,
  dominantSource: 'none',
  intensity: 0,
  terminatorPhase: 'none',
  airDensity: 1,
  effectiveG: 1,
};

function runWalkJumpArc(spec: RingSpec, floorH: number, ticks: number) {
  const world = createWorld();
  const spawn = { ts0: 10, s: 16, u: 0, h: floorH + EYE_HEIGHT_M };
  setRing(world, spec, spawn, [0, 0]);
  setMode(world, 'walk');
  setPlayerGround(world, createFlatGround(spec.circumferenceM, floorH));
  teleport(world, spawn, [0, 0]);
  const consumed = { x: 0, y: 0 };
  const idle = input();
  // Settle on ground for 2 ticks.
  stepWorld(world, SYSTEMS, idle, consumed, 1 / 60);
  stepWorld(world, SYSTEMS, idle, consumed, 1 / 60);
  const startS = world.view.pos.ts0 * 64 + world.view.pos.s;
  const startH = world.view.pos.h;

  // Press jump for 1 tick, then let the ballistic jump arc play out with zero stick input.
  stepWorld(
    world,
    SYSTEMS,
    input({ buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }),
    consumed,
    1 / 60,
  );

  let maxRiseM = 0;
  for (let i = 0; i < ticks; i++) {
    stepWorld(world, SYSTEMS, idle, consumed, 1 / 60);
    const rise = world.view.pos.h - startH;
    if (rise > maxRiseM) maxRiseM = rise;
  }
  const endS = world.view.pos.ts0 * 64 + world.view.pos.s;
  return { maxRiseM, deltaSM: endS - startS };
}

describe("O'Neill cylinder interior physics wired into player, suit, and glider (#2219)", () => {
  it('deflects open-ring jumps and projects local glider speed onto the hull arc', () => {
    const { spec } = ringSpecFromName('amber-hollow', presets.small);
    const ground = createFlatGround(spec.circumferenceM, 0);

    // 1. Open ring walk jump: standard 1g apex (~1.0 m). The ring spins too, so the jump still
    // drifts spinward by the Coriolis effect: for a vertical jump launched at v0, the displacement
    // after the flight time T = 2 v0 / g is (4/3) * omega * v0^3 / g^2, a couple of millimetres on
    // this small ring and less on larger ones: far below anything a player can see.
    const openJump = runWalkJumpArc(spec, 0, 90);
    expect(openJump.maxRiseM).toBeCloseTo(1.0, 1);
    const omega = spec.spinMps / spec.radiusM;
    const g = spec.gravityG * STANDARD_GRAVITY_MPS2;
    const analyticDrift = ((4 / 3) * omega * JUMP_VELOCITY_MPS ** 3) / g ** 2;
    expect(openJump.deltaSM).toBeGreaterThan(analyticDrift * 0.7);
    expect(openJump.deltaSM).toBeLessThan(analyticDrift * 1.3);

    // 2. At half radius a metre of tangential travel spans two metres on the hull.
    const glider = createGliderState(
      { ts0: 10, s: 0, u: 0, h: spec.radiusM / 2 },
      spec.circumferenceM,
    );
    glider.active = true;
    glider.velS = 16;
    stepThermalGlide(
      glider,
      spec,
      ground,
      null,
      ZERO_THERMAL,
      {
        forward: 0,
        strafe: 0,
        dive: false,
        flare: false,
        yaw: 0,
        pitch: 0,
        reducedMotion: false,
      },
      1 / 60,
    );
    expect(glider.pos.s).toBeCloseTo((2 * glider.velS) / 60, 6);
    const frame = rotatingFrameAcceleration(
      spec.radiusM,
      omega,
      glider.pos.h,
      glider.velS,
      glider.velH,
    );
    expect(glider.effectiveG).toBeCloseTo(-frame.aH / STANDARD_GRAVITY_MPS2, 10);
  });

  it('applies altitude-tapered gravity (~2x apex at h = R/2) and spinward Coriolis drift on Island Three jumps', () => {
    const island = ringSpecFromName('island-walk', cylinderPresets.islandThree).spec;

    // 1. Jump at hull floor (h = 0, ~1g) vs elevated terrace at half radius (h = R/2, ~0.5g).
    const floorJump = runWalkJumpArc(island, 0, 120);
    const midJump = runWalkJumpArc(island, island.radiusM * 0.5, 220);

    expect(floorJump.maxRiseM).toBeCloseTo(1.0, 1);
    // Half gravity doubles jump apex (~2.0 m)!
    expect(midJump.maxRiseM).toBeGreaterThan(floorJump.maxRiseM * 1.8);
    expect(midJump.maxRiseM).toBeLessThan(floorJump.maxRiseM * 2.2);

    // Rising inside a spinning cylinder drifts spinward (+s) by the full Coriolis effect.
    expect(floorJump.deltaSM).toBeGreaterThan(0.01);
    expect(midJump.deltaSM).toBeGreaterThan(floorJump.deltaSM);

    // 2. Pure drop from rest drifts anti-spinward (-s) because falling lags the faster floor below.
    const dropWorld = createWorld();
    const dropSpawn = { ts0: 10, s: 32, u: 0, h: 40 + EYE_HEIGHT_M };
    setRing(dropWorld, island, dropSpawn, [0, 0]);
    setMode(dropWorld, 'walk');
    setPlayerGround(dropWorld, createFlatGround(island.circumferenceM, 0));
    teleport(dropWorld, dropSpawn, [0, 0]);
    const dropStartS = dropWorld.view.pos.ts0 * 64 + dropWorld.view.pos.s;
    const dropConsumed = { x: 0, y: 0 };
    const idle = input();
    for (let i = 0; i < 60; i++) stepWorld(dropWorld, SYSTEMS, idle, dropConsumed, 1 / 60);
    const dropEndS = dropWorld.view.pos.ts0 * 64 + dropWorld.view.pos.s;
    expect(dropEndS - dropStartS).toBeLessThan(-0.05);
  });

  it('smoothly tapers suit mid-air boost gravity toward 0g near cylinder axis with zero singularity', () => {
    const island = ringSpecFromName('island-suit', cylinderPresets.islandThree).spec;
    const ground = createFlatGround(island.circumferenceM, 0);

    const lowSuit = createCraftState({ ts0: 5, s: 10, u: 0, h: 20 }, island.circumferenceM, 'suit');
    lowSuit.grounded = false;
    lowSuit.velH = 12;

    const axisSuit = createCraftState(
      { ts0: 5, s: 10, u: 0, h: island.radiusM * 0.92 },
      island.circumferenceM,
      'suit',
    );
    axisSuit.grounded = false;
    axisSuit.velH = 12;

    const neutral = {
      forward: 0,
      strafe: 0,
      ascend: false,
      descend: false,
      boost: false,
      boostPressed: false,
      yaw: 0,
      pitch: 0,
      reducedMotion: false,
    };

    for (let i = 0; i < 30; i++) {
      stepCraft(lowSuit, island, ground, null, neutral, 1 / 60);
      stepCraft(axisSuit, island, ground, null, neutral, 1 / 60);
    }

    // Near the central axis the centrifugal term nearly vanishes, so effectiveG is far below the
    // floor's, and it equals the exact rotating frame's value for the suit's state (the frame adds
    // the Coriolis weight shift of the spinward speed the suit has gained).
    const omegaIsland = island.spinMps / island.radiusM;
    const axisFrame = rotatingFrameAcceleration(
      island.radiusM,
      omegaIsland,
      axisSuit.pos.h,
      axisSuit.velS,
      axisSuit.velH,
    );
    expect(axisSuit.effectiveG).toBeCloseTo(-axisFrame.aH / STANDARD_GRAVITY_MPS2, 3);
    expect(axisSuit.effectiveG).toBeLessThan(0.4);
    expect(lowSuit.effectiveG).toBeGreaterThan(0.9);
    expect(axisSuit.velH).toBeGreaterThan(lowSuit.velH + 3.5);
    // Rising suit arc curves spinward (+s) via the full Coriolis effect without blowing up.
    expect(axisSuit.velS).toBeGreaterThan(0.05);
    expect(axisSuit.velS).toBeLessThan(2.0);
  });

  it('tapers glider effectiveG and polar sink smoothly toward 0g near Island Three axis and reflects spinward weight shift', () => {
    const island = ringSpecFromName('island-glider', cylinderPresets.islandThree).spec;
    const ground = createFlatGround(island.circumferenceM, 0);
    const controls = {
      forward: 0,
      strafe: 0,
      dive: false,
      flare: false,
      yaw: 0,
      pitch: 0,
      reducedMotion: false,
    };

    const lowGlider = createGliderState({ ts0: 8, s: 0, u: 0, h: 120 }, island.circumferenceM);
    lowGlider.active = true;
    lowGlider.velS = 16;

    const highGlider = createGliderState(
      { ts0: 8, s: 0, u: 0, h: island.radiusM * 0.88 },
      island.circumferenceM,
    );
    highGlider.active = true;
    highGlider.velS = 16;

    const antiGlider = createGliderState({ ts0: 8, s: 0, u: 0, h: 120 }, island.circumferenceM);
    antiGlider.active = true;
    antiGlider.velS = -16;

    for (let i = 0; i < 40; i++) {
      stepThermalGlide(lowGlider, island, ground, null, ZERO_THERMAL, controls, 1 / 60);
      stepThermalGlide(highGlider, island, ground, null, ZERO_THERMAL, controls, 1 / 60);
      stepThermalGlide(
        antiGlider,
        island,
        ground,
        null,
        ZERO_THERMAL,
        { ...controls, yaw: Math.PI },
        1 / 60,
      );
    }

    // High near axis the apparent gravity of a body at rest would be tiny, but this glider flies
    // spinward at 16 m/s, faster than the local rotation, so the exact frame gives it
    // (omega r + v)^2 / r: still well below the floor's, and equal to the frame's value.
    const omegaGlider = island.spinMps / island.radiusM;
    const highFrame = rotatingFrameAcceleration(
      island.radiusM,
      omegaGlider,
      highGlider.pos.h,
      highGlider.velS,
      highGlider.velH,
    );
    expect(highGlider.effectiveG).toBeCloseTo(-highFrame.aH / STANDARD_GRAVITY_MPS2, 3);
    expect(highGlider.effectiveG).toBeLessThan(0.6);
    expect(lowGlider.effectiveG).toBeGreaterThan(0.95);
    expect(highGlider.velH).toBeGreaterThan(lowGlider.velH + 0.5);

    // Spinward flight feels heavier than anti-spinward flight at the same altitude.
    expect(lowGlider.effectiveG).toBeGreaterThan(antiGlider.effectiveG + 0.05);
  });
});
