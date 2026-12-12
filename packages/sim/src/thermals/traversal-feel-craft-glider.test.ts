import { INPUT_BUTTONS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { input } from '../core/test-fixtures.ts';
import {
  createWorld,
  DEFAULT_FOV_RAD,
  horizontalFovDegToVerticalRad,
  setFovDeg,
  setMode,
  setRing,
  teleport,
} from '../core/world.ts';
import { isCraftControllingView, isGliderControllingView } from '../craft/control.ts';
import {
  getCraftState,
  setCraftGround,
  setCraftReducedMotion,
  setCraftTier,
} from '../craft/state.ts';
import { system as craft } from '../craft/system.ts';
import { CRAFT_FLAG } from '../craft/types.ts';
import { createFlatGround, EYE_HEIGHT_M } from '../player/capsule.ts';
import { placePlayer, system as player, setPlayerGround } from '../player/system.ts';
import {
  setTraversalFeelReducedMotion,
  TRAVERSAL_FEEL,
  TRAVERSAL_FEEL_FLAG,
} from '../player/traversal-feel.ts';
import { getGliderState, setThermalsGround, setThermalsReducedMotion } from './state.ts';
import { system as thermals } from './system.ts';
import { RING_THERMALS_FLAG } from './types.ts';

const ring = ringSpecFromName('amber-hollow', presets.small).spec;
const C = ring.circumferenceM;
const SYSTEMS = [player, craft, thermals] as const;

function makeWorld(flags: readonly string[], groundH = 5) {
  const ground = createFlatGround(C, groundH);
  const w = createWorld(flags);
  setRing(w, ring, { ts0: 10, s: 0, u: 0, h: groundH + EYE_HEIGHT_M }, [0, 0]);
  setPlayerGround(w, ground);
  setCraftGround(w, ground);
  setThermalsGround(w, ground);
  placePlayer(w, ground, { ts0: 10, s: 0, u: 0, h: groundH }, [0, 0]);
  return w;
}

describe('traversal-feel PR B: Suit boost-hop -> Glider handoff & craft/glider dynamic FOV', () => {
  it('stays 100% dormant when ?flags=traversal-feel is off (3 m glider AGL + static FOV)', () => {
    const w = makeWorld([CRAFT_FLAG, RING_THERMALS_FLAG]);
    const c = { x: 0, y: 0 };
    stepWorld(w, SYSTEMS, input(), c);

    // Normal 1 m ground jump cannot deploy glider when traversal-feel is off (AGL < 3.0 m).
    stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }), c);
    for (let i = 0; i < 12; i++) stepWorld(w, SYSTEMS, input({ moveY: 1, jumpPresses: 1 }), c);
    stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 2 }), c);
    expect(getGliderState(w)?.active).toBe(false);
    expect(w.view.fovRad).toBe(DEFAULT_FOV_RAD);

    // Mounted flycycle boost leaves FOV completely static when traversal-feel is off.
    setCraftTier(w, 'flycycle');
    for (let i = 0; i < 90; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), c);
    }
    expect(w.view.fovRad).toBe(DEFAULT_FOV_RAD);
  });

  it('deploys MV2 Glider straight from a flat-ground Space -> Space sprint jump under ?flags=traversal-feel', () => {
    const w = makeWorld([RING_THERMALS_FLAG, TRAVERSAL_FEEL_FLAG]);
    const c = { x: 0, y: 0 };
    stepWorld(w, SYSTEMS, input(), c);

    // Sprint jump from flat ground reaches ~1.65 m apex (> 1.1 m threshold).
    stepWorld(
      w,
      SYSTEMS,
      input({ moveY: 1, buttons: INPUT_BUTTONS.run | INPUT_BUTTONS.jump, jumpPresses: 1 }),
      c,
    );
    // Climb to near apex (~24 ticks = 0.4 s) then press Space again to deploy glider!
    for (let i = 0; i < 24; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run, jumpPresses: 1 }), c);
    }
    stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 2 }), c);
    expect(getGliderState(w)?.active).toBe(true);
    expect(getGliderState(w)?.airspeedMps).toBeGreaterThanOrEqual(10);

    // Gliding smoothly widens FOV while active.
    for (let i = 0; i < 15; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, jumpPresses: 2 }), c);
    }
    expect(w.view.fovRad).toBeGreaterThan(DEFAULT_FOV_RAD + (2.0 * Math.PI) / 180);
  });

  it('hands off a Tier-1 Suit boost-hop seamlessly into MV2 Glider soaring with full horizontal velocity', () => {
    const w = makeWorld([CRAFT_FLAG, RING_THERMALS_FLAG, TRAVERSAL_FEEL_FLAG]);
    setCraftTier(w, 'suit');
    const c = { x: 0, y: 0 };
    stepWorld(w, SYSTEMS, input(), c);

    // 1. Ground jump (Space tap 1).
    stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }), c);
    for (let i = 0; i < 10; i++) stepWorld(w, SYSTEMS, input({ moveY: 1, jumpPresses: 1 }), c);

    // 2. Mid-air Suit boost-hop (Space tap 2) -> launches at ~18 m/s horizontal + 7 m/s vertical.
    stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 2 }), c);
    expect(getGliderState(w)?.active).toBe(false);

    // 3. Hold Space as Suit boost-hop reaches apex -> seamlessly hands off to MV2 Glider!
    let handedOff = false;
    let handoffSpeed = 0;
    for (let i = 0; i < 90; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 2 }), c);
      const g = getGliderState(w);
      if (g?.active) {
        handedOff = true;
        handoffSpeed = Math.hypot(g.velS, g.velU);
        break;
      }
    }
    expect(handedOff).toBe(true);
    expect(handoffSpeed).toBeGreaterThan(15);
    expect(w.view.fovRad).toBeGreaterThan(DEFAULT_FOV_RAD + (2.0 * Math.PI) / 180);
  });

  it('widens FOV smoothly on Flycycle and Ship and clamps strictly to 0 under reducedMotion', () => {
    for (const tier of ['flycycle', 'ship'] as const) {
      const w = makeWorld([CRAFT_FLAG, TRAVERSAL_FEEL_FLAG]);
      setCraftTier(w, tier);
      const c = { x: 0, y: 0 };
      for (let i = 0; i < 120; i++) {
        stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), c);
      }
      expect(w.view.fovRad).toBeGreaterThan(DEFAULT_FOV_RAD + (6.0 * Math.PI) / 180);
      expect(w.view.fovRad).toBeLessThanOrEqual(
        DEFAULT_FOV_RAD + TRAVERSAL_FEEL.fovHighSpeedBoostRad + 1e-6,
      );

      // Craft-level reducedMotion clamps FOV smoothly back to DEFAULT_FOV_RAD.
      setCraftReducedMotion(w, true);
      for (let i = 0; i < 120; i++) {
        stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), c);
      }
      expect(w.view.fovRad).toBeCloseTo(DEFAULT_FOV_RAD, 5);
    }

    // Glider-level reducedMotion decays sprint FOV smoothly back toward DEFAULT_FOV_RAD;
    // traversal-feel reducedMotion keeps FOV strictly locked at DEFAULT_FOV_RAD throughout.
    const wg = makeWorld([RING_THERMALS_FLAG, TRAVERSAL_FEEL_FLAG]);
    setThermalsReducedMotion(wg, true);
    const cg = { x: 0, y: 0 };
    stepWorld(wg, SYSTEMS, input(), cg);
    stepWorld(
      wg,
      SYSTEMS,
      input({ moveY: 1, buttons: INPUT_BUTTONS.run | INPUT_BUTTONS.jump, jumpPresses: 1 }),
      cg,
    );
    for (let i = 0; i < 24; i++) {
      stepWorld(wg, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run, jumpPresses: 1 }), cg);
    }
    const fovBeforeGlide = wg.view.fovRad;
    stepWorld(wg, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 2 }), cg);
    expect(getGliderState(wg)?.active).toBe(true);
    for (let i = 0; i < 20; i++) stepWorld(wg, SYSTEMS, input({ moveY: 1, jumpPresses: 2 }), cg);
    expect(wg.view.fovRad).toBeLessThan(fovBeforeGlide);

    const wLocked = makeWorld([RING_THERMALS_FLAG, TRAVERSAL_FEEL_FLAG]);
    setTraversalFeelReducedMotion(wLocked, true);
    const cl = { x: 0, y: 0 };
    stepWorld(wLocked, SYSTEMS, input(), cl);
    stepWorld(
      wLocked,
      SYSTEMS,
      input({ moveY: 1, buttons: INPUT_BUTTONS.run | INPUT_BUTTONS.jump, jumpPresses: 1 }),
      cl,
    );
    for (let i = 0; i < 24; i++) {
      stepWorld(
        wLocked,
        SYSTEMS,
        input({ moveY: 1, buttons: INPUT_BUTTONS.run, jumpPresses: 1 }),
        cl,
      );
    }
    stepWorld(
      wLocked,
      SYSTEMS,
      input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 2 }),
      cl,
    );
    expect(getGliderState(wLocked)?.active).toBe(true);
    for (let i = 0; i < 20; i++) {
      stepWorld(wLocked, SYSTEMS, input({ moveY: 1, jumpPresses: 2 }), cl);
    }
    expect(wLocked.view.fovRad).toBe(DEFAULT_FOV_RAD);
  });

  it('does not let Suit boost hijack active MV2 Glider on Space flare taps and restores custom base FOV (#5287)', () => {
    const w = makeWorld([CRAFT_FLAG, RING_THERMALS_FLAG, TRAVERSAL_FEEL_FLAG], 0);
    setCraftTier(w, 'suit');
    const customBaseFov = setFovDeg(w, 95);
    expect(customBaseFov).toBeCloseTo(horizontalFovDegToVerticalRad(95), 8);
    expect(customBaseFov).toBeGreaterThan(DEFAULT_FOV_RAD + 0.1);

    const c = { x: 0, y: 0 };
    stepWorld(w, SYSTEMS, input(), c);

    // 1. Launch into MV2 Glider via high-elevation Suit boost-hop handoff from a mesa (`h = 60 m`).
    const highGround = createFlatGround(C, 60);
    setPlayerGround(w, highGround);
    setCraftGround(w, highGround);
    setThermalsGround(w, highGround);
    placePlayer(w, highGround, { ts0: 10, s: 0, u: 0, h: 60 }, [0, 0]);
    stepWorld(w, SYSTEMS, input(), c);
    stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }), c);
    for (let i = 0; i < 8; i++) stepWorld(w, SYSTEMS, input({ moveY: 1, jumpPresses: 1 }), c);
    stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 2 }), c);

    let handedOff = false;
    for (let i = 0; i < 90; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 2 }), c);
      if (getGliderState(w)?.active) {
        handedOff = true;
        break;
      }
    }
    expect(handedOff).toBe(true);
    expect(isGliderControllingView(w)).toBe(true);
    expect(isCraftControllingView(w)).toBe(false);

    // 2. Cruise long enough for Suit capacitor to recharge above boostMinEnergy (0.35), then
    // press/tap Space to flare the glider: Suit must NOT hijack view control or clobber speed.
    for (let i = 0; i < 120 && getGliderState(w)?.active; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, jumpPresses: 2 }), c);
    }
    expect(getGliderState(w)?.active).toBe(true);
    expect(getCraftState(w)?.energy ?? 0).toBeGreaterThanOrEqual(0.35);

    for (let flareTap = 0; flareTap < 4; flareTap++) {
      const presses = 3 + flareTap;
      stepWorld(
        w,
        SYSTEMS,
        input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: presses }),
        c,
      );
      stepWorld(w, SYSTEMS, input({ moveY: 1, jumpPresses: presses }), c);
      expect(getGliderState(w)?.active).toBe(true);
      expect(isGliderControllingView(w)).toBe(true);
      expect(isCraftControllingView(w)).toBe(false);
      expect(getGliderState(w)?.airspeedMps ?? 0).toBeGreaterThan(10);
      expect(Math.hypot(getCraftState(w)?.velS ?? 0, getCraftState(w)?.velU ?? 0)).toBeGreaterThan(
        10,
      );
      expect(w.view.fovRad).toBeGreaterThan(customBaseFov);
    }

    // 3. Dive directly to touchdown WITH Suit still equipped -> restores custom base FOV cleanly
    // and re-allows subsequent jump -> Suit dash on the next airborne takeoff.
    for (let i = 0; i < 600 && getGliderState(w)?.active; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.crouch, jumpPresses: 6 }), c);
    }
    expect(getGliderState(w)?.active).toBe(false);
    expect(w.view.fovRad).toBeCloseTo(customBaseFov, 6);

    stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 7 }), c);
    for (let i = 0; i < 8; i++) stepWorld(w, SYSTEMS, input({ moveY: 1, jumpPresses: 7 }), c);
    stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 8 }), c);
    expect(isCraftControllingView(w)).toBe(true);

    // 4. Yielding an active glider to fly mode also restores custom base FOV cleanly.
    setCraftTier(w, 'none');
    teleport(w, { ts0: 10, s: 0, u: 0, h: 100 }, [0, 0]);
    stepWorld(w, SYSTEMS, input({ jumpPresses: 8 }), c);
    stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 9 }), c);
    expect(getGliderState(w)?.active).toBe(true);
    setMode(w, 'fly');
    stepWorld(w, SYSTEMS, input({ jumpPresses: 9 }), c);
    expect(getGliderState(w)?.active).toBe(false);
    expect(w.view.fovRad).toBeCloseTo(customBaseFov, 6);
  });

  it('meets steady-state craft + thermals + traversal-feel CPU budget via measureBudget', async () => {
    const w = makeWorld([CRAFT_FLAG, RING_THERMALS_FLAG, TRAVERSAL_FEEL_FLAG]);
    setCraftTier(w, 'flycycle');
    const c = { x: 0, y: 0 };
    const boostIn = input({ moveY: 1, buttons: INPUT_BUTTONS.run });
    for (let i = 0; i < 60; i++) stepWorld(w, SYSTEMS, boostIn, c);

    const ticks = 600;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < ticks; i++) stepWorld(w, SYSTEMS, boostIn, c);
      },
      { rounds: 3, warmups: 1 },
    );
    const usPerTick = (m.normalisedMs / ticks) * 1000;
    console.log(
      `traversal-feel PR B (flycycle+thermals+FOV): ${usPerTick.toFixed(2)} us/tick after runner factor ${m.runnerFactor.toFixed(2)}`,
    );
    // Real budget 150 us/tick; 10x CI cap 1.5 ms/tick (AGENTS.md rule 9).
    expect(m.normalisedMs / ticks).toBeLessThan(1.5);
  });
});
