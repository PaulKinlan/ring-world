// Defensive guards for personal craft physics (suit boost, flycycle, personal ship): invalid
// tiers, missing tuning/controls/ring, host stalls, runaway trajectories and malformed
// ground/water callbacks. Valid input keeps its exact outputs (step.test.ts, wasm.test.ts).
import type { Ground, RingPos, Water } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input } from '../core/test-fixtures.ts';
import { createWorld, setRing } from '../core/world.ts';
import { createFlatGround, EYE_HEIGHT_M } from '../player/capsule.ts';
import { setPlayerGround } from '../player/system.ts';
import {
  getCraftState,
  getOrCreateCraftRuntime,
  isCraftMounted,
  mountCraft,
  setCraftGround,
  setCraftTier,
} from './state.ts';
import {
  createCraftState,
  isCraftTier,
  MAX_CRAFT_STEP_DT_S,
  MAX_CRAFT_TRAJECTORY_TICKS,
  sampleCraftSupport,
  stepCraft,
  stepCraftTrajectory,
  stepCraftTs,
} from './step.ts';
import type { DEFAULT_CRAFT_TUNING } from './tuning.ts';
import type { CraftControls, CraftState, CraftTier, MountedCraftTier } from './types.ts';
import { CRAFT_FLAG } from './types.ts';

const DT = 1 / 60;
const { spec } = ringSpecFromName('craft-guards', presets.small);
const C = spec.circumferenceM;

function controls(overrides: Partial<CraftControls> = {}): CraftControls {
  return {
    forward: 0,
    strafe: 0,
    ascend: false,
    descend: false,
    boost: false,
    boostPressed: false,
    yaw: 0,
    pitch: 0,
    reducedMotion: false,
    ...overrides,
  };
}

function snapshot(s: CraftState) {
  return {
    tier: s.tier,
    pos: { ...s.pos },
    velS: s.velS,
    velU: s.velU,
    velH: s.velH,
    rollRad: s.rollRad,
    energy: s.energy,
    boostActive: s.boostActive,
    rechargeDelayS: s.rechargeDelayS,
    altAglM: s.altAglM,
    grounded: s.grounded,
  };
}

function isFiniteState(s: CraftState): boolean {
  return [s.pos.ts0, s.pos.s, s.pos.u, s.pos.h, s.velS, s.velU, s.velH, s.rollRad, s.energy].every(
    Number.isFinite,
  );
}

describe('craft step guards', () => {
  it('recognises exactly the four craft tiers', () => {
    for (const t of ['none', 'suit', 'flycycle', 'ship']) expect(isCraftTier(t)).toBe(true);
    for (const t of ['', 'Ship', 'toString', '__proto__', 'constructor', null, undefined, 3]) {
      expect(isCraftTier(t)).toBe(false);
    }
  });

  it('caps a host-stall tick at MAX_CRAFT_STEP_DT_S on both the WASM and TS paths', () => {
    const flat = createFlatGround(C, 0);
    for (const tier of ['flycycle', 'ship'] as const) {
      for (const ground of [null, flat]) {
        const pos: RingPos = { ts0: 3, s: 10, u: 0, h: 4 };
        const stalled = createCraftState(pos, C, tier);
        const capped = createCraftState(pos, C, tier);
        const c = controls({ forward: 1, boost: true });
        stepCraft(stalled, spec, ground, null, c, 30);
        stepCraft(capped, spec, ground, null, c, MAX_CRAFT_STEP_DT_S);
        expect(snapshot(stalled)).toEqual(snapshot(capped));
        expect(isFiniteState(stalled)).toBe(true);
      }
    }
    // The cap never touches the fixed sim tick.
    const a = createCraftState({ ts0: 3, s: 10, u: 0, h: 4 }, C, 'flycycle');
    const b = createCraftState({ ts0: 3, s: 10, u: 0, h: 4 }, C, 'flycycle');
    stepCraft(a, spec, createFlatGround(C, 0), null, controls({ forward: 1 }), DT);
    stepCraftTs(b, spec, createFlatGround(C, 0), null, controls({ forward: 1 }), DT);
    expect(snapshot(a)).toEqual(snapshot(b));
  });

  it('caps trajectory tick counts at MAX_CRAFT_TRAJECTORY_TICKS', () => {
    const pos: RingPos = { ts0: 3, s: 10, u: 0, h: 400 };
    const huge = createCraftState(pos, C, 'ship');
    const capped = createCraftState(pos, C, 'ship');
    stepCraftTrajectory(huge, spec, controls(), DT, 1e12);
    stepCraftTrajectory(capped, spec, controls(), DT, MAX_CRAFT_TRAJECTORY_TICKS);
    expect(snapshot(huge)).toEqual(snapshot(capped));
  });

  it('steps a corrupted tier (or prototype key) as none instead of throwing', () => {
    for (const bad of ['bogus', 'toString', '__proto__']) {
      const st = createCraftState({ ts0: 1, s: 5, u: 0, h: 2 }, C, 'ship');
      st.tier = bad as CraftTier;
      expect(() =>
        stepCraft(st, spec, createFlatGround(C, 0), null, controls({ forward: 1 }), DT),
      ).not.toThrow();
      expect(st.tier).toBe('none');
      expect(st.mounted).toBe(false);
      expect(isFiniteState(st)).toBe(true);
    }
  });

  it('falls back to the default tuning when a custom tuning lacks the tier', () => {
    const flat = createFlatGround(C, 0);
    for (const tier of ['suit', 'flycycle', 'ship'] as const) {
      for (const ground of [null, flat]) {
        const pos: RingPos = { ts0: 2, s: 20, u: 0, h: 3 };
        const custom = createCraftState(pos, C, tier);
        const reference = createCraftState(pos, C, tier);
        const c = controls({ forward: 1, boostPressed: true });
        const broken = {} as typeof DEFAULT_CRAFT_TUNING;
        expect(() => stepCraft(custom, spec, ground, null, c, DT, broken)).not.toThrow();
        stepCraft(reference, spec, ground, null, c, DT);
        expect(snapshot(custom)).toEqual(snapshot(reference));
      }
    }
  });

  it('treats missing controls as neutral, and a missing ring or state as a no-op', () => {
    const flat = createFlatGround(C, 0);
    for (const ground of [null, flat]) {
      const a = createCraftState({ ts0: 2, s: 20, u: 0, h: 3 }, C, 'flycycle');
      const b = createCraftState({ ts0: 2, s: 20, u: 0, h: 3 }, C, 'flycycle');
      stepCraft(a, spec, ground, null, null as unknown as CraftControls, DT);
      stepCraft(b, spec, ground, null, controls(), DT);
      expect(snapshot(a)).toEqual(snapshot(b));
    }

    const st = createCraftState({ ts0: 2, s: 20, u: 0, h: 3 }, C, 'ship');
    const before = snapshot(st);
    expect(stepCraft(st, null as never, null, null, controls(), DT)).toBe(st);
    expect(stepCraftTrajectory(st, undefined as never, controls(), DT, 10)).toBe(st);
    expect(snapshot(st)).toEqual(before);
    expect(() => stepCraft(null as never, spec, null, null, controls(), DT)).not.toThrow();
    const noPos = { ...st, pos: null } as unknown as CraftState;
    expect(stepCraftTs(noPos, spec, null, null, controls(), DT)).toBe(noPos);
  });

  it('survives water callbacks that return nothing and capsule sweeps without a hit', () => {
    const noWater = { waterAt: () => undefined } as unknown as Water;
    const sup = sampleCraftSupport({ ts0: 0, s: 1, u: 0, h: 0 }, createFlatGround(C, 2), noWater, {
      groundH: 0,
      supportH: 0,
      overWater: false,
    });
    expect(sup).toEqual({ groundH: 2, supportH: 2, overWater: false });

    const fly = createCraftState({ ts0: 2, s: 20, u: 0, h: 3 }, C, 'flycycle');
    for (let i = 0; i < 30; i++) {
      stepCraft(fly, spec, createFlatGround(C, 0), noWater, controls({ forward: 1 }), DT);
    }
    expect(isFiniteState(fly)).toBe(true);

    const flat = createFlatGround(C, 0);
    for (const sweep of [() => undefined, () => ({}), () => ({ pos: null, hitNormal: 'x' })]) {
      const ground = { heightAt: flat.heightAt, sweepCapsule: sweep } as unknown as Ground;
      const suit = createCraftState({ ts0: 2, s: 20, u: 0, h: 5 }, C, 'suit');
      suit.grounded = false;
      expect(() =>
        stepCraft(suit, spec, ground, noWater, controls({ forward: 1, boostPressed: true }), DT),
      ).not.toThrow();
      expect(isFiniteState(suit)).toBe(true);
    }
  });
});

describe('craft state and system guards', () => {
  function makeWorld() {
    const ground = createFlatGround(C, 0);
    const w = createWorld([CRAFT_FLAG]);
    setRing(w, spec, { ts0: 2, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, ground);
    setCraftGround(w, ground);
    return w;
  }

  it('ignores mount and tier requests that are not craft tiers', () => {
    const w = makeWorld();
    const view = { ...w.view.pos };
    mountCraft(w, 'toString' as MountedCraftTier);
    mountCraft(w, 'suit' as MountedCraftTier);
    expect(isCraftMounted(w)).toBe(false);
    expect(w.view.pos).toEqual(view);
    expect(Number.isFinite(w.view.pos.h)).toBe(true);

    setCraftTier(w, 'ship');
    expect(getCraftState(w)?.tier).toBe('ship');
    setCraftTier(w, 'bogus' as CraftTier);
    setCraftTier(w, '__proto__' as CraftTier);
    expect(getCraftState(w)?.tier).toBe('ship');
    expect(isCraftMounted(w)).toBe(true);
  });

  it('drops a corrupted runtime tier to none on tick instead of reading undefined tuning', () => {
    const w = makeWorld();
    const systems = discoverSystems();
    mountCraft(w, 'flycycle');
    getOrCreateCraftRuntime(w).state.tier = 'hovercar' as CraftTier;
    expect(() => stepWorld(w, systems, input({ moveY: 1 }), { x: 0, y: 0 })).not.toThrow();
    const st = getCraftState(w);
    expect(st?.tier).toBe('none');
    expect(st?.mounted).toBe(false);
    expect(Number.isFinite(w.view.pos.h)).toBe(true);
  });

  it('recovers a non-finite suit capacitor while walking so the dash is not lost for good', () => {
    const w = makeWorld();
    const systems = discoverSystems();
    setCraftTier(w, 'suit');
    const rt = getOrCreateCraftRuntime(w);
    rt.state.energy = Number.NaN;
    rt.state.rechargeDelayS = Number.POSITIVE_INFINITY;
    stepWorld(w, systems, input({}), { x: 0, y: 0 });
    expect(rt.state.energy).toBe(1);
    expect(rt.state.rechargeDelayS).toBe(0);
  });
});
