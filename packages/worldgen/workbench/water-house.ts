// Pure workbench sampler and fixture-table formatter for the M4 water-house repair site (#6497).
// Samples the local terrain/water grid and approach elevation profile without side effects.
import { absS, floorMod, fromAbsS } from '@arcward/core';
import { dcos, dsin } from '@arcward/detmath';
import { ringContext } from '../src/context/ring-context.ts';
import { sampleSurfaceSlope } from '../src/faults/reachability.ts';
import { buildPrimaryWaterHouseFixture } from '../src/faults/water-house-scan.ts';
import {
  buildWaterHouseSpec,
  type WaterHouseApproach,
  type WaterHouseFixtureEntry,
} from '../src/faults/water-house-types.ts';
import { heightAt } from '../src/terrain/layers.ts';
import { createWater } from '../src/water/water-at.ts';

const DEG_TO_RAD = Math.PI / 180;

export interface WaterHouseProfileSample {
  readonly distanceM: number;
  readonly h: number;
  readonly slope: number;
  readonly dry: boolean;
}

export interface WaterHouseWorkbenchSnapshot {
  readonly fixture: WaterHouseFixtureEntry;
  readonly gridSize: number;
  readonly spanM: number;
  readonly heightsM: Float32Array;
  readonly slopes: Float32Array;
  readonly wetCells: number;
  readonly primaryProfile: readonly WaterHouseProfileSample[];
}

function sampleApproachProfile(
  fixture: WaterHouseFixtureEntry,
  approach: WaterHouseApproach,
  stepM: number,
): WaterHouseProfileSample[] {
  const spec = buildWaterHouseSpec({
    label: 'workbench-profile',
    ring: fixture.ring,
    ringClass: fixture.ringClass,
    terrainVersion: fixture.terrainVersion,
  });
  const ctx = ringContext(spec);
  const water = createWater(ctx);
  const centerAbsS = absS(fixture.sitePos);
  const circ = spec.circumferenceM;
  const rad = approach.bearingDeg * DEG_TO_RAD;
  const cs = dcos(rad);
  const sn = dsin(rad);

  const out: WaterHouseProfileSample[] = [];
  for (let d = approach.startOffsetM; d >= 0; d -= stepM) {
    const wp = fromAbsS(floorMod(centerAbsS + cs * d, circ), circ, fixture.sitePos.u + sn * d, 0);
    const surf = sampleSurfaceSlope(ctx, wp.ts0, wp.s, wp.u);
    const w = water.waterAt(wp.ts0, wp.s, wp.u);
    out.push({
      distanceM: d,
      h: surf.h,
      slope: surf.slope,
      dry: w.kind === 'none',
    });
  }
  return out;
}

/**
 * Samples the 1 km terrain/water neighborhood and annotated primary approach profile around
 * the selected water-house repair site (`sill-weir`, `ls-8`).
 */
export function sampleWaterHouseWorkbench(
  gridSize = 24,
  spanM = 1000,
): WaterHouseWorkbenchSnapshot {
  const safeGrid = Math.max(4, Math.min(64, Math.floor(gridSize)));
  const safeSpan = Math.max(100, spanM);
  const fixture = buildPrimaryWaterHouseFixture();
  const spec = buildWaterHouseSpec({
    label: 'workbench',
    ring: fixture.ring,
    ringClass: fixture.ringClass,
    terrainVersion: fixture.terrainVersion,
  });
  const ctx = ringContext(spec);
  const water = createWater(ctx);
  const centerAbsS = absS(fixture.sitePos);
  const circ = spec.circumferenceM;

  const heightsM = new Float32Array(safeGrid * safeGrid);
  const slopes = new Float32Array(safeGrid * safeGrid);
  let wetCells = 0;

  for (let row = 0; row < safeGrid; row++) {
    const du = ((row + 0.5) / safeGrid - 0.5) * 2 * safeSpan;
    for (let col = 0; col < safeGrid; col++) {
      const ds = ((col + 0.5) / safeGrid - 0.5) * 2 * safeSpan;
      const wp = fromAbsS(floorMod(centerAbsS + ds, circ), circ, fixture.sitePos.u + du, 0);
      const idx = row * safeGrid + col;
      heightsM[idx] = heightAt(ctx, wp.ts0, wp.s, wp.u);
      slopes[idx] = sampleSurfaceSlope(ctx, wp.ts0, wp.s, wp.u).slope;
      if (water.waterAt(wp.ts0, wp.s, wp.u).kind !== 'none') wetCells += 1;
    }
  }

  return {
    fixture,
    gridSize: safeGrid,
    spanM: safeSpan,
    heightsM,
    slopes,
    wetCells,
    primaryProfile: sampleApproachProfile(fixture, fixture.primaryApproach, 100),
  };
}
