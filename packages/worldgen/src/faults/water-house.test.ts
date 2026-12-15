import {
  absS,
  deltaPosS,
  floorMod,
  fromAbsS,
  normalisePos,
  type RingFault,
  type RingPos,
  TILE_BASE_M,
} from '@arcward/core';
import { dcos, dhypot, dsin } from '@arcward/detmath';
import { cylinderPresets, ringKey, ringSpecFromName, sectorOffsetAt } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  sampleWaterHouseWorkbench,
  type WaterHouseProfileSample,
  type WaterHouseWorkbenchSnapshot,
} from '../../workbench/water-house.ts';
import { isCavePosInOneillWindow } from '../caves/profiles.ts';
import { ringContext } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import { createWater } from '../water/water-at.ts';
import {
  classifyFaultScale,
  describeRingFaults,
  sampleSurfaceSlope,
  verifyFaultSiteReachable,
} from './index.ts';
import {
  computeFootprintBasis,
  evaluateWaterHouseApproach,
  evaluateWaterHouseFault,
} from './water-house.ts';
import { buildPrimaryWaterHouseFixture, scanWaterHouseCandidates } from './water-house-scan.ts';
import {
  buildWaterHouseSpec,
  type FootprintBasis,
  WATER_HOUSE_APPROACH_DIST_M,
  WATER_HOUSE_DAY_FRACTION_T,
  WATER_HOUSE_FIXED_SEED_SET,
  WATER_HOUSE_MAX_PAD_SLOPE,
  WATER_HOUSE_MAX_ROUTE_SLOPE,
  WATER_HOUSE_MIN_CAVE_CLEARANCE_M,
  WATER_HOUSE_MIN_WATER_CLEARANCE_M,
  WATER_HOUSE_PRIMARY_REPLAY_PATH,
  WATER_HOUSE_PRIMARY_SECTOR_NAME,
  type WaterHouseApproach,
  type WaterHouseBearingRejection,
  type WaterHouseCandidateEvaluation,
  type WaterHouseFixtureEntry,
  type WaterHouseRejectReason,
  type WaterHouseRingScan,
  type WaterHouseScanResult,
  type WaterHouseSeedInput,
} from './water-house-types.ts';

function dot3(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

describe('water-house-site fixture selection (#6497)', () => {
  it('scans the bounded fixed seed set and deterministically selects sill-weir ls-8', () => {
    const seeds: readonly WaterHouseSeedInput[] = WATER_HOUSE_FIXED_SEED_SET;
    const scan: WaterHouseScanResult = scanWaterHouseCandidates(seeds);
    const rings: readonly WaterHouseRingScan[] = scan.rings;
    expect(rings.length).toBe(seeds.length);
    expect(scan.selected).not.toBeNull();

    const winner: WaterHouseCandidateEvaluation | null = scan.selected;
    if (!winner) throw new Error('expected selected water-house candidate');
    expect(winner.ring).toBe('sill-weir');
    expect(winner.ringClass).toBe('small');
    expect(winner.terrainVersion).toBe(2);
    expect(winner.condition).toBe('failing');
    expect(winner.lightKind).toBe('artificial');
    expect(winner.faultDetail.fault.id).toBe('ls-8');
    expect(winner.faultDetail.fault.kind).toBe('light-segment');
    expect(winner.faultDetail.scale).toBe('solo');
    expect(classifyFaultScale(winner.faultDetail.fault.workNeeded)).toBe('solo');

    // Verify rejected bearings on sill-weir ls-8 explain why unsuitable bearings failed.
    const dir6: WaterHouseBearingRejection | undefined = winner.rejectedBearings.find(
      (b) => b.bearingDeg === 135,
    );
    const dir9: WaterHouseBearingRejection | undefined = winner.rejectedBearings.find(
      (b) => b.bearingDeg === 202.5,
    );
    const dir12: WaterHouseBearingRejection | undefined = winner.rejectedBearings.find(
      (b) => b.bearingDeg === 270,
    );
    const wetReason: WaterHouseRejectReason = 'submerged-or-wet';
    expect(dir6?.reasons).toContain(wetReason);
    expect(dir6?.reasons).toContain('steep-route-slope');
    expect(dir9?.reasons).toContain('steep-route-slope');
    expect(dir12?.reasons).toContain('cave-collision-hazard');
  });

  it('publishes complete primary fixture table, orthonormal footprint basis, 3 approaches, and /r/ URL', () => {
    const fixture: WaterHouseFixtureEntry = buildPrimaryWaterHouseFixture();
    const spec = buildWaterHouseSpec({
      label: 'verify',
      ring: fixture.ring,
      ringClass: fixture.ringClass,
      terrainVersion: fixture.terrainVersion,
    });
    const ctx = ringContext(spec);
    const faultDetail = describeRingFaults(ctx).find((d) => d.fault.id === fixture.faultId);
    if (!faultDetail) throw new Error(`expected fault ${fixture.faultId}`);
    const reach = verifyFaultSiteReachable(ctx, faultDetail.fault);

    expect(reach.reachable).toBe(true);
    expect(fixture.ring).toBe('sill-weir');
    expect(fixture.ringClass).toBe('small');
    expect(fixture.terrainVersion).toBe(2);
    expect(fixture.faultId).toBe('ls-8');
    expect(fixture.segmentIndex).toBe(8);
    expect(fixture.workNeeded).toBe(15);
    expect(fixture.scale).toBe('solo');
    expect(fixture.sectorI).toBe(66);
    expect(fixture.sectorJ).toBe(-1);
    expect(fixture.sectorName).toBe(WATER_HOUSE_PRIMARY_SECTOR_NAME);
    expect(fixture.sectorXKm).toBeCloseTo(22.745, 2);
    expect(fixture.sectorYKm).toBeCloseTo(-29.768, 2);
    expect(fixture.dayFractionT).toBe(WATER_HOUSE_DAY_FRACTION_T);
    expect(fixture.replayPath).toBe(WATER_HOUSE_PRIMARY_REPLAY_PATH);

    // The default web replay reaches the same solo site, but has its own repair history.
    const live = ringSpecFromName(
      fixture.ring,
      { ringClass: fixture.ringClass },
      { terrainVersion: fixture.terrainVersion, classAtmosphere: true },
    ).spec;
    expect(ringKey(spec)).toBe('1-dev:d1257431e23b586d:4905dbdbb0bf4874');
    expect(ringKey(live)).toBe('1-dev:d1257431e23b586d:31e89f3b6ec5d7af');
    const liveFault = describeRingFaults(ringContext(live)).find(
      (d) => d.fault.id === fixture.faultId,
    );
    expect(liveFault?.scale).toBe('solo');
    expect(liveFault?.fault.site.pos).toEqual(fixture.sitePos);

    // Orthonormal surface basis with upward normal.
    const footprint: FootprintBasis = fixture.footprint;
    const { tangentS, tangentU, normal, maxPadSlope, wetSampleCount, padReliefM, minGroundH } =
      footprint;
    expect(minGroundH).toBeGreaterThanOrEqual(WATER_HOUSE_MIN_WATER_CLEARANCE_M);
    expect(dot3(tangentS, tangentS)).toBeCloseTo(1, 10);
    expect(dot3(tangentU, tangentU)).toBeCloseTo(1, 10);
    expect(dot3(normal, normal)).toBeCloseTo(1, 10);
    expect(Math.abs(dot3(tangentS, tangentU))).toBeLessThan(1e-9);
    expect(Math.abs(dot3(tangentS, normal))).toBeLessThan(1e-9);
    expect(Math.abs(dot3(tangentU, normal))).toBeLessThan(1e-9);
    expect(normal[2]).toBeGreaterThan(0.95);
    expect(maxPadSlope).toBeLessThanOrEqual(WATER_HOUSE_MAX_PAD_SLOPE);
    expect(wetSampleCount).toBe(0);
    expect(padReliefM).toBeLessThan(5);

    // Primary approach descends from ridge into valley channel, then climbs uphill to the tower.
    const primary: WaterHouseApproach = fixture.primaryApproach;
    expect(primary.bearingDeg).toBe(0);
    expect(primary.startOffsetM).toBe(WATER_HOUSE_APPROACH_DIST_M);
    expect(primary.lookYawDeg).toBeCloseTo(180, 6);
    expect(primary.lookPitchDeg).toBeCloseTo(-0.57, 1);
    expect(primary.startH).toBeGreaterThan(primary.minRouteH + 10);
    expect(primary.channelDipM).toBeGreaterThanOrEqual(10);
    expect(primary.maxRouteSlope).toBeLessThanOrEqual(WATER_HOUSE_MAX_ROUTE_SLOPE);
    expect(primary.minCaveClearanceM).toBeGreaterThanOrEqual(WATER_HOUSE_MIN_CAVE_CLEARANCE_M);
    expect(primary.losClearAtStart).toBe(true);
    expect(primary.losClearAtMid).toBe(true);
    expect(primary.losClearAtClose).toBe(true);

    // Two distinct alternate approaches verified.
    expect(fixture.alternateApproaches).toHaveLength(2);
    for (const alt of fixture.alternateApproaches) {
      expect(alt.bearingDeg).not.toBe(primary.bearingDeg);
      expect(alt.maxRouteSlope).toBeLessThanOrEqual(WATER_HOUSE_MAX_ROUTE_SLOPE);
      expect(alt.minCaveClearanceM).toBeGreaterThanOrEqual(WATER_HOUSE_MIN_CAVE_CLEARANCE_M);
      expect(alt.losClearAtStart && alt.losClearAtMid && alt.losClearAtClose).toBe(true);
    }
    expect(fixture.alternateApproaches[0].bearingDeg).not.toBe(
      fixture.alternateApproaches[1].bearingDeg,
    );
  });

  it('walks the primary approach from ridge to interaction range and back on dry walkable terrain', () => {
    const fixture = buildPrimaryWaterHouseFixture();
    const spec = buildWaterHouseSpec({
      label: 'walk',
      ring: fixture.ring,
      ringClass: fixture.ringClass,
      terrainVersion: fixture.terrainVersion,
    });
    const ctx = ringContext(spec);
    const water = createWater(ctx);
    const circ = spec.circumferenceM;
    const sitePos = fixture.sitePos;
    const centerAbsS = absS(sitePos);
    const primary = fixture.primaryApproach;
    const ang = (primary.bearingDeg * Math.PI) / 180;
    const cs = dcos(ang);
    const sn = dsin(ang);

    const walkOffsets: number[] = [];
    for (let d = primary.startOffsetM; d >= 10; d -= 5) walkOffsets.push(d);
    for (let d = 10; d <= primary.startOffsetM; d += 5) walkOffsets.push(d);

    let prevH = primary.startH;
    let enteredInteractionRange = false;
    let reachedValleyFloor = false;

    for (let i = 0; i < walkOffsets.length; i++) {
      const d = walkOffsets[i];
      if (d === undefined) continue;
      const wp = fromAbsS(floorMod(centerAbsS + cs * d, circ), circ, sitePos.u + sn * d, 0);
      const ws = sampleSurfaceSlope(ctx, wp.ts0, wp.s, wp.u);
      const ww = water.waterAt(wp.ts0, wp.s, wp.u);

      expect(ww.kind).toBe('none');
      expect(ws.h).toBeGreaterThan(2);
      expect(ws.slope).toBeLessThanOrEqual(WATER_HOUSE_MAX_ROUTE_SLOPE);
      if (i > 0) {
        const stepGrade = Math.abs(ws.h - prevH) / 5;
        expect(stepGrade).toBeLessThanOrEqual(WATER_HOUSE_MAX_ROUTE_SLOPE);
      }
      prevH = ws.h;

      if (ws.h < fixture.footprint.centerH - 10) {
        reachedValleyFloor = true;
      }
      const horizDist = dhypot(deltaPosS(wp, sitePos, circ), wp.u - sitePos.u);
      const vertDist = Math.abs(ws.h - sitePos.h);
      if (horizDist <= 18 && vertDist <= 4) {
        enteredInteractionRange = true;
      }
    }

    expect(reachedValleyFloor).toBe(true);
    expect(enteredInteractionRange).toBe(true);
    // Returned back to ridge start.
    expect(prevH).toBeCloseTo(primary.startH, 6);
  });

  it('is strictly deterministic across reload (repeated RingContext + scan)', () => {
    const a = buildPrimaryWaterHouseFixture();
    const b = buildPrimaryWaterHouseFixture();
    expect(a).toEqual(b);

    const scanA = scanWaterHouseCandidates([
      {
        label: 'pristine-control',
        ring: 'amber-hollow',
        ringClass: 'small',
        terrainVersion: 2,
        condition: 'pristine',
      },
      { label: 'orbital-unsupported', ring: 'amber-hollow', ringClass: 'small', terrainVersion: 2 },
      { label: 'sill-weir-natural', ring: 'sill-weir', ringClass: 'small', terrainVersion: 2 },
    ]);
    const scanB = scanWaterHouseCandidates([
      {
        label: 'pristine-control',
        ring: 'amber-hollow',
        ringClass: 'small',
        terrainVersion: 2,
        condition: 'pristine',
      },
      { label: 'orbital-unsupported', ring: 'amber-hollow', ringClass: 'small', terrainVersion: 2 },
      { label: 'sill-weir-natural', ring: 'sill-weir', ringClass: 'small', terrainVersion: 2 },
    ]);
    expect(scanA.selected?.faultDetail.fault).toEqual(scanB.selected?.faultDetail.fault);
    expect(scanA.selected?.footprint).toEqual(scanB.selected?.footprint);
    expect(scanA.selected?.primaryApproach).toEqual(scanB.selected?.primaryApproach);
    expect(scanA.selected?.alternateApproaches).toEqual(scanB.selected?.alternateApproaches);
  });

  it('rejects pristine and unsupported rings cleanly with empty candidate lists', () => {
    const scan = scanWaterHouseCandidates([
      {
        label: 'pristine-only',
        ring: 'amber-hollow',
        ringClass: 'small',
        terrainVersion: 2,
        condition: 'pristine',
      },
      {
        label: 'orbital-only',
        ring: 'amber-hollow',
        ringClass: 'small',
        terrainVersion: 2,
      },
    ]);

    expect(scan.accepted).toEqual([]);
    expect(scan.selected).toBeNull();
    expect(scan.rings[0]?.ringRejectReasons).toEqual(['pristine-ring']);
    expect(scan.rings[0]?.acceptedCount).toBe(0);
    expect(scan.rings[1]?.ringRejectReasons).toEqual(['unsupported-kind']);
    expect(scan.rings[1]?.acceptedCount).toBe(0);
  });

  it('rejects steep foundation and steep approach slopes deterministically', () => {
    // 1. Real steep/buried fault site on basne-gen (ls-11 has surface slope > 2.0 & starwell drop).
    const steepSpec = buildWaterHouseSpec({
      label: 'steep-site',
      ring: 'basne-gen',
      ringClass: 'small',
      terrainVersion: 2,
      light: 'artificial',
    });
    const steepCtx = ringContext(steepSpec);
    const steepDetail = describeRingFaults(steepCtx).find((d) => d.fault.id === 'ls-11');
    if (!steepDetail) throw new Error('expected basne-gen ls-11');
    const steepEval = evaluateWaterHouseFault(steepCtx, steepDetail);
    expect(steepEval.accepted).toBe(false);
    expect(steepEval.reasons).toContain('foundation-slope-exceeded');
    expect(steepEval.reasons).toContain('buried-or-elevated');

    // 2. Real steep route bearing (202.5 deg) on sill-weir ls-8 exceeds WATER_HOUSE_MAX_ROUTE_SLOPE.
    const primaryFixture = buildPrimaryWaterHouseFixture();
    const sillCtx = ringContext(
      buildWaterHouseSpec({
        label: 'sill',
        ring: primaryFixture.ring,
        ringClass: primaryFixture.ringClass,
        terrainVersion: primaryFixture.terrainVersion,
      }),
    );
    const water = createWater(sillCtx);
    const steepRoute = evaluateWaterHouseApproach(
      sillCtx,
      water,
      primaryFixture.sitePos,
      primaryFixture.footprint.centerH,
      [],
      202.5,
      900,
      'steep-test',
      'Steep route',
    );
    expect(steepRoute.ok).toBe(false);
    expect(steepRoute.reasons).toContain('steep-route-slope');
    expect(steepRoute.maxRouteSlope).toBeGreaterThan(WATER_HOUSE_MAX_ROUTE_SLOPE);
  });

  it('rejects sites or approaches entering an Option B excluded window strip', () => {
    const bandedBase = ringSpecFromName('sill-weir', cylinderPresets.bandedCylinder).spec;
    const bandedSpec = { ...bandedBase, terrainVersion: 2 as const, condition: 'failing' as const };
    const bandedCtx = ringContext(bandedSpec);

    // With bands=6 (3 land/window pairs), sNorm=0.25 lies inside the first Option B window strip.
    const winPos = fromAbsS(bandedSpec.circumferenceM * 0.25, bandedSpec.circumferenceM, 0, 0);
    expect(isCavePosInOneillWindow(bandedSpec, winPos.ts0, winPos.s)).toBe(true);
    const winH = heightAt(bandedCtx, winPos.ts0, winPos.s, winPos.u);
    const syntheticFault: RingFault = {
      id: 'ls-win',
      kind: 'light-segment',
      span: { startNorm: 0, lengthNorm: 1 / 24, segmentIndex: 0 },
      workNeeded: 16,
      site: {
        pos: { ts0: winPos.ts0, s: winPos.s, u: winPos.u, h: winH },
        access: 'surface',
        radiusM: 18,
      },
    };
    const ev = evaluateWaterHouseFault(bandedCtx, {
      fault: syntheticFault,
      scale: 'solo',
      historyEventId: null,
      accessNote: 'Synthetic window test',
    });
    expect(ev.accepted).toBe(false);
    expect(ev.reasons).toContain('window-excluded');

    // Also verify an approach starting on land near sNorm = 1/6 (edge of window) crossing into window fails.
    const edgeLandS = floorMod(bandedSpec.circumferenceM / 6 - 100, bandedSpec.circumferenceM);
    const landPos = fromAbsS(edgeLandS, bandedSpec.circumferenceM, 0, 0);
    expect(isCavePosInOneillWindow(bandedSpec, landPos.ts0, landPos.s, 0)).toBe(false);
    const landH = heightAt(bandedCtx, landPos.ts0, landPos.s, landPos.u);
    const water = createWater(bandedCtx);
    const approachIntoWindow = evaluateWaterHouseApproach(
      bandedCtx,
      water,
      landPos,
      landH,
      [],
      0,
      500,
      'win-cross',
      'Window crossing',
    );
    expect(approachIntoWindow.ok).toBe(false);
    expect(approachIntoWindow.reasons).toContain('window-excluded');
  });

  it('remains invariant across ring seam wrap and normalisePos coordinates', () => {
    const fixture = buildPrimaryWaterHouseFixture();
    const spec = buildWaterHouseSpec({
      label: 'seam-wrap',
      ring: fixture.ring,
      ringClass: fixture.ringClass,
      terrainVersion: fixture.terrainVersion,
    });
    const ctx = ringContext(spec);
    const water = createWater(ctx);

    // 1. Wrapping primary site position by ±tilesAround0 produces bit-identical basis & sector.
    const wrappedPos: RingPos = normalisePos(
      {
        ts0: fixture.sitePos.ts0 + ctx.tilesAround0,
        s: fixture.sitePos.s,
        u: fixture.sitePos.u,
        h: fixture.sitePos.h,
      },
      spec.circumferenceM,
    );
    expect(wrappedPos.ts0).toBe(fixture.sitePos.ts0);
    expect(wrappedPos.s).toBe(fixture.sitePos.s);

    const wrappedBasis = computeFootprintBasis(ctx, wrappedPos, water);
    expect(wrappedBasis).toEqual(fixture.footprint);

    const wrappedSector = sectorOffsetAt(spec, wrappedPos);
    const origSector = sectorOffsetAt(spec, fixture.sitePos);
    expect(wrappedSector).toEqual(origSector);

    // 2. Cross-seam approach: site at ts0 = tilesAround0 - 1, s = TILE_BASE_M - 16 approaching across s = 0 into ts0 = 0.
    const seamAbsS = (ctx.tilesAround0 - 1) * TILE_BASE_M + (TILE_BASE_M - 16);
    const seamPos = fromAbsS(seamAbsS, spec.circumferenceM, fixture.sitePos.u, 0);
    const seamSurf = sampleSurfaceSlope(ctx, seamPos.ts0, seamPos.s, seamPos.u);
    const seamRes = evaluateWaterHouseApproach(
      ctx,
      water,
      seamPos,
      seamSurf.h,
      [],
      0,
      200,
      'seam-cross',
      'Crosses s=0 seam',
    );
    expect(seamRes.approach === null || seamRes.approach.startPos.ts0 < 10).toBe(true);
    // Start position must have wrapped across s = 0 into tile ts0 = 2 (184 m / 64 m = 2).
    const expectedStart = fromAbsS(
      floorMod(seamAbsS + 200, spec.circumferenceM),
      spec.circumferenceM,
      fixture.sitePos.u,
      0,
    );
    expect(expectedStart.ts0).toBe(2);
    expect(Number.isFinite(seamRes.maxRouteSlope)).toBe(true);
    if (seamRes.ok && seamRes.approach) {
      expect(seamRes.approach.startPos.ts0).toBe(expectedStart.ts0);
      expect(seamRes.approach.startPos.s).toBeCloseTo(expectedStart.s, 9);
    }
  });

  it('samples the water-house workbench grid and annotated ridge-to-channel profile', () => {
    const snap: WaterHouseWorkbenchSnapshot = sampleWaterHouseWorkbench(12, 1000);
    expect(snap.fixture.faultId).toBe('ls-8');
    expect(snap.heightsM.length).toBe(144);
    expect(snap.slopes.length).toBe(144);
    expect(snap.primaryProfile.length).toBe(10);
    const first: WaterHouseProfileSample | undefined = snap.primaryProfile[0];
    const last: WaterHouseProfileSample | undefined =
      snap.primaryProfile[snap.primaryProfile.length - 1];
    expect(first?.distanceM).toBe(900);
    expect(first?.dry).toBe(true);
    expect(last?.distanceM).toBe(0);
    expect(last?.h).toBeCloseTo(snap.fixture.footprint.centerH, 4);
  });
});
