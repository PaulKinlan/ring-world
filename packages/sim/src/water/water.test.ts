import {
  CIRC_QUANTUM_M,
  deltaPosS,
  type Ground,
  INPUT_BUTTONS,
  type InputState,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type Water,
  type WaterSample,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { heightAt, ringContext } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input, testRing } from '../core/test-fixtures.ts';
import type { World } from '../core/types.ts';
import { createWorld, setMode, setRing, teleport } from '../core/world.ts';
import { setCraftControllingView, setGliderControllingView } from '../craft/control.ts';
import { CRAFT_FLAG } from '../craft/types.ts';
import {
  createCapsuleState,
  createFlatGround,
  createHeightFieldGround,
  EYE_HEIGHT_M,
  WALK_SPEED_MPS,
} from '../player/capsule.ts';
import {
  getPlayerState,
  placePlayer,
  system as playerSystem,
  setPlayerGround,
} from '../player/system.ts';
import { surveyView } from '../survey/survey.ts';
import {
  FLOAT_FEET_DEPTH_M,
  SWIM_DEPTH_M,
  SWIM_EXIT_DEPTH_M,
  SWIM_RUN_SPEED_MPS,
  SWIM_SPEED_MPS,
  stepSwim,
  wadeFraction,
  wadeSpeedFactor,
  waterStep,
} from './controller.ts';
import {
  activeWater,
  defaultWaterForRing,
  getWaterState,
  isSimWaterPosInOneillWindow,
  isSimWaterVacuumRing,
  MAX_SIM_WATER_OPTION_B_PAIRS,
  NO_SIM_WATER_FLAG,
  registerSharedRingContext,
  resetWaterIfPresent,
  resolveSimWaterOptionBBandPairs,
  SIM_WATER_FLAG,
  setWorldWater,
  sharedRingContext,
  syncWaterStateForRing,
  wrapSimWaterAbsS,
} from './state.ts';
import { system as waterSystem } from './system.ts';

const C = 16 * CIRC_QUANTUM_M;
const TS0 = 10;

/** A fake Water: a river over the whole test area with the given surface, bed and flow. */
function fakeWater(
  surfaceM: number,
  bedAt: (s: number, u: number) => number,
  flow: { s: number; u: number } = { s: 0, u: 0 },
  kind: WaterSample['kind'] = 'river',
): Water {
  return {
    waterAt(ts0, s, u) {
      const absS = (ts0 - TS0) * 64 + s;
      const depthM = surfaceM - bedAt(absS, u);
      if (depthM <= 0) return { kind: 'none', surfaceM: Number.NaN, depthM: 0, flowS: 0, flowU: 0 };
      return { kind, surfaceM, depthM, flowS: flow.s, flowU: flow.u };
    },
  };
}

interface Rig {
  w: World;
  run(ticks: number, inp?: Partial<InputState>): void;
  foot(): RingPos;
}

function rig(opts: {
  bedAt: (s: number, u: number) => number;
  surfaceM: number;
  flow?: { s: number; u: number };
  startU?: number;
  startH?: number;
  flags?: string[];
}): Rig {
  const ring = { ...testRing(C), gravityG: 1 };
  const w = createWorld(opts.flags ?? [SIM_WATER_FLAG]);
  const startU = opts.startU ?? 0;
  const startFoot = opts.startH ?? opts.bedAt(0, startU);
  setRing(w, ring, { ts0: TS0, s: 0, u: startU, h: startFoot + EYE_HEIGHT_M }, [0, 0]);
  setPlayerGround(
    w,
    createHeightFieldGround((ts0, s, u) => opts.bedAt((ts0 - TS0) * 64 + s, u), C),
  );
  setWorldWater(w, fakeWater(opts.surfaceM, opts.bedAt, opts.flow));
  const systems = discoverSystems();
  const consumed = { x: 0, y: 0 };
  return {
    w,
    run(ticks, inp = {}) {
      for (let t = 0; t < ticks; t++) stepWorld(w, systems, input(inp), consumed);
    },
    foot() {
      const p = w.view.pos;
      return { ts0: p.ts0, s: p.s, u: p.u, h: p.h - EYE_HEIGHT_M };
    },
  };
}

const ORIGIN: RingPos = { ts0: TS0, s: 0, u: 0, h: 0 };

describe('water system', () => {
  it('runs after the clock and before fly and the player', () => {
    const names = discoverSystems().map((s) => s.name);
    expect(names.indexOf('clock')).toBeLessThan(names.indexOf('water'));
    expect(names.indexOf('water')).toBeLessThan(names.indexOf('fly'));
    expect(names.indexOf('water')).toBeLessThan(names.indexOf('player'));
  });

  it('stores the water at the player: kind, depth over the bed, depth at the feet, flow', () => {
    const r = rig({ bedAt: () => 0, surfaceM: 0.9, flow: { s: 0.5, u: -0.2 } });
    r.run(2);
    const st = getWaterState(r.w);
    expect(st.kind).toBe('river');
    expect(st.depthM).toBeCloseTo(0.9, 6);
    expect(st.feetDepthM).toBeCloseTo(0.9, 2);
    expect(st.flowS).toBe(0.5);
    expect(st.flowU).toBe(-0.2);
    expect(st.mode).toBe('wade');
  });
});

describe('walking, wading and swimming', () => {
  it('walks at full speed in water shallower than 0.4 m', () => {
    const r = rig({ bedAt: () => 0, surfaceM: 0.3 });
    r.run(1);
    const before = r.foot();
    r.run(60, { moveY: 1 });
    expect(getWaterState(r.w).mode).toBe('walk');
    expect(deltaPosS(before, r.foot(), C)).toBeCloseTo(WALK_SPEED_MPS, 3);
  });

  it('wades more slowly the deeper the water', () => {
    const speeds: number[] = [];
    for (const depth of [0.6, 0.9, 1.3]) {
      const r = rig({ bedAt: () => 0, surfaceM: depth });
      r.run(1);
      const before = r.foot();
      r.run(60, { moveY: 1 });
      expect(getWaterState(r.w).mode).toBe('wade');
      const v = deltaPosS(before, r.foot(), C);
      expect(v).toBeCloseTo(WALK_SPEED_MPS * wadeSpeedFactor(depth), 3);
      speeds.push(v);
    }
    expect(speeds[0]).toBeGreaterThan(speeds[1] as number);
    expect(speeds[1]).toBeGreaterThan(speeds[2] as number);
    expect(speeds[2]).toBeGreaterThan(0.5);
  });

  it('starts swimming past 1.4 m on a shelving bed, floats at the surface, and stands up again', () => {
    // Bed falls 5 cm per metre toward +u; the surface is at 0. Depth 1.4 m at u = 28 m.
    const bedAt = (_s: number, u: number) => -0.05 * Math.max(0, u);
    const r = rig({ bedAt, surfaceM: 0, startU: 20 });
    r.w.view.yaw = Math.PI / 2; // face +u
    r.run(1);
    expect(getWaterState(r.w).mode).toBe('wade');

    // Wade out until swimming.
    let swamAtU = Number.NaN;
    for (let t = 0; t < 60 * 30 && Number.isNaN(swamAtU); t++) {
      r.run(1, { moveY: 1 });
      if (getWaterState(r.w).mode === 'swim') swamAtU = r.foot().u;
    }
    expect(swamAtU).toBeGreaterThan(SWIM_DEPTH_M / 0.05 - 0.5);
    expect(swamAtU).toBeLessThan(SWIM_DEPTH_M / 0.05 + 1);

    // Swim further out and rest: the swimmer floats with the eyes just above the surface.
    r.run(60 * 4, { moveY: 1 });
    r.run(60 * 3);
    expect(getWaterState(r.w).mode).toBe('swim');
    expect(r.foot().h).toBeCloseTo(-FLOAT_FEET_DEPTH_M, 1);
    expect(r.w.view.pos.h).toBeGreaterThan(0);
    expect(getPlayerState(r.w)?.grounded).toBe(false);

    // Swim back toward the shore: stands up below the exit depth and wades again.
    r.w.view.yaw = -Math.PI / 2;
    let stoodAtU = Number.NaN;
    for (let t = 0; t < 60 * 30 && Number.isNaN(stoodAtU); t++) {
      r.run(1, { moveY: 1 });
      if (getWaterState(r.w).mode !== 'swim') stoodAtU = r.foot().u;
    }
    expect(stoodAtU).toBeLessThan(SWIM_EXIT_DEPTH_M / 0.05 + 0.1);
    expect(stoodAtU).toBeGreaterThan(SWIM_EXIT_DEPTH_M / 0.05 - 1);
    r.run(30, { moveY: 1 });
    expect(getWaterState(r.w).mode).toBe('wade');
    expect(getPlayerState(r.w)?.grounded).toBe(true);
    // Feet on the bed, never inside it.
    const f = r.foot();
    expect(f.h).toBeGreaterThanOrEqual(bedAt(0, f.u) - 1e-3);
  });

  it('swims at swim speed in still water', () => {
    const r = rig({ bedAt: () => -5, surfaceM: 0, startH: -FLOAT_FEET_DEPTH_M });
    r.run(60);
    expect(getWaterState(r.w).mode).toBe('swim');
    const before = r.foot();
    r.run(60, { moveY: 1 });
    expect(deltaPosS(before, r.foot(), C)).toBeCloseTo(SWIM_SPEED_MPS, 2);
  });

  it('is carried downstream at the flow speed', () => {
    const flow = { s: 1.5, u: 0.4 };
    const r = rig({ bedAt: () => -5, surfaceM: 0, flow, startH: -FLOAT_FEET_DEPTH_M });
    r.run(60);
    const before = r.foot();
    r.run(60 * 2);
    const after = r.foot();
    expect(deltaPosS(before, after, C) / 2).toBeCloseTo(flow.s, 3);
    expect((after.u - before.u) / 2).toBeCloseTo(flow.u, 3);
  });

  it('wading is pushed by the current, more the deeper it is', () => {
    const flow = { s: 1, u: 0 };
    const shallow = rig({ bedAt: () => 0, surfaceM: 0.6, flow });
    const deep = rig({ bedAt: () => 0, surfaceM: 1.2, flow });
    for (const r of [shallow, deep]) r.run(1);
    const b0 = shallow.foot();
    const b1 = deep.foot();
    shallow.run(60);
    deep.run(60);
    const v0 = deltaPosS(b0, shallow.foot(), C);
    const v1 = deltaPosS(b1, deep.foot(), C);
    expect(v0).toBeCloseTo(0.2, 3);
    expect(v1).toBeCloseTo(0.8, 3);
  });

  it('dives with crouch and rises back with jump', () => {
    const r = rig({ bedAt: () => -10, surfaceM: 0, startH: -FLOAT_FEET_DEPTH_M });
    r.run(30);
    r.run(120, { buttons: INPUT_BUTTONS.crouch });
    const dived = r.foot().h;
    expect(dived).toBeLessThan(-FLOAT_FEET_DEPTH_M - 1.5);
    expect(getWaterState(r.w).mode).toBe('swim');
    r.run(240, { buttons: INPUT_BUTTONS.jump });
    expect(r.foot().h).toBeGreaterThan(dived + 1.5);
    expect(r.foot().h).toBeLessThan(0);
  });

  it('a dive stops at the bed', () => {
    const r = rig({ bedAt: () => -3, surfaceM: 0, startH: -FLOAT_FEET_DEPTH_M });
    r.run(60 * 5, { buttons: INPUT_BUTTONS.crouch });
    expect(r.foot().h).toBeGreaterThanOrEqual(-3 - 1e-3);
    expect(r.foot().h).toBeLessThan(-2.9);
  });

  it('swimming forward along the bed while diving keeps its horizontal speed', () => {
    const r = rig({ bedAt: () => -3, surfaceM: 0, startH: -FLOAT_FEET_DEPTH_M });
    r.run(60 * 4, { buttons: INPUT_BUTTONS.crouch });
    expect(r.foot().h).toBeLessThan(-2.9);
    const before = r.foot();
    r.run(60, { moveY: 1, buttons: INPUT_BUTTONS.crouch });
    expect(deltaPosS(before, r.foot(), C)).toBeCloseTo(SWIM_SPEED_MPS, 2);
    expect(r.foot().h).toBeGreaterThanOrEqual(-3 - 1e-3);
  });

  it('a swimmer moved above deep water falls under gravity, not water drag', () => {
    const r = rig({ bedAt: () => -20, surfaceM: 0, startH: -FLOAT_FEET_DEPTH_M });
    r.run(60);
    expect(getWaterState(r.w).mode).toBe('swim');
    teleport(r.w, { ...r.w.view.pos, h: 50 + EYE_HEIGHT_M }, [0, 0]);
    r.run(30);
    expect(getWaterState(r.w).mode).not.toBe('swim');
    // Free fall for 0.5 s at 1 g is about 1.23 m; water drag would allow at most 0.6 m.
    expect(r.foot().h).toBeLessThan(50 - 1);
    r.run(60 * 8);
    expect(getWaterState(r.w).mode).toBe('swim');
  });

  it('a long fall into deep water ends floating, not on the bed', () => {
    const r = rig({ bedAt: () => -20, surfaceM: 0, startH: 30 });
    r.run(60 * 8);
    expect(getWaterState(r.w).mode).toBe('swim');
    expect(r.foot().h).toBeCloseTo(-FLOAT_FEET_DEPTH_M, 1);
  });

  it('fly mode ignores water', () => {
    const flow = { s: 2, u: 0 };
    const r = rig({ bedAt: () => -5, surfaceM: 0, flow, startH: -FLOAT_FEET_DEPTH_M });
    setMode(r.w, 'fly');
    const before = { ...r.w.view.pos };
    r.run(60);
    expect(getWaterState(r.w).kind).toBe('none');
    expect(getWaterState(r.w).mode).toBe('dry');
    expect(deltaPosS(before, r.w.view.pos, C)).toBeCloseTo(0, 9);
    expect(r.w.view.pos.h).toBeCloseTo(before.h, 9);
  });

  it('is on by default, with no flags', () => {
    const r = rig({ bedAt: () => 0, surfaceM: 0.9, flags: [] });
    r.run(2);
    expect(getWaterState(r.w).mode).toBe('wade');
  });

  it('does nothing with ?flags=no-sim-water', () => {
    const r = rig({
      bedAt: () => 0,
      surfaceM: 1.2,
      flow: { s: 1, u: 0 },
      flags: [NO_SIM_WATER_FLAG],
    });
    r.run(1);
    const before = r.foot();
    r.run(60, { moveY: 1 });
    expect(getWaterState(r.w).kind).toBe('none');
    expect(deltaPosS(before, r.foot(), C)).toBeCloseTo(WALK_SPEED_MPS, 3);
  });

  it('walks as before on dry ground with the flag on', () => {
    const ring = { ...testRing(C), gravityG: 1 };
    const w = createWorld([SIM_WATER_FLAG, CRAFT_FLAG]);
    setRing(w, ring, { ...ORIGIN, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, createFlatGround(C, 0));
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };
    for (let t = 0; t < 60; t++) stepWorld(w, systems, input({ moveY: 1 }), consumed);
    expect(deltaPosS(ORIGIN, w.view.pos, C)).toBeCloseTo(WALK_SPEED_MPS, 4);
    expect(getWaterState(w).mode).toBe('dry');
  });
});

describe('survey reads water', () => {
  const { spec } = ringSpecFromName('survey-water', presets.small);
  const ctx = ringContext(spec);
  const pos: RingPos = { ts0: 5, s: 10, u: 0, h: 0 };
  const groundH = heightAt(ctx, pos.ts0, pos.s, pos.u);
  pos.h = groundH + 3 + EYE_HEIGHT_M;

  it('reports the water kind and depth where the ray meets the surface', () => {
    const depth = 2.5;
    const water: Water = {
      waterAt(ts0, s, u) {
        const bed = heightAt(ctx, ts0, s, u);
        return {
          kind: 'lake',
          surfaceM: groundH + depth,
          depthM: groundH + depth - bed,
          flowS: 0,
          flowU: 0,
        };
      },
    };
    const view = { pos, yaw: 0, pitch: -Math.PI / 4 };
    const dry = surveyView(ctx, view);
    const wet = surveyView(ctx, view, water);
    expect(dry.water).toBeUndefined();
    expect(wet.kind).toBe('ground');
    expect(wet.water?.kind).toBe('lake');
    expect(wet.water?.depthM).toBeGreaterThan(0);
    expect(wet.distanceM).toBeLessThan(dry.distanceM as number);
    // Eye is (3 + 1.65 - 2.5) m above the surface; at 45 deg the ray meets it at sqrt(2) times that.
    expect(wet.distanceM).toBeCloseTo((3 + EYE_HEIGHT_M - depth) * Math.SQRT2, 6);
  });

  it('sees water in front of a dry far bank', () => {
    // A lake only in a band 5 to 8 m ahead along s, its surface 1 m above the ground there; the
    // ray (pitch -10 deg) passes over the band and lands on dry ground far beyond it.
    const water: Water = {
      waterAt(ts0, s, u) {
        const ds = (ts0 - pos.ts0) * 64 + (s - pos.s);
        if (ds < 5 || ds > 8 || Math.abs(u - pos.u) > 5) {
          return { kind: 'none', surfaceM: Number.NaN, depthM: 0, flowS: 0, flowU: 0 };
        }
        const bed = heightAt(ctx, ts0, s, u);
        return { kind: 'lake', surfaceM: bed + 100, depthM: 100, flowS: 0, flowU: 0 };
      },
    };
    const view = { pos, yaw: 0, pitch: (-10 * Math.PI) / 180 };
    const dry = surveyView(ctx, view);
    const wet = surveyView(ctx, view, water);
    expect(dry.water).toBeUndefined();
    expect(wet.water?.kind).toBe('lake');
    expect(wet.distanceM).toBeGreaterThan(4.9);
    expect(wet.distanceM).toBeLessThan(8.2);
  });

  it('follows a sloping river surface to where the ray really meets it', () => {
    // Surface falls 0.05 m per metre along s from 1 m under the eye. Pitched down 0.1 rad, the
    // ray falls faster and meets it about 20 m out; a flat-plane guess would say about 10 m.
    const surfaceAt = (ds: number) => pos.h - 1 - 0.05 * ds;
    const water: Water = {
      waterAt(ts0, s, u) {
        const ds = (ts0 - pos.ts0) * 64 + (s - pos.s);
        const surf = surfaceAt(ds);
        const bed = heightAt(ctx, ts0, s, u);
        if (surf <= bed)
          return { kind: 'none', surfaceM: Number.NaN, depthM: 0, flowS: 0, flowU: 0 };
        return { kind: 'river', surfaceM: surf, depthM: surf - bed, flowS: 1, flowU: 0 };
      },
    };
    const pitch = -0.1;
    const res = surveyView(ctx, { pos, yaw: 0, pitch }, water);
    expect(res.water?.kind).toBe('river');
    // h(t) = pos.h + t sin(p) meets pos.h - 1 - 0.05 t cos(p) at t = -1 / (sin(p) + 0.05 cos(p)).
    const t = -1 / (Math.sin(pitch) + 0.05 * Math.cos(pitch));
    expect(t).toBeGreaterThan(19);
    expect(res.distanceM).toBeCloseTo(t, 3);
  });

  it('leaves dry ground and groundwater alone', () => {
    const water: Water = {
      waterAt: () => ({ kind: 'groundwater', surfaceM: -100, depthM: 3, flowS: 0, flowU: 0 }),
    };
    const res = surveyView(ctx, { pos, yaw: 0, pitch: -Math.PI / 4 }, water);
    expect(res.kind).toBe('ground');
    expect(res.water).toBeUndefined();
  });

  it('resets stale swim hysteresis on teleport/placePlayer and ignores non-finite water samples (#581)', () => {
    const w = createWorld();
    const spec = ringSpecFromName('water-reset', presets.small).spec;
    const ground = createFlatGround(spec.circumferenceM, 0);
    setRing(w, spec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, ground);

    // Tile 0: deep water (3 m); Tile 1: wading-depth water (1.3 m, between SWIM_EXIT_DEPTH_M and SWIM_DEPTH_M);
    // Tile 2: non-finite surfaceM / depthM.
    setWorldWater(w, {
      waterAt(ts0) {
        if (ts0 === 0) return { kind: 'sea', surfaceM: 3, depthM: 3, flowS: 0, flowU: 0 };
        if (ts0 === 1) return { kind: 'lake', surfaceM: 1.3, depthM: 1.3, flowS: 0, flowU: 0 };
        return {
          kind: 'lake',
          surfaceM: Number.NaN,
          depthM: Number.POSITIVE_INFINITY,
          flowS: Number.NaN,
          flowU: Number.NaN,
        };
      },
    });

    const systems = [waterSystem, playerSystem];
    const consumed = { x: 0, y: 0 };
    for (let i = 0; i < 5; i++) stepWorld(w, systems, input(), consumed);
    expect(getWaterState(w).mode).toBe('swim');

    // Teleport from deep water into 1.3 m wading water: must wade (not stay stuck in swim).
    teleport(w, { ts0: 1, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    stepWorld(w, systems, input(), consumed);
    expect(getWaterState(w).mode).toBe('wade');

    // Non-finite water sample must be treated as dry without poisoning feetDepthM.
    teleport(w, { ts0: 2, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    stepWorld(w, systems, input(), consumed);
    expect(getWaterState(w).mode).toBe('dry');
    expect(getWaterState(w).kind).toBe('none');
    expect(Number.isFinite(getWaterState(w).feetDepthM)).toBe(true);

    // placePlayer immediately clears stale swim state even before the next tick.
    teleport(w, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    stepWorld(w, systems, input(), consumed);
    expect(getWaterState(w).mode).toBe('swim');
    placePlayer(w, ground, { ts0: 1, s: 10, u: 0, h: 0 }, [0, 0], { waterLevelM: -10 });
    expect(getWaterState(w).mode).toBe('dry');
  });

  it('guards non-finite inputs in wadeFraction, waterStep, and stepSwim without poisoning capsule state (#845)', () => {
    expect(wadeFraction(Number.NaN)).toBe(0);
    expect(wadeFraction(Number.POSITIVE_INFINITY)).toBe(0);
    expect(wadeSpeedFactor(Number.NaN)).toBe(1);

    const ground = createFlatGround(C, -5);
    const capsule = createCapsuleState({ ts0: 0, s: 10, u: 0, h: -2 }, C, false);
    capsule.velH = Number.NaN;
    stepSwim(
      capsule,
      ground,
      C,
      Number.NaN,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      { moveS: Number.NaN, moveU: Number.NaN, run: false, rise: false, dive: false },
      1 / 60,
    );
    expect(Number.isFinite(capsule.localS)).toBe(true);
    expect(Number.isFinite(capsule.localH)).toBe(true);

    stepSwim(
      capsule,
      ground,
      C,
      0,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      { moveS: Number.NaN, moveU: Number.NEGATIVE_INFINITY, run: false, rise: false, dive: false },
      1 / 60,
    );
    expect(Number.isFinite(capsule.velS)).toBe(true);
    expect(Number.isFinite(capsule.velU)).toBe(true);
    expect(Number.isFinite(capsule.velH)).toBe(true);
    expect(Number.isFinite(capsule.localS)).toBe(true);
    expect(Number.isFinite(capsule.localU)).toBe(true);
    expect(Number.isFinite(capsule.localH)).toBe(true);

    const w = createWorld([SIM_WATER_FLAG, CRAFT_FLAG]);
    const ws = getWaterState(w);
    ws.kind = 'river';
    ws.surfaceM = 0;
    ws.depthM = 0.9;
    ws.flowS = Number.NaN;
    ws.flowU = Number.POSITIVE_INFINITY;
    const move = { moveS: Number.NaN, moveU: 1, run: false, rise: false, dive: false };
    expect(waterStep(w, capsule, ground, C, move, 1 / 60)).toBe(false);
    expect(Number.isFinite(move.moveS)).toBe(true);
    expect(Number.isFinite(move.moveU)).toBe(true);

    // Guard invalid circumferenceM <= 0 and corrupted sweepCapsule returns during swim.
    expect(waterStep(w, capsule, ground, 0, move, 1 / 60)).toBe(false);
    stepSwim(capsule, ground, 0, 0, 1, 0, move, 1 / 60);
    const badGround: Ground = {
      heightAt: () => Number.NaN,
      sweepCapsule: () => ({
        pos: { ts0: 0, s: Number.NaN, u: 0, h: Number.NaN },
        hitNormal: [Number.NaN, 0, 1],
      }),
    };
    stepSwim(
      capsule,
      badGround,
      C,
      0,
      1,
      0,
      { moveS: 1, moveU: 0, run: false, rise: false, dive: false },
      1 / 60,
    );
    expect(Number.isFinite(capsule.localS)).toBe(true);
    expect(Number.isFinite(capsule.localU)).toBe(true);
    expect(Number.isFinite(capsule.localH)).toBe(true);
  });

  it('guards degenerate RingSpecs, non-finite pos/capsule coords, and resets swim hysteresis across ring switches', () => {
    // 1. Degenerate full RingSpec returns null instead of throwing in ringContext().
    const baseSpec = ringSpecFromName('amber-reach', presets.small).spec;
    expect(defaultWaterForRing({ ...baseSpec, circumferenceM: 0 })).toBeNull();
    expect(defaultWaterForRing({ ...baseSpec, widthM: -10 })).toBeNull();

    // 2. Non-finite world.view.pos does not call waterAt() and dries out WaterState.
    let waterCalls = 0;
    const spyWater: Water = {
      waterAt() {
        waterCalls++;
        return { kind: 'river', surfaceM: 2, depthM: 2, flowS: 0, flowU: 0 };
      },
    };
    const w = createWorld([SIM_WATER_FLAG, CRAFT_FLAG]);
    const rA = { ...testRing(C), gravityG: 1 };
    const rB = { ...testRing(C), gravityG: 1 };
    setRing(w, rA, { ts0: TS0, s: 0, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setWorldWater(w, spyWater);
    waterSystem.tick(w, 1 / 60);
    expect(waterCalls).toBe(1);
    const ws = getWaterState(w);
    ws.mode = 'swim';

    // Ring switch resets stale swim hysteresis even when waterSystem runs standalone.
    setRing(w, rB, { ts0: TS0, s: 0, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    waterSystem.tick(w, 1 / 60);
    expect(ws.mode).toBe('dry');
    expect(ws.kind).toBe('river');

    // Corrupt view.pos skips waterAt() cleanly and dries state.
    w.view.pos.s = Number.NaN;
    const callsBeforeNan = waterCalls;
    waterSystem.tick(w, 1 / 60);
    expect(waterCalls).toBe(callsBeforeNan);
    expect(ws.kind).toBe('none');
    expect(ws.mode).toBe('dry');

    // 3. Non-finite capsule coords do not poison feetDepthM or velH.
    ws.kind = 'river';
    ws.surfaceM = 2;
    ws.depthM = 2;
    const corruptCap = createCapsuleState(ORIGIN, C, false);
    corruptCap.localH = Number.NaN;
    const flat = createFlatGround(C, 0);
    const move = { moveS: 1, moveU: 0, run: false, rise: false, dive: false };
    expect(waterStep(w, corruptCap, flat, C, move, 1 / 60)).toBe(false);
    expect(ws.feetDepthM).toBe(0);
    expect(ws.mode).toBe('dry');

    corruptCap.velH = 0;
    stepSwim(corruptCap, flat, C, 2, 0, 0, move, 1 / 60);
    expect(corruptCap.velH).toBe(0);

    // 4. Throwing waterAt() dries WaterState cleanly; overflowing origin.h + localH and throwing ground do not crash.
    setWorldWater(w, {
      waterAt() {
        throw new Error('water query failed');
      },
    });
    w.view.pos.s = 5;
    expect(() => waterSystem.tick(w, 1 / 60)).not.toThrow();
    expect(ws.mode).toBe('dry');
    expect(ws.kind).toBe('none');

    ws.kind = 'river';
    ws.surfaceM = 2;
    ws.depthM = 2;
    const overflowCap = createCapsuleState({ ts0: TS0, s: 0, u: 0, h: 1e308 }, C, false);
    overflowCap.localH = 1e308;
    expect(waterStep(w, overflowCap, flat, C, move, 1 / 60)).toBe(false);
    expect(ws.mode).toBe('dry');

    const throwingGround: Ground = {
      heightAt() {
        throw new Error('ground height boom');
      },
      sweepCapsule() {
        throw new Error('ground sweep boom');
      },
    };
    const swimCap = createCapsuleState({ ts0: TS0, s: 0, u: 0, h: 0 }, C, false);
    expect(() =>
      stepSwim(swimCap, throwingGround, C, 2, 1e308, 0, { ...move, moveS: 1e308 }, 1 / 60),
    ).not.toThrow();
    expect(Number.isFinite(swimCap.velS)).toBe(true);
    expect(Number.isFinite(swimCap.localS)).toBe(true);
  });

  it('enforces defaulted O’Neill Option B dry glass bays, vacuum dryness, craft/glider isolation & traversal-feel sprint-swim cap (#5577)', () => {
    const base = ringSpecFromName('island-three', presets.small).spec;
    const { bands: _omit, ...withoutBands } = base;
    const oneillDefaulted: RingSpec = {
      ...withoutBands,
      ends: 'caps',
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1',
    };
    const oneillOptionA: RingSpec = {
      ...oneillDefaulted,
      bands: 1,
      generator: 'oneill-habitat-v1',
    };

    expect(resolveSimWaterOptionBBandPairs(oneillDefaulted)).toBe(3);
    expect(resolveSimWaterOptionBBandPairs({ ...oneillDefaulted, bands: 6 })).toBe(3);
    expect(resolveSimWaterOptionBBandPairs({ ...oneillDefaulted, bands: 3 })).toBe(3);
    expect(resolveSimWaterOptionBBandPairs(oneillOptionA)).toBe(0);
    expect(resolveSimWaterOptionBBandPairs(base)).toBe(0);

    const glassAbsS = oneillDefaulted.circumferenceM * (1.72 / 3);
    const glassPos: RingPos = {
      ts0: Math.floor(glassAbsS / TILE_BASE_M),
      s: glassAbsS % TILE_BASE_M,
      u: 0,
      h: EYE_HEIGHT_M,
    };
    const landAbsS = oneillDefaulted.circumferenceM * (1.25 / 3);
    const landPos: RingPos = {
      ts0: Math.floor(landAbsS / TILE_BASE_M),
      s: landAbsS % TILE_BASE_M,
      u: 0,
      h: EYE_HEIGHT_M,
    };
    expect(glassPos.ts0).toBeGreaterThan(100);
    expect(isSimWaterPosInOneillWindow(oneillDefaulted, glassPos)).toBe(true);
    expect(isSimWaterPosInOneillWindow(oneillDefaulted, landPos)).toBe(false);
    expect(isSimWaterPosInOneillWindow(oneillOptionA, glassPos)).toBe(false);

    // 1. O'Neill Option B glass bay stays strictly dry with 0 wasted waterAt calls; Land Strip samples normally.
    let waterQueries = 0;
    const spyLake: Water = {
      waterAt() {
        waterQueries++;
        return { kind: 'lake', surfaceM: 3, depthM: 3, flowS: 0.4, flowU: 0 };
      },
    };
    const w = createWorld([SIM_WATER_FLAG, CRAFT_FLAG]);
    setWorldWater(w, spyLake);
    setRing(w, oneillDefaulted, glassPos, [0, 0]);
    waterSystem.tick(w, 1 / 60);
    expect(waterQueries).toBe(0);
    expect(getWaterState(w).kind).toBe('none');
    expect(getWaterState(w).mode).toBe('dry');

    teleport(w, landPos, [0, 0]);
    waterSystem.tick(w, 1 / 60);
    expect(waterQueries).toBe(1);
    expect(getWaterState(w).kind).toBe('lake');

    // 2. Vacuum ring (atmosphere.density === 0) stays strictly dry with 0 waterAt calls.
    const vacuumSpec: RingSpec = {
      ...base,
      atmosphere: { ...base.atmosphere, density: 0 },
    };
    expect(isSimWaterVacuumRing(vacuumSpec)).toBe(true);
    expect(isSimWaterVacuumRing(base)).toBe(false);
    expect(isSimWaterVacuumRing(testRing(C))).toBe(false);
    waterQueries = 0;
    setRing(w, vacuumSpec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    waterSystem.tick(w, 1 / 60);
    expect(waterQueries).toBe(0);
    expect(getWaterState(w).kind).toBe('none');
    expect(getWaterState(w).mode).toBe('dry');

    // 3. Mounted craft / active glider keeps WaterState cleanly dry while owning view.
    setRing(w, base, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    waterSystem.tick(w, 1 / 60);
    expect(getWaterState(w).kind).toBe('lake');

    setCraftControllingView(w, true);
    waterSystem.tick(w, 1 / 60);
    expect(getWaterState(w).kind).toBe('none');
    expect(getWaterState(w).mode).toBe('dry');
    setCraftControllingView(w, false);

    waterSystem.tick(w, 1 / 60);
    expect(getWaterState(w).kind).toBe('lake');
    setGliderControllingView(w, true);
    waterSystem.tick(w, 1 / 60);
    expect(getWaterState(w).kind).toBe('none');
    expect(getWaterState(w).mode).toBe('dry');
    setGliderControllingView(w, false);

    // 4. Bare-/ traversal-feel Strider sprint speed (11.7 m/s > RUN_SPEED_MPS) caps swim speed cleanly to SWIM_RUN_SPEED_MPS.
    const flatDeep = createFlatGround(C, -5);
    const cap = createCapsuleState({ ts0: TS0, s: 0, u: 0, h: -FLOAT_FEET_DEPTH_M }, C, false);
    const ws = getWaterState(w);
    ws.kind = 'lake';
    ws.surfaceM = 0;
    ws.depthM = 5;
    ws.flowS = 0;
    ws.flowU = 0;
    ws.mode = 'swim';
    const swimMove = { moveS: 11.7, moveU: 0, run: true, rise: false, dive: false };
    expect(waterStep(w, cap, flatDeep, C, swimMove, 1 / 60)).toBe(true);
    expect(cap.velS).toBeCloseTo(SWIM_RUN_SPEED_MPS, 6);
  });

  it('caps pathological Option B bands, normalizes generator, wraps extreme ts0/s, and guards nullish worlds', () => {
    const base = ringSpecFromName('oneill-water-edge', presets.small).spec;
    const oneillMixed: RingSpec = {
      ...base,
      ends: 'caps',
      bands: undefined,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: ' ONEILL-BANDED-V1 ',
    };

    expect(resolveSimWaterOptionBBandPairs(oneillMixed)).toBe(3);
    expect(resolveSimWaterOptionBBandPairs({ ...oneillMixed, bands: 1e9 })).toBe(
      MAX_SIM_WATER_OPTION_B_PAIRS,
    );
    expect(resolveSimWaterOptionBBandPairs({ ...oneillMixed, bands: 99 })).toBe(
      MAX_SIM_WATER_OPTION_B_PAIRS,
    );
    expect(resolveSimWaterOptionBBandPairs({ ...oneillMixed, bands: 1 })).toBe(0);

    const ringC = oneillMixed.circumferenceM;
    const baseHuge = wrapSimWaterAbsS({ ts0: 1e308, s: 0, u: 0, h: 1 }, ringC);
    expect(Number.isFinite(baseHuge)).toBe(true);
    const desiredGlassS = ringC * (1.72 / 3);
    const offsetS = (((desiredGlassS - baseHuge) % ringC) + ringC) % ringC;
    const hugeGlassPos: RingPos = { ts0: 1e308, s: offsetS, u: 0, h: 1 };
    expect(isSimWaterPosInOneillWindow(oneillMixed, hugeGlassPos)).toBe(true);
    expect(isSimWaterPosInOneillWindow(oneillMixed, [] as never)).toBe(false);
    expect(Number.isNaN(wrapSimWaterAbsS([] as never, ringC))).toBe(true);
    expect(isSimWaterVacuumRing([] as never)).toBe(false);
    expect(isSimWaterVacuumRing({ atmosphere: [] as never })).toBe(false);

    // Nullish/array worlds never throw in WeakMap helpers or waterSystem.tick.
    expect(() => resetWaterIfPresent(null as never)).not.toThrow();
    expect(() => setWorldWater(null as never, null)).not.toThrow();
    expect(activeWater(null as never)).toBeNull();
    expect(getWaterState(null as never).mode).toBe('dry');
    expect(syncWaterStateForRing(null as never, oneillMixed).mode).toBe('dry');
    expect(() => waterSystem.tick(null as never, 1 / 60)).not.toThrow();
    expect(() =>
      waterSystem.tick({ ring: oneillMixed, flags: new Set() } as never, 1 / 60),
    ).not.toThrow();
  });

  it('reuses registered shared RingContext without duplicating per-ring caches (#6076)', () => {
    const specA = ringSpecFromName('amber-reach', presets.small).spec;
    const specB = ringSpecFromName('cobalt-tide', presets.small).spec;
    const prebuiltA = ringContext(specA);
    registerSharedRingContext(specA, prebuiltA);
    expect(sharedRingContext(specA)).toBe(prebuiltA);

    // Mismatched spec/ctx or nullish args are ignored cleanly.
    const prebuiltB = ringContext(specB);
    registerSharedRingContext(specA, prebuiltB);
    registerSharedRingContext(null as never, prebuiltB);
    expect(sharedRingContext(specA)).toBe(prebuiltA);
    expect(sharedRingContext(specB)).not.toBe(prebuiltA);
  });
});
