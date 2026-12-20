import { deltaPosS, FRAME_BUDGET_MS, type Ground, INPUT_BUTTONS, type Water } from '@arcward/core';
import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { startPath } from '../core/path.ts';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input } from '../core/test-fixtures.ts';
import { createWorld, DEFAULT_FOV_RAD, setMode, setRing, teleport } from '../core/world.ts';
import { createFlatGround, createHeightFieldGround, EYE_HEIGHT_M } from '../player/capsule.ts';
import { getPlayerState, setPlayerGround } from '../player/system.ts';
import { TRAVERSAL_FEEL_FLAG } from '../player/traversal-feel.ts';
import { getWaterState, setWorldWater } from '../water/state.ts';
import { isCraftControllingView } from './control.ts';
import {
  CRAFT_ONEILL_INTERIOR_CEILING_FRAC,
  CRAFT_OPTION_B_WINDOW_FLOOR_SHIP_M,
  SHIP_SUMMON_CLEARANCE_M,
} from './envelope.ts';
import {
  dismountCraft,
  getCraftReducedMotion,
  getCraftState,
  getCraftVehicleAttitude,
  isCraftMounted,
  mountCraft,
  setCraftGround,
  setCraftReducedMotion,
  setCraftTier,
} from './state.ts';
import { createCraftState, stepCraft } from './step.ts';
import { system as craftSystem } from './system.ts';
import { DEFAULT_CRAFT_TUNING, MAX_COMFORT_ROLL_RAD, REDUCED_MOTION_ROLL_SCALE } from './tuning.ts';
import { CRAFT_FLAG } from './types.ts';

describe('craft system — discovery, flag gating, suit boost, mode/path precedence, lifecycle', () => {
  it('is auto-discovered at order 120 (after player, before survey) and completely inert without ?flags=craft', () => {
    const systems = discoverSystems();
    const names = systems.map((s) => s.name);
    expect(names).toContain('craft');
    expect(names.filter((n) => n === 'craft')).toHaveLength(1);
    expect(craftSystem.order).toBe(120);
    expect(names.indexOf('player')).toBeLessThan(names.indexOf('craft'));
    expect(names.indexOf('craft')).toBeLessThan(names.indexOf('survey'));

    const { spec } = ringSpecFromName('craft-inert', presets.small);
    const ground = createFlatGround(spec.circumferenceM, 0);

    // Compare worlds with and without craftSystem when ?flags=craft is absent: bit-identical.
    const wWith = createWorld();
    const wWithout = createWorld();
    setRing(wWith, spec, { ts0: 5, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setRing(wWithout, spec, { ts0: 5, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(wWith, ground);
    setPlayerGround(wWithout, ground);

    const systemsWithout = systems.filter((s) => s.name !== 'craft');
    const c1 = { x: 0, y: 0 };
    const c2 = { x: 0, y: 0 };
    for (let t = 0; t < 30; t++) {
      const inp = input({ moveY: 1, buttons: t === 5 ? INPUT_BUTTONS.jump : 0 });
      stepWorld(wWith, systems, inp, c1);
      stepWorld(wWithout, systemsWithout, inp, c2);
    }
    expect(wWith.view.pos).toEqual(wWithout.view.pos);
    expect(getCraftState(wWith)).toBeNull();
    expect(isCraftMounted(wWith)).toBe(false);
  });

  it('augments mid-air suit dash on second jump without touching walk, sprint, or grounded jumps', () => {
    const { spec } = ringSpecFromName('craft-suit', presets.small);
    const C = spec.circumferenceM;
    const ground = createFlatGround(C, 0);
    const systems = discoverSystems();

    // Baseline walking & single grounded jump without craft flag.
    const baseline = createWorld();
    setRing(baseline, spec, { ts0: 5, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(baseline, ground);

    // World with ?flags=craft and tier === 'suit'.
    const suited = createWorld([CRAFT_FLAG]);
    setRing(suited, spec, { ts0: 5, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(suited, ground);
    setCraftGround(suited, ground);
    setCraftTier(suited, 'suit');

    const cBase = { x: 0, y: 0 };
    const cSuit = { x: 0, y: 0 };

    // Ordinary walk + Shift sprint: bit-identical to baseline.
    for (let t = 0; t < 20; t++) {
      const inp = input({ moveY: 1, buttons: t >= 10 ? INPUT_BUTTONS.run : 0 });
      stepWorld(baseline, systems, inp, cBase);
      stepWorld(suited, systems, inp, cSuit);
    }
    expect(suited.view.pos).toEqual(baseline.view.pos);
    expect(getCraftState(suited)?.energy).toBe(1);

    // Initial grounded jump tick (stepCapsule flips grounded -> false at order 110):
    // must NOT fire suit dash or consume capacitor charge!
    const jump1 = input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 1 });
    stepWorld(baseline, systems, jump1, cBase);
    stepWorld(suited, systems, jump1, cSuit);
    expect(suited.view.pos).toEqual(baseline.view.pos);
    expect(getCraftState(suited)?.energy).toBe(1);
    expect(getCraftState(suited)?.boostActive).toBe(false);

    // Release jump for 2 airborne ticks so wasAirborne is armed and capsule carries live velocity.
    for (let t = 0; t < 2; t++) {
      const air = input({ moveY: 1, buttons: 0, jumpPresses: 1 });
      stepWorld(baseline, systems, air, cBase);
      stepWorld(suited, systems, air, cSuit);
    }
    const preDashCap = getPlayerState(suited);
    expect(preDashCap?.grounded).toBe(false);
    const preDashVelS = preDashCap?.velS ?? 0;
    const preDashVelH = preDashCap?.velH ?? 0;
    expect(preDashVelS).toBeGreaterThan(0.5);

    // Second jump press mid-air fires suit dash, preserving live capsule velocity + adding impulses.
    const dashInp = input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 2 });
    stepWorld(suited, systems, dashInp, cSuit);
    const afterDash = getCraftState(suited);
    expect(afterDash?.energy).toBeCloseTo(1 - DEFAULT_CRAFT_TUNING.suit.boostDrainPerS, 6);
    expect(afterDash?.boostActive).toBe(true);
    expect(afterDash?.discontinuity).toBe(true);
    expect(afterDash?.velS).toBeGreaterThan(
      preDashVelS + DEFAULT_CRAFT_TUNING.suit.cruiseSpeedMps - 1,
    );
    expect(afterDash?.velH).toBeGreaterThan(
      preDashVelH + DEFAULT_CRAFT_TUNING.suit.suitDashUpMps - 1,
    );

    // Verify recharge delay holds energy flat immediately after dash ignition,
    // and survives non-finite or negative dtS without poisoning rechargeDelayS.
    const energyAtDash = afterDash?.energy ?? 1;
    const delayAtDash = afterDash?.rechargeDelayS ?? 0;
    expect(delayAtDash).toBeGreaterThan(0);
    stepWorld(suited, systems, input({ moveY: 1, buttons: 0, jumpPresses: 2 }), cSuit, Number.NaN);
    stepWorld(suited, systems, input({ moveY: 1, buttons: 0, jumpPresses: 2 }), cSuit, -1);
    expect(getCraftState(suited)?.rechargeDelayS).toBe(delayAtDash);
    stepWorld(suited, systems, input({ moveY: 1, buttons: 0, jumpPresses: 2 }), cSuit);
    expect(getCraftState(suited)?.energy).toBe(energyAtDash);

    // Carry the full airborne arc across multiple ticks without velocity wipe from player resetCapsule.
    const posAtDash = { ...suited.view.pos };
    let peakH = suited.view.pos.h;
    for (let t = 0; t < 180; t++) {
      stepWorld(suited, systems, input({ moveY: 1, buttons: 0, jumpPresses: 2 }), cSuit);
      if (suited.view.pos.h > peakH) peakH = suited.view.pos.h;
      if (getCraftState(suited)?.grounded) break;
    }
    expect(peakH).toBeGreaterThan(EYE_HEIGHT_M + 2.5);
    expect(deltaPosS(posAtDash, suited.view.pos, C)).toBeGreaterThan(10);
    // Clean touchdown handoff back to player/system.ts at groundH + EYE_HEIGHT_M.
    expect(getCraftState(suited)?.grounded).toBe(true);
    expect(suited.view.pos.h).toBeCloseTo(EYE_HEIGHT_M, 2);

    // Next grounded ticks hand seamlessly back to player controller and recharge capacitor.
    const eLanded = getCraftState(suited)?.energy ?? 0;
    for (let t = 0; t < 60; t++) {
      stepWorld(suited, systems, input({ moveY: 0, buttons: 0, jumpPresses: 2 }), cSuit);
    }
    expect(getPlayerState(suited)?.grounded).toBe(true);
    expect(getCraftState(suited)?.energy).toBeGreaterThan(eLanded);
  });

  it('yields cleanly to debug fly mode, wheelAccum, and scripted camera paths', () => {
    const { spec } = ringSpecFromName('craft-precedence', presets.small);
    const ground = createFlatGround(spec.circumferenceM, 0);
    const systems = discoverSystems();
    const w = createWorld([CRAFT_FLAG]);
    setRing(w, spec, { ts0: 2, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, ground);
    setCraftGround(w, ground);
    mountCraft(w, 'flycycle');

    const consumed = { x: 0, y: 0 };
    // Prime and accelerate briefly on flycycle.
    for (let t = 0; t < 10; t++) {
      stepWorld(w, systems, input({ moveY: 1 }), consumed);
    }
    expect(isCraftMounted(w)).toBe(true);

    // Toggle into fly mode via flyToggle and adjust fly speed via wheelAccum.
    const prevLog10 = w.fly.speedLog10;
    stepWorld(
      w,
      systems,
      input({ moveY: 1, buttons: INPUT_BUTTONS.flyToggle, flyTogglePresses: 1, wheelAccum: 400 }),
      consumed,
    );
    expect(w.view.mode).toBe('fly');
    expect(w.fly.speedLog10).toBeGreaterThan(prevLog10);
    expect(getCraftState(w)?.boostActive).toBe(false);

    // Return to walk mode and start a scripted path: path keeps full authority over view.pos.
    setMode(w, 'walk');
    const pStart = { ts0: 10, s: 0, u: 0, h: 500 };
    const pEnd = { ts0: 10, s: 50, u: 0, h: 500 };
    startPath(w, [
      { pos: pStart, look: [0, 0], atS: 0 },
      { pos: pEnd, look: [0, 0], atS: 1 },
    ]);
    stepWorld(w, systems, input({ moveY: 1, flyTogglePresses: 1, wheelAccum: 400 }), consumed);
    expect(w.view.pos.ts0).toBe(10);
    expect(w.view.pos.h).toBeCloseTo(500, 3);
  });

  it('re-syncs with discontinuity on teleport/setRing/mount/dismount, emits lifecycle-only obs events, and survives NaN/dt<=0', () => {
    const spy = vi.spyOn(obs, 'event');
    try {
      const { spec: specA } = ringSpecFromName('craft-life-a', presets.small);
      const { spec: specB } = ringSpecFromName('craft-life-b', presets.bishop);
      const groundA = createFlatGround(specA.circumferenceM, 0);
      const groundB = createFlatGround(specB.circumferenceM, 10);
      const systems = discoverSystems();

      const w = createWorld([CRAFT_FLAG]);
      setRing(w, specA, { ts0: 1, s: 5, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
      setPlayerGround(w, groundA);
      setCraftGround(w, groundA);

      mountCraft(w, 'flycycle');
      expect(getCraftState(w)?.discontinuity).toBe(true);
      expect(isCraftMounted(w)).toBe(true);
      const eventsAfterMount = spy.mock.calls.filter(([n]) => String(n).startsWith('craft.'));
      expect(eventsAfterMount.map(([n]) => n)).toEqual(['craft.tier', 'craft.mount']);

      // Steady ticks without boost emit zero per-tick craft obs events.
      spy.mockClear();
      const consumed = { x: 0, y: 0 };
      for (let t = 0; t < 20; t++) {
        stepWorld(w, systems, input({ moveY: 1 }), consumed);
      }
      expect(spy.mock.calls.filter(([n]) => String(n).startsWith('craft.'))).toHaveLength(0);

      // Holding boost emits craft.boost.start exactly once on ignition.
      for (let t = 0; t < 5; t++) {
        stepWorld(w, systems, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), consumed);
      }
      expect(spy.mock.calls.filter(([n]) => n === 'craft.boost.start')).toHaveLength(1);

      // External teleport flags discontinuity and resets velocity.
      teleport(w, { ts0: 20, s: 3, u: 12, h: 10 }, [0, 0]);
      stepWorld(w, systems, input(), consumed);
      expect(getCraftState(w)?.discontinuity).toBe(true);
      expect(w.view.pos.ts0).toBe(20);

      // Ring switch at identical (ts0, s, u) with higher ground must not restore old ring's height.
      const prevPos = { ...w.view.pos };
      setPlayerGround(w, groundB);
      setCraftGround(w, groundB);
      setRing(
        w,
        specB,
        { ts0: prevPos.ts0, s: prevPos.s, u: prevPos.u, h: 10 + EYE_HEIGHT_M },
        [0, 0],
      );
      stepWorld(w, systems, input(), consumed);
      expect(getCraftState(w)?.discontinuity).toBe(true);
      expect(w.view.pos.ts0).toBe(prevPos.ts0);
      expect(w.view.pos.h).toBeGreaterThanOrEqual(
        10 +
          DEFAULT_CRAFT_TUNING.flycycle.minClearanceM +
          DEFAULT_CRAFT_TUNING.flycycle.eyeOffsetM -
          1e-4,
      );

      // Suit tier with active rechargeDelayS survives dtS = NaN and dtS = -1 without poisoning.
      setCraftTier(w, 'suit');
      const suitSt = getCraftState(w);
      expect(suitSt?.tier).toBe('suit');
      stepWorld(w, systems, input({ buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }), consumed);
      stepWorld(w, systems, input({ jumpPresses: 1 }), consumed);
      stepWorld(w, systems, input({ buttons: INPUT_BUTTONS.jump, jumpPresses: 2 }), consumed);
      // Land quickly or force grounded on flat groundB, then verify rechargeDelayS resists NaN/-1.
      teleport(w, { ts0: 3, s: 8, u: 0, h: 10 + EYE_HEIGHT_M }, [0, 0]);
      stepWorld(w, systems, input({ jumpPresses: 2 }), consumed);
      const delayBefore = getCraftState(w)?.rechargeDelayS ?? 0;
      stepWorld(w, systems, input({ jumpPresses: 2 }), consumed, Number.NaN);
      stepWorld(w, systems, input({ jumpPresses: 2 }), consumed, -1);
      expect(getCraftState(w)?.rechargeDelayS).toBe(delayBefore);
      mountCraft(w, 'flycycle');
      stepWorld(w, systems, input({ jumpPresses: 2 }), consumed);

      // Survives NaN/Infinity inputs and dtS <= 0 without corrupting state.
      stepWorld(
        w,
        systems,
        input({ moveX: Number.NaN, moveY: Number.POSITIVE_INFINITY }),
        consumed,
        1 / 60,
      );
      stepWorld(w, systems, input({ moveY: 1 }), consumed, 0);
      stepWorld(w, systems, input({ moveY: 1 }), consumed, -1);
      stepWorld(w, systems, input({ moveY: 1 }), consumed, Number.NaN);
      const st = getCraftState(w);
      expect(Number.isFinite(st?.pos.s)).toBe(true);
      expect(Number.isFinite(st?.pos.u)).toBe(true);
      expect(Number.isFinite(st?.pos.h)).toBe(true);
      expect(Number.isFinite(st?.velS)).toBe(true);
      expect(Number.isFinite(st?.rollRad)).toBe(true);
      expect(Number.isFinite(st?.energy)).toBe(true);

      // Dismount restores eye cleanly above support and emits craft.dismount.
      spy.mockClear();
      dismountCraft(w);
      expect(isCraftMounted(w)).toBe(false);
      expect(getCraftState(w)?.discontinuity).toBe(true);
      expect(w.view.pos.h).toBeGreaterThanOrEqual(10 + EYE_HEIGHT_M);
      expect(spy.mock.calls.filter(([n]) => n === 'craft.dismount')).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('propagates per-world reducedMotion into stepCraft across flycycle and ship to attenuate banking roll (#331)', () => {
    const { spec } = ringSpecFromName('craft-reduced-motion', presets.small);
    const ground = createFlatGround(spec.circumferenceM, 0);
    const systems = discoverSystems();

    for (const tier of ['flycycle', 'ship'] as const) {
      const normalWorld = createWorld([CRAFT_FLAG]);
      const calmWorld = createWorld([CRAFT_FLAG]);
      for (const w of [normalWorld, calmWorld]) {
        setRing(w, spec, { ts0: 2, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
        setPlayerGround(w, ground);
        setCraftGround(w, ground);
        mountCraft(w, tier);
      }

      expect(getCraftReducedMotion(normalWorld)).toBe(false);
      expect(getCraftReducedMotion(calmWorld)).toBe(false);
      setCraftReducedMotion(calmWorld, true);
      expect(getCraftReducedMotion(calmWorld)).toBe(true);

      const cNorm = { x: 0, y: 0 };
      const cCalm = { x: 0, y: 0 };
      let maxNormRoll = 0;
      let maxCalmRoll = 0;
      for (let t = 0; t < 45; t++) {
        // Right turn via cumulative mouse lookAccumX delta + forward/strafe carve.
        const inp = input({ moveY: 1, moveX: 0.6, lookAccumX: (t + 1) * 12 });
        stepWorld(normalWorld, systems, inp, cNorm);
        stepWorld(calmWorld, systems, inp, cCalm);
        maxNormRoll = Math.max(maxNormRoll, Math.abs(getCraftState(normalWorld)?.rollRad ?? 0));
        maxCalmRoll = Math.max(maxCalmRoll, Math.abs(getCraftState(calmWorld)?.rollRad ?? 0));
      }

      expect(maxNormRoll).toBeGreaterThan(0.02);
      expect(maxCalmRoll).toBeGreaterThan(0);
      expect(maxCalmRoll).toBeLessThanOrEqual(
        MAX_COMFORT_ROLL_RAD * REDUCED_MOTION_ROLL_SCALE + 1e-6,
      );
      expect(maxCalmRoll).toBeLessThan(maxNormRoll * 0.5);

      // Toggling reducedMotion back off restores full comfort envelope on subsequent turns.
      setCraftReducedMotion(calmWorld, false);
      expect(getCraftReducedMotion(calmWorld)).toBe(false);
    }
  });

  it('keeps full stepWorld craft tick within budget across flycycle and ship (budget < 0.10 ms craft / 2 ms sim, 10x CI cap)', async () => {
    const { spec } = ringSpecFromName('craft-bridge-perf', presets.small);
    const ground = createFlatGround(spec.circumferenceM, 0);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    const timingsUs = { flycycle: 0, ship: 0 };
    for (const tier of ['flycycle', 'ship'] as const) {
      const w = createWorld([CRAFT_FLAG]);
      setRing(w, spec, { ts0: 2, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
      setPlayerGround(w, ground);
      setCraftGround(w, ground);
      mountCraft(w, tier);
      setCraftReducedMotion(w, true);

      const inp = input({ moveY: 1, moveX: 0.4, buttons: INPUT_BUTTONS.run });
      for (let i = 0; i < 60; i++) stepWorld(w, systems, inp, consumed);

      const iterations = 500;
      const m = await measureBudget(
        () => {
          for (let i = 0; i < iterations; i++) {
            stepWorld(w, systems, inp, consumed);
          }
        },
        { rounds: 3, warmups: 0 },
      );
      const meanUs = (m.normalisedMs * 1000) / iterations;
      timingsUs[tier] = meanUs;
      // Real budgets: craft delta < 0.10 ms/tick (100 us), full sim.tick < 2.0 ms (2000 us); 10x CI guard = 1000 us.
      expect(meanUs).toBeLessThan(Math.min(FRAME_BUDGET_MS.sim * 1000, 1000));
    }
    console.info(
      `[sim-craft-bridge] stepWorld (reducedMotion + boost): flycycle=${timingsUs.flycycle.toFixed(2)} us/tick, ship=${timingsUs.ship.toFixed(2)} us/tick (craft budget 100 us, sim budget 2000 us)`,
    );
  });

  it('pauses player capsule & water step while craft owns view and clears stale swim on mount (#798)', () => {
    const { spec } = ringSpecFromName('craft-player-pause', presets.small);
    const C = spec.circumferenceM;
    const baseGround = createHeightFieldGround((_ts0, s) => (s >= 12 ? 3.5 : 0), C);
    let playerSweepCalls = 0;
    const spyGround = {
      heightAt: baseGround.heightAt,
      sweepCapsule: (...args: Parameters<typeof baseGround.sweepCapsule>) => {
        playerSweepCalls++;
        return baseGround.sweepCapsule(...args);
      },
    };
    const deepWater: Water = {
      waterAt: () => ({ kind: 'river', surfaceM: 2, depthM: 4, flowS: 1, flowU: 0 }),
    };

    const w = createWorld([CRAFT_FLAG]);
    setRing(w, spec, { ts0: 0, s: 5, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, spyGround);
    setCraftGround(w, baseGround);
    setWorldWater(w, deepWater);

    // Seed stale swimming state as if dismounting/mounting straight out of a river.
    const ws = getWaterState(w);
    ws.kind = 'river';
    ws.surfaceM = 2;
    ws.depthM = 4;
    ws.mode = 'swim';

    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    mountCraft(w, 'flycycle');
    expect(ws.mode).toBe('dry');
    expect(ws.kind).toBe('none');

    // Clear initial tick, then ride forward across water + rising step while descending trim.
    stepWorld(w, systems, input({ moveY: 1 }), consumed);
    playerSweepCalls = 0;
    for (let t = 0; t < 40; t++) {
      stepWorld(w, systems, input({ moveY: 1, buttons: INPUT_BUTTONS.crouch }), consumed);
      expect(getCraftState(w)?.discontinuity).toBe(false);
    }
    expect(playerSweepCalls).toBe(0);
    expect(ws.mode).toBe('dry');
    expect(getPlayerState(w)?.grounded).toBe(false);
    expect(getPlayerState(w)?.velS).toBe(0);

    // Dismount onto land resumes ordinary player capsule stepping cleanly.
    dismountCraft(w);
    stepWorld(w, systems, input({ moveY: 1 }), consumed);
    expect(playerSweepCalls).toBeGreaterThan(0);
  });

  it('blocks underwater suit dash ignition in swim mode and hands deep-water plunge cleanly to swim (#798)', () => {
    const spy = vi.spyOn(obs, 'event');
    try {
      const { spec } = ringSpecFromName('craft-suit-water', presets.small);
      const C = spec.circumferenceM;
      // Dry bank at u < 5 (ground = 5 m), deep lake at u >= 5 (ground = 0, surface = 4 m).
      const terrain = createHeightFieldGround((_ts0, _s, u) => (u < 5 ? 5 : 0), C);
      const lakeWater: Water = {
        waterAt: (_ts0, _s, u) =>
          u >= 5
            ? { kind: 'lake', surfaceM: 4, depthM: 4, flowS: 0, flowU: 0 }
            : { kind: 'none', surfaceM: Number.NaN, depthM: 0, flowS: 0, flowU: 0 },
      };

      const systems = discoverSystems();
      const consumed = { x: 0, y: 0 };

      // Part 1: swimming in deep water with suit tier must NOT ignite dash on Space/jump.
      const swimWorld = createWorld([CRAFT_FLAG]);
      setRing(swimWorld, spec, { ts0: 0, s: 10, u: 20, h: 3 }, [0, 0]);
      setPlayerGround(swimWorld, terrain);
      setCraftGround(swimWorld, terrain);
      setWorldWater(swimWorld, lakeWater);
      setCraftTier(swimWorld, 'suit');

      for (let t = 0; t < 5; t++) {
        stepWorld(swimWorld, systems, input(), consumed);
      }
      expect(getWaterState(swimWorld).mode).toBe('swim');
      expect(getPlayerState(swimWorld)?.grounded).toBe(false);

      spy.mockClear();
      for (let p = 1; p <= 4; p++) {
        stepWorld(
          swimWorld,
          systems,
          input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: p }),
          consumed,
        );
      }
      expect(spy.mock.calls.filter(([n]) => n === 'craft.boost.start')).toHaveLength(0);
      expect(getCraftState(swimWorld)?.energy).toBe(1);
      expect(getCraftState(swimWorld)?.boostActive).toBe(false);
      expect(getWaterState(swimWorld).mode).toBe('swim');

      // Part 2: jump off dry bank, double-jump dash forward into lake -> hands cleanly to swim, not seabed!
      const diveWorld = createWorld([CRAFT_FLAG]);
      setRing(diveWorld, spec, { ts0: 0, s: 10, u: 2, h: 5 + EYE_HEIGHT_M }, [Math.PI / 2, 0]);
      setPlayerGround(diveWorld, terrain);
      setCraftGround(diveWorld, terrain);
      setWorldWater(diveWorld, lakeWater);
      setCraftTier(diveWorld, 'suit');

      stepWorld(diveWorld, systems, input({ moveY: 1 }), consumed);
      stepWorld(
        diveWorld,
        systems,
        input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }),
        consumed,
      );
      stepWorld(diveWorld, systems, input({ moveY: 1, buttons: 0, jumpPresses: 1 }), consumed);
      stepWorld(
        diveWorld,
        systems,
        input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 2 }),
        consumed,
      );
      expect(getCraftState(diveWorld)?.boostActive).toBe(true);

      let minFootHInWater = Infinity;
      let enteredSwim = false;
      for (let t = 0; t < 240; t++) {
        stepWorld(diveWorld, systems, input({ moveY: 1, buttons: 0, jumpPresses: 2 }), consumed);
        if (diveWorld.view.pos.u >= 6 && getWaterState(diveWorld).mode === 'swim') {
          enteredSwim = true;
          minFootHInWater = Math.min(minFootHInWater, diveWorld.view.pos.h - EYE_HEIGHT_M);
          break;
        }
      }
      expect(enteredSwim).toBe(true);
      // Stopped by water swim handoff near lake surface (4 m), never plunging all the way to h = 0 bed.
      expect(minFootHInWater).toBeGreaterThan(1.5);
    } finally {
      spy.mockRestore();
    }
  });

  it('guards non-finite view.prev/view.pos and non-positive dtS across craft system & mount lifecycle (#946)', () => {
    const { spec } = ringSpecFromName('craft-sys-guards', presets.small);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    const seenFiniteArgs: boolean[] = [];
    const checkedGround: Ground = {
      heightAt(ts0, s, u) {
        seenFiniteArgs.push(Number.isFinite(ts0) && Number.isFinite(s) && Number.isFinite(u));
        return 0;
      },
      sweepCapsule: (_from, to) => ({ pos: to }),
    };

    const w = createWorld([CRAFT_FLAG]);
    setRing(w, spec, { ts0: 1, s: 5, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, checkedGround);
    setCraftGround(w, checkedGround);

    // 1. Suit telemetry mirror + mount/dismount with non-finite view.pos.
    setCraftTier(w, 'suit');
    w.view.pos.ts0 = Number.NaN;
    w.view.pos.h = Number.NaN;
    craftSystem.tick(w, 0);
    expect(seenFiniteArgs.every(Boolean)).toBe(true);
    expect(Number.isFinite(getCraftState(w)?.altAglM)).toBe(true);

    w.view.pos.ts0 = 0;
    w.view.pos.s = 0;
    w.view.pos.u = Number.NaN;
    w.view.pos.h = Number.POSITIVE_INFINITY;
    mountCraft(w, 'flycycle');
    expect(Number.isFinite(w.view.pos.u)).toBe(true);
    expect(Number.isFinite(w.view.pos.h)).toBe(true);

    // 2. Corrupted view.prev on a zero/NaN dtS tick must never copy NaN into view.pos.
    stepWorld(w, systems, input(), consumed, 1 / 60);
    w.view.prev.ts0 = Number.NaN;
    w.view.prev.u = Number.NaN;
    w.view.prev.h = Number.NaN;
    craftSystem.tick(w, 0);
    expect(seenFiniteArgs.every(Boolean)).toBe(true);
    expect(Number.isFinite(w.view.pos.ts0)).toBe(true);
    expect(Number.isFinite(w.view.pos.u)).toBe(true);
    expect(Number.isFinite(w.view.pos.h)).toBe(true);

    // 3. Corrupted craft state before dismount recovers cleanly.
    const st = getCraftState(w) as { pos: { h: number } };
    st.pos.h = Number.NaN;
    dismountCraft(w);
    expect(Number.isFinite(w.view.pos.h)).toBe(true);
  });

  it('supports chained mid-air suit jet-dash and arrests steep downward falls (#331)', () => {
    const spy = vi.spyOn(obs, 'event');
    try {
      const { spec } = ringSpecFromName('craft-suit-chain', presets.small);
      const ground = createFlatGround(spec.circumferenceM, 0);
      const systems = discoverSystems();
      const consumed = { x: 0, y: 0 };

      // Spawn high in mid-air with suit tier so player builds a steep downward fall velocity.
      const w = createWorld([CRAFT_FLAG]);
      setRing(w, spec, { ts0: 2, s: 10, u: 0, h: 120 + EYE_HEIGHT_M }, [0, 0]);
      setPlayerGround(w, ground);
      setCraftGround(w, ground);
      setCraftTier(w, 'suit');

      // Fall for 1.5 seconds (~ -14 m/s downward velocity).
      for (let t = 0; t < 90; t++) {
        stepWorld(w, systems, input(), consumed);
      }
      expect(getPlayerState(w)?.velH ?? 0).toBeLessThan(-10);

      // 1st mid-air suit dash arrests downward fall and launches upward (+velH), draining 0.5 energy.
      spy.mockClear();
      stepWorld(
        w,
        systems,
        input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }),
        consumed,
      );
      const afterFirst = getCraftState(w);
      expect(afterFirst?.velH).toBeGreaterThan(5);
      expect(afterFirst?.energy).toBeCloseTo(0.5, 5);
      expect(spy.mock.calls.filter(([n]) => n === 'craft.boost.start')).toHaveLength(1);

      // Coast past apex until falling downward again, then chain 2nd mid-air dash using remaining energy.
      for (let t = 0; t < 75; t++) {
        stepWorld(w, systems, input({ moveY: 1, buttons: 0, jumpPresses: 1 }), consumed);
      }
      expect(getCraftState(w)?.velH ?? 0).toBeLessThan(-2);
      const preSecondEnergy = getCraftState(w)?.energy ?? 0;
      stepWorld(
        w,
        systems,
        input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 2 }),
        consumed,
      );
      const afterSecond = getCraftState(w);
      expect(afterSecond?.velH).toBeGreaterThan(5);
      expect(afterSecond?.energy).toBeCloseTo(preSecondEnergy - 0.5, 5);
      expect(afterSecond?.discontinuity).toBe(true);
      expect(spy.mock.calls.filter(([n]) => n === 'craft.boost.start')).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('carries bounded horizontal momentum smoothly when switching between Flycycle and Ship (#331)', () => {
    const { spec } = ringSpecFromName('craft-tier-carry', presets.small);
    const ground = createFlatGround(spec.circumferenceM, 0);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    const w = createWorld([CRAFT_FLAG]);
    setRing(w, spec, { ts0: 2, s: 10, u: 0, h: 40 }, [0, 0]);
    setPlayerGround(w, ground);
    setCraftGround(w, ground);
    mountCraft(w, 'flycycle');

    // Accelerate flycycle with boost to > 60 m/s.
    for (let t = 0; t < 90; t++) {
      stepWorld(w, systems, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), consumed);
    }
    const flyVelS = getCraftState(w)?.velS ?? 0;
    expect(flyVelS).toBeGreaterThan(60);

    // Upshift Flycycle -> Ship: preserves flycycle horizontal speed seamlessly into ship flight.
    mountCraft(w, 'ship');
    expect(getCraftState(w)?.tier).toBe('ship');
    expect(getCraftState(w)?.velS).toBeCloseTo(flyVelS, 4);

    // Accelerate ship past flycycle cruise speed, then downshift Ship -> Flycycle: clamps safely to flycycle cruise.
    for (let t = 0; t < 180; t++) {
      stepWorld(w, systems, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), consumed);
    }
    expect(getCraftState(w)?.velS ?? 0).toBeGreaterThan(200);
    mountCraft(w, 'flycycle');
    expect(getCraftState(w)?.tier).toBe('flycycle');
    expect(getCraftState(w)?.velS).toBeCloseTo(DEFAULT_CRAFT_TUNING.flycycle.cruiseSpeedMps, 4);
  });

  it('resets craft runtime on flag-disable or ring-clear, guards degenerate RingSpec, and clamps extreme velocity overflow (#1771)', () => {
    const { spec } = ringSpecFromName('craft-reset-guards', presets.small);
    const ground = createFlatGround(spec.circumferenceM, 0);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    // 1. Mid-flight mounted craft clears boost/roll/view-control on flag-disable and re-syncs cleanly on ring->null->ring.
    const w = createWorld([CRAFT_FLAG]);
    setRing(w, spec, { ts0: 2, s: 10, u: 0, h: 40 }, [0, 0]);
    setPlayerGround(w, ground);
    setCraftGround(w, ground);
    mountCraft(w, 'flycycle');
    for (let t = 0; t < 20; t++) {
      stepWorld(
        w,
        systems,
        input({ moveY: 1, moveX: 0.5, buttons: INPUT_BUTTONS.run, lookAccumX: (t + 1) * 10 }),
        consumed,
      );
    }
    expect(getCraftState(w)?.boostActive).toBe(true);
    expect(Math.abs(getCraftState(w)?.rollRad ?? 0)).toBeGreaterThan(0);
    expect(isCraftControllingView(w)).toBe(true);

    // Disable ?flags=craft: clears transient boost/roll/view-control immediately.
    (w.flags as Set<string>).delete(CRAFT_FLAG);
    craftSystem.tick(w, 1 / 60);
    expect(isCraftControllingView(w)).toBe(false);
    expect(getCraftState(w)?.boostActive).toBe(false);
    expect(getCraftState(w)?.rollRad).toBe(0);

    // Re-enable flag with ring === null, then re-attach same spec: forces fresh ring sync & zeroes velocity.
    (w.flags as Set<string>).add(CRAFT_FLAG);
    w.ring = null;
    craftSystem.tick(w, 1 / 60);
    expect(isCraftControllingView(w)).toBe(false);

    setRing(w, spec, { ts0: 4, s: 12, u: 0, h: 20 }, [0, 0]);
    stepWorld(w, systems, input(), consumed);
    expect(getCraftState(w)?.discontinuity).toBe(true);
    expect(w.view.pos.ts0).toBe(4);
    expect(Math.abs(getCraftState(w)?.velS ?? 999)).toBeLessThan(1);

    // 2. Degenerate full RingSpec (circumferenceM = 0 or widthM = 0) never throws or NaN-poisons view.pos.
    const badRing = { ...spec, circumferenceM: 0, widthM: 0 };
    const wBad = createWorld([CRAFT_FLAG]);
    wBad.ring = badRing;
    wBad.view.pos = { ts0: 0, s: 5, u: 0, h: 10 };
    expect(() => mountCraft(wBad, 'flycycle')).not.toThrow();
    expect(() => craftSystem.tick(wBad, 1 / 60)).not.toThrow();
    expect(isCraftControllingView(wBad)).toBe(false);
    expect(Number.isFinite(wBad.view.pos.s)).toBe(true);
    expect(() => dismountCraft(wBad)).not.toThrow();
    expect(Number.isFinite(wBad.view.pos.h)).toBe(true);

    // 3. Corrupted extreme velocity (1e200) clamps safely without overflowing vTheta^2 to Infinity/NaN.
    for (const tier of ['suit', 'flycycle', 'ship'] as const) {
      const st = createCraftState({ ts0: 1, s: 10, u: 0, h: 50 }, spec.circumferenceM, tier);
      st.velS = 1e200;
      st.velU = -1e200;
      st.velH = 1e200;
      stepCraft(
        st,
        spec,
        ground,
        null,
        {
          forward: 1,
          strafe: 0,
          ascend: false,
          descend: false,
          boost: false,
          boostPressed: false,
          yaw: 0,
          pitch: 0,
          reducedMotion: false,
        },
        1 / 60,
      );
      expect(Number.isFinite(st.pos.ts0)).toBe(true);
      expect(Number.isFinite(st.pos.s)).toBe(true);
      expect(Number.isFinite(st.pos.u)).toBe(true);
      expect(Number.isFinite(st.pos.h)).toBe(true);
      expect(Number.isFinite(st.velS)).toBe(true);
      expect(Number.isFinite(st.velU)).toBe(true);
      expect(Number.isFinite(st.velH)).toBe(true);
    }
  });

  it('guards nullish world/tier and throwing ground/water providers across craft state & system helpers', () => {
    expect(getCraftState(null as unknown as Parameters<typeof getCraftState>[0])).toBeNull();
    expect(isCraftMounted(null as unknown as Parameters<typeof isCraftMounted>[0])).toBe(false);
    expect(
      isCraftControllingView(null as unknown as Parameters<typeof isCraftControllingView>[0]),
    ).toBe(false);
    expect(() =>
      mountCraft(null as unknown as Parameters<typeof mountCraft>[0], 'flycycle'),
    ).not.toThrow();
    expect(() =>
      dismountCraft(null as unknown as Parameters<typeof dismountCraft>[0]),
    ).not.toThrow();
    expect(() =>
      setCraftTier(null as unknown as Parameters<typeof setCraftTier>[0], 'ship'),
    ).not.toThrow();
    expect(() =>
      craftSystem.tick(null as unknown as Parameters<typeof craftSystem.tick>[0], 1 / 60),
    ).not.toThrow();

    const w = createWorld([CRAFT_FLAG]);
    const spec = ringSpecFromName('craft-sys-guards', presets.small).spec;
    setRing(w, spec, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    setCraftGround(w, {
      heightAt: () => {
        throw new Error('height boom');
      },
      sweepCapsule: () => {
        throw new Error('sweep boom');
      },
    });
    expect(() =>
      mountCraft(w, 'invalid' as unknown as Parameters<typeof mountCraft>[1]),
    ).not.toThrow();
    expect(isCraftMounted(w)).toBe(false);
    mountCraft(w, 'flycycle');
    expect(() => craftSystem.tick(w, 1 / 60)).not.toThrow();
    expect(isCraftMounted(w)).toBe(true);
  });

  it('smoothly hover-settles Personal Ship on summon, lifts over hills, respects O’Neill Option B ceiling, and zeroes velocity/FOV on pause & dismount', () => {
    const { spec } = ringSpecFromName('craft-cruise-safety', presets.small);
    const C = spec.circumferenceM;
    // Rising 8 m hill starting at s = 30 m.
    const hill = createHeightFieldGround((ts0, s) => {
      const x = ts0 * 64 + s;
      return x >= 30 ? Math.min(8, (x - 30) * 0.25) : 0;
    }, C);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    const w = createWorld([CRAFT_FLAG, TRAVERSAL_FEEL_FLAG]);
    setRing(w, spec, { ts0: 0, s: 5, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, hill);
    setCraftGround(w, hill);

    // 1. Summoning Personal Ship from foot launches cleanly to SHIP_SUMMON_CLEARANCE_M and settles smoothly.
    mountCraft(w, 'ship');
    expect(getCraftState(w)?.altAglM).toBeCloseTo(SHIP_SUMMON_CLEARANCE_M, 1);
    for (let t = 0; t < 30; t++) {
      stepWorld(w, systems, input(), consumed);
    }
    expect(Math.abs(getCraftState(w)?.velH ?? 99)).toBeLessThan(1.5);
    expect(getCraftState(w)?.altAglM ?? 0).toBeGreaterThanOrEqual(SHIP_SUMMON_CLEARANCE_M - 0.5);

    // 2. Cruising forward into the 8 m hill lifts smoothly over the crest without scraping minClearanceM.
    for (let t = 0; t < 90; t++) {
      stepWorld(w, systems, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), consumed);
    }
    expect(getCraftState(w)?.pos.s ?? 0).toBeGreaterThan(20);
    expect(getCraftState(w)?.altAglM ?? 0).toBeGreaterThan(2.5);
    expect(w.view.fovRad).toBeGreaterThan(DEFAULT_FOV_RAD + 0.02);

    // 3. Switching to Fly mode (e.g. Autopilot / F) zeroes craft velocity and releases view control cleanly.
    setMode(w, 'fly');
    stepWorld(w, systems, input(), consumed);
    expect(isCraftControllingView(w)).toBe(false);
    expect(getCraftState(w)?.velS).toBe(0);
    expect(getCraftState(w)?.velU).toBe(0);
    expect(getCraftState(w)?.velH).toBe(0);

    // 4. Return to walk + dismount resets FOV to DEFAULT_FOV_RAD cleanly with zero stuck velocity.
    setMode(w, 'walk');
    dismountCraft(w);
    expect(isCraftMounted(w)).toBe(false);
    expect(isCraftControllingView(w)).toBe(false);
    expect(w.view.fovRad).toBe(DEFAULT_FOV_RAD);

    // 5. O'Neill Option B defaulted cylinder (`oneill-banded-v1` omitted bands): summon over glass bay clears window floor and clamps <= 0.85 * R.
    const oneill = {
      ...spec,
      ends: 'caps' as const,
      bands: undefined,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      generator: 'oneill-banded-v1' as const,
    };
    const wCyl = createWorld([CRAFT_FLAG]);
    const flatCyl = createFlatGround(oneill.circumferenceM, 0);
    const glassAbsS = oneill.circumferenceM * (0.72 / 3);
    setRing(
      wCyl,
      oneill,
      { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: EYE_HEIGHT_M },
      [0, 0],
    );
    setPlayerGround(wCyl, flatCyl);
    setCraftGround(wCyl, flatCyl);
    mountCraft(wCyl, 'ship');
    expect(getCraftState(wCyl)?.altAglM ?? 0).toBeGreaterThanOrEqual(
      CRAFT_OPTION_B_WINDOW_FLOOR_SHIP_M - 0.1,
    );
    // Hands-off ticks over Option B glass bay gently nudge circumferentially toward Land Strip & enforce 0.85 * R ceiling.
    for (let t = 0; t < 20; t++) {
      stepWorld(wCyl, systems, input(), consumed);
    }
    expect(Math.abs(getCraftState(wCyl)?.velS ?? 0)).toBeGreaterThan(0.5);
    expect(getCraftState(wCyl)?.pos.h ?? 0).toBeLessThanOrEqual(
      oneill.radiusM * CRAFT_ONEILL_INTERIOR_CEILING_FRAC + 1e-3,
    );
  });

  it('applies strictly upward climb-assist delta without double-integrating negative velH (#331)', () => {
    const { spec } = ringSpecFromName('craft-climb-assist-kinematics', presets.small);
    const flat = createFlatGround(spec.circumferenceM, 0);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };
    const dt = 1 / 60;

    const w = createWorld([CRAFT_FLAG]);
    setRing(w, spec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, flat);
    setCraftGround(w, flat);
    mountCraft(w, 'ship');

    // Place ship below the 6 m atmospheric clearance floor while descending at -6 m/s.
    const st = getCraftState(w) as { pos: { h: number }; velH: number };
    const h0 = 3.5;
    const velH0 = -6;
    st.pos.h = h0;
    st.velH = velH0;

    stepWorld(w, systems, input(), consumed, dt);
    const after1 = getCraftState(w);
    // Must never double-integrate pre-existing negative velH downward: height delta is strictly
    // above a pure unassisted velH0 * dt step, and velH accelerates upward.
    expect(after1?.velH ?? -99).toBeGreaterThan(velH0);
    expect(after1?.pos.h ?? 0).toBeGreaterThan(h0 + velH0 * dt);

    // Continued hands-off ticks arrest the descent and lift cleanly back above the clearance floor.
    for (let t = 0; t < 45; t++) {
      stepWorld(w, systems, input(), consumed, dt);
    }
    expect(getCraftState(w)?.velH ?? -99).toBeGreaterThanOrEqual(-0.25);
    expect(getCraftState(w)?.pos.h ?? 0).toBeGreaterThan(h0);
  });

  it('banks and carves curved turns with real vehicle heading inertia instead of snapping to mouse look (#7184)', () => {
    const { spec } = ringSpecFromName('craft-bank-to-turn', presets.small);
    const flat = createFlatGround(spec.circumferenceM, 0);
    const systems = discoverSystems();

    for (const tier of ['flycycle', 'ship'] as const) {
      const w = createWorld([CRAFT_FLAG]);
      setRing(w, spec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
      setPlayerGround(w, flat);
      setCraftGround(w, flat);
      mountCraft(w, tier);

      const consumed = { x: 0, y: 0 };
      // Accelerate straight ahead (+s, yaw = 0) for 1 s so craft is flying at speed.
      for (let t = 0; t < 60; t++) {
        stepWorld(w, systems, input({ moveY: 1 }), consumed, 1 / 60);
      }

      // Snap camera look 90° right (+pi/2) — vehicle nose must NOT teleport instantaneously!
      w.view.yaw = Math.PI / 2;
      stepWorld(w, systems, input({ moveY: 1 }), consumed, 1 / 60);
      const after1 = getCraftVehicleAttitude(w);
      expect(after1).not.toBeNull();
      expect(after1?.headingYawRad ?? 99).toBeLessThan(0.25);
      expect(after1?.bankRollRad ?? 0).toBeGreaterThan(0.03);

      // Over the next 1.5 s, craft banks steeply into the right turn and sweeps smoothly toward +pi/2.
      let peakBank = 0;
      for (let t = 0; t < 90; t++) {
        w.view.yaw = Math.PI / 2;
        stepWorld(w, systems, input({ moveY: 1 }), consumed, 1 / 60);
        const att = getCraftVehicleAttitude(w);
        if (att && att.bankRollRad > peakBank) peakBank = att.bankRollRad;
      }
      expect(peakBank).toBeGreaterThan(tier === 'ship' ? 0.55 : 0.35);

      // Hold straight on +pi/2 for another 2 s -> heading converges and bank levels back near 0.
      for (let t = 0; t < 120; t++) {
        w.view.yaw = Math.PI / 2;
        stepWorld(w, systems, input({ moveY: 1 }), consumed, 1 / 60);
      }
      const settled = getCraftVehicleAttitude(w);
      expect(Math.abs((settled?.headingYawRad ?? 0) - Math.PI / 2)).toBeLessThan(0.15);
      expect(Math.abs(settled?.bankRollRad ?? 99)).toBeLessThan(0.15);
    }
  });
});
