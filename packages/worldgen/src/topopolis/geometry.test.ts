import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { topopolisV1Generator } from '../generators/topopolis-v1.ts';
import {
  evaluateTopopolisStructurePoint,
  TOPOPOLIS_STRUCTURE_CONSTANTS,
  topopolisCentripetalGravityG,
  topopolisMaintenancePortalAt,
  topopolisRegolithDepthM,
  topopolisRimSpeedMS,
  topopolisSpinTransferDockAt,
  topopolisStayAndBaffleAt,
  topopolisStayElevatorSample,
  topopolisSubHullProfile,
} from './geometry.ts';

function topopolisCtx() {
  const { spec } = ringSpecFromName('topopolis', cylinderPresets.topopolis);
  return ringContext(spec);
}

describe('topopolis structural geometry & infrastructure (design 76)', () => {
  it('models canonical double-shell 0.86 g constants, 91.4 m outer gap, 3x3 spin docks, and ~864.5 m/s rim speed', () => {
    const rimSpeed = topopolisRimSpeedMS(
      TOPOPOLIS_STRUCTURE_CONSTANTS.innerRadiusM,
      TOPOPOLIS_STRUCTURE_CONSTANTS.targetGravityG,
    );
    expect(rimSpeed).toBeGreaterThan(860);
    expect(rimSpeed).toBeLessThan(870);
    expect(TOPOPOLIS_STRUCTURE_CONSTANTS.outerShellGapM).toBeCloseTo(91.4, 2);
    expect(TOPOPOLIS_STRUCTURE_CONSTANTS.totalSpinTransferDocks).toBe(9);
    expect(TOPOPOLIS_STRUCTURE_CONSTANTS.structuralStayCount).toBe(4);
    expect(TOPOPOLIS_STRUCTURE_CONSTANTS.baffleRadiusRatio).toBeCloseTo(1 / 3, 6);
  });

  it('tapers stay-elevator gravity cleanly from 0.86 g at the floor to 0 g at the spin axis', () => {
    expect(topopolisCentripetalGravityG(1.0)).toBeCloseTo(0.86, 6);
    expect(topopolisCentripetalGravityG(0.5)).toBeCloseTo(0.43, 6);
    expect(topopolisCentripetalGravityG(0)).toBe(0);

    const mid = topopolisStayElevatorSample(TOPOPOLIS_STRUCTURE_CONSTANTS.innerRadiusM, 0.5);
    expect(mid.radialDistanceM).toBeCloseTo(TOPOPOLIS_STRUCTURE_CONSTANTS.innerRadiusM * 0.5, 2);
    expect(mid.localGravityG).toBeCloseTo(0.43, 5);
    expect(mid.coriolisFactor).toBeGreaterThan(0);
  });

  it('sculpts shallow 4..18 m regolith depth above nested helical vacuum maglev tubes and outer bearing shell', () => {
    const ctx = topopolisCtx();
    for (const sFrac of [0.1, 0.35, 0.62, 0.88]) {
      const s = sFrac * ctx.spec.circumferenceM;
      const u = 40_000;
      const g = topopolisV1Generator.heightAt(ctx, 0, s, u);
      const regolith = topopolisRegolithDepthM(ctx, 0, s, u, g);
      expect(regolith).toBeGreaterThanOrEqual(4);
      expect(regolith).toBeLessThanOrEqual(18);
      const subHull = topopolisSubHullProfile(sFrac, u, regolith);
      expect(subHull.hullLinerM).toBeLessThan(0);
      expect(subHull.localMaglevM).toBeLessThan(subHull.hullLinerM);
      expect(subHull.expressMaglevM).toBeLessThan(subHull.localMaglevM);
      expect(subHull.outerBearingShellM).toBeCloseTo(
        subHull.expressMaglevM - TOPOPOLIS_STRUCTURE_CONSTANTS.outerShellGapM,
        5,
      );
    }
  });

  it('locates all 4 structural stays, R/3 radial baffles, 8 camouflaged barrier portals, and 9 velocity-matched docks', () => {
    const ctx = topopolisCtx();
    const stay0 = topopolisStayAndBaffleAt(ctx, 0.0, 0.0);
    expect(stay0.stayIndex).toBe(0);
    expect(stay0.underStayRib).toBe(true);
    expect(stay0.radialBaffleHeightM).toBeCloseTo(ctx.spec.radiusM / 3, 2);

    const portalFore = topopolisMaintenancePortalAt(ctx, 0.13, 0.915);
    const portalAft = topopolisMaintenancePortalAt(ctx, 0.63, -0.915);
    expect(portalFore.endSign).toBe(1);
    expect(portalAft.endSign).toBe(-1);
    expect(portalFore.portalId).not.toBe(portalAft.portalId);

    const seenDocks = new Set<number>();
    for (let strand = 0; strand < 3; strand++) {
      for (let dock = 0; dock < 3; dock++) {
        const d = topopolisSpinTransferDockAt(ctx, strand, dock);
        seenDocks.add(d.globalDockId);
        expect(d.matchSpeedMS).toBeGreaterThan(850);
      }
    }
    expect(seenDocks.size).toBe(9);

    const probe = evaluateTopopolisStructurePoint(ctx, 0, 0.25 * ctx.spec.circumferenceM, 0, 12);
    expect(probe.gravityG).toBeCloseTo(0.86, 4);
    expect(probe.stay.stayIndex).toBe(1);
  });
});
