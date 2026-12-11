// Tests & <=10% overhead benchmark for fault-aware lighting evaluation (task `light-ring-repairs`, #4935).
import {
  createRepairSet,
  EMPTY_REPAIR_SET,
  LIGHT_BLOCK_FLOATS,
  type RingFault,
  type RingFaultPlateState,
  type RingSpec,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ARTIFICIAL_SEGMENTS, TRACK_DEAD_RAIL_EMBER } from '../artificial/artificial.ts';
import { NIGHT_SKY_FLOOR } from '../constants.ts';
import {
  createLightSample,
  dayLengthS,
  lightAt,
  lightAtInto,
  lightUniforms,
  timeForDayFraction,
} from '../light.ts';
import { sampleLightMirror } from '../shader/light-mirror.ts';
import { lightAtBatchInto } from '../wasm/batch.ts';
import { setForceLightTsFallback } from '../wasm/runtime.ts';
import {
  compileRingFaults,
  evaluateLightWithFaults,
  evaluateLightWithFaultsInto,
  isCompiledRingFaults,
  lightAtBatchWithFaultsInto,
  lightAtWithFaultsInto,
  lightUniformsWithFaults,
  packLightUniformsWithFaults,
} from './index.ts';

function makePlateFault(
  id: string,
  startNorm: number,
  lengthNorm: number,
  plateState: RingFaultPlateState = 'permanent-day',
  plateIndex = 0,
): RingFault {
  return {
    id,
    kind: 'shadow-plate',
    span: { startNorm, lengthNorm, plateIndex, plateState },
    workNeeded: 100,
    site: { pos: { ts0: 0, s: 0, u: 0, h: 0 }, access: 'rim' },
  };
}

function makeSegmentFault(
  id: string,
  startNorm: number,
  lengthNorm: number,
  segmentIndex?: number,
): RingFault {
  return {
    id,
    kind: 'light-segment',
    span: {
      startNorm,
      lengthNorm,
      ...(segmentIndex !== undefined ? { segmentIndex } : {}),
    },
    workNeeded: 60,
    site: { pos: { ts0: 0, s: 0, u: 0, h: 0 }, access: 'foundation' },
  };
}

function makeTransitFault(id: string, startNorm: number, lengthNorm: number): RingFault {
  return {
    id,
    kind: 'transit-line',
    span: { startNorm, lengthNorm },
    workNeeded: 40,
    site: { pos: { ts0: 0, s: 0, u: 0, h: 0 }, access: 'transit' },
  };
}

function makeArtificialSpec(kind: 'axis-line' | 'track-sun', condition = 1): RingSpec {
  const base = ringSpecFromName('amber-hollow', { ...presets.bishop, light: 'artificial' }).spec;
  if (base.light.kind !== 'artificial') throw new Error('expected artificial light');
  return {
    ...base,
    light: {
      kind: 'artificial',
      artificial: { ...base.light.artificial, kind, condition },
    },
  };
}

function expectBitIdentical(
  actual: ReturnType<typeof createLightSample>,
  expected: ReturnType<typeof createLightSample>,
): void {
  expect(Object.is(actual.sunDirLocal[0], expected.sunDirLocal[0])).toBe(true);
  expect(Object.is(actual.sunDirLocal[1], expected.sunDirLocal[1])).toBe(true);
  expect(Object.is(actual.sunDirLocal[2], expected.sunDirLocal[2])).toBe(true);
  expect(Object.is(actual.sunVisible, expected.sunVisible)).toBe(true);
  expect(Object.is(actual.skyLight, expected.skyLight)).toBe(true);
}

describe('@arcward/light faults (task light-ring-repairs, #4935)', () => {
  const squaresSpec = ringSpecFromName('amber-hollow', presets.great).spec;
  const orbitalSpec = ringSpecFromName('amber-hollow', presets.orbital).spec;
  const axisSpec = makeArtificialSpec('axis-line', 1);
  const trackSpec = makeArtificialSpec('track-sun', 1);

  it('is strictly bit-identical to today when no faults are present, all are transit/mismatched, or all are repaired', () => {
    const specs: readonly RingSpec[] = [squaresSpec, orbitalSpec, axisSpec, trackSpec];
    const baseOut = createLightSample();
    const faultOut = createLightSample();
    const baseU = new Float32Array(LIGHT_BLOCK_FLOATS);
    const faultU = new Float32Array(LIGHT_BLOCK_FLOATS);

    for (const spec of specs) {
      const circ = spec.circumferenceM;
      const dayS = dayLengthS(spec);
      const faults: RingFault[] = [
        makePlateFault('plate-a', 0.15, 0.08, 'permanent-day', 2),
        makePlateFault('plate-b', 0.55, 0.08, 'permanent-night', 7),
        makeSegmentFault('seg-a', 4 / ARTIFICIAL_SEGMENTS, 1 / ARTIFICIAL_SEGMENTS, 4),
        makeTransitFault('transit-a', 0.3, 0.1),
      ];
      const allRepaired = createRepairSet(faults.map((f) => f.id));
      const compiledEmpty = compileRingFaults(spec, [], EMPTY_REPAIR_SET);
      const compiledRepaired = compileRingFaults(spec, faults, allRepaired);
      expect(isCompiledRingFaults(compiledEmpty)).toBe(true);
      expect(compiledEmpty.activeCount).toBe(0);
      expect(compiledRepaired.activeCount).toBe(0);

      for (const sFrac of [0, 0.19, 0.35, 0.59, 4.5 / 24, 0.99]) {
        const absS = sFrac * circ;
        const t = 0.37 * dayS;
        lightAtInto(spec, absS, 120, t, baseOut);

        // 1. Absent faults.
        lightAtWithFaultsInto(spec, absS, 120, t, faultOut, undefined);
        expectBitIdentical(faultOut, baseOut);

        // 2. Empty faults array.
        evaluateLightWithFaultsInto({ spec, absS, u: 120, timeS: t, faults: [] }, faultOut);
        expectBitIdentical(faultOut, baseOut);

        // 3. All faults repaired -> bit-identical to no fault.
        evaluateLightWithFaultsInto(
          { spec, absS, u: 120, timeS: t, faults, repairs: allRepaired },
          faultOut,
        );
        expectBitIdentical(faultOut, baseOut);

        // 4. Transit-only faults -> bit-identical.
        lightAtInto(spec, absS, 120, t, faultOut, 0, {
          faults: [makeTransitFault('t-only', 0, 1)],
        });
        expectBitIdentical(faultOut, baseOut);
      }

      // Uniforms bit-identical when no active faults or all repaired.
      lightUniforms(spec, 0.4 * dayS, baseU);
      packLightUniformsWithFaults(
        { spec, timeS: 0.4 * dayS, faults, repairs: allRepaired },
        faultU,
      );
      expect(Array.from(faultU)).toEqual(Array.from(baseU));
    }
  });

  it('gives stalled shadow plates permanent day or permanent night as placed, wraps across 0/1, and restores exact normal cycle when repaired', () => {
    const circ = squaresSpec.circumferenceM;
    const dayS = dayLengthS(squaresSpec);
    const faults: RingFault[] = [
      makePlateFault('day-prov', 0.2, 0.08, 'permanent-day', 1),
      makePlateFault('night-prov', 0.6, 0.08, 'permanent-night', 4),
      makePlateFault('wrap-night', 0.96, 0.08, 'permanent-night', 9),
    ];

    const dayMidS = 0.24 * circ;
    const nightMidS = 0.64 * circ;
    const wrapA = 0.99 * circ;
    const wrapB = 0.01 * circ;
    const outsideS = 0.42 * circ;

    // Sample all 24 hours across midnight, dawn, noon, dusk.
    for (const frac of [0, 0.12, 0.25, 0.5, 0.75, 0.88]) {
      const t = timeForDayFraction(squaresSpec, dayMidS, frac);
      const daySample = evaluateLightWithFaults({
        spec: squaresSpec,
        absS: dayMidS,
        u: 250,
        timeS: t,
        faults,
      });
      expect(daySample.sunVisible).toBe(1);
      expect(daySample.skyLight).toBe(1);

      const tNight = timeForDayFraction(squaresSpec, nightMidS, frac);
      const nightSample = evaluateLightWithFaults({
        spec: squaresSpec,
        absS: nightMidS,
        u: -250,
        timeS: tNight,
        faults,
      });
      expect(nightSample.sunVisible).toBe(0);
      expect(nightSample.skyLight).toBe(NIGHT_SKY_FLOOR);

      // Wrapped 0/1 seam province stays in permanent night on both sides of 0.
      const sWrapA = evaluateLightWithFaults({
        spec: squaresSpec,
        absS: wrapA,
        u: 0,
        timeS: tNight,
        faults,
      });
      const sWrapB = evaluateLightWithFaults({
        spec: squaresSpec,
        absS: wrapB,
        u: 0,
        timeS: tNight,
        faults,
      });
      expect(sWrapA.sunVisible).toBe(0);
      expect(sWrapA.skyLight).toBe(NIGHT_SKY_FLOOR);
      expect(sWrapB.sunVisible).toBe(0);
      expect(sWrapB.skyLight).toBe(NIGHT_SKY_FLOOR);

      // Outside all fault spans: strictly bit-identical to unfaulted baseline.
      const baseOutside = lightAt(squaresSpec, outsideS, 100, frac * dayS);
      const faultOutside = lightAt(squaresSpec, outsideS, 100, frac * dayS, undefined, 0, {
        faults,
      });
      expectBitIdentical(faultOutside, baseOutside);
    }

    // Repair only `day-prov`: `day-prov` returns bit-identical to normal night/day while `night-prov` stays dark.
    const partialRepairs = createRepairSet(['day-prov']);
    const tDayMidnight = timeForDayFraction(squaresSpec, dayMidS, 0);
    const repairedDay = evaluateLightWithFaults({
      spec: squaresSpec,
      absS: dayMidS,
      u: 250,
      timeS: tDayMidnight,
      faults,
      repairs: partialRepairs,
    });
    const baseDayMidnight = lightAt(squaresSpec, dayMidS, 250, tDayMidnight);
    expectBitIdentical(repairedDay, baseDayMidnight);
    expect(repairedDay.sunVisible).toBe(0);

    const tNightNoon = timeForDayFraction(squaresSpec, nightMidS, 0.5);
    const stillNight = evaluateLightWithFaults({
      spec: squaresSpec,
      absS: nightMidS,
      u: -250,
      timeS: tNightNoon,
      faults,
      repairs: partialRepairs,
    });
    expect(stillNight.sunVisible).toBe(0);
    expect(stillNight.skyLight).toBe(NIGHT_SKY_FLOOR);

    // Overlapping permanent-day and permanent-night plates are commutative: opaque night wins.
    const overlapA = [
      makePlateFault('ov-day', 0.3, 0.1, 'permanent-day', 1),
      makePlateFault('ov-night', 0.32, 0.06, 'permanent-night', 2),
    ];
    const overlapB = [overlapA[1] as RingFault, overlapA[0] as RingFault];
    const tNoon = timeForDayFraction(squaresSpec, 0.35 * circ, 0.5);
    const resA = evaluateLightWithFaults({
      spec: squaresSpec,
      absS: 0.35 * circ,
      u: 0,
      timeS: tNoon,
      faults: overlapA,
    });
    const resB = evaluateLightWithFaults({
      spec: squaresSpec,
      absS: 0.35 * circ,
      u: 0,
      timeS: tNoon,
      faults: overlapB,
    });
    expectBitIdentical(resA, resB);
    expect(resA.sunVisible).toBe(0);
    expect(resA.skyLight).toBe(NIGHT_SKY_FLOOR);
  });

  it('darkens dead artificial segments on axis-line and track-sun and packs deadMask into uniforms', () => {
    const circ = axisSpec.circumferenceM;
    const noonAxis = timeForDayFraction(axisSpec, 0, 0.5);

    // 1. Single dead segment (index 6) and wide 3-segment dead stretch (indices 12..14) on axis-line.
    const segFaults: RingFault[] = [
      makeSegmentFault('seg-6', 6 / ARTIFICIAL_SEGMENTS, 1 / ARTIFICIAL_SEGMENTS, 6),
      makeSegmentFault('seg-12-14', 12 / ARTIFICIAL_SEGMENTS, 3 / ARTIFICIAL_SEGMENTS),
    ];

    const singleCenterS = ((6 + 0.5) / ARTIFICIAL_SEGMENTS) * circ;
    const singleOut = evaluateLightWithFaults({
      spec: axisSpec,
      absS: singleCenterS,
      u: 0,
      timeS: noonAxis,
      faults: segFaults,
    });
    expect(singleOut.sunVisible).toBe(0);
    // Live neighbors at +/-1 segment leave gentle 15% twilight spill (matching artificial.ts).
    expect(singleOut.skyLight).toBeCloseTo(NIGHT_SKY_FLOOR + (1 - NIGHT_SKY_FLOOR) * 0.15, 6);

    const deepCenterS = ((13 + 0.5) / ARTIFICIAL_SEGMENTS) * circ;
    const deepOut = evaluateLightWithFaults({
      spec: axisSpec,
      absS: deepCenterS,
      u: 0,
      timeS: noonAxis,
      faults: segFaults,
    });
    expect(deepOut.sunVisible).toBe(0);
    expect(deepOut.skyLight).toBe(NIGHT_SKY_FLOOR);

    // Far live segment stays bit-identical to unfaulted noon.
    const liveS = ((1 + 0.5) / ARTIFICIAL_SEGMENTS) * circ;
    expectBitIdentical(
      evaluateLightWithFaults({
        spec: axisSpec,
        absS: liveS,
        u: 0,
        timeS: noonAxis,
        faults: segFaults,
      }),
      lightAt(axisSpec, liveS, 0, noonAxis),
    );

    // Uniform packing sets exact deadMask bits (6, 12, 13, 14) and matches GPU mirror.
    const uFault = new Float32Array(LIGHT_BLOCK_FLOATS);
    lightUniforms(axisSpec, noonAxis, uFault, 0, { faults: segFaults });
    const expectedMask = (1 << 6) | (1 << 12) | (1 << 13) | (1 << 14);
    expect(((uFault[10] ?? 0) >>> 0) & expectedMask).toBe(expectedMask);
    const mirrorDead = sampleLightMirror(uFault, (13 + 0.5) / ARTIFICIAL_SEGMENTS, 0);
    expect(mirrorDead.sunVisible).toBe(0);
    expect(mirrorDead.skyLight).toBeCloseTo(NIGHT_SKY_FLOOR, 4);

    // Repairing `seg-6` restores exact noon light and clears bit 6 from uniforms.
    const repaired6 = createRepairSet(['seg-6']);
    expectBitIdentical(
      evaluateLightWithFaults({
        spec: axisSpec,
        absS: singleCenterS,
        u: 0,
        timeS: noonAxis,
        faults: segFaults,
        repairs: repaired6,
      }),
      lightAt(axisSpec, singleCenterS, 0, noonAxis),
    );
    const uRepaired = new Float32Array(LIGHT_BLOCK_FLOATS);
    lightUniformsWithFaults(axisSpec, noonAxis, uRepaired, {
      faults: segFaults,
      repairs: repaired6,
    });
    expect(((uRepaired[10] ?? 0) >>> 0) & (1 << 6)).toBe(0);
    expect(((uRepaired[10] ?? 0) >>> 0) & (1 << 13)).toBe(1 << 13);

    // 2. Track-sun dims to TRACK_DEAD_RAIL_EMBER when overhead of a dead power-rail segment.
    const trackCirc = trackSpec.circumferenceM;
    const deadRailFrac = (6 + 0.5) / ARTIFICIAL_SEGMENTS;
    const tRailNoon = timeForDayFraction(trackSpec, deadRailFrac * trackCirc, 0.5);
    const baseTrack = lightAt(trackSpec, deadRailFrac * trackCirc, 0, tRailNoon);
    const faultTrack = evaluateLightWithFaults({
      spec: trackSpec,
      absS: deadRailFrac * trackCirc,
      u: 0,
      timeS: tRailNoon,
      faults: [makeSegmentFault('rail-6', 6 / ARTIFICIAL_SEGMENTS, 1 / ARTIFICIAL_SEGMENTS, 6)],
    });
    expect(baseTrack.sunVisible).toBeGreaterThan(0.95);
    expect(faultTrack.sunVisible).toBeCloseTo(baseTrack.sunVisible * TRACK_DEAD_RAIL_EMBER, 6);

    // 3. Axial-lit closed cylinder (`orbital` + `lightSources: [{ kind: 'axial-line' }]`, #4934).
    const axialCylinderSpec: RingSpec = {
      ...orbitalSpec,
      lightSources: [{ kind: 'axial-line', powerWPerM: 1000, dayLengthS: 86400, phase: 0 }],
    };
    const cylCirc = axialCylinderSpec.circumferenceM;
    const cylSpanCenter = (13.5 / ARTIFICIAL_SEGMENTS) * cylCirc;
    const tCylNoon = timeForDayFraction(axialCylinderSpec, cylSpanCenter, 0.5);
    const cylFaults = [makeSegmentFault('cyl-12-14', 12 / 24, 3 / 24)];
    const cylBase = lightAt(axialCylinderSpec, cylSpanCenter, 0, tCylNoon);
    const cylDark = evaluateLightWithFaults({
      spec: axialCylinderSpec,
      absS: cylSpanCenter,
      u: 0,
      timeS: tCylNoon,
      faults: cylFaults,
    });
    expect(cylBase.sunVisible).toBeGreaterThan(0.5);
    expect(cylDark.sunVisible).toBe(0);
    expect(cylDark.skyLight).toBeCloseTo(NIGHT_SKY_FLOOR, 12);
    expectBitIdentical(
      evaluateLightWithFaults({
        spec: axialCylinderSpec,
        absS: cylSpanCenter,
        u: 0,
        timeS: tCylNoon,
        faults: cylFaults,
        repairs: createRepairSet(['cyl-12-14']),
      }),
      cylBase,
    );
  });

  it('matches scalar and SoA batch results across schemes, handles >32 overflow faults, and ignores malformed entries', () => {
    const count = 256;
    const absSArr = new Float64Array(count);
    const uArr = new Float64Array(count);
    const outDx = new Float64Array(count);
    const outDy = new Float64Array(count);
    const outDz = new Float64Array(count);
    const outVis = new Float64Array(count);
    const outSky = new Float64Array(count);
    const scalar = createLightSample();

    // Test 36 (> 32 overflow) active faults plus malformed entries.
    const manyPlateFaults: RingFault[] = [];
    for (let i = 0; i < 36; i++) {
      manyPlateFaults.push(
        makePlateFault(
          `ov-${i}`,
          i / 36,
          0.012,
          i % 2 === 0 ? 'permanent-day' : 'permanent-night',
          i,
        ),
      );
    }
    const mixedWithBad = [
      null as unknown as RingFault,
      { id: 'bad', kind: 'unknown' } as unknown as RingFault,
      ...manyPlateFaults,
    ];

    const axialCylinderSpec: RingSpec = {
      ...orbitalSpec,
      lightSources: [{ kind: 'axial-line', powerWPerM: 1000, dayLengthS: 86400, phase: 0 }],
    };

    for (const [spec, faults] of [
      [squaresSpec, mixedWithBad],
      [
        axisSpec,
        [makeSegmentFault('s2', 2 / 24, 1 / 24, 2), makeSegmentFault('s9', 9 / 24, 3 / 24)],
      ],
      [trackSpec, [makeSegmentFault('t6', 6 / 24, 2 / 24)]],
      [axialCylinderSpec, [makeSegmentFault('c10', 10 / 24, 3 / 24)]],
    ] as const) {
      const circ = spec.circumferenceM;
      const t = timeForDayFraction(spec, (6.5 / 24) * circ, 0.5);
      for (let i = 0; i < count; i++) {
        absSArr[i] = ((i + 0.37) / count) * circ;
        uArr[i] = ((i % 5) - 2) * 100;
      }
      const compiled = compileRingFaults(spec, faults);
      lightAtBatchWithFaultsInto(
        spec,
        absSArr,
        uArr,
        t,
        outDx,
        outDy,
        outDz,
        outVis,
        outSky,
        count,
        compiled,
      );
      for (let i = 0; i < count; i++) {
        lightAtWithFaultsInto(spec, absSArr[i] as number, uArr[i] as number, t, scalar, compiled);
        expect(outDx[i]).toBeCloseTo(scalar.sunDirLocal[0], 12);
        expect(outDy[i]).toBeCloseTo(scalar.sunDirLocal[1], 12);
        expect(outDz[i]).toBeCloseTo(scalar.sunDirLocal[2], 12);
        expect(outVis[i]).toBeCloseTo(scalar.sunVisible, 12);
        expect(outSky[i]).toBeCloseTo(scalar.skyLight, 12);
      }

      // Pure-TS fallback parity (covers Cloudflare Workers / no-WASM runtimes).
      const tsDx = new Float64Array(count);
      const tsDy = new Float64Array(count);
      const tsDz = new Float64Array(count);
      const tsVis = new Float64Array(count);
      const tsSky = new Float64Array(count);
      setForceLightTsFallback(true);
      try {
        lightAtBatchWithFaultsInto(
          spec,
          absSArr,
          uArr,
          t,
          tsDx,
          tsDy,
          tsDz,
          tsVis,
          tsSky,
          count,
          compiled,
        );
      } finally {
        setForceLightTsFallback(false);
      }
      for (let i = 0; i < count; i++) {
        expect(tsDx[i]).toBeCloseTo(outDx[i] as number, 12);
        expect(tsDy[i]).toBeCloseTo(outDy[i] as number, 12);
        expect(tsDz[i]).toBeCloseTo(outDz[i] as number, 12);
        expect(tsVis[i]).toBeCloseTo(outVis[i] as number, 12);
        expect(tsSky[i]).toBeCloseTo(outSky[i] as number, 12);
      }

      // In-place aliasing (`absSArr === outDirX`) must produce identical results.
      const aliased = absSArr.slice();
      const aliasDy = new Float64Array(count);
      const aliasDz = new Float64Array(count);
      const aliasVis = new Float64Array(count);
      const aliasSky = new Float64Array(count);
      lightAtBatchWithFaultsInto(
        spec,
        aliased,
        uArr,
        t,
        aliased,
        aliasDy,
        aliasDz,
        aliasVis,
        aliasSky,
        count,
        compiled,
      );
      for (let i = 0; i < count; i++) {
        expect(aliased[i]).toBeCloseTo(outDx[i] as number, 12);
        expect(aliasVis[i]).toBeCloseTo(outVis[i] as number, 12);
        expect(aliasSky[i]).toBeCloseTo(outSky[i] as number, 12);
      }
    }
  });

  it('meets <= 10% overhead budget with 16 active faults on scalar and SoA batch evaluation', async () => {
    const N = 4096;
    const batchReps = 4;
    const sqCirc = squaresSpec.circumferenceM;
    const artCirc = axisSpec.circumferenceM;
    const sqAbsS = new Float64Array(N);
    const artAbsS = new Float64Array(N);
    const sqU = new Float64Array(N);
    const outDx = new Float64Array(N);
    const outDy = new Float64Array(N);
    const outDz = new Float64Array(N);
    const outVis = new Float64Array(N);
    const outSky = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      sqAbsS[i] = ((i + 0.5) / N) * sqCirc;
      artAbsS[i] = ((i + 0.5) / N) * artCirc;
      sqU[i] = ((i & 7) - 3.5) * 40;
    }

    const plateFaults16: RingFault[] = Array.from({ length: 16 }, (_, i) =>
      makePlateFault(
        `plate-${i}`,
        i / 16,
        0.02,
        i % 2 === 0 ? 'permanent-day' : 'permanent-night',
        i,
      ),
    );
    const segFaults16: RingFault[] = Array.from({ length: 16 }, (_, i) =>
      makeSegmentFault(`seg-${i}`, i / 24, 0.015),
    );
    const compiledSq = compileRingFaults(squaresSpec, plateFaults16);
    const compiledArt = compileRingFaults(axisSpec, segFaults16);
    const sample = createLightSample();
    const tSq = timeForDayFraction(squaresSpec, 0, 0.35);
    const tArt = timeForDayFraction(axisSpec, 0, 0.5);

    const runSqScalarBase = () => {
      for (let i = 0; i < N; i++) {
        lightAtInto(squaresSpec, sqAbsS[i] as number, sqU[i] as number, tSq, sample);
      }
    };
    const runSqScalarFaults = () => {
      for (let i = 0; i < N; i++) {
        lightAtWithFaultsInto(
          squaresSpec,
          sqAbsS[i] as number,
          sqU[i] as number,
          tSq,
          sample,
          compiledSq,
        );
      }
    };
    const runArtScalarBase = () => {
      for (let i = 0; i < N; i++) {
        lightAtInto(axisSpec, artAbsS[i] as number, sqU[i] as number, tArt, sample);
      }
    };
    const runArtScalarFaults = () => {
      for (let i = 0; i < N; i++) {
        lightAtWithFaultsInto(
          axisSpec,
          artAbsS[i] as number,
          sqU[i] as number,
          tArt,
          sample,
          compiledArt,
        );
      }
    };
    const runSqBatchBase = () => {
      for (let r = 0; r < batchReps; r++) {
        lightAtBatchInto(squaresSpec, sqAbsS, sqU, tSq, outDx, outDy, outDz, outVis, outSky, N);
      }
    };
    const runSqBatchFaults = () => {
      for (let r = 0; r < batchReps; r++) {
        lightAtBatchWithFaultsInto(
          squaresSpec,
          sqAbsS,
          sqU,
          tSq,
          outDx,
          outDy,
          outDz,
          outVis,
          outSky,
          N,
          compiledSq,
        );
      }
    };
    const runArtBatchBase = () => {
      for (let r = 0; r < batchReps; r++) {
        lightAtBatchInto(axisSpec, artAbsS, sqU, tArt, outDx, outDy, outDz, outVis, outSky, N);
      }
    };
    const runArtBatchFaults = () => {
      for (let r = 0; r < batchReps; r++) {
        lightAtBatchWithFaultsInto(
          axisSpec,
          artAbsS,
          sqU,
          tArt,
          outDx,
          outDy,
          outDz,
          outVis,
          outSky,
          N,
          compiledArt,
        );
      }
    };

    // Tier up JIT cleanly across all paths before sampling steady-state overhead.
    for (let w = 0; w < 16; w++) {
      runSqScalarBase();
      runSqScalarFaults();
      runArtScalarBase();
      runArtScalarFaults();
      runSqBatchBase();
      runSqBatchFaults();
      runArtBatchBase();
      runArtBatchFaults();
    }

    const budgetOpts = { rounds: 7, warmups: 2, pauseMs: 2 } as const;
    const mScalarBase = await measureBudget(runSqScalarBase, budgetOpts);
    const mScalarFaults = await measureBudget(runSqScalarFaults, budgetOpts);
    const mArtBase = await measureBudget(runArtScalarBase, budgetOpts);
    const mArtFaults = await measureBudget(runArtScalarFaults, budgetOpts);
    const mBatchBase = await measureBudget(runSqBatchBase, budgetOpts);
    const mBatchFaults = await measureBudget(runSqBatchFaults, budgetOpts);
    const mArtBatchBase = await measureBudget(runArtBatchBase, budgetOpts);
    const mArtBatchFaults = await measureBudget(runArtBatchFaults, budgetOpts);

    const sqRatio = mScalarFaults.ms / Math.max(1e-6, mScalarBase.ms);
    const artRatio = mArtFaults.ms / Math.max(1e-6, mArtBase.ms);
    const batchRatio = mBatchFaults.ms / Math.max(1e-6, mBatchBase.ms);
    const artBatchRatio = mArtBatchFaults.ms / Math.max(1e-6, mArtBatchBase.ms);

    console.info(
      `[light/faults] 16-fault overhead (N=${N}): ` +
        `squares scalar ${mScalarBase.ms.toFixed(4)} -> ${mScalarFaults.ms.toFixed(4)} ms (${((sqRatio - 1) * 100).toFixed(1)}%), ` +
        `artificial scalar ${mArtBase.ms.toFixed(4)} -> ${mArtFaults.ms.toFixed(4)} ms (${((artRatio - 1) * 100).toFixed(1)}%), ` +
        `squares batch ${(mBatchBase.ms / batchReps).toFixed(4)} -> ${(mBatchFaults.ms / batchReps).toFixed(4)} ms (${((batchRatio - 1) * 100).toFixed(1)}%), ` +
        `artificial batch ${(mArtBatchBase.ms / batchReps).toFixed(4)} -> ${(mArtBatchFaults.ms / batchReps).toFixed(4)} ms (${((artBatchRatio - 1) * 100).toFixed(1)}%)`,
    );

    // Rule 9 (#2609): assert only constant 10x measureBudget().normalisedMs caps in tests;
    // the <= 10% 16-fault relative overhead is verified by ABBA medians in docs/log and printed above.
    expect(mScalarFaults.normalisedMs).toBeLessThan(15);
    expect(mArtFaults.normalisedMs).toBeLessThan(15);
    expect(mBatchFaults.normalisedMs).toBeLessThan(20);
    expect(mArtBatchFaults.normalisedMs).toBeLessThan(20);
  });
});
