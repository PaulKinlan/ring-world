import { type ArtificialLight, LIGHT_BLOCK_FLOATS, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { NIGHT_SKY_FLOOR } from '../constants.ts';
import { createLightSample } from '../light.ts';
import {
  ARTIFICIAL_SEGMENTS,
  artificialDayFractionAt,
  artificialDayLengthS,
  artificialDuskDurationS,
  artificialFlickerAt,
  artificialFlickerInto,
  artificialLightInto,
  artificialLightWgsl,
  artificialPackUniforms,
  artificialSegmentHealth,
  artificialSegmentHealthMirror,
  artificialSegmentMasks,
  artificialSegmentMasksInto,
  artificialTimeForDayFraction,
  sampleArtificialLightMirror,
  seedHash32,
  TRACK_DEAD_RAIL_EMBER,
} from './index.ts';

function makeArtificialSpec(
  kind: 'axis-line' | 'track-sun',
  condition: number,
  name = 'amber-hollow',
  ringClass: 'small' | 'tuned' = 'small',
): { spec: RingSpec; art: ArtificialLight } {
  const { spec } = ringSpecFromName(name, { ringClass, light: 'artificial' });
  if (spec.light.kind !== 'artificial') throw new Error('expected artificial scheme');
  const art: ArtificialLight = {
    ...spec.light.artificial,
    kind,
    condition,
  };
  return {
    spec: { ...spec, light: { kind: 'artificial', artificial: art } },
    art,
  };
}

function popcount24(mask: number): number {
  let n = mask & 0xff_ffff;
  let c = 0;
  while (n !== 0) {
    c += n & 1;
    n >>>= 1;
  }
  return c;
}

function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('artificial light: axis-line', () => {
  it('cycles brightness over dayLengthS with light straight overhead everywhere', () => {
    const { spec, art } = makeArtificialSpec('axis-line', 1);
    const dayS = artificialDayLengthS(art);
    expect(dayS).toBe(art.dayLengthS);
    expect(artificialDuskDurationS(art)).toBeGreaterThan(0);
    expect(artificialDuskDurationS(art)).toBeLessThan(dayS * 0.25);

    const out = createLightSample();
    const sPositions = [0, 0.23, 0.5, 0.87];
    for (const sNorm of sPositions) {
      const tMid = artificialTimeForDayFraction(art, sNorm, 0);
      const tDawn = artificialTimeForDayFraction(art, sNorm, 0.25);
      const tNoon = artificialTimeForDayFraction(art, sNorm, 0.5);
      const tDusk = artificialTimeForDayFraction(art, sNorm, 0.75);

      const mid = { ...artificialLightInto(spec, art, sNorm, 0, tMid, createLightSample()) };
      const dawn = { ...artificialLightInto(spec, art, sNorm, 0, tDawn, createLightSample()) };
      const noon = { ...artificialLightInto(spec, art, sNorm, 0, tNoon, createLightSample()) };
      const dusk = { ...artificialLightInto(spec, art, sNorm, 0, tDusk, createLightSample()) };

      expect(mid.sunDirLocal).toEqual([0, 0, 1]);
      expect(noon.sunDirLocal).toEqual([0, 0, 1]);
      expect(mid.sunVisible).toBe(0);
      expect(noon.sunVisible).toBe(1);
      expect(noon.skyLight).toBe(1);
      expect(dawn.sunVisible).toBeGreaterThan(0.2);
      expect(dawn.sunVisible).toBeLessThan(0.8);
      expect(dusk.sunVisible).toBeCloseTo(dawn.sunVisible, 10);

      // Exact periodicity after 1 day and 100 days.
      const later = artificialLightInto(spec, art, sNorm, 0, tDawn + dayS, out);
      expect(later.sunVisible).toBeCloseTo(dawn.sunVisible, 10);
      const muchLater = artificialLightInto(spec, art, sNorm, 0, tDawn + 100 * dayS, out);
      expect(muchLater.sunVisible).toBeCloseTo(dawn.sunVisible, 8);
    }
  });
});

describe('artificial light: track-sun', () => {
  it('sweeps light direction across the sky with a localized bright noon and dark opposite night', () => {
    const { spec, art } = makeArtificialSpec('track-sun', 1);
    const dayS = artificialDayLengthS(art);
    expect(dayS).toBe(art.dayLengthS);
    expect(artificialDuskDurationS(art)).toBeGreaterThan(0);

    const sNorm = 0.31;
    const tMid = artificialTimeForDayFraction(art, sNorm, 0);
    const tPreNoon = artificialTimeForDayFraction(art, sNorm, 0.4);
    const tNoon = artificialTimeForDayFraction(art, sNorm, 0.5);
    const tPostNoon = artificialTimeForDayFraction(art, sNorm, 0.6);

    const mid = artificialLightInto(spec, art, sNorm, 0, tMid, createLightSample());
    const pre = artificialLightInto(spec, art, sNorm, 0, tPreNoon, createLightSample());
    const noon = artificialLightInto(spec, art, sNorm, 0, tNoon, createLightSample());
    const post = artificialLightInto(spec, art, sNorm, 0, tPostNoon, createLightSample());

    // Noon is straight overhead and maximally lit; midnight is dark.
    expect(noon.sunDirLocal[0]).toBeCloseTo(0, 10);
    expect(noon.sunDirLocal[2]).toBeCloseTo(1, 10);
    expect(noon.sunVisible).toBe(1);
    expect(mid.sunVisible).toBe(0);

    // Direction sweeps from -s (approaching) through 0 (noon) to +s (receding).
    expect(pre.sunDirLocal[0]).toBeLessThan(-0.4);
    expect(post.sunDirLocal[0]).toBeGreaterThan(0.4);
    expect(pre.sunDirLocal[0]).toBeCloseTo(-post.sunDirLocal[0], 10);
    expect(pre.sunVisible).toBeCloseTo(post.sunVisible, 10);

    // Opposite side of the ring is simultaneously at midnight when sNorm is at noon!
    const opposite = artificialLightInto(
      spec,
      art,
      (sNorm + 0.5) % 1,
      0,
      tNoon,
      createLightSample(),
    );
    expect(opposite.sunVisible).toBe(0);

    // All directions are unit vectors.
    for (const s of [mid, pre, noon, post, opposite]) {
      expect(Math.hypot(...s.sunDirLocal)).toBeCloseTo(1, 12);
    }

    // Round-trip dayFractionAt / timeForDayFraction.
    for (const f of [0, 0.17, 0.5, 0.83]) {
      const t = artificialTimeForDayFraction(art, sNorm, f);
      const back = artificialDayFractionAt(art, sNorm, t);
      const diff = Math.min(Math.abs(back - f), 1 - Math.abs(back - f));
      expect(diff).toBeLessThan(1e-12);
    }
  });
});

describe('condition: deterministic flicker, dead segments, and regional outages', () => {
  it('flicker is deterministic per seed and time, steady when pristine, active when damaged', () => {
    const { spec: s1 } = makeArtificialSpec('axis-line', 0.5, 'amber-hollow');
    const { spec: s2 } = makeArtificialSpec('axis-line', 0.5, 'copper-arch');
    expect(seedHash32(s1.seed)).not.toBe(seedHash32(s2.seed));

    // Pristine is rock-steady.
    for (const t of [0, 0.3, 1.7, 42.5, 1000.1]) {
      expect(artificialFlickerAt(s1.seed, t, 1)).toEqual({ globalFlicker: 1, dimGain: 1 });
    }

    // Damaged is bit-exact deterministic for the same (seed, time, condition) and varies over time.
    const seenGlobal = new Set<number>();
    const seenDim = new Set<number>();
    for (let i = 0; i < 40; i++) {
      const t = i * 0.4;
      const a = artificialFlickerAt(s1.seed, t, 0.35);
      const b = artificialFlickerAt(s1.seed, t, 0.35);
      expect(a).toEqual(b);
      expect(a.globalFlicker).toBeGreaterThanOrEqual(0.55);
      expect(a.globalFlicker).toBeLessThanOrEqual(1);
      expect(a.dimGain).toBeGreaterThanOrEqual(0.15);
      expect(a.dimGain).toBeLessThanOrEqual(0.92);
      seenGlobal.add(a.globalFlicker);
      seenDim.add(a.dimGain);
    }
    expect(seenGlobal.size).toBeGreaterThan(5);
    expect(seenDim.size).toBeGreaterThan(5);

    // Different seeds produce different flicker trajectories.
    const a1 = artificialFlickerAt(s1.seed, 12.3, 0.4);
    const a2 = artificialFlickerAt(s2.seed, 12.3, 0.4);
    expect(a1.globalFlicker !== a2.globalFlicker || a1.dimGain !== a2.dimGain).toBe(true);
  });

  it('produces zero dead segments when pristine and increasing dead segments + regional outages as condition drops', () => {
    const { spec } = makeArtificialSpec('axis-line', 1);
    const pristine = artificialSegmentMasks(spec.seed, 1);
    expect(pristine.deadMask).toBe(0);
    expect(pristine.dimMask).toBe(0);

    const weathered = artificialSegmentMasks(spec.seed, 0.9);
    const failing = artificialSegmentMasks(spec.seed, 0.5);
    const wrecked = artificialSegmentMasks(spec.seed, 0.2);

    expect(popcount24(failing.deadMask)).toBeGreaterThan(popcount24(weathered.deadMask));
    expect(popcount24(wrecked.deadMask)).toBeGreaterThan(popcount24(failing.deadMask));
    // Wrecked (condition 0.2 > 0) still preserves at least one surviving pocket.
    expect(popcount24(wrecked.deadMask)).toBeLessThan(ARTIFICIAL_SEGMENTS);
    // Dead and dim masks are disjoint.
    expect(failing.deadMask & failing.dimMask).toBe(0);
    expect(wrecked.deadMask & wrecked.dimMask).toBe(0);

    // Masks are exact 24-bit integers (including odd masks with bit 23 set) across Float32Array.
    const highOddMask = (1 << 23) | 3;
    const f32 = new Float32Array([
      failing.deadMask,
      failing.dimMask,
      wrecked.deadMask,
      wrecked.dimMask,
      highOddMask,
    ]);
    expect(f32[0]).toBe(failing.deadMask);
    expect(f32[1]).toBe(failing.dimMask);
    expect(f32[2]).toBe(wrecked.deadMask);
    expect(f32[3]).toBe(wrecked.dimMask);
    expect(f32[4]).toBe(highOddMask);
    expect(
      artificialSegmentHealthMirror(
        0.5 / ARTIFICIAL_SEGMENTS,
        ARTIFICIAL_SEGMENTS,
        f32[4] ?? 0,
        0,
        1,
      ),
    ).toBe(0);
    expect(
      artificialSegmentHealthMirror(
        23.5 / ARTIFICIAL_SEGMENTS,
        ARTIFICIAL_SEGMENTS,
        f32[4] ?? 0,
        0,
        1,
      ),
    ).toBe(0);
  });

  it('dead segments dim axis-line to 0 and track-sun to ember glow', () => {
    const { spec: axSpec, art: axArt } = makeArtificialSpec('axis-line', 0.2);
    const { deadMask } = artificialSegmentMasks(axSpec.seed, axArt.condition);
    expect(deadMask).not.toBe(0);

    // Find a dead segment and a live segment.
    let deadSeg = -1;
    let liveSeg = -1;
    for (let i = 0; i < ARTIFICIAL_SEGMENTS; i++) {
      if (((deadMask >>> i) & 1) !== 0 && deadSeg < 0) deadSeg = i;
      if (((deadMask >>> i) & 1) === 0 && liveSeg < 0) liveSeg = i;
    }
    expect(deadSeg).toBeGreaterThanOrEqual(0);
    expect(liveSeg).toBeGreaterThanOrEqual(0);

    const tNoon = artificialTimeForDayFraction(axArt, 0, 0.5);
    const deadMid = (deadSeg + 0.5) / ARTIFICIAL_SEGMENTS;
    const liveMid = (liveSeg + 0.5) / ARTIFICIAL_SEGMENTS;
    const atDead = artificialLightInto(axSpec, axArt, deadMid, 0, tNoon, createLightSample());
    const atLive = artificialLightInto(axSpec, axArt, liveMid, 0, tNoon, createLightSample());
    expect(atDead.sunVisible).toBe(0);
    expect(atLive.sunVisible).toBeGreaterThan(0.1);

    // Track-sun riding over that dead rail segment drops to ember brightness.
    const { spec: trSpec, art: trArt } = makeArtificialSpec('track-sun', 0.2);
    const tOverDead = artificialTimeForDayFraction(trArt, deadMid, 0.5);
    const trAtDead = artificialLightInto(trSpec, trArt, deadMid, 0, tOverDead, createLightSample());
    expect(trAtDead.sunVisible).toBeLessThanOrEqual(TRACK_DEAD_RAIL_EMBER + 1e-6);
    expect(trAtDead.sunVisible).toBeGreaterThan(0);
  });

  it('condition = 0 kills all segments and disables direct illumination and uniforms for both kinds', () => {
    const out = createLightSample();
    const mirrorOut = createLightSample();
    const buf = new Float32Array(LIGHT_BLOCK_FLOATS);
    const maskOut = { deadMask: 0, dimMask: 0 };
    const flickerOut = { globalFlicker: 1, dimGain: 1 };

    for (const kind of ['axis-line', 'track-sun'] as const) {
      const { spec, art } = makeArtificialSpec(kind, 0);
      expect(artificialSegmentMasksInto(spec.seed, 0, maskOut)).toBe(maskOut);
      expect(maskOut).toEqual({ deadMask: (1 << ARTIFICIAL_SEGMENTS) - 1, dimMask: 0 });
      expect(artificialFlickerInto(spec.seed, 12.5, 0, flickerOut)).toBe(flickerOut);
      expect(flickerOut).toEqual({ globalFlicker: 0, dimGain: 0 });

      for (const sNorm of [0, 0.17, 0.5, 0.83]) {
        const tNoon = artificialTimeForDayFraction(art, sNorm, 0.5);
        artificialLightInto(spec, art, sNorm, 0, tNoon, out);
        expect(out.sunVisible).toBe(0);
        expect(out.skyLight).toBe(NIGHT_SKY_FLOOR);

        artificialPackUniforms(spec, art, tNoon, buf);
        expect(buf[8]).toBe(0); // globalFlicker == 0 disables source glow & glare on GPU
        expect(buf[10]).toBe((1 << ARTIFICIAL_SEGMENTS) - 1);
        expect(buf[11]).toBe(0);
        expect(buf[12]).toBe(0);

        sampleArtificialLightMirror(buf, sNorm, 0, mirrorOut);
        expect(mirrorOut.sunVisible).toBe(0);
        expect(mirrorOut.skyLight).toBeCloseTo(NIGHT_SKY_FLOOR, 6);
      }

      // Repairing one segment brings only that segment back online while keeping all others dead.
      const repairedIdx = 5;
      const repairedMask = 1 << repairedIdx;
      const repairedS = (repairedIdx + 0.5) / ARTIFICIAL_SEGMENTS;
      const otherS = (repairedIdx + 6 + 0.5) / ARTIFICIAL_SEGMENTS;
      const masksAfter = artificialSegmentMasks(spec.seed, 0, repairedMask);
      expect(masksAfter.deadMask).toBe(((1 << ARTIFICIAL_SEGMENTS) - 1) & ~repairedMask);
      const tRepaired = artificialTimeForDayFraction(art, repairedS, 0.5);
      artificialLightInto(spec, art, repairedS, 0, tRepaired, out, repairedMask);
      expect(out.sunVisible).toBeGreaterThan(0.5);
      artificialPackUniforms(spec, art, tRepaired, buf, repairedMask);
      expect(buf[8]).toBe(1);
      expect(buf[10]).toBe(masksAfter.deadMask);
      sampleArtificialLightMirror(buf, repairedS, 0, mirrorOut);
      expect(mirrorOut.sunVisible).toBeCloseTo(out.sunVisible, 4);

      const tOther = artificialTimeForDayFraction(art, otherS, 0.5);
      artificialLightInto(spec, art, otherS, 0, tOther, out, repairedMask);
      expect(out.sunVisible).toBeLessThan(0.1);
    }
  });
});

describe('CPU vs WGSL mirror agreement (dead segments + 1,000+ sample points)', () => {
  it('matches dead segments and full light samples across both kinds and all conditions', () => {
    const cases: Array<{ label: string; spec: RingSpec; art: ArtificialLight }> = [
      { label: 'axis-pristine', ...makeArtificialSpec('axis-line', 1.0, 'amber-hollow', 'small') },
      { label: 'axis-failing', ...makeArtificialSpec('axis-line', 0.5, 'amber-hollow', 'small') },
      { label: 'axis-wrecked', ...makeArtificialSpec('axis-line', 0.2, 'copper-arch', 'tuned') },
      { label: 'axis-dead', ...makeArtificialSpec('axis-line', 0.0, 'copper-arch', 'small') },
      { label: 'track-pristine', ...makeArtificialSpec('track-sun', 1.0, 'amber-hollow', 'small') },
      { label: 'track-failing', ...makeArtificialSpec('track-sun', 0.5, 'amber-hollow', 'tuned') },
      { label: 'track-wrecked', ...makeArtificialSpec('track-sun', 0.2, 'copper-arch', 'small') },
      { label: 'track-dead', ...makeArtificialSpec('track-sun', 0.0, 'amber-hollow', 'small') },
    ];

    const rng = makeRng(0xbeef_4242);
    const buf = new Float32Array(LIGHT_BLOCK_FLOATS);
    const cpuOut = createLightSample();
    const gpuOut = createLightSample();

    for (const { label, spec, art } of cases) {
      const dayS = artificialDayLengthS(art);
      const { deadMask, dimMask } = artificialSegmentMasks(spec.seed, art.condition);

      // Verify every single segment centre matches bit-for-bit on dead/alive health.
      for (let seg = 0; seg < ARTIFICIAL_SEGMENTS; seg++) {
        const sNorm = (seg + 0.5) / ARTIFICIAL_SEGMENTS;
        const cpuH = artificialSegmentHealth(sNorm, deadMask, dimMask, 0.45);
        const gpuH = artificialSegmentHealthMirror(
          sNorm,
          ARTIFICIAL_SEGMENTS,
          deadMask,
          dimMask,
          0.45,
        );
        expect(Math.abs(cpuH - gpuH), `${label} seg ${seg}`).toBeLessThan(1e-5);
      }

      // Verify 1,000 random & boundary samples per case (6,000 total).
      let maxVisErr = 0;
      let maxSkyErr = 0;
      let maxDirErr = 0;
      for (let i = 0; i < 1000; i++) {
        const sNorm = i < ARTIFICIAL_SEGMENTS ? (i + 0.5) / ARTIFICIAL_SEGMENTS : rng();
        const uNorm = rng() * 2 - 1;
        const u = uNorm * (spec.widthM * 0.5);
        const timeS = i % 10 === 0 ? 1e8 + rng() * dayS : rng() * dayS * 4;

        artificialLightInto(spec, art, sNorm, u, timeS, cpuOut);
        artificialPackUniforms(spec, art, timeS, buf);
        sampleArtificialLightMirror(buf, sNorm, uNorm, gpuOut);

        maxVisErr = Math.max(maxVisErr, Math.abs(cpuOut.sunVisible - gpuOut.sunVisible));
        maxSkyErr = Math.max(maxSkyErr, Math.abs(cpuOut.skyLight - gpuOut.skyLight));
        maxDirErr = Math.max(
          maxDirErr,
          Math.abs(cpuOut.sunDirLocal[0] - gpuOut.sunDirLocal[0]),
          Math.abs(cpuOut.sunDirLocal[1] - gpuOut.sunDirLocal[1]),
          Math.abs(cpuOut.sunDirLocal[2] - gpuOut.sunDirLocal[2]),
        );
      }

      expect(maxVisErr, `${label} sunVisible max diff`).toBeLessThan(2e-3);
      expect(maxSkyErr, `${label} skyLight max diff`).toBeLessThan(2e-3);
      expect(maxDirErr, `${label} sunDirLocal max diff`).toBeLessThan(1e-4);
    }
  });

  it('exports syntactically balanced WGSL with vec4-only entry point', () => {
    expect(artificialLightWgsl).toContain('fn artificialSegmentHealthWgsl(');
    expect(artificialLightWgsl).toContain('fn artificialLightSampleAtVec4(');
    const code = artificialLightWgsl.replace(/\/\/[^\n]*/g, '');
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
  });

  it('runs allocation-free light evaluation and uniform packing well within per-frame budget', async () => {
    const { spec, art } = makeArtificialSpec('track-sun', 0.5);
    const out = createLightSample();
    const buf = new Float32Array(LIGHT_BLOCK_FLOATS);
    const iters = 20_000;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          artificialLightInto(spec, art, (i % 1000) / 1000, 0, i * 0.5, out);
          artificialPackUniforms(spec, art, i * 0.5, buf);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const usPerCall = (m.ms * 1000) / iters;
    const normalisedUsPerCall = (m.normalisedMs * 1000) / iters;
    console.info(
      `artificialLightInto + artificialPackUniforms: ${usPerCall.toFixed(3)} us/call raw, ${normalisedUsPerCall.toFixed(3)} us/call norm (factor ${m.runnerFactor.toFixed(2)}x)`,
    );
    // Real target < 10 us/call; 10x CI threshold = 100 us/call (AGENTS.md rule 9).
    expect(normalisedUsPerCall).toBeLessThan(100);
  });

  it('guards non-finite inputs and degenerate radii/day lengths in artificial lighting (#826)', () => {
    const base = makeArtificialSpec('track-sun', 0.5);
    const axis = makeArtificialSpec('axis-line', 0.5);
    const badCases = [
      {
        spec: {
          ...base.spec,
          radiusM: 0,
          widthM: Number.NaN,
          star: { ...base.spec.star, angularRadiusRad: Number.NaN },
        },
        art: {
          ...base.art,
          dayLengthS: 0,
          condition: Number.NaN,
          phase: Number.POSITIVE_INFINITY,
        },
      },
      {
        spec: {
          ...axis.spec,
          radiusM: -100,
          widthM: Number.POSITIVE_INFINITY,
          star: { ...axis.spec.star, angularRadiusRad: -0.2 },
        },
        art: {
          ...axis.art,
          dayLengthS: -1,
          condition: Number.POSITIVE_INFINITY,
          phase: Number.NaN,
        },
      },
    ];

    const out = createLightSample();
    const buf = new Float32Array(LIGHT_BLOCK_FLOATS);
    for (const { spec, art } of badCases) {
      expect(artificialDayLengthS(art)).toBe(0);
      expect(artificialDuskDurationS(art)).toBe(0);
      expect(artificialTimeForDayFraction(art, Number.NaN, Number.NaN)).toBe(0);
      expect(Number.isFinite(artificialDayFractionAt(art, Number.NaN, Number.NaN))).toBe(true);

      artificialLightInto(spec, art, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, out);
      expect(out.sunDirLocal.every(Number.isFinite)).toBe(true);
      expect(Math.hypot(out.sunDirLocal[0], out.sunDirLocal[1], out.sunDirLocal[2])).toBeCloseTo(
        1,
        9,
      );
      expect(Number.isFinite(out.sunVisible)).toBe(true);
      expect(Number.isFinite(out.skyLight)).toBe(true);

      artificialPackUniforms(spec, art, Number.NaN, buf);
      expect(Array.from(buf).every(Number.isFinite)).toBe(true);
      expect(buf[6]).toBe(0);
    }

    // Large finite |u| / tiny positive radiusM keeps sunDirLocal unit-length without square overflow (#945).
    artificialLightInto({ ...base.spec, radiusM: 1 }, base.art, 0, 1e200, 0, out);
    expect(out.sunDirLocal.every(Number.isFinite)).toBe(true);
    expect(Math.hypot(...out.sunDirLocal)).toBeCloseTo(1, 9);
    expect(out.sunDirLocal[1]).toBeCloseTo(-1, 9);
  });
});
