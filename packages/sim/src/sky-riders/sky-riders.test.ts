import { deltaPosS, floorMod, fromAbsS, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  createSkyRiderEncounterBrain,
  createSkyRiderEncounterOutput,
  isSkyRiderHabitatEligible,
  isSkyRiderWindowStrip,
  resetSkyRiderEncounterBrain,
  SKY_RIDER_CYLINDER_CEILING_FRAC,
  SKY_RIDER_DISPERSE_DURATION_S,
  SKY_RIDER_ESCORT_MAX_LAT_M,
  SKY_RIDER_ESCORT_MIN_LAT_M,
  SKY_RIDER_GREET_DURATION_S,
  SKY_RIDER_MIN_CLEARANCE_M,
  SKY_RIDER_POS_STRIDE_F64,
  SKY_RIDER_POSE_STRIDE_F32,
  SKY_RIDER_REDUCED_MOTION_MAX_BANK_RAD,
  SKY_RIDER_ROLE_DISPERSE,
  SKY_RIDER_ROLE_RACE,
  SKY_RIDER_SQUAD_MAX,
  SKY_RIDER_SQUAD_MIN,
  skyRiderWindowBandPairCount,
  stepSkyRiderEncounters,
  stepSkyRiderEncountersInto,
} from './index.ts';

function sNormOf(ts0: number, s: number, circumferenceM: number): number {
  const tiles = circumferenceM / TILE_BASE_M;
  return floorMod(ts0 / tiles + s / circumferenceM, 1);
}

describe('Larry Niven Ringworld Feline Sky-Rider Patrol Encounters & Wingman Escort', () => {
  const openBase = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
  const openRing = {
    ...openBase,
    condition: 'pristine' as const,
    atmosphere: { ...openBase.atmosphere, density: 1.0 },
  };
  const greatBase = ringSpecFromName('niven-arch', { ringClass: 'great' }).spec;
  const greatRing = {
    ...greatBase,
    condition: 'pristine' as const,
    atmosphere: { ...greatBase.atmosphere, density: 1.0 },
  };
  const cylBase = ringSpecFromName('velvet-ridge', cylinderPresets.islandThreeBanded).spec;
  const bandedCyl = {
    ...cylBase,
    condition: 'pristine' as const,
    atmosphere: { ...cylBase.atmosphere, density: 1.0 },
  };
  const flatGround = () => 12;

  it('stays strictly dormant (0 riders) on airless, thin-atmosphere, or wrecked habitats', () => {
    const airless = { ...openRing, atmosphere: { ...openRing.atmosphere, density: 0 } };
    const wrecked = { ...openRing, condition: 'wrecked' as const };
    expect(isSkyRiderHabitatEligible(airless)).toBe(false);
    expect(isSkyRiderHabitatEligible(wrecked)).toBe(false);
    expect(isSkyRiderHabitatEligible(openRing, 0.02)).toBe(false);
    expect(isSkyRiderHabitatEligible(openRing)).toBe(true);

    const brain = createSkyRiderEncounterBrain();
    const out = createSkyRiderEncounterOutput();
    for (const badRing of [airless, wrecked]) {
      stepSkyRiderEncountersInto(
        brain,
        {
          ring: badRing,
          playerPos: { ts0: 0, s: 10, u: 0, h: 120 },
          playerVelS: 50,
          playerVelU: 0,
          playerVelH: 0,
          playerYawRad: 0,
          pilotMode: 'flycycle',
          groundSampler: flatGround,
        },
        1 / 60,
        out,
      );
      expect(out.encounterState).toBe('dormant');
      expect(out.activeRiderCount).toBe(0);
      expect(out.escortCount).toBe(0);
      expect(out.nearestRiderDistM).toBe(Number.POSITIVE_INFINITY);
      expect(out.harmonicChoirIntensity).toBe(0);
    }
  });

  it('seeds deterministic 3..5-rider squads respecting >= 35 m clearance, <= 0.80*R ceiling & Option B odd/even bands', () => {
    // Parity check matching packages/render/src/sky/oneill.ts.
    expect(skyRiderWindowBandPairCount(openRing)).toBe(0);
    expect(skyRiderWindowBandPairCount({ ...bandedCyl, bands: 1 })).toBe(0);
    expect(skyRiderWindowBandPairCount({ ...bandedCyl, bands: 6 })).toBe(3);
    expect(skyRiderWindowBandPairCount({ ...bandedCyl, bands: 3 })).toBe(3);

    // Check both even (bands: 6) and odd (bands: 3) O'Neill Option B cylinders, plus negative ocean bathymetry.
    for (const cyl of [bandedCyl, { ...bandedCyl, bands: 3 }]) {
      const brain = createSkyRiderEncounterBrain();
      const oceanBathymetry = () => -80;
      const out = stepSkyRiderEncounters(
        brain,
        {
          ring: cyl,
          playerPos: fromAbsS(1_200, cyl.circumferenceM, 0, 140),
          playerVelS: 45,
          playerVelU: 0,
          playerVelH: 0,
          playerYawRad: 0,
          pilotMode: 'walk',
          groundSampler: oceanBathymetry,
        },
        1 / 60,
      );

      expect(out.encounterState).toBe('patrol');
      expect(out.activeRiderCount).toBeGreaterThanOrEqual(SKY_RIDER_SQUAD_MIN);
      const maxCeilingM = cyl.radiusM * SKY_RIDER_CYLINDER_CEILING_FRAC;
      const squadCounts = new Map<number, number>();
      for (let i = 0; i < out.activeRiderCount; i++) {
        const ts0 = out.riderPosF64[i * SKY_RIDER_POS_STRIDE_F64] as number;
        const s = out.riderPosF64[i * SKY_RIDER_POS_STRIDE_F64 + 1] as number;
        const h = out.riderPosF64[i * SKY_RIDER_POS_STRIDE_F64 + 3] as number;
        expect(h).toBeGreaterThanOrEqual(SKY_RIDER_MIN_CLEARANCE_M);
        expect(h).toBeLessThanOrEqual(maxCeilingM);
        const sn = sNormOf(ts0, s, cyl.circumferenceM);
        expect(isSkyRiderWindowStrip(cyl, sn)).toBe(false);
        const slot = brain.slots[i];
        if (slot) squadCounts.set(slot.squadId, (squadCounts.get(slot.squadId) ?? 0) + 1);
      }
      for (const count of squadCounts.values()) {
        expect(count).toBeGreaterThanOrEqual(SKY_RIDER_SQUAD_MIN);
        expect(count).toBeLessThanOrEqual(SKY_RIDER_SQUAD_MAX);
      }
    }

    // Tall terrain peaks still maintain >= 35 m clearance above peak surface.
    const mountainGround = () => 620;
    const mBrain = createSkyRiderEncounterBrain();
    const mOut = stepSkyRiderEncounters(
      mBrain,
      {
        ring: openRing,
        playerPos: { ts0: 2, s: 10, u: 0, h: 720 },
        playerVelS: 30,
        playerVelU: 0,
        playerVelH: 0,
        playerYawRad: 0,
        pilotMode: 'walk',
        groundSampler: mountainGround,
      },
      1 / 60,
    );
    expect(mOut.activeRiderCount).toBeGreaterThan(0);
    for (let i = 0; i < mOut.activeRiderCount; i++) {
      const h = mOut.riderPosF64[i * SKY_RIDER_POS_STRIDE_F64 + 3] as number;
      expect(h).toBeGreaterThanOrEqual(620 + SKY_RIDER_MIN_CLEARANCE_M);
    }
  });

  it('executes patrol -> greet -> V-formation escort -> race -> disperse and sheds on land/underground/window/supersonic', () => {
    const brain = createSkyRiderEncounterBrain();
    const out = createSkyRiderEncounterOutput();

    // 1. Seed patrols while player is walking (no engagement on foot).
    const seedPos: RingPos = fromAbsS(1_000, bandedCyl.circumferenceM, 0, 120);
    stepSkyRiderEncountersInto(
      brain,
      {
        ring: bandedCyl,
        playerPos: seedPos,
        playerVelS: 0,
        playerVelU: 0,
        playerVelH: 0,
        playerYawRad: 0,
        pilotMode: 'walk',
        groundSampler: flatGround,
      },
      1 / 60,
      out,
    );
    expect(out.encounterState).toBe('patrol');
    expect(out.activeRiderCount).toBeGreaterThanOrEqual(SKY_RIDER_SQUAD_MIN);

    // Move player near first active patrol rider (< 450 m) in flycycle mode -> triggers 'greet'!
    const r0Ts0 = out.riderPosF64[0] as number;
    const r0S = out.riderPosF64[1] as number;
    const r0U = out.riderPosF64[2] as number;
    const r0H = out.riderPosF64[3] as number;
    let pPos: RingPos = { ts0: r0Ts0, s: r0S, u: r0U + 90, h: r0H };

    stepSkyRiderEncountersInto(
      brain,
      {
        ring: bandedCyl,
        playerPos: pPos,
        playerVelS: 55,
        playerVelU: 0,
        playerVelH: 0,
        playerYawRad: 0,
        pilotMode: 'flycycle',
        playerAglM: 80,
        groundSampler: flatGround,
      },
      0.05,
      out,
    );
    expect(out.encounterState).toBe('greet');
    expect(out.escortCount).toBeGreaterThanOrEqual(SKY_RIDER_SQUAD_MIN);

    // Advance mid-greet -> verify synchronized wing-rock intensity > 0.
    stepSkyRiderEncountersInto(
      brain,
      {
        ring: bandedCyl,
        playerPos: pPos,
        playerVelS: 55,
        playerVelU: 0,
        playerVelH: 0,
        playerYawRad: 0,
        pilotMode: 'flycycle',
        playerAglM: 80,
        groundSampler: flatGround,
      },
      SKY_RIDER_GREET_DURATION_S * 0.45,
      out,
    );
    expect(out.encounterState).toBe('greet');
    expect(out.wingRockIntensity).toBeGreaterThan(0.5);

    // Complete greet -> transitions into adaptive V-formation 'escort'!
    for (let i = 0; i < 90; i++) {
      pPos = fromAbsS(
        floorMod(pPos.ts0 * TILE_BASE_M + pPos.s + 55 * 0.05, bandedCyl.circumferenceM),
        bandedCyl.circumferenceM,
        pPos.u,
        pPos.h,
      );
      // Keep player on Land Strip 0 during escort convergence check.
      if (isSkyRiderWindowStrip(bandedCyl, sNormOf(pPos.ts0, pPos.s, bandedCyl.circumferenceM))) {
        pPos = fromAbsS(400, bandedCyl.circumferenceM, pPos.u, pPos.h);
        break;
      }
      stepSkyRiderEncountersInto(
        brain,
        {
          ring: bandedCyl,
          playerPos: pPos,
          playerVelS: 55,
          playerVelU: 0,
          playerVelH: 0,
          playerYawRad: 0,
          pilotMode: 'flycycle',
          playerAglM: 80,
          groundSampler: flatGround,
        },
        0.05,
        out,
      );
      if (out.encounterState === 'escort' && i > 45) break;
    }
    expect(out.encounterState).toBe('escort');
    expect(out.harmonicChoirIntensity).toBeGreaterThan(0.5);

    // Verify engaged wingmen flank player near ±18..40 m lateral offsets.
    let flankedCount = 0;
    for (let i = 0; i < out.activeRiderCount; i++) {
      const slot = brain.slots[i];
      if (!slot || slot.squadId !== brain.engagedSquadId) continue;
      const latAbs = Math.abs(slot.u - pPos.u);
      if (latAbs >= SKY_RIDER_ESCORT_MIN_LAT_M - 8 && latAbs <= SKY_RIDER_ESCORT_MAX_LAT_M + 12) {
        flankedCount += 1;
      }
    }
    expect(flankedCount).toBeGreaterThanOrEqual(2);

    // Accelerate player to 160 m/s -> transitions into 'race'!
    stepSkyRiderEncountersInto(
      brain,
      {
        ring: bandedCyl,
        playerPos: pPos,
        playerVelS: 160,
        playerVelU: 0,
        playerVelH: 0,
        playerYawRad: 0,
        pilotMode: 'ship',
        playerAglM: 80,
        groundSampler: flatGround,
      },
      0.05,
      out,
    );
    expect(out.encounterState).toBe('race');
    let sawRaceRole = false;
    for (let i = 0; i < out.activeRiderCount; i++) {
      if (out.riderPoseF32[i * SKY_RIDER_POSE_STRIDE_F32 + 7] === SKY_RIDER_ROLE_RACE) {
        sawRaceRole = true;
      }
    }
    expect(sawRaceRole).toBe(true);

    // Push past supersonic shed threshold (360 m/s >= 320 m/s) -> peels off into 'disperse'!
    stepSkyRiderEncountersInto(
      brain,
      {
        ring: bandedCyl,
        playerPos: pPos,
        playerVelS: 360,
        playerVelU: 0,
        playerVelH: 0,
        playerYawRad: 0,
        pilotMode: 'ship',
        playerAglM: 80,
        groundSampler: flatGround,
      },
      0.05,
      out,
    );
    expect(out.encounterState).toBe('disperse');
    let sawDisperseRole = false;
    for (let i = 0; i < out.activeRiderCount; i++) {
      if (out.riderPoseF32[i * SKY_RIDER_POSE_STRIDE_F32 + 7] === SKY_RIDER_ROLE_DISPERSE) {
        sawDisperseRole = true;
      }
    }
    expect(sawDisperseRole).toBe(true);

    // Complete disperse duration -> returns cleanly to 'patrol'.
    for (let i = 0; i < 8; i++) {
      stepSkyRiderEncountersInto(
        brain,
        {
          ring: bandedCyl,
          playerPos: pPos,
          playerVelS: 50,
          playerVelU: 0,
          playerVelH: 0,
          playerYawRad: 0,
          pilotMode: 'walk',
          groundSampler: flatGround,
        },
        SKY_RIDER_DISPERSE_DURATION_S / 6,
        out,
      );
    }
    expect(out.encounterState).toBe('patrol');

    // Verify shedding on landing (grounded), underground, AND Option B window-strip entry.
    for (const shedTrigger of ['grounded', 'underground', 'window'] as const) {
      resetSkyRiderEncounterBrain(brain);
      const startP = fromAbsS(1_000, bandedCyl.circumferenceM, 0, 120);
      stepSkyRiderEncountersInto(
        brain,
        {
          ring: bandedCyl,
          playerPos: startP,
          playerVelS: 40,
          playerVelU: 0,
          playerVelH: 0,
          playerYawRad: 0,
          pilotMode: 'walk',
          groundSampler: flatGround,
        },
        1 / 60,
        out,
      );
      const nearP: RingPos = {
        ts0: out.riderPosF64[0] as number,
        s: out.riderPosF64[1] as number,
        u: out.riderPosF64[2] as number,
        h: out.riderPosF64[3] as number,
      };
      stepSkyRiderEncountersInto(
        brain,
        {
          ring: bandedCyl,
          playerPos: nearP,
          playerVelS: 50,
          playerVelU: 0,
          playerVelH: 0,
          playerYawRad: 0,
          pilotMode: 'flycycle',
          playerAglM: 60,
          groundSampler: flatGround,
        },
        0.05,
        out,
      );
      expect(out.encounterState).toBe('greet');

      const nextPos =
        shedTrigger === 'window' ? fromAbsS(5_000, bandedCyl.circumferenceM, 0, 120) : nearP;
      stepSkyRiderEncountersInto(
        brain,
        {
          ring: bandedCyl,
          playerPos: nextPos,
          playerVelS: 50,
          playerVelU: 0,
          playerVelH: 0,
          playerYawRad: 0,
          pilotMode: 'flycycle',
          playerAglM: shedTrigger === 'grounded' ? 1.5 : 60,
          playerGrounded: shedTrigger === 'grounded',
          playerUnderground: shedTrigger === 'underground',
          groundSampler: flatGround,
        },
        0.05,
        out,
      );
      expect(out.encounterState, `shed on ${shedTrigger}`).toBe('disperse');
    }
  });

  it('maintains wrap-safe continuity across s = 0 / C on Great Ringworld (> 8e11 m) and computes audio pan & closing speed', () => {
    expect(greatRing.circumferenceM).toBeGreaterThan(8e11);
    const tiles = greatRing.circumferenceM / TILE_BASE_M;
    const brain = createSkyRiderEncounterBrain();
    const out = createSkyRiderEncounterOutput();

    // Place player just before the s = 0 / C wrap seam on a 1 AU Great Ringworld!
    const seamStart: RingPos = { ts0: tiles - 2, s: 40, u: 0, h: 160 };
    stepSkyRiderEncountersInto(
      brain,
      {
        ring: greatRing,
        playerPos: seamStart,
        playerVelS: 60,
        playerVelU: 0,
        playerVelH: 0,
        playerYawRad: 0,
        pilotMode: 'flycycle',
        playerAglM: 120,
        groundSampler: flatGround,
      },
      1 / 60,
      out,
    );
    expect(out.activeRiderCount).toBeGreaterThanOrEqual(SKY_RIDER_SQUAD_MIN);

    // Snap first rider 100 m strictly to player's RIGHT (+u when yaw = 0) & closing toward player.
    const slot0 = brain.slots[0];
    expect(slot0).toBeDefined();
    if (slot0) {
      slot0.ts0 = seamStart.ts0;
      slot0.s = seamStart.s;
      slot0.u = 100;
      slot0.h = 160;
      slot0.velS = 60;
      slot0.velU = -25;
      slot0.velH = 0;
    }
    // Cross seam to ts0 = 1, s = 20 (moving +s across s = 0 / C!).
    const seamAfter: RingPos = { ts0: 1, s: 20, u: 0, h: 160 };
    stepSkyRiderEncountersInto(
      brain,
      {
        ring: greatRing,
        playerPos: seamAfter,
        playerVelS: 60,
        playerVelU: 0,
        playerVelH: 0,
        playerYawRad: 0,
        pilotMode: 'flycycle',
        playerAglM: 120,
        groundSampler: flatGround,
      },
      0,
      out,
    );
    expect(out.nearestRiderDistM).toBeLessThan(300);
    expect(out.riderAzimuthPan).toBeGreaterThan(0.3);
    expect(out.riderAzimuthPan).toBeLessThanOrEqual(1);
    expect(out.closingSpeedMps).toBeGreaterThan(0);

    // Step across the seam smoothly for 30 ticks and verify wrap-safe distance remains finite & continuous.
    let curPos = seamStart;
    for (let i = 0; i < 30; i++) {
      const nextS = curPos.s + 60 * 0.05;
      const carry = Math.floor(nextS / TILE_BASE_M);
      curPos = {
        ts0: floorMod(curPos.ts0 + carry, tiles),
        s: nextS - carry * TILE_BASE_M,
        u: curPos.u,
        h: curPos.h,
      };
      stepSkyRiderEncountersInto(
        brain,
        {
          ring: greatRing,
          playerPos: curPos,
          playerVelS: 60,
          playerVelU: 0,
          playerVelH: 0,
          playerYawRad: 0,
          pilotMode: 'flycycle',
          playerAglM: 120,
          groundSampler: flatGround,
        },
        0.05,
        out,
      );
      expect(Number.isFinite(out.nearestRiderDistM)).toBe(true);
      const rPos: RingPos = {
        ts0: out.riderPosF64[0] as number,
        s: out.riderPosF64[1] as number,
        u: out.riderPosF64[2] as number,
        h: out.riderPosF64[3] as number,
      };
      expect(Math.abs(deltaPosS(curPos, rPos, greatRing.circumferenceM))).toBeLessThan(5_000);
    }
  });

  it('enforces reducedMotion banking cap, bit-exact determinism, and NaN/Infinity/-0 hardening', () => {
    const runDet = (reducedMotion: boolean) => {
      const b = createSkyRiderEncounterBrain();
      const o = createSkyRiderEncounterOutput();
      for (let i = 0; i < 80; i++) {
        stepSkyRiderEncountersInto(
          b,
          {
            ring: openRing,
            playerPos: fromAbsS(800 + i * 3, openRing.circumferenceM, Math.sin(i * 0.1) * 40, 140),
            playerVelS: 60,
            playerVelU: Math.cos(i * 0.1) * 20,
            playerVelH: 0,
            playerYawRad: Math.sin(i * 0.1) * 0.4,
            pilotMode: 'flycycle',
            playerAglM: 90,
            reducedMotion,
            groundSampler: flatGround,
          },
          0.05,
          o,
        );
      }
      return o;
    };

    const a = runDet(false);
    const b = runDet(false);
    expect(a.encounterState).toBe(b.encounterState);
    expect(a.activeRiderCount).toBe(b.activeRiderCount);
    expect(Array.from(a.riderPosF64)).toEqual(Array.from(b.riderPosF64));
    expect(Array.from(a.riderPoseF32)).toEqual(Array.from(b.riderPoseF32));

    const calm = runDet(true);
    for (let i = 0; i < calm.activeRiderCount; i++) {
      const bank = calm.riderPoseF32[i * SKY_RIDER_POSE_STRIDE_F32 + 5] as number;
      expect(Math.abs(bank)).toBeLessThanOrEqual(SKY_RIDER_REDUCED_MOTION_MAX_BANK_RAD + 1e-5);
    }

    // Hostile NaN / Infinity / -0 / throwing groundSampler inputs must remain finite and non--0.
    const badBrain = createSkyRiderEncounterBrain();
    const badOut = stepSkyRiderEncounters(
      badBrain,
      {
        ring: openRing,
        playerPos: {
          ts0: Number.NaN,
          s: -0,
          u: Number.POSITIVE_INFINITY,
          h: Number.NEGATIVE_INFINITY,
        },
        playerVelS: Number.NaN,
        playerVelU: Number.POSITIVE_INFINITY,
        playerVelH: -0,
        playerYawRad: Number.NaN,
        pilotMode: 'flycycle',
        groundSampler: () => {
          throw new Error('hostile ground sampler');
        },
      },
      Number.NaN,
    );
    expect(Object.is(badOut.closingSpeedMps, -0)).toBe(false);
    expect(Object.is(badOut.riderAzimuthPan, -0)).toBe(false);
    expect(Number.isFinite(badOut.closingSpeedMps)).toBe(true);
    expect(Number.isFinite(badOut.riderAzimuthPan)).toBe(true);
    for (let i = 0; i < badOut.activeRiderCount; i++) {
      for (let k = 0; k < SKY_RIDER_POS_STRIDE_F64; k++) {
        const v = badOut.riderPosF64[i * SKY_RIDER_POS_STRIDE_F64 + k] as number;
        expect(Number.isFinite(v)).toBe(true);
        expect(Object.is(v, -0)).toBe(false);
      }
      for (let k = 0; k < SKY_RIDER_POSE_STRIDE_F32; k++) {
        const v = badOut.riderPoseF32[i * SKY_RIDER_POSE_STRIDE_F32 + k] as number;
        expect(Number.isFinite(v)).toBe(true);
      }
    }
  });

  it('meets Rule-9 10x stepSkyRiderEncountersInto frame budget (1,000 zero-alloc ticks < 5.0 ms)', async () => {
    const brain = createSkyRiderEncounterBrain();
    const out = createSkyRiderEncounterOutput();
    const input = {
      ring: bandedCyl,
      playerPos: fromAbsS(1_200, bandedCyl.circumferenceM, 0, 140),
      playerVelS: 65,
      playerVelU: 0,
      playerVelH: 0,
      playerYawRad: 0,
      pilotMode: 'flycycle' as const,
      playerAglM: 100,
      groundSampler: flatGround,
    };

    // Prime initial seed before timing steady-state per-tick budget.
    stepSkyRiderEncountersInto(brain, input, 1 / 60, out);

    const budget = await measureBudget(
      () => {
        for (let i = 0; i < 1_000; i++) {
          stepSkyRiderEncountersInto(brain, input, 1 / 60, out);
        }
      },
      { rounds: 7, warmups: 3, pauseMs: 10 },
    );
    // Real budget: 0.5 ms per 1,000 ticks (~0.5 us/tick); Rule-9 10x CI cap: 5.0 ms.
    console.log(
      `stepSkyRiderEncountersInto (1000 ticks): ${budget.normalisedMs.toFixed(3)} ms after runner factor ${budget.runnerFactor.toFixed(2)} (real budget 0.5 ms)`,
    );
    expect(budget.normalisedMs).toBeLessThan(5.0);
  });
});
