import { INPUT_BUTTONS } from '@arcward/core';
import { obs } from '@arcward/obs';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input } from '../core/test-fixtures.ts';
import { createWorld, setRing } from '../core/world.ts';
import { createFlatGround, EYE_HEIGHT_M } from '../player/capsule.ts';
import { setPlayerGround } from '../player/system.ts';
import {
  CRAFT_FLAG,
  CRAFT_LANDING_FLARE_ALT_SHIP_M,
  CRAFT_SHIP_TOUCHDOWN_SINK_MPS,
  craftSpeedOfSoundMps,
  createCraftLandingLevelSample,
  createCraftSlipstreamSample,
  evaluateCraftBoostRegenMultiplier,
  evaluateCraftLandingAutoLevelInto,
  evaluateCraftSlipstreamInto,
  getCraftState,
  mountCraft,
  setCraftGround,
} from './public.ts';

describe('sim/craft boost curve, landing auto-leveling & supersonic slipstream (#331)', () => {
  it('auto-levels banked wings and smoothly flares atmospheric ship landings while keeping vacuum pure', () => {
    const landing = createCraftLandingLevelSample();

    // High aloft (> flare band): no flare or forced landing leveling.
    evaluateCraftLandingAutoLevelInto('ship', 80, -12, 1, 1, false, true, 0.2, 1 / 60, landing);
    expect(landing.inFlareEnvelope).toBe(false);
    expect(landing.levelAuthority).toBe(0);
    expect(landing.flareClimbAssistMps2).toBe(0);
    expect(landing.leveledRollRad).toBe(0.2);

    // Atmospheric descent inside flare envelope with fast sink: applies smooth flare + auto-level.
    evaluateCraftLandingAutoLevelInto('ship', 4, -14, 1, 1, false, true, 0.2, 0.1, landing);
    expect(landing.inFlareEnvelope).toBe(true);
    expect(landing.levelAuthority).toBeGreaterThan(0.5);
    expect(landing.leveledRollRad).toBeLessThan(0.1);
    expect(landing.targetSinkCapMps).toBeGreaterThan(CRAFT_SHIP_TOUCHDOWN_SINK_MPS);
    expect(landing.flareClimbAssistMps2).toBeGreaterThan(20);

    // Vacuum descent: roll leveling still converges near surface, but zero atmospheric flare.
    evaluateCraftLandingAutoLevelInto('ship', 4, -14, 0, 1, false, true, 0.2, 0.1, landing);
    expect(landing.flareClimbAssistMps2).toBe(0);

    // Flycycle low hover / grounded auto-levels banked roll smoothly to 0.
    evaluateCraftLandingAutoLevelInto('flycycle', 1.4, 0, 1, 1, true, false, -0.18, 0.25, landing);
    expect(landing.inFlareEnvelope).toBe(true);
    expect(landing.levelAuthority).toBe(1);
    expect(Math.abs(landing.leveledRollRad)).toBeLessThan(0.02);

    // Non-finite inputs and 'none' tier clamp cleanly without NaN.
    evaluateCraftLandingAutoLevelInto(
      'none',
      Number.NaN,
      Number.NaN,
      Number.NaN,
      Number.NaN,
      false,
      false,
      Number.NaN,
      Number.NaN,
      landing,
    );
    expect(landing.leveledRollRad).toBe(0);
    expect(Number.isFinite(landing.flareClimbAssistMps2)).toBe(true);

    // End-to-end stepWorld ship approach + touchdown flare & auto-leveling.
    const { spec } = ringSpecFromName('craft-landing-polish', presets.small);
    const flat = createFlatGround(spec.circumferenceM, 0);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };
    const w = createWorld([CRAFT_FLAG]);
    setRing(w, spec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, flat);
    setCraftGround(w, flat);
    mountCraft(w, 'ship');

    // Bank ship gently while climbing slightly above flare band.
    for (let t = 0; t < 25; t++) {
      stepWorld(
        w,
        systems,
        input({ moveY: 0.4, moveX: 0.8, buttons: INPUT_BUTTONS.jump }),
        consumed,
      );
    }
    const preDescend = getCraftState(w);
    expect(Math.abs(preDescend?.rollRad ?? 0)).toBeGreaterThan(0.02);
    expect(preDescend?.altAglM ?? 0).toBeGreaterThan(CRAFT_LANDING_FLARE_ALT_SHIP_M * 0.5);

    // Descend hands-off on lateral input onto touchdown pad: wings level smoothly and sink softens.
    for (let t = 0; t < 110; t++) {
      stepWorld(w, systems, input({ buttons: INPUT_BUTTONS.crouch }), consumed);
    }
    const landed = getCraftState(w);
    expect(Math.abs(landed?.rollRad ?? 99)).toBeLessThan(0.03);
    expect(landed?.altAglM ?? 99).toBeLessThan(3);
    expect(landed?.velH ?? -99).toBeGreaterThan(-4);
  });

  it('applies curved boost capacitor regeneration (deep-reserve kick, exosphere trickle, top-off taper)', () => {
    const lowMult = evaluateCraftBoostRegenMultiplier(0.05, false, 1, 100, 'ship');
    const midMult = evaluateCraftBoostRegenMultiplier(0.6, false, 1, 100, 'ship');
    const topMult = evaluateCraftBoostRegenMultiplier(0.96, false, 1, 100, 'ship');
    const exoMult = evaluateCraftBoostRegenMultiplier(0.4, false, 0.01, 600, 'ship');
    const atmoMult = evaluateCraftBoostRegenMultiplier(0.4, false, 1, 600, 'ship');

    expect(lowMult).toBeGreaterThan(1.25);
    expect(lowMult).toBeGreaterThan(midMult);
    expect(midMult).toBeCloseTo(1, 2);
    expect(topMult).toBeGreaterThanOrEqual(0.9);
    expect(topMult).toBeLessThan(1);
    expect(exoMult).toBeGreaterThan(atmoMult);

    // Integrate end-to-end in stepWorld: depleted reserve recharges faster per tick than mid charge.
    const { spec } = ringSpecFromName('craft-regen-curve', presets.small);
    const flat = createFlatGround(spec.circumferenceM, 0);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };

    const makeWorldAtEnergy = (startEnergy: number) => {
      const w = createWorld([CRAFT_FLAG]);
      setRing(w, spec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
      setPlayerGround(w, flat);
      setCraftGround(w, flat);
      mountCraft(w, 'flycycle');
      const st = getCraftState(w) as { energy: number; rechargeDelayS: number };
      st.energy = startEnergy;
      st.rechargeDelayS = 0;
      return w;
    };

    const wLow = makeWorldAtEnergy(0.08);
    const wMid = makeWorldAtEnergy(0.6);
    for (let t = 0; t < 15; t++) {
      stepWorld(wLow, systems, input(), consumed);
      stepWorld(wMid, systems, input(), consumed);
    }
    const lowGain = (getCraftState(wLow)?.energy ?? 0) - 0.08;
    const midGain = (getCraftState(wMid)?.energy ?? 0) - 0.6;
    expect(lowGain).toBeGreaterThan(midGain * 1.15);
  });

  it('transitions smoothly across subsonic, transonic, supersonic, and vacuum slipstream + emits once per Mach 1.0 crossing', async () => {
    const { spec } = ringSpecFromName('craft-slipstream-mach', presets.small);
    const slip = createCraftSlipstreamSample();

    const seaSos = craftSpeedOfSoundMps(0, 1, 30_000);
    const highSos = craftSpeedOfSoundMps(15_000, 0.2, 30_000);
    expect(seaSos).toBeGreaterThan(highSos);
    expect(craftSpeedOfSoundMps(35_000, 0, 30_000)).toBe(0);

    // Subsonic -> Transonic (vapor cone peak near Mach 1.0) -> Supersonic -> Exospheric vacuum.
    evaluateCraftSlipstreamInto(spec, 50, 120, false, 0.3, slip);
    expect(slip.regime).toBe('subsonic');
    expect(slip.transonicFactor).toBe(0);
    expect(slip.sonicBoomTriggered).toBe(false);

    evaluateCraftSlipstreamInto(spec, 50, seaSos * 1.01, true, 0.96, slip);
    expect(slip.regime).toBe('transonic');
    expect(slip.mach).toBeCloseTo(1.01, 2);
    expect(slip.vaporConeIntensity).toBeGreaterThan(0.8);
    expect(slip.sonicBoomTriggered).toBe(true);

    // Subsequent supersonic ticks stay supersonic without re-firing sonicBoomTriggered.
    evaluateCraftSlipstreamInto(spec, 50, seaSos * 1.4, true, slip.mach, slip);
    expect(slip.regime).toBe('supersonic');
    expect(slip.supersonicFactor).toBe(1);
    expect(slip.sonicBoomTriggered).toBe(false);
    expect(slip.intensity).toBeGreaterThan(0.85);

    // Vacuum above atmosphere top drops slipstream cleanly to 0 with no sonic boom.
    evaluateCraftSlipstreamInto(spec, 32_000, 900, true, 0.5, slip);
    expect(slip.regime).toBe('exospheric-vacuum');
    expect(slip.intensity).toBe(0);
    expect(slip.airFade).toBe(0);
    expect(slip.sonicBoomTriggered).toBe(false);

    // Live ship boost acceleration across Mach 1.0 emits `craft.sonic_boom` strictly once.
    const spy = vi.spyOn(obs, 'event');
    const flat = createFlatGround(spec.circumferenceM, 0);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };
    const w = createWorld([CRAFT_FLAG]);
    setRing(w, spec, { ts0: 0, s: 10, u: 0, h: EYE_HEIGHT_M }, [0, 0]);
    setPlayerGround(w, flat);
    setCraftGround(w, flat);
    mountCraft(w, 'ship');
    spy.mockClear();

    for (let t = 0; t < 240; t++) {
      stepWorld(w, systems, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), consumed);
    }
    const booms = spy.mock.calls.filter(([n]) => n === 'craft.sonic_boom');
    expect(booms).toHaveLength(1);
    spy.mockRestore();

    // Rule-9 zero-alloc CPU budget (< 0.05 ms real, 0.50 ms 10x CI cap).
    const landing = createCraftLandingLevelSample();
    const n = 2_000;
    const budget = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          evaluateCraftLandingAutoLevelInto(
            'ship',
            5,
            -8,
            1,
            1,
            false,
            true,
            0.15,
            1 / 60,
            landing,
          );
          evaluateCraftBoostRegenMultiplier(0.25, false, 0.5, 420, 'ship');
          evaluateCraftSlipstreamInto(spec, 2_000, 380, true, 0.99, slip);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = budget.normalisedMs / n;
    console.info(
      `[sim-craft-polish] combined=${(perCallMs * 1000).toFixed(3)}us/call (factor=${budget.runnerFactor.toFixed(2)}, real budget=50us)`,
    );
    expect(perCallMs).toBeLessThan(0.5);
  });
});
