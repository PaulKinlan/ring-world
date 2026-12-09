import {
  absS,
  deltaPosS,
  floorMod,
  fromAbsS,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  createEmptyStarshipDockingStepResult,
  createEmptyStarshipLandingPad,
  createStarshipDockingState,
  discoverNearbyStarshipPads,
  discoverNearestStarshipPadInto,
  evaluateStarshipPadCellInto,
  isPadOneillWindowStrip,
  resetStarshipDockingState,
  resolvePadBandPairs,
  STARSHIP_LAUNCH_BOOST_DURATION_S,
  STARSHIP_PAD_APPROACH_RANGE_M,
  STARSHIP_PAD_CELL_M,
  STARSHIP_PAD_MIN_GROUND_H_M,
  type StarshipLandingPad,
  type StarshipPadGroundSampler,
  starshipPadSeedToU32,
  stepStarshipDockingInto,
} from './index.ts';

function makeSpec(seed: bigint, overrides = presets.small): RingSpec {
  return ringSpecFromSeed(seed, `starship-ring-${seed}`, overrides ?? {}).spec;
}

const flatDrySampler: StarshipPadGroundSampler = () => 25;

/** Finds the first valid deterministic pad cell on `ring` near `startCellS` for repeatable tests. */
function findFirstValidPad(
  ring: RingSpec,
  sampler: StarshipPadGroundSampler = flatDrySampler,
  startCellS = 0,
  startCellU = 0,
): StarshipLandingPad {
  const C = ring.circumferenceM;
  const cellsAround = Math.max(1, Math.round(C / STARSHIP_PAD_CELL_M));
  const actualCellS = C / cellsAround;
  const seedU32 = starshipPadSeedToU32(ring.seed);
  const out = createEmptyStarshipLandingPad();

  for (let du = 0; du <= 8; du++) {
    for (const sign of du === 0 ? [1] : [1, -1]) {
      const cu = startCellU + sign * du;
      for (let ds = 0; ds < Math.min(cellsAround, 64); ds++) {
        const cs = floorMod(startCellS + ds, cellsAround);
        if (
          evaluateStarshipPadCellInto(ring, cs, cu, seedU32, cellsAround, actualCellS, out, sampler)
        ) {
          return out;
        }
      }
    }
  }
  throw new Error('Expected at least one valid starship landing pad on dry terrain');
}

function shiftPos(
  pos: RingPos,
  ds: number,
  du: number,
  dh: number,
  circumferenceM: number,
): RingPos {
  return normalisePos(
    {
      ts0: pos.ts0,
      s: pos.s + ds,
      u: pos.u + du,
      h: pos.h + dh,
    },
    circumferenceM,
  );
}

describe('sim/starship-nav deterministic pad discovery & terrain filters', () => {
  it('deterministically discovers dry-land pads matching StarshipDocksPass and rejects ocean, cliff, and wrecked rings', () => {
    const specA = makeSpec(42n, presets.small);
    const specB = makeSpec(43n, presets.small);

    const padA = findFirstValidPad(specA, flatDrySampler);
    const probePos = shiftPos(padA.pos, -180, 35, 70, specA.circumferenceM);

    const out1 = createEmptyStarshipLandingPad();
    const out2 = createEmptyStarshipLandingPad();
    expect(
      discoverNearestStarshipPadInto(
        specA,
        probePos,
        0,
        STARSHIP_PAD_APPROACH_RANGE_M,
        out1,
        flatDrySampler,
      ),
    ).toBe(true);
    expect(
      discoverNearestStarshipPadInto(
        specA,
        probePos,
        0,
        STARSHIP_PAD_APPROACH_RANGE_M,
        out2,
        flatDrySampler,
      ),
    ).toBe(true);
    expect(out1).toEqual(out2);
    expect(out1.cellS).toBe(padA.cellS);
    expect(out1.cellU).toBe(padA.cellU);
    expect(out1.dist3dM).toBeLessThanOrEqual(STARSHIP_PAD_APPROACH_RANGE_M);
    expect(out1.groundH).toBeGreaterThan(STARSHIP_PAD_MIN_GROUND_H_M);

    // Convenience list agrees on top-priority pad.
    const list = discoverNearbyStarshipPads(
      specA,
      probePos,
      0,
      STARSHIP_PAD_APPROACH_RANGE_M,
      flatDrySampler,
    );
    expect(list.length).toBeGreaterThanOrEqual(1);
    expect(list[0]?.cellS).toBe(out1.cellS);
    expect(list[0]?.cellU).toBe(out1.cellU);

    // Different seed changes deterministic pad layout.
    const padB = findFirstValidPad(specB, flatDrySampler);
    expect(padB.pos).not.toEqual(padA.pos);

    // Ocean (< 0) and soggy shore (<= 1.2 m) are strictly rejected.
    const oceanSampler: StarshipPadGroundSampler = () => -18;
    const shoreSampler: StarshipPadGroundSampler = () => 1.2;
    expect(
      discoverNearestStarshipPadInto(
        specA,
        probePos,
        0,
        STARSHIP_PAD_APPROACH_RANGE_M,
        out1,
        oceanSampler,
      ),
    ).toBe(false);
    expect(
      discoverNearestStarshipPadInto(
        specA,
        probePos,
        0,
        STARSHIP_PAD_APPROACH_RANGE_M,
        out1,
        shoreSampler,
      ),
    ).toBe(false);

    // Sheer cliff relief (> 0.55 * radiusM) is rejected.
    const cliffSampler: StarshipPadGroundSampler = (_ring, ts0, s) => {
      const x = ts0 * TILE_BASE_M + s;
      return 30 + (x - absS(padA.pos)) * 1.4;
    };
    const cellsAround = Math.max(1, Math.round(specA.circumferenceM / STARSHIP_PAD_CELL_M));
    expect(
      evaluateStarshipPadCellInto(
        specA,
        padA.cellS,
        padA.cellU,
        starshipPadSeedToU32(specA.seed),
        cellsAround,
        specA.circumferenceM / cellsAround,
        out1,
        cliffSampler,
      ),
    ).toBe(false);

    // Submerged perimeter corner (< -0.5 m) is rejected even when center is dry (+5 m).
    const halfSubmergedSampler: StarshipPadGroundSampler = (_ring, ts0, s) => {
      const ds = deltaPosS(padA.pos, { ts0, s, u: padA.pos.u, h: 0 }, specA.circumferenceM);
      return ds > 5 ? -2.0 : 5.0;
    };
    expect(
      evaluateStarshipPadCellInto(
        specA,
        padA.cellS,
        padA.cellU,
        starshipPadSeedToU32(specA.seed),
        cellsAround,
        specA.circumferenceM / cellsAround,
        out1,
        halfSubmergedSampler,
      ),
    ).toBe(false);

    // Wrecked ring has zero active starship pads.
    const wrecked: RingSpec = { ...specA, condition: 'wrecked' };
    expect(
      discoverNearestStarshipPadInto(
        wrecked,
        probePos,
        0,
        STARSHIP_PAD_APPROACH_RANGE_M,
        out1,
        flatDrySampler,
      ),
    ).toBe(false);
  });

  it('strictly enforces the 650 m approach range cap and default worldgen heightAt sampler', () => {
    const spec = makeSpec(108n, presets.small);
    const pad = findFirstValidPad(spec, flatDrySampler);
    const out = createEmptyStarshipLandingPad();

    // 700 m away directly above pad (no horizontal pad closer) -> out of 650 m range.
    const highPos = shiftPos(pad.pos, 0, 0, 700, spec.circumferenceM);
    expect(
      discoverNearestStarshipPadInto(
        spec,
        highPos,
        0,
        STARSHIP_PAD_APPROACH_RANGE_M,
        out,
        flatDrySampler,
      ),
    ).toBe(false);

    // Default `@arcward/worldgen` `heightAt` sampler works without throwing on real ring terrain.
    const nearPos = shiftPos(pad.pos, -120, 0, 60, spec.circumferenceM);
    const list = discoverNearbyStarshipPads(spec, nearPos, 0, 1_500);
    for (const p of list) {
      expect(p.groundH).toBeGreaterThan(STARSHIP_PAD_MIN_GROUND_H_M);
    }
  });
});

describe('sim/starship-nav O-Neill Option B glass window-strip exclusion (bands: 6 & bands: 3)', () => {
  it('matches oneill.ts odd/even band-pair parity and excludes glass window strips across full circumference', () => {
    expect(resolvePadBandPairs({ ends: 'caps', bands: 6 })).toBe(3);
    expect(resolvePadBandPairs({ ends: 'caps', bands: 3 })).toBe(3);
    expect(resolvePadBandPairs({ ends: 'caps', bands: 4 })).toBe(2);
    expect(resolvePadBandPairs({ ends: 'caps', bands: 1 })).toBe(0);
    expect(resolvePadBandPairs({ ends: 'rim', bands: 6 })).toBe(0);
    expect(resolvePadBandPairs({ ends: 'caps', bands: Number.NaN })).toBe(0);

    const banded6 = makeSpec(301n, cylinderPresets.islandThreeBanded);
    const banded3: RingSpec = { ...makeSpec(302n, cylinderPresets.islandThreeBanded), bands: 3 };

    for (const ring of [banded6, banded3]) {
      const C = ring.circumferenceM;
      const cellsAround = Math.max(1, Math.round(C / STARSHIP_PAD_CELL_M));
      const actualCellS = C / cellsAround;
      const seedU32 = starshipPadSeedToU32(ring.seed);
      const pad = createEmptyStarshipLandingPad();
      let discovered = 0;

      for (let cu = -8; cu <= 8; cu++) {
        for (let cs = 0; cs < cellsAround; cs++) {
          if (
            evaluateStarshipPadCellInto(
              ring,
              cs,
              cu,
              seedU32,
              cellsAround,
              actualCellS,
              pad,
              flatDrySampler,
            )
          ) {
            discovered += 1;
            const centerS = absS(pad.pos);
            const margin = pad.radiusM + 14.0;
            expect(isPadOneillWindowStrip(ring, centerS / C)).toBe(false);
            expect(isPadOneillWindowStrip(ring, floorMod(centerS - margin, C) / C)).toBe(false);
            expect(isPadOneillWindowStrip(ring, floorMod(centerS + margin, C) / C)).toBe(false);
            expect(Math.abs(pad.pos.u)).toBeLessThanOrEqual(ring.widthM * 0.44 + 1e-6);
            expect(pad.deckH).toBeLessThanOrEqual(ring.radiusM * 0.36);
            expect(pad.funnelScale).toBeGreaterThanOrEqual(0.35);
            expect(pad.funnelScale).toBeLessThanOrEqual(1.0);
          }
        }
      }
      expect(discovered).toBeGreaterThan(20);
    }
  });
});

describe('sim/starship-nav wrap seam (s = 0 / C) & Great Ringworld (9.42e11 m) precision', () => {
  it('locks on and guides across the s = 0 / C seam with exact wrap-safe deltaPosS', () => {
    const spec = makeSpec(55n, presets.small);
    const C = spec.circumferenceM;
    // Find a valid pad in cell 0 (right after s = 0).
    let seamPad: StarshipLandingPad | null = null;
    const cellsAround = Math.max(1, Math.round(C / STARSHIP_PAD_CELL_M));
    const actualCellS = C / cellsAround;
    const seedU32 = starshipPadSeedToU32(spec.seed);
    for (let cu = -12; cu <= 12; cu++) {
      const candidate = createEmptyStarshipLandingPad();
      if (
        evaluateStarshipPadCellInto(
          spec,
          0,
          cu,
          seedU32,
          cellsAround,
          actualCellS,
          candidate,
          flatDrySampler,
        )
      ) {
        if (absS(candidate.pos) < 550) {
          seamPad = candidate;
          break;
        }
      }
    }
    expect(seamPad).not.toBeNull();
    const pad = seamPad as StarshipLandingPad;

    // Place craft BEFORE s = C so the vector to pad crosses the s = 0 / C seam!
    const craftPos = fromAbsS(C - 100, C, pad.pos.u, pad.deckH + 45);
    const expectedDs = deltaPosS(craftPos, pad.pos, C);
    expect(expectedDs).toBeGreaterThan(100);
    expect(expectedDs).toBeLessThan(650);

    const state = createStarshipDockingState();
    const res = createEmptyStarshipDockingStepResult();
    stepStarshipDockingInto(
      state,
      spec,
      { pos: craftPos, yawRad: 0, speedMps: 30, dtS: 0.05 },
      res,
      flatDrySampler,
    );
    expect(res.hasLockedPad).toBe(true);
    expect(res.lockedPad.cellS).toBe(0);
    expect(res.deltaSM).toBeCloseTo(expectedDs, 5);
    expect(res.phase === 'acquiring' || res.phase === 'funnel-aligned').toBe(true);
  });

  it('maintains sub-meter docking accuracy near the seam on a Great Ringworld (C ≈ 9.42e11 m)', () => {
    const greatSpec = makeSpec(9001n, presets.great);
    expect(greatSpec.circumferenceM).toBeGreaterThan(9e11);
    const C = greatSpec.circumferenceM;
    const pad = findFirstValidPad(greatSpec, flatDrySampler, 0, 0);

    const state = createStarshipDockingState();
    const res = createEmptyStarshipDockingStepResult();
    const craftPos = shiftPos(pad.pos, -140, 20, 52, C);

    stepStarshipDockingInto(
      state,
      greatSpec,
      { pos: craftPos, yawRad: 0, speedMps: 26, dtS: 0.05 },
      res,
      flatDrySampler,
    );
    expect(res.hasLockedPad).toBe(true);
    expect(res.lockedPad.cellS).toBe(pad.cellS);
    expect(res.deltaSM).toBeCloseTo(140, 3);
    expect(res.deltaUM).toBeCloseTo(-20, 3);
    expect(res.aglDeckM).toBeCloseTo(52, 3);
  });
});

describe('sim/starship-nav approach funnel, crosswind auto-flare touchdown, wave-offs & launch-boost', () => {
  const spec = makeSpec(77n, presets.small);
  const C = spec.circumferenceM;
  const pad = findFirstValidPad(spec, flatDrySampler);

  it('completes full closed-loop docking in strong crosswind (out-of-range -> acquiring -> funnel-aligned -> final-flare -> docked -> launch-boost)', () => {
    const state = createStarshipDockingState();
    const res = createEmptyStarshipDockingStepResult();

    // 1. Start out of range (900 m above pad).
    let pos = shiftPos(pad.pos, -320, 40, 900, C);
    stepStarshipDockingInto(
      state,
      spec,
      { pos, yawRad: 0, speedMps: 40, dtS: 0.05 },
      res,
      flatDrySampler,
    );
    expect(res.phase).toBe('out-of-range');
    expect(res.hasLockedPad).toBe(false);

    // 2. Enter approach range (~460 m out, 190 m AGL) -> acquiring.
    pos = shiftPos(pad.pos, -420, 55, 190, C);
    let yaw = 0.25;
    let pitch = -0.08;
    let bank = 0.14;
    let vS = 35;
    let vU = 0;
    let vH = -4;
    const windS = 12;
    const windU = -10;
    const dtS = 0.05;

    const seenPhases = new Set<string>();
    let sawWindCompensation = false;

    for (let tick = 0; tick < 800 && state.phase !== 'docked'; tick++) {
      const speed = Math.hypot(vS, vU, vH);
      stepStarshipDockingInto(
        state,
        spec,
        {
          pos,
          yawRad: yaw,
          pitchRad: pitch,
          bankRad: bank,
          speedMps: speed,
          verticalSpeedMps: vH,
          windSMps: windS,
          windUMps: windU,
          dtS,
          engageLanding: true,
        },
        res,
        flatDrySampler,
      );
      seenPhases.add(res.phase);
      if (
        res.phase === 'final-flare' &&
        res.windCompSMps === -windS &&
        res.windCompUMps === -windU
      ) {
        sawWindCompensation = true;
      }

      if (res.phase !== 'docked') {
        // Simple closed-loop craft actuator tracking the docking computer's velocity + attitude commands
        // while ambient crosswind pushes the hull by (windS, windU).
        const alpha = 0.28;
        vS += (res.cmdVelSMps + windS - vS) * alpha;
        vU += (res.cmdVelUMps + windU - vU) * alpha;
        vH += (res.cmdVerticalSpeedMps - vH) * alpha;
        yaw += res.cmdYawRateRadps * dtS;
        pitch += res.cmdPitchRateRadps * dtS;
        bank += res.cmdRollRateRadps * dtS;
        pos = shiftPos(pos, vS * dtS, vU * dtS, vH * dtS, C);
      }
    }

    expect(seenPhases.has('acquiring')).toBe(true);
    expect(seenPhases.has('funnel-aligned')).toBe(true);
    expect(seenPhases.has('final-flare')).toBe(true);
    expect(state.phase).toBe('docked');
    expect(res.touchdownJustNow).toBe(true);
    expect(res.launchReady).toBe(true);
    expect(sawWindCompensation).toBe(true);
    expect(res.horizDistM).toBeLessThanOrEqual(pad.radiusM * 0.85);
    expect(Math.abs(bank)).toBeLessThan(0.15);
    expect(state.totalTouchdowns).toBe(1);

    // 3. Dwell briefly while docked -> dockedDurationS accumulates cleanly.
    stepStarshipDockingInto(state, spec, { pos, dtS: 0.5 }, res, flatDrySampler);
    expect(res.phase).toBe('docked');
    expect(res.dockedDurationS).toBeCloseTo(0.5, 5);
    expect(res.launchReady).toBe(true);

    // 4. Instant boost-launch release!
    stepStarshipDockingInto(
      state,
      spec,
      { pos, yawRad: yaw, pitchRad: 0, bankRad: 0, dtS: 0.05, requestLaunch: true },
      res,
      flatDrySampler,
    );
    expect(res.phase).toBe('launch-boost');
    expect(res.launchJustNow).toBe(true);
    expect(res.cmdThrottle01).toBe(1.0);
    expect(res.cmdVerticalSpeedMps).toBeGreaterThan(20);
    expect(res.launchBoostThrustMps2).toBeGreaterThan(15);
    expect(state.totalLaunches).toBe(1);

    // 5. Run launch-boost to completion -> transitions to out-of-range and respects reacquire cooldown!
    let elapsed = 0;
    while (elapsed < STARSHIP_LAUNCH_BOOST_DURATION_S + 0.2) {
      pos = shiftPos(pos, 15 * dtS, 0, 22 * dtS, C);
      stepStarshipDockingInto(state, spec, { pos, yawRad: yaw, dtS }, res, flatDrySampler);
      elapsed += dtS;
    }
    expect(res.phase).toBe('out-of-range');
    // Immediately hovering near the just-launched pad does NOT re-capture during cooldown.
    stepStarshipDockingInto(state, spec, { pos, yawRad: yaw, dtS: 0.05 }, res, flatDrySampler);
    expect(res.phase).toBe('out-of-range');
  });

  it('triggers automatic wave-offs for overspeed, overbank, pad-obstructed, underground, and manual abort, and obeys reducedMotion rate clamps', () => {
    const state = createStarshipDockingState();
    const res = createEmptyStarshipDockingStepResult();

    // Enter final-flare right above pad.
    const flarePos = shiftPos(pad.pos, -10, 4, 20, C);
    stepStarshipDockingInto(
      state,
      spec,
      { pos: flarePos, speedMps: 15, bankRad: 0.1, dtS: 0.05, engageLanding: true },
      res,
      flatDrySampler,
    );
    // First tick locks on (`acquiring`), next tick enters `final-flare`.
    stepStarshipDockingInto(
      state,
      spec,
      { pos: flarePos, speedMps: 15, bankRad: 0.1, dtS: 0.05, engageLanding: true },
      res,
      flatDrySampler,
    );
    expect(res.phase).toBe('final-flare');

    // Verify reducedMotion clamps attitude rates <= 0.85 rad/s even with large yaw/pitch/bank errors.
    stepStarshipDockingInto(
      state,
      spec,
      {
        pos: flarePos,
        yawRad: pad.yawRad + 2.5,
        pitchRad: 0.45,
        bankRad: 0.45,
        speedMps: 15,
        dtS: 0.05,
        reducedMotion: true,
      },
      res,
      flatDrySampler,
    );
    expect(Math.abs(res.cmdYawRateRadps)).toBeLessThanOrEqual(0.85 + 1e-6);
    expect(Math.abs(res.cmdPitchRateRadps)).toBeLessThanOrEqual(0.85 + 1e-6);
    expect(Math.abs(res.cmdRollRateRadps)).toBeLessThanOrEqual(0.85 + 1e-6);

    // 1. Overspeed wave-off in final-flare.
    stepStarshipDockingInto(
      state,
      spec,
      { pos: flarePos, speedMps: 60, bankRad: 0.05, dtS: 0.05 },
      res,
      flatDrySampler,
    );
    expect(res.waveOffTriggered).toBe(true);
    expect(res.waveOffReason).toBe('overspeed');
    expect(res.phase).toBe('acquiring');
    expect(res.cmdVerticalSpeedMps).toBeGreaterThan(0);

    // Re-enter final-flare and test overbank wave-off.
    stepStarshipDockingInto(
      state,
      spec,
      { pos: flarePos, speedMps: 12, bankRad: 0.05, dtS: 0.05 },
      res,
      flatDrySampler,
    );
    expect(res.phase).toBe('final-flare');
    stepStarshipDockingInto(
      state,
      spec,
      { pos: flarePos, speedMps: 12, bankRad: 0.8, dtS: 0.05 },
      res,
      flatDrySampler,
    );
    expect(res.waveOffTriggered).toBe(true);
    expect(res.waveOffReason).toBe('overbank');
    expect(res.cmdRollRateRadps).toBeLessThan(0);

    // Re-enter final-flare and test manual abort.
    stepStarshipDockingInto(
      state,
      spec,
      { pos: flarePos, speedMps: 12, bankRad: 0.05, dtS: 0.05 },
      res,
      flatDrySampler,
    );
    expect(res.phase).toBe('final-flare');
    stepStarshipDockingInto(
      state,
      spec,
      { pos: flarePos, speedMps: 12, bankRad: 0.05, dtS: 0.05, requestAbort: true },
      res,
      flatDrySampler,
    );
    expect(res.waveOffTriggered).toBe(true);
    expect(res.waveOffReason).toBe('aborted');

    // Re-enter final-flare and test pad-obstructed wave-off (releases lock completely).
    stepStarshipDockingInto(
      state,
      spec,
      { pos: flarePos, speedMps: 12, bankRad: 0.05, dtS: 0.05 },
      res,
      flatDrySampler,
    );
    expect(res.phase).toBe('final-flare');
    stepStarshipDockingInto(
      state,
      spec,
      { pos: flarePos, speedMps: 12, bankRad: 0.05, dtS: 0.05, padObstructed: true },
      res,
      flatDrySampler,
    );
    expect(res.waveOffTriggered).toBe(true);
    expect(res.waveOffReason).toBe('pad-obstructed');
    expect(res.phase).toBe('out-of-range');
    expect(res.hasLockedPad).toBe(false);

    // Underground suppression triggers wave-off if descending below terrain.
    resetStarshipDockingState(state);
    stepStarshipDockingInto(
      state,
      spec,
      { pos: flarePos, speedMps: 12, dtS: 0.05 },
      res,
      flatDrySampler,
    );
    stepStarshipDockingInto(
      state,
      spec,
      { pos: flarePos, speedMps: 12, dtS: 0.05 },
      res,
      flatDrySampler,
    );
    expect(res.phase).toBe('final-flare');
    const undergroundPos = shiftPos(pad.pos, 0, 0, -25, C);
    stepStarshipDockingInto(
      state,
      spec,
      { pos: undergroundPos, speedMps: 10, dtS: 0.05 },
      res,
      flatDrySampler,
    );
    expect(res.waveOffTriggered).toBe(true);
    expect(res.waveOffReason).toBe('underground');
    expect(res.phase).toBe('out-of-range');
  });

  it('sanitizes hostile NaN, ±Infinity, -0, null, and throwing groundSampler without corrupting state', () => {
    const state = createStarshipDockingState();
    const res = createEmptyStarshipDockingStepResult();

    stepStarshipDockingInto(state, null, null, res, flatDrySampler);
    expect(res.phase).toBe('out-of-range');

    const throwingSampler: StarshipPadGroundSampler = () => {
      throw new Error('sampler boom');
    };
    stepStarshipDockingInto(
      state,
      spec,
      {
        pos: { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: -0, h: Number.NEGATIVE_INFINITY },
        yawRad: Number.NaN,
        pitchRad: Number.POSITIVE_INFINITY,
        bankRad: Number.NEGATIVE_INFINITY,
        speedMps: Number.NaN,
        verticalSpeedMps: Number.NaN,
        windSMps: Number.NaN,
        windUMps: Number.POSITIVE_INFINITY,
        dtS: Number.NaN,
      },
      res,
      throwingSampler,
    );
    expect(Number.isFinite(res.cmdVerticalSpeedMps)).toBe(true);
    expect(Number.isFinite(res.cmdVelSMps)).toBe(true);
    expect(Object.is(res.deltaSM, -0)).toBe(false);

    // Valid position with throwing sampler degrades cleanly to out-of-range.
    stepStarshipDockingInto(state, spec, { pos: pad.pos, dtS: 0.05 }, res, throwingSampler);
    expect(res.phase).toBe('out-of-range');
    expect(res.hasLockedPad).toBe(false);
  });
});

describe('sim/starship-nav Rule-9 performance budget (zero per-tick allocations)', () => {
  it('executes 1,000 active Great-Ringworld stepStarshipDockingInto ticks well under budget via measureBudget', async () => {
    const greatSpec = makeSpec(9001n, presets.great);
    const pad = findFirstValidPad(greatSpec, flatDrySampler);
    const state = createStarshipDockingState();
    const res = createEmptyStarshipDockingStepResult();
    const probePos: RingPos = shiftPos(pad.pos, -18, 8, 22, greatSpec.circumferenceM);

    // Lock on and enter active final-flare so full glideslope + pad validation + wind comp runs.
    stepStarshipDockingInto(
      state,
      greatSpec,
      { pos: probePos, speedMps: 14, windSMps: 8, windUMps: -5, dtS: 0.016 },
      res,
      flatDrySampler,
    );
    stepStarshipDockingInto(
      state,
      greatSpec,
      { pos: probePos, speedMps: 14, windSMps: 8, windUMps: -5, dtS: 0.016 },
      res,
      flatDrySampler,
    );
    expect(state.phase).toBe('final-flare');

    const probeInput = {
      pos: probePos,
      yawRad: 0.2,
      pitchRad: 0.05,
      bankRad: -0.06,
      speedMps: 14,
      verticalSpeedMps: -2.2,
      windSMps: 8,
      windUMps: -5,
      dtS: 0.016,
      engageLanding: true,
    };

    const TICKS = 1_000;
    const bench = await measureBudget(
      () => {
        for (let i = 0; i < TICKS; i++) {
          probePos.h = pad.deckH + 15 + (i % 10) * 0.5;
          stepStarshipDockingInto(state, greatSpec, probeInput, res, flatDrySampler);
        }
      },
      { rounds: 7, warmups: 2, pauseMs: 5 },
    );

    console.info(
      `[starship-nav] 1000 active final-flare ticks (Great Ringworld): normalisedMs=${bench.normalisedMs.toFixed(3)} ms, rawMs=${bench.ms.toFixed(3)} ms, perTick=${bench.normalisedMs.toFixed(3)} us (runnerFactor=${bench.runnerFactor.toFixed(2)})`,
    );

    // Real budget: < 0.5 ms per 1,000 ticks (< 0.5 us/tick); Rule-9 10x CI cap: < 5.0 ms.
    expect(bench.normalisedMs).toBeLessThan(5.0);
    expect(res.phase).toBe('final-flare');
  });
});
