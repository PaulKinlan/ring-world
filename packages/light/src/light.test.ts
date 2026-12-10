import { LIGHT_BLOCK_FLOATS, type LightSample, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  applyRepairedSegmentsMask,
  artificialFlickerAt,
  artificialFlickerInto,
  artificialSegmentMasksInto,
  createLightSample,
  dayFractionAt,
  dayLengthS,
  duskDurationS,
  inspectArtificialAxisRay,
  LIGHT_KIND_ARTIFICIAL,
  LIGHT_KIND_ORBITAL,
  LIGHT_KIND_SQUARES,
  lightAt,
  lightAtInto,
  lightUniforms,
  lightWgsl,
  sampleLightMirror,
  timeForDayFraction,
} from './index.ts';
import { writeLocalSunDir } from './sanitize.ts';
import { plateEdgeAngle } from './squares.ts';
import { lightAtBatchInto } from './wasm/batch.ts';

const TWO_PI = 2 * Math.PI;
const HALF_PI = Math.PI / 2;

function presetSpec(id: string, name = 'amber-hollow'): RingSpec {
  const overrides = presets[id];
  if (!overrides) throw new Error(`missing preset "${id}"`);
  return ringSpecFromName(name, overrides).spec;
}

function artificialSpec(kind: 'axis-line' | 'track-sun' = 'axis-line', condition = 1): RingSpec {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'small', light: 'artificial' });
  if (spec.light.kind !== 'artificial') throw new Error('expected artificial light');
  return {
    ...spec,
    light: { kind: 'artificial', artificial: { ...spec.light.artificial, kind, condition } },
  };
}

/** Deterministic PRNG (Mulberry32) for test sampling. */
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Find a root of f(t) = target in [lo, hi] by bisection (monotone bracket). */
function bisect(f: (t: number) => number, lo: number, hi: number, target: number): number {
  let a = lo;
  let b = hi;
  const fa = f(a) - target;
  for (let i = 0; i < 64; i++) {
    const m = 0.5 * (a + b);
    const fm = f(m) - target;
    if ((fa <= 0 && fm <= 0) || (fa > 0 && fm > 0)) a = m;
    else b = m;
  }
  return 0.5 * (a + b);
}

describe('shadow squares', () => {
  const spec = presetSpec('great');
  if (spec.light.kind !== 'squares') throw new Error('great preset must use shadow squares');
  const plates = spec.light.plates;

  it('gives the spec day length and repeats identically every day at every s', () => {
    const expectedDayS = plates.periodS / plates.count;
    expect(dayLengthS(spec)).toBeCloseTo(expectedDayS, 9);

    const sPositions = [
      0,
      spec.circumferenceM * 0.13,
      spec.circumferenceM * 0.5,
      spec.circumferenceM * 0.87,
      spec.circumferenceM - 1000,
    ];
    for (const s of sPositions) {
      for (const f of [0, 0.15, 0.25, 0.5, 0.72, 0.85]) {
        const t = timeForDayFraction(spec, s, f);
        const a = lightAt(spec, s, 0, t);
        const b = lightAt(spec, s, 0, t + expectedDayS);
        const c = lightAt(spec, s, 0, t + 1000 * expectedDayS);
        expect(b.sunVisible).toBeCloseTo(a.sunVisible, 10);
        expect(b.skyLight).toBeCloseTo(a.skyLight, 10);
        expect(c.sunVisible).toBeCloseTo(a.sunVisible, 8);
      }
    }
  });

  it('gives the spec day-to-night ratio at every s around the ring', () => {
    const dayS = dayLengthS(spec);
    const expectedNightFraction = (plates.count * plates.angularLength) / TWO_PI;
    const expectedDayFraction = 1 - expectedNightFraction;
    const expectedRatio = expectedDayFraction / expectedNightFraction;

    const samples = 4096;
    const sPositions = [
      0,
      spec.circumferenceM * 0.07,
      spec.circumferenceM * 0.33,
      spec.circumferenceM * 0.5,
      spec.circumferenceM * 0.9999,
      -spec.circumferenceM * 0.25,
    ];
    for (const s of sPositions) {
      let litCount = 0;
      let visSum = 0;
      for (let i = 0; i < samples; i++) {
        const t = ((i + 0.5) / samples) * dayS;
        const sample = lightAt(spec, s, 0, t);
        if (sample.sunVisible > 0.5) litCount++;
        visSum += sample.sunVisible;
      }
      const measuredDayFraction = litCount / samples;
      const measuredNightFraction = 1 - measuredDayFraction;
      const measuredRatio = measuredDayFraction / measuredNightFraction;
      const meanVis = visSum / samples;

      expect(measuredDayFraction).toBeCloseTo(expectedDayFraction, 3);
      expect(measuredRatio).toBeCloseTo(expectedRatio, 2);
      expect(meanVis).toBeCloseTo(expectedDayFraction, 3);
    }
  });

  it('matches dusk duration to star angular radius and plate speed', () => {
    const dayS = dayLengthS(spec);
    const omegaP = TWO_PI / plates.periodS;
    const pOverR = plates.plateRadiusM / spec.radiusM;
    const alpha = spec.star.angularRadiusRad;

    // Exact analytic dusk duration from first contact (beta = -alpha) to full eclipse (beta = +alpha).
    const exactDuskS = (2 * (Math.asin(Math.sin(alpha) / pOverR) - alpha)) / omegaP;
    // Small-angle approximation: 2 * alpha * (r - p) / (p * omega_p).
    const smallAngleDuskS =
      (2 * alpha * (spec.radiusM - plates.plateRadiusM)) / (plates.plateRadiusM * omegaP);

    expect(duskDurationS(spec)).toBeCloseTo(exactDuskS, 6);
    expect(Math.abs(exactDuskS - smallAngleDuskS) / exactDuskS).toBeLessThan(1e-3);

    // Measure directly from lightAt across dusk (between noon f=0.5 and midnight f=1.0).
    const s = spec.circumferenceM * 0.21;
    const tNoon = timeForDayFraction(spec, s, 0.5);
    const tMid = tNoon + 0.5 * dayS;
    const vis = (t: number) => lightAt(spec, s, 0, t).sunVisible;

    // Find 99.9% -> 0.1% and 1 - eps -> eps bounds via bisection around dusk midpoint.
    const tHalf = bisect(vis, tNoon, tMid, 0.5);
    // Smoothstep hits 0.5 at beta = 0; at beta = +-alpha, sunVisible hits 1 and 0.
    // Scan tightly outside [tHalf - exactDuskS, tHalf + exactDuskS] to find first/last partial sample.
    const tStart = bisect(vis, tNoon, tHalf, 1 - 1e-6);
    const tEnd = bisect(vis, tHalf, tMid, 1e-6);
    const measuredDuskS = tEnd - tStart;

    // For cubic smoothstep 3x^2 - 2x^3 = 1e-6 => x ≈ 5.77e-4, so span is (1 - 2x) * exactDuskS.
    expect(Math.abs(measuredDuskS - exactDuskS) / exactDuskS).toBeLessThan(2e-3);
  });

  it('moves the terminator across the ground at the plate ground speed', () => {
    const dayS = dayLengthS(spec);
    const expectedGroundSpeedMps = spec.circumferenceM / plates.periodS;

    // Measure the time when the dusk terminator (sunVisible = 0.5) passes s1 and s2.
    const s1 = spec.circumferenceM * 0.1;
    const deltaSM = 10_000_000; // 10,000 km along +s
    const s2 = s1 + deltaSM;

    const tNoon1 = timeForDayFraction(spec, s1, 0.5);
    const tDusk1 = bisect(
      (t) => lightAt(spec, s1, 0, t).sunVisible,
      tNoon1,
      tNoon1 + 0.5 * dayS,
      0.5,
    );

    // Search near expected arrival tDusk1 + deltaSM / expectedGroundSpeedMps.
    const expectedDt = deltaSM / expectedGroundSpeedMps;
    const searchWindow = 0.25 * dayS;
    const tDusk2 = bisect(
      (t) => lightAt(spec, s2, 0, t).sunVisible,
      tDusk1 + expectedDt - searchWindow,
      tDusk1 + expectedDt + searchWindow,
      0.5,
    );

    const measuredSpeedMps = deltaSM / (tDusk2 - tDusk1);
    expect(measuredSpeedMps / expectedGroundSpeedMps).toBeCloseTo(1, 9);
  });

  it('points to the star overhead (zenith at u = 0, tilted toward axis for u != 0)', () => {
    const tNoon = timeForDayFraction(spec, 0, 0.5);
    const center = lightAt(spec, 0, 0, tNoon);
    expect(center.sunDirLocal).toEqual([0, 0, 1]);
    expect(center.sunVisible).toBe(1);
    expect(center.skyLight).toBe(1);

    const rim = lightAt(spec, 0, spec.widthM / 2, tNoon);
    const len = Math.hypot(...rim.sunDirLocal);
    expect(len).toBeCloseTo(1, 12);
    expect(rim.sunDirLocal[0]).toBe(0);
    expect(rim.sunDirLocal[1]).toBeLessThan(0);
    expect(rim.sunDirLocal[2]).toBeGreaterThan(0.99);

    const tMid = timeForDayFraction(spec, 0, 0);
    const night = lightAt(spec, 0, 0, tMid);
    expect(night.sunVisible).toBe(0);
    expect(night.skyLight).toBeGreaterThan(0);
    expect(night.skyLight).toBeLessThan(0.1);
  });
});

describe('orbital light', () => {
  const orbitalPresets = ['orbital', 'small', 'bishop', 'tuned'] as const;

  it('rises and sets exactly once per rotation and matches rotation period', () => {
    for (const id of orbitalPresets) {
      const spec = presetSpec(id);
      if (spec.light.kind !== 'orbital') throw new Error(`expected orbital for preset ${id}`);

      const dayS = dayLengthS(spec);
      expect(dayS).toBe(spec.rotationS);

      const s = spec.circumferenceM * 0.37;
      const steps = 1024;
      let rises = 0;
      let sets = 0;
      let prevZ = lightAt(spec, s, 0, 0).sunDirLocal[2];
      for (let i = 1; i <= steps; i++) {
        const t = (i / steps) * dayS;
        const z = lightAt(spec, s, 0, t).sunDirLocal[2];
        if (prevZ <= 0 && z > 0) rises++;
        if (prevZ >= 0 && z < 0) sets++;
        prevZ = z;
      }
      expect(rises).toBe(1);
      expect(sets).toBe(1);

      // Exact periodicity after one rotation.
      const a = lightAt(spec, s, 0, 1234.5);
      const b = lightAt(spec, s, 0, 1234.5 + dayS);
      expect(b.sunDirLocal[0]).toBeCloseTo(a.sunDirLocal[0], 10);
      expect(b.sunDirLocal[1]).toBeCloseTo(a.sunDirLocal[1], 10);
      expect(b.sunDirLocal[2]).toBeCloseTo(a.sunDirLocal[2], 10);
      expect(b.sunVisible).toBeCloseTo(a.sunVisible, 10);
    }
  });

  it('has noon elevation equal to pi/2 - tiltRad and exact sunrise/noon/sunset/midnight phases', () => {
    const base = presetSpec('orbital');
    if (base.light.kind !== 'orbital') throw new Error('expected orbital');

    for (const tiltRad of [0.05, 0.2, 0.35, 0.5]) {
      const spec: RingSpec = {
        ...base,
        light: { kind: 'orbital', orbit: { ...base.light.orbit, tiltRad } },
      };
      const s = spec.circumferenceM * 0.62;

      const midnight = lightAt(spec, s, 0, timeForDayFraction(spec, s, 0));
      const sunrise = lightAt(spec, s, 0, timeForDayFraction(spec, s, 0.25));
      const noon = lightAt(spec, s, 0, timeForDayFraction(spec, s, 0.5));
      const sunset = lightAt(spec, s, 0, timeForDayFraction(spec, s, 0.75));

      // Noon: on the meridian (sx = 0), elevation = pi/2 - tiltRad.
      const noonElev = Math.asin(noon.sunDirLocal[2]);
      expect(noonElev).toBeCloseTo(HALF_PI - tiltRad, 10);
      expect(noon.sunDirLocal[0]).toBeCloseTo(0, 10);
      expect(noon.sunDirLocal[1]).toBeCloseTo(Math.sin(tiltRad), 10);
      expect(noon.sunVisible).toBe(1);
      expect(noon.skyLight).toBe(1);

      // Midnight: deepest below horizon.
      expect(midnight.sunDirLocal[2]).toBeCloseTo(-Math.cos(tiltRad), 10);
      expect(midnight.sunVisible).toBe(0);

      // Sunrise & sunset: centre on horizon (sz = 0, sunVisible = 0.5).
      expect(sunrise.sunDirLocal[2]).toBeCloseTo(0, 10);
      expect(sunrise.sunDirLocal[0]).toBeCloseTo(-Math.cos(tiltRad), 10);
      expect(sunrise.sunVisible).toBeCloseTo(0.5, 8);

      expect(sunset.sunDirLocal[2]).toBeCloseTo(0, 10);
      expect(sunset.sunDirLocal[0]).toBeCloseTo(Math.cos(tiltRad), 10);
      expect(sunset.sunVisible).toBeCloseTo(0.5, 8);

      // All directions are unit vectors.
      for (const sample of [midnight, sunrise, noon, sunset]) {
        expect(Math.hypot(...sample.sunDirLocal)).toBeCloseTo(1, 12);
      }
    }
  });

  it('matches orbital sunset duration to star angular radius, rotation rate, and tilt', () => {
    const spec = presetSpec('orbital');
    if (spec.light.kind !== 'orbital') throw new Error('expected orbital');
    const dayS = dayLengthS(spec);
    const { tiltRad } = spec.light.orbit;
    const expectedSunsetS =
      (Math.asin(spec.star.angularRadiusRad / Math.cos(tiltRad)) / Math.PI) * dayS;
    expect(duskDurationS(spec)).toBeCloseTo(expectedSunsetS, 6);

    const s = 0;
    const tNoon = timeForDayFraction(spec, s, 0.5);
    const tMid = tNoon + 0.5 * dayS;
    const vis = (t: number) => lightAt(spec, s, 0, t).sunVisible;
    const tHalf = bisect(vis, tNoon, tMid, 0.5);
    const tStart = bisect(vis, tNoon, tHalf, 1 - 1e-6);
    const tEnd = bisect(vis, tHalf, tMid, 1e-6);
    expect(Math.abs(tEnd - tStart - expectedSunsetS) / expectedSunsetS).toBeLessThan(2e-3);
  });
});

describe('artificial light dispatch (Scheme C)', () => {
  it('dispatches axis-line and track-sun through lightAt, duskDurationS, and dayLengthS', () => {
    const axis = artificialSpec('axis-line', 1);
    if (axis.light.kind !== 'artificial') throw new Error('expected artificial');
    expect(dayLengthS(axis)).toBe(axis.light.artificial.dayLengthS);
    expect(duskDurationS(axis)).toBeGreaterThan(0);

    const axisNoon = lightAt(axis, 12345, 0, timeForDayFraction(axis, 12345, 0.5));
    const axisNight = lightAt(axis, 12345, 0, timeForDayFraction(axis, 12345, 0));
    expect(axisNoon.sunDirLocal).toEqual([0, 0, 1]);
    expect(axisNoon.sunVisible).toBe(1);
    expect(axisNight.sunVisible).toBe(0);

    const track = artificialSpec('track-sun', 1);
    expect(duskDurationS(track)).toBeGreaterThan(0);
    const trackNoon = lightAt(track, 12345, 0, timeForDayFraction(track, 12345, 0.5));
    const trackPre = lightAt(track, 12345, 0, timeForDayFraction(track, 12345, 0.4));
    const trackNight = lightAt(track, 12345, 0, timeForDayFraction(track, 12345, 0));
    expect(trackNoon.sunVisible).toBe(1);
    expect(trackPre.sunDirLocal[0]).toBeLessThan(-0.4);
    expect(trackNight.sunVisible).toBe(0);
  });
});

describe('timeForDayFraction and dayFractionAt', () => {
  it('round-trips across all schemes and wrapped s positions', () => {
    const specs: RingSpec[] = [
      presetSpec('great'),
      presetSpec('orbital'),
      presetSpec('small'),
      artificialSpec('track-sun'),
    ];
    for (const spec of specs) {
      const dayS = dayLengthS(spec);
      for (const s of [0, spec.circumferenceM * 0.42, -500_000, spec.circumferenceM * 2.17]) {
        for (const f of [0, 0.1, 0.25, 0.5, 0.75, 0.99]) {
          const t = timeForDayFraction(spec, s, f);
          expect(t).toBeGreaterThanOrEqual(0);
          expect(t).toBeLessThan(dayS);
          const back = dayFractionAt(spec, s, t);
          const diff = Math.min(Math.abs(back - f), 1 - Math.abs(back - f));
          expect(diff).toBeLessThan(1e-12);
        }
      }
    }
  });
});

describe('allocation-free out variant and uniform packing', () => {
  it('reuses the provided LightSample and sunDirLocal tuple without allocating', () => {
    const spec = presetSpec('great');
    const out: LightSample = createLightSample();
    const dirRef = out.sunDirLocal;

    const r1 = lightAt(spec, 1000, 200, 5000, out);
    expect(r1).toBe(out);
    expect(r1.sunDirLocal).toBe(dirRef);

    const r2 = lightAtInto(spec, 2000, -300, 10_000, out);
    expect(r2).toBe(out);
    expect(r2.sunDirLocal).toBe(dirRef);

    const fresh = lightAt(spec, 2000, -300, 10_000);
    expect(r2).toEqual(fresh);
  });

  it('packs 16 finite floats and throws if buffer is too small', () => {
    const buf = new Float32Array(LIGHT_BLOCK_FLOATS);
    const great = presetSpec('great');
    lightUniforms(great, 12345, buf);
    expect(buf[0]).toBe(LIGHT_KIND_SQUARES);
    for (const v of buf) expect(Number.isFinite(v)).toBe(true);

    const orbital = presetSpec('orbital');
    lightUniforms(orbital, 12345, buf);
    expect(buf[0]).toBe(LIGHT_KIND_ORBITAL);
    for (const v of buf) expect(Number.isFinite(v)).toBe(true);

    const art = artificialSpec();
    lightUniforms(art, 12345, buf);
    expect(buf[0]).toBe(LIGHT_KIND_ARTIFICIAL);
    for (const v of buf) expect(Number.isFinite(v)).toBe(true);

    // Optional repairedMask clears repaired segments in lightAt & lightUniforms without changing others.
    const deadArt = artificialSpec('axis-line', 0);
    const deadSegS = (3.5 / 24) * deadArt.circumferenceM;
    const tNoon = timeForDayFraction(deadArt, deadSegS, 0.5);
    expect(lightAt(deadArt, deadSegS, 0, tNoon).sunVisible).toBe(0);
    expect(lightAt(deadArt, deadSegS, 0, tNoon, undefined, 1 << 3).sunVisible).toBeGreaterThan(0.8);
    lightUniforms(deadArt, tNoon, buf, 1 << 3);
    expect((buf[10] ?? 0) & (1 << 3)).toBe(0);

    expect(() => lightUniforms(great, 0, new Float32Array(LIGHT_BLOCK_FLOATS - 1))).toThrow();
  });
});

describe('CPU vs WGSL mirror agreement (1,000+ sample points)', () => {
  it('agrees across 1,000 sample points for every preset and artificial light', () => {
    const cases: { label: string; spec: RingSpec }[] = [
      { label: 'great', spec: presetSpec('great') },
      { label: 'orbital', spec: presetSpec('orbital') },
      { label: 'small', spec: presetSpec('small') },
      { label: 'bishop', spec: presetSpec('bishop') },
      { label: 'tuned', spec: presetSpec('tuned') },
      { label: 'artificial-axis', spec: artificialSpec('axis-line', 0.6) },
      { label: 'artificial-track', spec: artificialSpec('track-sun', 0.5) },
    ];

    const rng = makeRng(0x5eed1234);
    const buf = new Float32Array(LIGHT_BLOCK_FLOATS);
    const cpuOut = createLightSample();
    const gpuOut = createLightSample();

    for (const { label, spec } of cases) {
      const dayS = dayLengthS(spec);
      let maxVisErr = 0;
      let maxSkyErr = 0;
      let maxDirErr = 0;

      // 1,000 points per spec: mix of random times (including huge timeS), random s/u,
      // and concentrated edge samples around dusk/dawn/wrap.
      for (let i = 0; i < 1000; i++) {
        const sNorm = i < 10 ? (i / 10) * 1e-4 : i < 20 ? 1 - ((i - 9) / 10) * 1e-4 : rng();
        const uNorm = rng() * 2 - 1;
        const absS = sNorm * spec.circumferenceM;
        const u = uNorm * (spec.widthM * 0.5);
        // Include both normal times and large elapsed times (1e9 s) to verify f64 phase reduction.
        const timeS = i % 10 === 0 ? 1e9 + rng() * dayS : rng() * dayS * 5;

        lightAtInto(spec, absS, u, timeS, cpuOut);
        lightUniforms(spec, timeS, buf);
        sampleLightMirror(buf, sNorm, uNorm, gpuOut);

        const visErr = Math.abs(cpuOut.sunVisible - gpuOut.sunVisible);
        const skyErr = Math.abs(cpuOut.skyLight - gpuOut.skyLight);
        const dirErr = Math.max(
          Math.abs(cpuOut.sunDirLocal[0] - gpuOut.sunDirLocal[0]),
          Math.abs(cpuOut.sunDirLocal[1] - gpuOut.sunDirLocal[1]),
          Math.abs(cpuOut.sunDirLocal[2] - gpuOut.sunDirLocal[2]),
        );

        if (visErr > maxVisErr) maxVisErr = visErr;
        if (skyErr > maxSkyErr) maxSkyErr = skyErr;
        if (dirErr > maxDirErr) maxDirErr = dirErr;
      }

      // Tolerances reflect IEEE-754 f32 precision at steep dusk/sunset transitions.
      expect(maxVisErr, `${label} sunVisible max diff`).toBeLessThan(2e-3);
      expect(maxSkyErr, `${label} skyLight max diff`).toBeLessThan(2e-3);
      expect(maxDirErr, `${label} sunDirLocal max diff`).toBeLessThan(1e-4);
    }
  });

  it('exports well-formed WGSL containing the light sample entry point', () => {
    expect(lightWgsl).toContain('struct LightSampleWgsl');
    expect(lightWgsl).toContain('fn lightSampleAtVec4x4(');
    expect(lightWgsl).toContain('fn lightSampleAtVec4(');
    expect(lightWgsl).toContain('fn lightSampleAt(');
    expect(lightWgsl).toContain('fn artificialLightSampleAtVec4(');
    expect(lightWgsl).toContain('fn lightPlateEdgeAngle(');
    // Balanced braces and parentheses in WGSL code (ignoring // line comments).
    const code = lightWgsl.replace(/\/\/[^\n]*/g, '');
    let braces = 0;
    let parens = 0;
    for (const ch of code) {
      if (ch === '{') braces++;
      else if (ch === '}') braces--;
      else if (ch === '(') parens++;
      else if (ch === ')') parens--;
      expect(braces).toBeGreaterThanOrEqual(0);
      expect(parens).toBeGreaterThanOrEqual(0);
    }
    expect(braces).toBe(0);
    expect(parens).toBe(0);

    // WGSL UB guards (#1745): smoothstep low < high, idx < 32u shift bound, non-negative u32, and safe track-sun normalize.
    expect(lightWgsl).toContain('let alpha = max(header.y, 1e-6);');
    expect(lightWgsl).toContain('let twilightHalf = max(p2.z, 1e-6);');
    expect(lightWgsl).toContain('let twilightHi = max(p2.y, twilightLo + 1e-6);');
    expect(lightWgsl).toContain('if (idx < 32u)');
    expect(lightWgsl).toContain('let segCount = max(u32(max(round(segCountF), 1.0)), 1u);');
    expect(lightWgsl).toContain('v * inverseSqrt(max(vLen2, 1e-12))');
    expect(lightWgsl).not.toContain('normalize(vec3<f32>(vx, vy, vz))');
  });

  it('keeps zeroed light uniforms, track-sun q=1 singularity, and segCount > 32 finite in sampleLightMirror (#1745)', () => {
    const out = createLightSample();

    // 1. Zeroed FrameUniforms.light for squares (kind=0) and orbital (kind=1) must never produce NaN.
    for (const kind of [LIGHT_KIND_SQUARES, LIGHT_KIND_ORBITAL, LIGHT_KIND_ARTIFICIAL]) {
      const zeroBuf = new Float32Array(LIGHT_BLOCK_FLOATS);
      zeroBuf[0] = kind;
      sampleLightMirror(zeroBuf, 0.25, 0, out);
      expect(out.sunDirLocal.every(Number.isFinite)).toBe(true);
      expect(Number.isFinite(out.sunVisible)).toBe(true);
      expect(Number.isFinite(out.skyLight)).toBe(true);
    }

    // 2. Track-sun singularity (q=1, delta=0, uNorm=0 -> vx=vy=vz=0) falls back cleanly to [0, 0, 1].
    const singBuf = new Float32Array(LIGHT_BLOCK_FLOATS);
    singBuf[0] = LIGHT_KIND_ARTIFICIAL;
    singBuf[4] = 1; // track-sun
    singBuf[5] = 0.5; // dayPhase -> delta = 0 at sNorm = 0
    singBuf[7] = 1; // q = 1
    singBuf[8] = 1; // globalFlicker
    singBuf[9] = 40; // segCount > 32
    singBuf[10] = 1; // deadMask bit 0 only (segment 32 must NOT wrap onto bit 0!)
    singBuf[12] = 0.5; // dimGain
    sampleLightMirror(singBuf, 0, 0, out);
    expect(out.sunDirLocal).toEqual([0, 0, 1]);
    expect(Number.isFinite(out.sunVisible)).toBe(true);
    expect(Number.isFinite(out.skyLight)).toBe(true);

    // 3. Axis-line segment 32 (with segCount=40 and deadMask=1) must stay healthy (idx >= 32 does not shift-wrap).
    const segBuf = new Float32Array(LIGHT_BLOCK_FLOATS);
    segBuf[0] = LIGHT_KIND_ARTIFICIAL;
    segBuf[4] = 0; // axis-line
    segBuf[5] = 0.5; // noon
    segBuf[8] = 1; // globalFlicker
    segBuf[9] = 40; // segCount
    segBuf[10] = 1; // bit 0 dead only
    segBuf[12] = 0.5;
    sampleLightMirror(segBuf, 32.5 / 40, 0, out);
    expect(out.sunVisible).toBeCloseTo(1, 5);
  });
});

describe('preset metrics and performance', () => {
  it('computes preset day length and dusk duration and runs fast per frame', async () => {
    const summary: string[] = [];
    for (const id of Object.keys(presets)) {
      const spec = presetSpec(id);
      const day = dayLengthS(spec);
      const dusk = duskDurationS(spec);
      expect(day).toBeGreaterThan(0);
      expect(dusk).toBeGreaterThan(0);
      expect(dusk).toBeLessThan(day * 0.5);
      summary.push(
        `${id} (${spec.light.kind}): day=${day.toFixed(1)}s (${(day / 3600).toFixed(2)}h), dusk=${dusk.toFixed(1)}s (${(dusk / 60).toFixed(2)}m)`,
      );
    }
    // Print measured preset metrics for the session log.
    console.info(`Preset light metrics:\n  ${summary.join('\n  ')}`);

    // Per-frame budget check (rule 9: assert only at 10x budget; real budget well under 50 us).
    const great = presetSpec('great');
    const out = createLightSample();
    const buf = new Float32Array(LIGHT_BLOCK_FLOATS);
    const iters = 20_000;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          lightAtInto(great, i * 1000, 0, i * 10, out);
          lightUniforms(great, i * 10, buf);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const usPerCall = (m.ms * 1000) / iters;
    const normalisedUsPerCall = (m.normalisedMs * 1000) / iters;
    console.info(
      `lightAtInto + lightUniforms: ${usPerCall.toFixed(3)} us/call raw, ${normalisedUsPerCall.toFixed(3)} us/call norm (factor ${m.runnerFactor.toFixed(2)}x, ${iters} iters)`,
    );
    // Real target < 10 us/call; 10x CI threshold = 100 us/call.
    expect(normalisedUsPerCall).toBeLessThan(100);
  });

  it('guards non-finite inputs and degenerate radii/day lengths across squares and orbital (#826)', () => {
    expect(plateEdgeAngle(Number.NaN, 0.5)).toBe(0);
    expect(Number.isFinite(plateEdgeAngle(0.2, Number.NaN))).toBe(true);
    expect(plateEdgeAngle(Number.POSITIVE_INFINITY, 0.5)).toBeCloseTo(HALF_PI, 12);
    expect(plateEdgeAngle(Number.NEGATIVE_INFINITY, 0.5)).toBeCloseTo(-HALF_PI, 12);

    const sqBase = presetSpec('great');
    const orbBase = presetSpec('orbital');
    if (sqBase.light.kind !== 'squares' || orbBase.light.kind !== 'orbital') {
      throw new Error('unexpected light kind');
    }

    const degenerateSpecs: RingSpec[] = [
      sqBase,
      orbBase,
      {
        ...sqBase,
        radiusM: 0,
        widthM: Number.POSITIVE_INFINITY,
        star: { ...sqBase.star, angularRadiusRad: Number.NaN },
        light: {
          kind: 'squares',
          plates: {
            ...sqBase.light.plates,
            count: 0,
            periodS: -10,
            plateRadiusM: Number.NaN,
            angularLength: Number.NaN,
            phase: Number.NaN,
          },
        },
      },
      {
        ...orbBase,
        radiusM: -5,
        widthM: Number.NaN,
        star: { ...orbBase.star, angularRadiusRad: -1 },
        light: {
          kind: 'orbital',
          orbit: {
            ...orbBase.light.orbit,
            dayLengthS: 0,
            tiltRad: Number.NaN,
            phase: Number.POSITIVE_INFINITY,
          },
        },
      },
    ];

    const out = createLightSample();
    const buf = new Float32Array(LIGHT_BLOCK_FLOATS);
    for (const spec of degenerateSpecs) {
      expect(Number.isFinite(dayLengthS(spec))).toBe(true);
      expect(dayLengthS(spec)).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(duskDurationS(spec))).toBe(true);
      expect(duskDurationS(spec)).toBeGreaterThanOrEqual(0);

      for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        const frac = dayFractionAt(spec, bad, bad);
        expect(Number.isFinite(frac)).toBe(true);
        expect(frac).toBeGreaterThanOrEqual(0);
        expect(frac).toBeLessThan(1);

        const t = timeForDayFraction(spec, bad, bad);
        expect(Number.isFinite(t)).toBe(true);
        expect(t).toBeGreaterThanOrEqual(0);

        lightAtInto(spec, bad, bad, bad, out);
        expect(out.sunDirLocal.every(Number.isFinite)).toBe(true);
        expect(Math.hypot(out.sunDirLocal[0], out.sunDirLocal[1], out.sunDirLocal[2])).toBeCloseTo(
          1,
          9,
        );
        expect(Number.isFinite(out.sunVisible)).toBe(true);
        expect(out.sunVisible).toBeGreaterThanOrEqual(0);
        expect(out.sunVisible).toBeLessThanOrEqual(1);
        expect(Number.isFinite(out.skyLight)).toBe(true);
        expect(out.skyLight).toBeGreaterThanOrEqual(0);
        expect(out.skyLight).toBeLessThanOrEqual(1);

        lightUniforms(spec, bad, buf);
        expect(Array.from(buf).every(Number.isFinite)).toBe(true);
      }
    }

    // Large |u| / small positive radiusM must never collapse sunDirLocal or leak Infinity uniforms (#945).
    const extremeSq: RingSpec = {
      ...sqBase,
      radiusM: 1,
      light: {
        kind: 'squares',
        plates: { ...sqBase.light.plates, plateRadiusM: 1e308, periodS: 1e308, count: 0.1 },
      },
    };
    expect(Number.isFinite(dayLengthS(extremeSq))).toBe(true);
    expect(Number.isFinite(duskDurationS(extremeSq))).toBe(true);
    lightAtInto(extremeSq, 0, 1e200, 0, out);
    expect(out.sunDirLocal.every(Number.isFinite)).toBe(true);
    expect(Math.hypot(...out.sunDirLocal)).toBeCloseTo(1, 9);
    expect(out.sunDirLocal[1]).toBeCloseTo(-1, 9);
    lightUniforms({ ...extremeSq, radiusM: 1e-200 }, 0, buf);
    expect(Array.from(buf).every(Number.isFinite)).toBe(true);

    // Subnormal plates.count and huge plates.count / orbital tiltRad stay finite in float32 uniforms (#2108).
    lightUniforms(
      {
        ...sqBase,
        light: {
          kind: 'squares',
          plates: { ...sqBase.light.plates, count: 1e-308, angularLength: 1e100 },
        },
      },
      0,
      buf,
    );
    expect(Array.from(buf).every(Number.isFinite)).toBe(true);
    lightUniforms(
      {
        ...sqBase,
        light: {
          kind: 'squares',
          plates: { ...sqBase.light.plates, count: 1e100 },
        },
      },
      0,
      buf,
    );
    expect(Array.from(buf).every(Number.isFinite)).toBe(true);
    lightUniforms(
      {
        ...orbBase,
        light: {
          kind: 'orbital',
          orbit: { ...orbBase.light.orbit, tiltRad: 1e100 },
        },
      },
      0,
      buf,
    );
    expect(Array.from(buf).every(Number.isFinite)).toBe(true);

    // Nullish spec, unknown light.kind, and nullish out/mirror buffers fail safely (#2108).
    const nullSpec = null as unknown as RingSpec;
    const unknownSpec = {
      ...sqBase,
      star: undefined as unknown as RingSpec['star'],
      light: { kind: 'unknown' } as unknown as RingSpec['light'],
    };
    for (const badSpec of [nullSpec, unknownSpec]) {
      expect(dayLengthS(badSpec)).toBe(0);
      expect(dayFractionAt(badSpec, 0, 0)).toBe(0);
      expect(timeForDayFraction(badSpec, 0, 0.5)).toBe(0);
      expect(duskDurationS(badSpec)).toBe(0);
      const s = lightAt(badSpec, 0, 0, 0);
      expect(s).toEqual({ sunDirLocal: [0, 0, 1], sunVisible: 1, skyLight: 1 });
      lightUniforms(badSpec, 0, buf);
      expect(Array.from(buf).every(Number.isFinite)).toBe(true);
    }
    expect(() => lightAtInto(sqBase, 0, 0, 0, null as unknown as LightSample)).toThrow(RangeError);
    expect(() => lightUniforms(sqBase, 0, null as unknown as Float32Array)).toThrow(RangeError);
    expect(() => sampleLightMirror(null as unknown as Float32Array, 0, 0)).toThrow(RangeError);
    const mirrorOut = sampleLightMirror(buf, 0, 0, null as unknown as LightSample);
    expect(mirrorOut.sunDirLocal.every(Number.isFinite)).toBe(true);

    // Missing/null/array light sub-blocks must fall back safely across every entry point and batch evaluator.
    const malformedSpecs: RingSpec[] = [
      [] as unknown as RingSpec,
      { ...sqBase, light: [] as unknown as RingSpec['light'] },
      { ...sqBase, light: { kind: 'squares', plates: null as never } },
      { ...sqBase, light: { kind: 'squares', plates: [] as never } },
      { ...orbBase, light: { kind: 'orbital', orbit: null as never } },
      { ...orbBase, light: { kind: 'orbital', orbit: [] as never } },
      { ...sqBase, light: { kind: 'artificial', artificial: null as never } },
      { ...sqBase, light: { kind: 'artificial', artificial: [] as never } },
    ];
    const absSArr = new Float64Array([0, 100]);
    const uArr = new Float64Array([0, 50]);
    const dx = new Float64Array(2);
    const dy = new Float64Array(2);
    const dz = new Float64Array(2);
    const sv = new Float64Array(2);
    const sl = new Float64Array(2);
    for (const badSpec of malformedSpecs) {
      expect(dayLengthS(badSpec)).toBe(0);
      expect(dayFractionAt(badSpec, 0, 0)).toBe(0);
      expect(timeForDayFraction(badSpec, 0, 0.5)).toBe(0);
      expect(duskDurationS(badSpec)).toBe(0);
      expect(lightAt(badSpec, 0, 0, 0)).toEqual({
        sunDirLocal: [0, 0, 1],
        sunVisible: 1,
        skyLight: 1,
      });
      lightUniforms(badSpec, 0, buf);
      expect(Array.from(buf).every((v) => v === 0)).toBe(true);
      lightAtBatchInto(badSpec, absSArr, uArr, 0, dx, dy, dz, sv, sl, 2);
      expect(Array.from(dz)).toEqual([1, 1]);
      expect(Array.from(sv)).toEqual([1, 1]);
      expect(Array.from(sl)).toEqual([1, 1]);
    }

    // Extreme timeS=1e308 must not overflow scaled=timeS*1.25 to NaN in artificialFlickerAt.
    const extremeFlicker = artificialFlickerAt(42n, 1e308, 0.4);
    expect(Number.isFinite(extremeFlicker.globalFlicker)).toBe(true);
    expect(extremeFlicker.globalFlicker).toBeGreaterThanOrEqual(0.55);
    expect(extremeFlicker.globalFlicker).toBeLessThanOrEqual(1);
    expect(Number.isFinite(extremeFlicker.dimGain)).toBe(true);
    expect(extremeFlicker.dimGain).toBeGreaterThanOrEqual(0.15);
    expect(extremeFlicker.dimGain).toBeLessThanOrEqual(0.92);

    // Nullish/array out objects throw RangeError instead of TypeError, and writeLocalSunDir guards NaN / -0.
    expect(() => artificialSegmentMasksInto(1n, 0.5, null as never)).toThrow(RangeError);
    expect(() => artificialFlickerInto(1n, 0, 0.5, null as never)).toThrow(RangeError);
    expect(() => applyRepairedSegmentsMask(null as never, 1)).toThrow(RangeError);
    expect(
      inspectArtificialAxisRay(
        [] as unknown as RingSpec,
        {} as never,
        0,
        { sNorm: 0, uM: 0, hM: 0 },
        [0, 0, 1],
      ),
    ).toBeNull();
    const sunDir: [number, number, number] = [0, 0, 0];
    writeLocalSunDir(Number.NaN, 0, 1000, -0, sunDir);
    expect(sunDir.every(Number.isFinite)).toBe(true);
    expect(Object.is(sunDir[2], 0)).toBe(true);
  });
});
