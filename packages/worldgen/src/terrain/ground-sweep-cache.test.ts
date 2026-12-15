// 0-ULP bit-exact parity, boundary wrap, -0/NaN key guards, and cross-ring isolation
// tests for `ground-sweep-cache.ts` (Design 64 auto-research iter #3, Refs #5376).
import { floorMod, TILE_BASE_M, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { groundFromHeight, ringV1GroundFor } from './ground.ts';
import { createSweepProbeCache } from './ground-sweep-cache.ts';
import { evalHeightNormalised, heightAt, ringV1HeightAt } from './layers.ts';
import { evalBaseHeightScalarWasm } from './wasm/scalar-runtime.ts';

describe('ground-sweep-cache (Design 64 iter #3, Refs #5376)', () => {
  it('createSweepProbeCache distinguishes -0/+0, isolates NaN, and invalidates cleanly on beginSweep', () => {
    let calls = 0;
    const fn = (ts0: number, s: number, u: number) => {
      calls++;
      if (Number.isNaN(s)) return Number.NaN;
      return ts0 * 100 + s + u + (Object.is(s, -0) ? -1000 : 0);
    };
    const cache = createSweepProbeCache(fn, fn);
    cache.beginSweep();

    expect(cache.cachedNormalised(1, 0, 2)).toBe(102);
    expect(cache.cachedNormalised(1, 0, 2)).toBe(102);
    expect(calls).toBe(1);

    // -0 must not alias +0 in Object.is parity.
    expect(cache.cachedNormalised(1, -0, 2)).toBe(-898);
    expect(calls).toBe(2);

    // NaN never produces a false cache hit.
    expect(Number.isNaN(cache.cachedWrapped(1, Number.NaN, 2))).toBe(true);
    expect(Number.isNaN(cache.cachedWrapped(1, Number.NaN, 2))).toBe(true);
    expect(calls).toBe(4);

    // beginSweep invalidates prior entries in O(1).
    cache.beginSweep();
    expect(cache.cachedNormalised(1, 0, 2)).toBe(102);
    expect(calls).toBe(5);
  });

  it('ringV1GroundFor matches uncached groundFromHeight 0-ULP across presets, seams, rims, and >256m sweeps', () => {
    for (const presetName of ['small', 'tuned', 'great'] as const) {
      for (const cond of ['pristine', 'wrecked'] as const) {
        const { spec } = ringSpecFromName(
          `sweep-parity-${presetName}-${cond}`,
          presets[presetName],
        );
        const ctx = ringContext({ ...spec, condition: cond });
        const refGround = groundFromHeight(
          ctx.spec.circumferenceM,
          ctx.halfWidthM,
          (ts0, s, u) => ringV1HeightAt(ctx, ts0, s, u),
          (ts0, s, u) => evalHeightNormalised(ctx, ts0, s, u, TERRAIN_OCTAVES),
        );
        const optGround = ringV1GroundFor(ctx);
        const nTiles = tilesAround(0, spec.circumferenceM);
        const halfW = ctx.halfWidthM;

        for (let i = 0; i < 24; i++) {
          const ts0 = i < 4 ? (i % 2 === 0 ? 0 : nTiles - 1) : floorMod(i * 19, nTiles);
          const s = i < 4 ? (i % 2 === 0 ? 0.12 : 63.88) : (i * 7.31) % 64;
          const u =
            i === 4
              ? halfW - 0.1
              : i === 5
                ? -halfW + 0.1
                : ((i * 23.7) % (halfW * 1.6)) - halfW * 0.8;
          const gh = heightAt(ctx, ts0, s, u);
          const cases = [
            [
              { ts0, s, u, h: gh + 0.5 },
              { ts0, s, u, h: gh - 0.05 },
            ],
            [
              { ts0, s, u, h: gh + 0.5 },
              { ts0, s: s + 0.15, u: u + 0.05, h: gh - 0.05 },
            ],
            [
              { ts0, s, u, h: gh + 0.02 },
              { ts0, s: s + 0.12, u: u + 0.04, h: gh + 0.02 },
            ],
            [
              { ts0, s, u, h: gh - 0.2 },
              { ts0, s: s + 0.1, u: u - 0.05, h: gh - 0.25 },
            ],
          ] as const;
          for (const [f, t] of cases) {
            const a = refGround.sweepCapsule(f, t, 0.35, 1.8);
            const b = optGround.sweepCapsule(f, t, 0.35, 1.8);
            expect(Object.is(a.pos.ts0, b.pos.ts0)).toBe(true);
            expect(Object.is(a.pos.s, b.pos.s)).toBe(true);
            expect(Object.is(a.pos.u, b.pos.u)).toBe(true);
            expect(Object.is(a.pos.h, b.pos.h)).toBe(true);
            if (a.hitNormal || b.hitNormal) {
              expect(a.hitNormal).toBeDefined();
              expect(b.hitNormal).toBeDefined();
              if (a.hitNormal && b.hitNormal) {
                expect(Object.is(a.hitNormal[0], b.hitNormal[0])).toBe(true);
                expect(Object.is(a.hitNormal[1], b.hitNormal[1])).toBe(true);
                expect(Object.is(a.hitNormal[2], b.hitNormal[2])).toBe(true);
              }
            }
          }
        }

        // Large >256 m sweep falls back cleanly outside MAX_GATHER_SPAN_M with 0-ULP parity.
        const gStart = heightAt(ctx, 2, 10, 0);
        const longFrom = { ts0: 2, s: 10, u: 0, h: gStart + 20 };
        const longTo = { ts0: 8, s: 10, u: 300, h: gStart - 50 };
        const aLong = refGround.sweepCapsule(longFrom, longTo, 0.35, 1.8);
        const bLong = optGround.sweepCapsule(longFrom, longTo, 0.35, 1.8);
        expect(Object.is(aLong.pos.h, bLong.pos.h)).toBe(true);
      }
    }
  });

  it('scalar-kernel octave cache invalidates across 128 m cell boundaries and ring switches', () => {
    const ctxA = ringContext(ringSpecFromName('oct-cache-a', presets.tuned).spec);
    const ctxB = ringContext(ringSpecFromName('oct-cache-b', presets.orbital).spec);
    // Cross a 128 m boundary (`s = 63.95 -> s = 0.05` at tile boundary and `u = 127.95 -> 128.05`).
    const coords = [
      [1, 63.95, 127.95],
      [2, 0.05, 128.05],
      [2, 0.06, 128.06],
    ] as const;
    for (const [ts0, s, u] of coords) {
      const hA1 = evalBaseHeightScalarWasm(ctxA, ts0, s, u, TERRAIN_OCTAVES);
      const hB1 = evalBaseHeightScalarWasm(ctxB, ts0, s, u, TERRAIN_OCTAVES);
      const hA2 = evalBaseHeightScalarWasm(ctxA, ts0, s, u, TERRAIN_OCTAVES);
      expect(hA1).not.toBeNull();
      expect(hB1).not.toBeNull();
      expect(Object.is(hA1, hA2)).toBe(true);
      expect(Math.abs((hA1 as number) - (hB1 as number))).toBeGreaterThan(0);
    }
    expect(TILE_BASE_M).toBe(64);
  });

  it('reuses padded CarveSet across nearby walks with 0-ULP parity and zero cross-ring leakage', () => {
    const ctxA = ringContext(ringSpecFromName('padded-carve-a', presets.great).spec);
    const ctxB = ringContext(ringSpecFromName('padded-carve-b', presets.tuned).spec);
    const groundA = ringV1GroundFor(ctxA);
    const groundB = ringV1GroundFor(ctxB);
    const refA = groundFromHeight(
      ctxA.spec.circumferenceM,
      ctxA.halfWidthM,
      (ts0, s, u) => ringV1HeightAt(ctxA, ts0, s, u),
      (ts0, s, u) => evalHeightNormalised(ctxA, ts0, s, u, TERRAIN_OCTAVES),
    );
    const refB = groundFromHeight(
      ctxB.spec.circumferenceM,
      ctxB.halfWidthM,
      (ts0, s, u) => ringV1HeightAt(ctxB, ts0, s, u),
      (ts0, s, u) => evalHeightNormalised(ctxB, ts0, s, u, TERRAIN_OCTAVES),
    );

    // Consecutive walk steps crossing >96 m padded box boundaries, including ts0=0 wrap seam.
    const anchorTs0 = [0, ctxA.tilesAround0 - 1, Math.floor(ctxA.tilesAround0 * 0.25)] as const;
    for (const baseTs0 of anchorTs0) {
      for (let step = 0; step < 8; step++) {
        const s = step === 0 ? 63.4 : 4 + step * 16;
        const u = 1190 + step * 3;
        const ghA = heightAt(ctxA, baseTs0, s, u);
        const fA = { ts0: baseTs0, s, u, h: ghA + 0.05 };
        const tA = { ts0: baseTs0, s: s + 0.6, u: u + 0.3, h: ghA - 0.15 };
        const hitRefA = refA.sweepCapsule(fA, tA, 0.35, 1.8);
        // Interleave queries on ctxB between steps on ctxA to confirm zero shared cache state.
        const tsB = (baseTs0 + step * 5) % ctxB.tilesAround0;
        const ghB = heightAt(ctxB, tsB, 12, 200);
        const fB = { ts0: tsB, s: 12, u: 200, h: ghB + 0.2 };
        const tB = { ts0: tsB, s: 12.5, u: 200.4, h: ghB - 0.1 };
        const hitOptB = groundB.sweepCapsule(fB, tB, 0.35, 1.8);
        const hitRefB = refB.sweepCapsule(fB, tB, 0.35, 1.8);
        expect(Object.is(hitOptB.pos.h, hitRefB.pos.h)).toBe(true);
        expect(Object.is(hitOptB.pos.s, hitRefB.pos.s)).toBe(true);

        const hitOptA = groundA.sweepCapsule(fA, tA, 0.35, 1.8);
        expect(Object.is(hitOptA.pos.ts0, hitRefA.pos.ts0)).toBe(true);
        expect(Object.is(hitOptA.pos.s, hitRefA.pos.s)).toBe(true);
        expect(Object.is(hitOptA.pos.u, hitRefA.pos.u)).toBe(true);
        expect(Object.is(hitOptA.pos.h, hitRefA.pos.h)).toBe(true);
      }
    }

    // Re-running on ctxA after cache pressure must stay deterministic and bit-exact.
    const replayFrom = { ts0: Math.floor(ctxA.tilesAround0 * 0.25), s: 10, u: 1200, h: 120 };
    const replayTo = { ts0: Math.floor(ctxA.tilesAround0 * 0.25), s: 14, u: 1202, h: 118 };
    const replayRef = refA.sweepCapsule(replayFrom, replayTo, 0.4, 1.8);
    const replayOpt = groundA.sweepCapsule(replayFrom, replayTo, 0.4, 1.8);
    expect(Object.is(replayOpt.pos.s, replayRef.pos.s)).toBe(true);
    expect(Object.is(replayOpt.pos.u, replayRef.pos.u)).toBe(true);
    expect(Object.is(replayOpt.pos.h, replayRef.pos.h)).toBe(true);
    expect(replayOpt.hitNormal).toEqual(replayRef.hitNormal);
  });

  it('keeps ringV1GroundFor probeCache across sweeps while invalidating mutable groundFromHeight per sweep (#6473)', () => {
    // 1. Mutable groundFromHeight must observe height changes immediately between sweeps.
    let floorH = 5;
    const mutable = groundFromHeight(262_144, 500, () => floorH);
    const h1 = mutable.sweepCapsule(
      { ts0: 0, s: 10, u: 0, h: 6 },
      { ts0: 0, s: 10, u: 0, h: 0 },
      0.35,
      1.8,
    );
    expect(h1.pos.h).toBeCloseTo(5, 3);
    floorH = 2;
    const h2 = mutable.sweepCapsule(
      { ts0: 0, s: 10, u: 0, h: 6 },
      { ts0: 0, s: 10, u: 0, h: 0 },
      0.35,
      1.8,
    );
    expect(h2.pos.h).toBeCloseTo(2, 3);

    // 2. Repeated sweeps over identical/overlapping points on immutable ringV1GroundFor match 0-ULP.
    const ctx = ringContext(ringSpecFromName('kansu-fadar', presets.small).spec);
    const g = ringV1GroundFor(ctx);
    const ref = groundFromHeight(
      ctx.spec.circumferenceM,
      ctx.halfWidthM,
      (ts0, s, u) => ringV1HeightAt(ctx, ts0, s, u),
      (ts0, s, u) => evalHeightNormalised(ctx, ts0, s, u, TERRAIN_OCTAVES),
    );
    const baseH = heightAt(ctx, 1, 38, 1522);
    for (let i = 0; i < 6; i++) {
      const f = { ts0: 1, s: 38 + i * 0.04, u: 1522, h: baseH + 0.2 };
      const t = { ts0: 1, s: 38 + i * 0.04 + 0.05, u: 1522, h: baseH - 0.1 };
      const a = ref.sweepCapsule(f, t, 0.35, 1.8);
      const b = g.sweepCapsule(f, t, 0.35, 1.8);
      expect(Object.is(a.pos.ts0, b.pos.ts0)).toBe(true);
      expect(Object.is(a.pos.s, b.pos.s)).toBe(true);
      expect(Object.is(a.pos.u, b.pos.u)).toBe(true);
      expect(Object.is(a.pos.h, b.pos.h)).toBe(true);
      expect(a.hitNormal).toEqual(b.hitNormal);
    }
  });
});
