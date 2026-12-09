// Comprehensive deterministic unit & provisional-budget tests for M2 sparse editable terrain volumes
// (docs/tasks/m2-digging-volume.md).
import { normalisePos, type RingPos, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { groundFor } from '../terrain/ground.ts';
import { heightAt, materialAt } from '../terrain/layers.ts';
import { raycastGround } from '../terrain/raycast.ts';
import {
  baseDensityAt,
  baseFoundationHeightAt,
  chunkKeyAt,
  chunksAround0,
  createVolumeStore,
  dequantiseSdf,
  FOUNDATION_MOUNTAIN_COVER_MAX_M,
  FOUNDATION_PLAIN_COVER_MAX_M,
  FOUNDATION_PLAIN_COVER_MIN_M,
  FOUNDATION_SEA_COVER_MAX_M,
  FOUNDATION_SEA_COVER_MIN_M,
  fillPaddedChunk,
  foundationHeightAt,
  groundWithVolume,
  paddedIndex,
  quantiseSdf,
  raycastVolume,
  sampleVolumeInto,
  subsurfaceMaterialAt,
  VOLUME_BAND_M,
  VOLUME_CHUNK_CELL_COUNT,
  VOLUME_CHUNK_VOXELS,
  VOLUME_MATERIAL_INHERIT,
  VOLUME_PAD,
  type VolumeSample,
} from './index.ts';

const PRESET_LIST = [
  ['small', presets.small],
  ['bishop', presets.bishop],
  ['tuned', presets.tuned],
  ['great', presets.great],
  ['orbital', presets.orbital],
] as const;

function makeSpec(
  preset: Parameters<typeof ringSpecFromName>[1],
  name = 'amber-hollow',
  condition?: RingSpec['condition'],
): RingSpec {
  const spec = structuredClone(ringSpecFromName(name, preset).spec);
  if (condition) spec.condition = condition;
  return spec;
}

function bytesEqual(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const va = new Uint8Array(a);
  const vb = new Uint8Array(b);
  for (let i = 0; i < va.length; i++) {
    if (va[i] !== vb[i]) return false;
  }
  return true;
}

function findDryPoint(
  ctx: ReturnType<typeof ringContext>,
  ts0Start = 0,
): { ts0: number; s: number; u: number; h: number } {
  for (let k = 0; k < 200; k++) {
    const ts0 = (ts0Start + k * 7) % ctx.tilesAround0;
    const u = ((k % 11) - 5) * 400;
    const h = heightAt(ctx, ts0, 8, u);
    if (h > ctx.waterLevelM + 40) return { ts0, s: 8, u, h };
  }
  const h = heightAt(ctx, ts0Start, 8, 0);
  return { ts0: ts0Start, s: 8, u: 0, h };
}

describe('m2-digging-volume', () => {
  it('quantises and dequantises narrow-band SDF symmetrically and guards non-finite values', () => {
    expect(quantiseSdf(0)).toBe(0);
    expect(quantiseSdf(VOLUME_BAND_M)).toBe(127);
    expect(quantiseSdf(-VOLUME_BAND_M)).toBe(-127);
    expect(quantiseSdf(999)).toBe(127);
    expect(quantiseSdf(-999)).toBe(-127);
    expect(quantiseSdf(Number.NaN)).toBe(0);
    expect(quantiseSdf(Number.POSITIVE_INFINITY)).toBe(127);
    expect(quantiseSdf(Number.NEGATIVE_INFINITY)).toBe(-127);
    expect(Math.abs(dequantiseSdf(quantiseSdf(0.75)) - 0.75)).toBeLessThan(0.02);
    expect(dequantiseSdf(-128)).toBe(-VOLUME_BAND_M);
  });

  it('allocates zero bytes and matches untouched heightAt exactly before any edit', () => {
    const ctx = ringContext(makeSpec(presets.bishop));
    const store = createVolumeStore(ctx);
    const out: VolumeSample = { densityM: 0, material: 0 };
    const pt = findDryPoint(ctx);
    for (const dh of [-25, -1.3, 0, 0.7, 15]) {
      const h = pt.h + dh;
      sampleVolumeInto(ctx, store, pt.ts0, pt.s + 0.37, pt.u + 0.61, h, out);
      const exact = baseDensityAt(ctx, pt.ts0, pt.s + 0.37, pt.u + 0.61, h);
      expect(out.densityM).toBe(exact);
    }
    expect(store.editedChunkCount).toBe(0);
    expect(store.byteLength).toBe(0);

    const key = chunkKeyAt(ctx, pt.ts0, pt.s, pt.u, pt.h);
    const padded = fillPaddedChunk(ctx, store, key);
    expect(padded.size).toBe(VOLUME_CHUNK_VOXELS + 2 * VOLUME_PAD);
    expect(padded.hasEdits).toBe(false);
    expect(store.editedChunkCount).toBe(0);
  });

  it('keeps foundationHeightAt <= heightAt inside design-10 cover bounds across presets and conditions', () => {
    let sawSea = false;
    let sawPlain = false;
    for (const [, preset] of PRESET_LIST) {
      const ctx = ringContext(makeSpec(preset, 'amber-hollow', 'pristine'));
      const halfW = ctx.spec.widthM * 0.45;
      for (let i = 0; i < 40; i++) {
        const ts0 = Math.floor(((i + 0.3) / 40) * ctx.tilesAround0);
        const u = ((i % 9) / 4 - 1) * halfW;
        const g = heightAt(ctx, ts0, 12.5, u);
        const f = foundationHeightAt(ctx, ts0, 12.5, u);
        expect(Number.isFinite(f)).toBe(true);
        expect(f).toBeLessThanOrEqual(g);
        const cover = g - f;
        if (g <= ctx.waterLevelM) {
          sawSea = true;
          expect(cover).toBeGreaterThanOrEqual(FOUNDATION_SEA_COVER_MIN_M - 1e-6);
          expect(cover).toBeLessThanOrEqual(FOUNDATION_SEA_COVER_MAX_M + 1e-6);
          expect(subsurfaceMaterialAt(ctx, ts0, 12.5, u, g - 0.5, g, f)).not.toBe(
            ctx.materialIds.water,
          );
        } else if (g >= ctx.waterLevelM + 25 && g <= 350) {
          sawPlain = true;
          expect(cover).toBeGreaterThanOrEqual(FOUNDATION_PLAIN_COVER_MIN_M - 1e-6);
          expect(cover).toBeLessThanOrEqual(FOUNDATION_PLAIN_COVER_MAX_M + 1e-6);
        }
        expect(cover).toBeLessThanOrEqual(FOUNDATION_MOUNTAIN_COVER_MAX_M + 1e-6);
      }
      // Periodic equality across ts0 = 0 seam.
      expect(foundationHeightAt(ctx, 0, 0, 100)).toBe(
        foundationHeightAt(ctx, ctx.tilesAround0, 0, 100),
      );
      expect(foundationHeightAt(ctx, -1, 64, 100)).toBe(foundationHeightAt(ctx, 0, 0, 100));
    }
    expect(sawSea).toBe(true);
    expect(sawPlain).toBe(true);

    for (const condition of ['weathered', 'failing', 'wrecked'] as const) {
      const ctx = ringContext(makeSpec(presets.bishop, 'amber-hollow', condition));
      const f = foundationHeightAt(ctx, 3, 5, 0);
      expect(f).toBeLessThanOrEqual(heightAt(ctx, 3, 5, 0));
    }
  });

  it('produces byte-identical packed chunks deterministically and rejects invalid brush inputs', () => {
    const ctx = ringContext(makeSpec(presets.bishop));
    const pt = findDryPoint(ctx);
    const a = createVolumeStore(ctx);
    const b = createVolumeStore(ctx);
    const ops = [
      { kind: 'dig' as const, centre: { ts0: pt.ts0, s: 16, u: pt.u, h: pt.h }, radiusM: 4 },
      {
        kind: 'fill' as const,
        centre: { ts0: pt.ts0, s: 18, u: pt.u + 1, h: pt.h + 1 },
        radiusM: 2.5,
        material: ctx.materialIds.sand,
      },
      {
        kind: 'flatten' as const,
        centre: { ts0: pt.ts0, s: 15, u: pt.u - 1, h: pt.h },
        radiusM: 3,
        targetHM: pt.h - 1,
      },
      { kind: 'smooth' as const, centre: { ts0: pt.ts0, s: 16, u: pt.u, h: pt.h }, radiusM: 3 },
    ];
    for (const op of ops) {
      a.applyBrush(op);
      b.applyBrush(op);
    }
    const keys = a.listEditedChunks();
    expect(keys.length).toBeGreaterThan(0);
    expect(b.editedChunkCount).toBe(keys.length);
    for (const k of keys) {
      expect(bytesEqual(a.packChunk(k), b.packChunk(k))).toBe(true);
      expect(a.byteLength).toBeLessThanOrEqual(a.editedChunkCount * 8500);
    }

    const beforeBytes = a.byteLength;
    expect(
      a.applyBrush({
        kind: 'dig',
        centre: { ts0: pt.ts0, s: Number.NaN, u: 0, h: 0 },
        radiusM: 3,
      }).touched,
    ).toEqual([]);
    expect(
      a.applyBrush({ kind: 'dig', centre: { ts0: pt.ts0, s: 0, u: 0, h: 0 }, radiusM: 0 }).touched,
    ).toEqual([]);
    expect(
      a.applyBrush({ kind: 'dig', centre: { ts0: pt.ts0, s: 0, u: 0, h: 0 }, radiusM: -2 }).touched,
    ).toEqual([]);
    expect(
      a.applyBrush({
        kind: 'flatten',
        centre: { ts0: pt.ts0, s: 0, u: 0, h: 0 },
        radiusM: 3,
        targetHM: Number.POSITIVE_INFINITY,
      }).touched,
    ).toEqual([]);
    expect(a.byteLength).toBe(beforeBytes);
  });

  it('prevents digging through the unbreakable foundation and disallows player fill of foundation material', () => {
    const ctx = ringContext(makeSpec(presets.bishop));
    const store = createVolumeStore(ctx);
    const pt = findDryPoint(ctx);
    const f = foundationHeightAt(ctx, pt.ts0, pt.s, pt.u);

    const res = store.applyBrush({
      kind: 'dig',
      centre: { ts0: pt.ts0, s: pt.s, u: pt.u, h: f },
      radiusM: 5,
    });
    expect(res.hitFoundation).toBe(true);
    expect(res.clampedVoxels).toBeGreaterThan(0);

    const sample: VolumeSample = { densityM: 0, material: 0 };
    sampleVolumeInto(ctx, store, pt.ts0, pt.s, pt.u, f - 1.5, sample);
    expect(sample.densityM).toBeGreaterThan(0.5);
    expect(sample.material).toBe(ctx.materialIds.foundation);

    sampleVolumeInto(ctx, store, pt.ts0, pt.s, pt.u, f + 2.5, sample);
    expect(sample.densityM).toBeLessThan(0);

    // Attempting to paint foundation material in mid-air clamps to rock.
    store.applyBrush({
      kind: 'fill',
      centre: { ts0: pt.ts0, s: pt.s, u: pt.u, h: pt.h + 4 },
      radiusM: 2.5,
      material: ctx.materialIds.foundation,
    });
    sampleVolumeInto(ctx, store, pt.ts0, pt.s, pt.u, pt.h + 4, sample);
    expect(sample.densityM).toBeGreaterThan(0);
    expect(sample.material).toBe(ctx.materialIds.rock);
    expect(subsurfaceMaterialAt(ctx, pt.ts0, pt.s, pt.u, f)).toBe(ctx.materialIds.foundation);
  });

  it('wraps edits seamlessly across ts0 = 0 on presets.great and aligns ghost aprons including 32^3 lod 0/1 blocks', () => {
    const ctx = ringContext(makeSpec(presets.great));
    const store = createVolumeStore(ctx);
    const u = 0;
    const h = heightAt(ctx, 0, 0, u);
    const res = store.applyBrush({
      kind: 'dig',
      centre: { ts0: ctx.tilesAround0 - 1, s: 63.5, u, h },
      radiusM: 4,
    });
    expect(res.touched.length).toBeGreaterThanOrEqual(2);
    const ch = Math.floor(h / VOLUME_CHUNK_VOXELS);
    const lastCs = chunksAround0(ctx) - 1;
    expect(store.hasChunk({ cs: lastCs, cu: 0, ch })).toBe(true);
    expect(store.hasChunk({ cs: 0, cu: 0, ch })).toBe(true);

    const a = fillPaddedChunk(ctx, store, { cs: lastCs, cu: 0, ch });
    const b = fillPaddedChunk(ctx, store, { cs: 0, cu: 0, ch });
    expect(a.hasEdits).toBe(true);
    expect(b.hasEdits).toBe(true);
    // Right ghost apron of lastCs (ls = 17) must match first interior slice of cs = 0 (ls = 1).
    for (let lh = 0; lh < a.size; lh++) {
      for (let lu = 0; lu < a.size; lu++) {
        expect(a.sdf[paddedIndex(17, lu, lh, a.size)]).toBe(b.sdf[paddedIndex(1, lu, lh, b.size)]);
        expect(a.sdf[paddedIndex(16, lu, lh, a.size)]).toBe(b.sdf[paddedIndex(0, lu, lh, b.size)]);
      }
    }

    // 32^3 near (34^3 padded, lod 0) and 16^3 far (18^3 padded, lod 1) cover the same 32 m span;
    // reuse verifies matching dimensions skip reallocating buffers.
    const wide0 = fillPaddedChunk(ctx, store, { cs: 0, cu: 0, ch }, undefined, {
      spanVoxels: 32,
      lod: 0,
    });
    expect(wide0.size).toBe(34);
    expect(wide0.hasEdits).toBe(true);
    const wide0Reused = fillPaddedChunk(ctx, store, { cs: 0, cu: 0, ch }, wide0, {
      spanVoxels: 32,
      lod: 0,
    });
    expect(wide0Reused).toBe(wide0);
    const far1 = fillPaddedChunk(ctx, store, { cs: 0, cu: 0, ch }, undefined, {
      spanVoxels: 16,
      lod: 1,
    });
    expect(far1.size).toBe(18);
    expect(far1.hasEdits).toBe(true);
    expect(
      fillPaddedChunk(ctx, store, { cs: 0, cu: 0, ch }, far1, { spanVoxels: 16, lod: 1 }),
    ).toBe(far1);
    // Stride-2 interior voxel at (ls=1 + k) matches stride-1 interior voxel at (ls=1 + 2k).
    expect(far1.sdf[paddedIndex(3, 1, 1, far1.size)]).toBe(
      wide0.sdf[paddedIndex(5, 1, 1, wide0.size)],
    );

    // Unrelated edit in one corner of a chunk preserves exact analytic density elsewhere and stays
    // C0-continuous across the edited-to-untouched chunk face.
    const farU = 13.25;
    const farS = 13.75;
    const farH = heightAt(ctx, 0, farS, farU) - 0.6;
    const probe: VolumeSample = { densityM: 0, material: 0 };
    sampleVolumeInto(ctx, store, 0, farS, farU, farH, probe);
    expect(probe.densityM).toBe(baseDensityAt(ctx, 0, farS, farU, farH));
    const leftEdge: VolumeSample = { densityM: 0, material: 0 };
    const rightEdge: VolumeSample = { densityM: 0, material: 0 };
    const edgeH = heightAt(ctx, 0, 16, 1) - 0.3;
    sampleVolumeInto(ctx, store, 0, 15.9999, 1, edgeH, leftEdge);
    sampleVolumeInto(ctx, store, 0, 16.0001, 1, edgeH, rightEdge);
    expect(Math.abs(leftEdge.densityM - rightEdge.densityM)).toBeLessThan(0.01);
  });

  it('keeps cached fillPaddedChunk bit-exact across vertical stacks, store mutations, and rejects non-finite keys', () => {
    const spec = makeSpec(presets.bishop);
    const ctxCached = ringContext(spec);
    const ctxFresh = ringContext(spec);
    const storeCached = createVolumeStore(ctxCached);
    const storeFresh = createVolumeStore(ctxFresh);
    const pt = findDryPoint(ctxCached);
    const baseKey = chunkKeyAt(ctxCached, pt.ts0, pt.s, pt.u, pt.h);

    // Prime the cached column entry deep underground (foundation path), then sample at surface
    // and above surface (surface-material path) and compare bit-for-bit against a fresh context.
    const lowKey = { cs: baseKey.cs, cu: baseKey.cu, ch: baseKey.ch - 3 };
    const highKey = { cs: baseKey.cs, cu: baseKey.cu, ch: baseKey.ch + 1 };
    fillPaddedChunk(ctxCached, storeCached, lowKey);

    const surfWarm = fillPaddedChunk(ctxCached, storeCached, baseKey);
    const surfFresh = fillPaddedChunk(ctxFresh, storeFresh, baseKey);
    expect(surfWarm.hasEdits).toBe(false);
    expect(surfWarm.sdf).toEqual(surfFresh.sdf);
    expect(surfWarm.material).toEqual(surfFresh.material);

    const highWarm = fillPaddedChunk(ctxCached, storeCached, highKey);
    const highFresh = fillPaddedChunk(ctxFresh, storeFresh, highKey);
    expect(highWarm.sdf).toEqual(highFresh.sdf);
    expect(highWarm.material).toEqual(highFresh.material);

    // Mutate store after column cache is warm and verify edits appear immediately bit-for-bit.
    const editOp = {
      kind: 'fill' as const,
      centre: { ts0: pt.ts0, s: pt.s, u: pt.u, h: pt.h + 1 },
      radiusM: 2.5,
      material: ctxCached.materialIds.sand,
    };
    storeCached.applyBrush(editOp);
    storeFresh.applyBrush(editOp);
    const editedWarm = fillPaddedChunk(ctxCached, storeCached, baseKey, surfWarm);
    const editedFresh = fillPaddedChunk(ctxFresh, storeFresh, baseKey);
    expect(editedWarm.hasEdits).toBe(true);
    expect(editedWarm.sdf).toEqual(editedFresh.sdf);
    expect(editedWarm.material).toEqual(editedFresh.material);

    // Non-finite chunk coordinates throw RangeError rather than silently producing NaN indices.
    expect(() => fillPaddedChunk(ctxCached, storeCached, { cs: Number.NaN, cu: 0, ch: 0 })).toThrow(
      RangeError,
    );
    expect(() =>
      fillPaddedChunk(ctxCached, storeCached, { cs: 0, cu: Number.POSITIVE_INFINITY, ch: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      fillPaddedChunk(ctxCached, storeCached, { cs: 0, cu: 0, ch: Number.NEGATIVE_INFINITY }),
    ).toThrow(RangeError);
  });

  it('auto-prunes chunks returned to the untouched base field', () => {
    const ctx = ringContext(makeSpec(presets.bishop));
    const store = createVolumeStore(ctx);
    const pt = findDryPoint(ctx);
    // Dig purely above the surface + VOLUME_BAND_M -> touches nothing.
    expect(
      store.applyBrush({
        kind: 'dig',
        centre: { ts0: pt.ts0, s: pt.s, u: pt.u, h: pt.h + 12 },
        radiusM: 2,
      }).touched,
    ).toEqual([]);

    // Fill a small floating ball deep in open air using inherit material, then dig its full narrow
    // band (radius 2 + band 2 = 4 m) back to -VOLUME_BAND_M with radius 7 (core air out to 5 m).
    const h24 = heightAt(ctx, pt.ts0, 24, 24);
    const centre: RingPos = { ts0: pt.ts0, s: 24, u: 24, h: h24 + 40 };
    store.applyBrush({
      kind: 'fill',
      centre,
      radiusM: 2,
      material: VOLUME_MATERIAL_INHERIT,
    });
    expect(store.editedChunkCount).toBeGreaterThan(0);
    store.applyBrush({ kind: 'dig', centre, radiusM: 7 });
    expect(store.editedChunkCount).toBe(0);
    expect(store.byteLength).toBe(0);
  });

  it('round-trips packChunk/unpackChunk, rejects malformed buffers, and re-clamps sub-foundation tampering', () => {
    const ctx = ringContext(makeSpec(presets.bishop));
    const src = createVolumeStore(ctx);
    const pt = findDryPoint(ctx);
    const f = foundationHeightAt(ctx, pt.ts0, 24, pt.u);
    src.applyBrush({
      kind: 'dig',
      centre: { ts0: pt.ts0, s: 24, u: pt.u, h: f + 1 },
      radiusM: 3.5,
    });
    const keys = src.listEditedChunks();
    expect(keys.length).toBeGreaterThan(0);

    const dst = createVolumeStore(ctx);
    for (const k of keys) {
      const buf = src.packChunk(k);
      dst.unpackChunk(buf);
      expect(bytesEqual(dst.packChunk(k), buf)).toBe(true);
    }

    // Tamper every voxel to air (-127) and verify unpackChunk re-clamps sub-foundation voxels solid.
    const keyAtFound = chunkKeyAt(ctx, pt.ts0, 24, pt.u, f - 4);
    const raw = src.packChunk(keys[0] as (typeof keys)[number]).slice(0);
    new DataView(raw).setInt32(20, keyAtFound.ch, true);
    new Int8Array(raw, 24, VOLUME_CHUNK_CELL_COUNT).fill(-127);
    dst.unpackChunk(raw);
    const check: VolumeSample = { densityM: 0, material: 0 };
    sampleVolumeInto(ctx, dst, pt.ts0, 24, pt.u, f - 2, check);
    expect(check.densityM).toBeGreaterThan(0);
    expect(check.material).toBe(ctx.materialIds.foundation);

    const countBefore = dst.editedChunkCount;
    expect(() => dst.unpackChunk(new ArrayBuffer(12))).toThrow(RangeError);
    const badVer = raw.slice(0);
    new DataView(badVer).setUint8(0, 99);
    expect(() => dst.unpackChunk(badVer)).toThrow(RangeError);
    const badFlags = raw.slice(0);
    new DataView(badFlags).setUint8(1, 0x04);
    expect(() => dst.unpackChunk(badFlags)).toThrow(RangeError);
    expect(() => dst.unpackChunk(raw.slice(0, raw.byteLength - 1))).toThrow(RangeError);
    expect(dst.editedChunkCount).toBe(countBefore);
  });

  it('delegates untouched ground/raycast queries and navigates pits and overhangs inside edited regions', () => {
    const ctx = ringContext(makeSpec(presets.bishop));
    const store = createVolumeStore(ctx);
    const baseG = groundFor(ctx);
    const volG = groundWithVolume(ctx, store, baseG);
    const pt = findDryPoint(ctx);

    expect(volG.heightAt(pt.ts0, pt.s, pt.u)).toBe(baseG.heightAt(pt.ts0, pt.s, pt.u));
    const rayStart: RingPos = { ts0: pt.ts0, s: pt.s, u: pt.u, h: pt.h + 20 };
    const rBase = raycastGround(ctx, rayStart, [0, 0, -1], 60);
    const rVol = raycastVolume(ctx, store, rayStart, [0, 0, -1], 60);
    expect(rVol.hit).toBe(true);
    expect(rVol.distM).toBe(rBase.distM);

    // Dig a 6 m deep vertical pit at pt.
    store.applyBrush({
      kind: 'dig',
      centre: { ts0: pt.ts0, s: pt.s, u: pt.u, h: pt.h - 2 },
      radiusM: 4.5,
    });
    const pitRay = raycastVolume(ctx, store, rayStart, [0, 0, -1], 60);
    expect(pitRay.hit).toBe(true);
    expect(pitRay.pos.h).toBeLessThan(pt.h - 5);
    expect(volG.heightAt(pt.ts0, pt.s, pt.u)).toBeLessThan(pt.h - 5);

    // Carve an enclosed horizontal tunnel 14 m beneath the untouched surface and sweep a capsule through it.
    const tunnelH = pt.h - 14;
    for (let ds = 0; ds <= 8; ds += 1.5) {
      store.applyBrush({
        kind: 'dig',
        centre: { ts0: pt.ts0, s: pt.s + 20 + ds, u: pt.u, h: tunnelH },
        radiusM: 2.5,
      });
    }
    const from: RingPos = { ts0: pt.ts0, s: pt.s + 21, u: pt.u, h: tunnelH - 0.9 };
    const to: RingPos = { ts0: pt.ts0, s: pt.s + 26, u: pt.u, h: tunnelH - 0.9 };
    const swept = volG.sweepCapsule(from, to, 0.35, 1.8);
    expect(swept.pos.s).toBeGreaterThan(pt.s + 25.2);
    expect(swept.pos.h).toBeLessThan(pt.h - 10);

    // Ray along the tunnel hits its closed far rock wall rather than the roof above.
    const wallRay = raycastVolume(
      ctx,
      store,
      { ts0: pt.ts0, s: pt.s + 21, u: pt.u, h: tunnelH },
      [1, 0, 0],
      30,
    );
    expect(wallRay.hit).toBe(true);
    expect(wallRay.distM).toBeGreaterThan(6.5);
    expect(wallRay.distM).toBeLessThan(12.5);
    expect(wallRay.pos.h).toBeCloseTo(tunnelH, 3);
  });

  it('handles floating fills, continuous air-side foundation blend, unnormalised s, rim walls, exposed foundation, and sloped capsules', () => {
    const ctx = ringContext(makeSpec(presets.bishop));
    const store = createVolumeStore(ctx);
    const pt = findDryPoint(ctx);
    const baseH = heightAt(ctx, pt.ts0, pt.s, pt.u);
    const ballH = baseH + 100;

    // 1. Floating fill 100 m above base: downward ray must hit it instead of skipping past.
    store.applyBrush({
      kind: 'fill',
      centre: { ts0: pt.ts0, s: pt.s, u: pt.u, h: ballH },
      radiusM: 2.5,
      material: ctx.materialIds.rock,
    });
    const floatRay = raycastVolume(
      ctx,
      store,
      { ts0: pt.ts0, s: pt.s, u: pt.u, h: ballH + 10 },
      [0, 0, -1],
      40,
    );
    expect(floatRay.hit).toBe(true);
    expect(floatRay.pos.h).toBeGreaterThan(ballH + 1.5);
    expect(floatRay.pos.h).toBeLessThan(ballH + 3.2);

    // 2. Air-side transition around the floating fill must stay near -100 m (never snap to -2 m).
    const probe: VolumeSample = { densityM: 0, material: 0 };
    const probeBaseH = heightAt(ctx, pt.ts0, pt.s + 0.3, pt.u + 0.3);
    let sawDeepTransition = false;
    for (let step = 0; step <= 80; step++) {
      const h = ballH + 2.5 + VOLUME_BAND_M + step * 0.05;
      sampleVolumeInto(ctx, store, pt.ts0, pt.s + 0.3, pt.u + 0.3, h, probe);
      if (probe.densityM < -10 && probe.densityM > probeBaseH - h + 0.5) {
        sawDeepTransition = true;
      }
      if (h > ballH + 2.5 + VOLUME_BAND_M + 1.5) {
        expect(probe.densityM).toBeCloseTo(probeBaseH - h, 5);
      }
    }
    expect(sawDeepTransition).toBe(true);

    // 3. Unnormalised s outside [0, 64) normalises using circumferenceM (not tile count).
    const circ = ctx.spec.circumferenceM;
    const rawOrigin: RingPos = { ts0: pt.ts0, s: -10.25, u: pt.u, h: baseH + 80 };
    const normOrigin = normalisePos(rawOrigin, circ);
    const emptyStore = createVolumeStore(ctx);
    const rRaw = raycastVolume(ctx, emptyStore, rawOrigin, [0, 0, -1], 200);
    const rNorm = raycastVolume(ctx, emptyStore, normOrigin, [0, 0, -1], 200);
    expect(rRaw.hit).toBe(rNorm.hit);
    expect(rRaw.distM).toBeCloseTo(rNorm.distM, 6);
    expect(rRaw.pos.ts0).toBe(rNorm.pos.ts0);

    const volG = groundWithVolume(ctx, store);
    const rawFrom: RingPos = { ts0: pt.ts0, s: pt.s - 64, u: pt.u, h: ballH + 6 };
    const rawTo: RingPos = { ts0: pt.ts0, s: pt.s - 63.5, u: pt.u, h: ballH + 6 };
    const sRaw = volG.sweepCapsule(rawFrom, rawTo, 0.35, 1.8);
    const sNorm = volG.sweepCapsule(
      normalisePos(rawFrom, circ),
      normalisePos(rawTo, circ),
      0.35,
      1.8,
    );
    expect(sRaw.pos.ts0).toBe(sNorm.pos.ts0);
    expect(sRaw.pos.s).toBeCloseTo(sNorm.pos.s, 5);

    // 4. Rim-wall constraint still clamps sweeps touching an edited chunk near +halfWidthM.
    const rCap = 0.35;
    const uLimit = ctx.halfWidthM - rCap;
    const rimH = heightAt(ctx, pt.ts0, 8, uLimit - 1) + 20;
    store.applyBrush({
      kind: 'fill',
      centre: { ts0: pt.ts0, s: 8, u: uLimit - 4, h: rimH + 5 },
      radiusM: 2,
      material: ctx.materialIds.rock,
    });
    const rimHit = volG.sweepCapsule(
      { ts0: pt.ts0, s: 8, u: uLimit - 1, h: rimH },
      { ts0: pt.ts0, s: 8, u: uLimit + 4, h: rimH },
      rCap,
      1.8,
    );
    expect(rimHit.pos.u).toBeLessThanOrEqual(uLimit + 1e-6);
    expect(rimHit.hitNormal).toEqual([0, -1, 0]);

    // 5. Wrecked-ring foundation exposure follows exact material classification (not regional slope).
    const wrecked = ringContext(makeSpec(presets.bishop, 'amber-hollow', 'wrecked'));
    expect(wrecked.foundationBandM).toBeGreaterThan(0);
    const bandH = wrecked.foundationBandM - 1;
    expect(
      baseFoundationHeightAt(wrecked, pt.ts0, pt.s, pt.u, bandH, wrecked.materialIds.foundation),
    ).toBe(bandH);
    expect(
      baseFoundationHeightAt(wrecked, pt.ts0, pt.s, pt.u, bandH, wrecked.materialIds.rock),
    ).toBeLessThan(bandH);
    const stepTs = Math.max(1, Math.floor(wrecked.tilesAround0 / 120));
    for (let i = 0; i < 120; i++) {
      const ts0 = (i * stepTs) % wrecked.tilesAround0;
      const u = ((i % 15) / 7 - 1) * wrecked.halfWidthM * 0.7;
      const g = heightAt(wrecked, ts0, 12, u);
      if (materialAt(wrecked, ts0, 12, u) === wrecked.materialIds.foundation) {
        expect(foundationHeightAt(wrecked, ts0, 12, u)).toBe(g);
      }
    }

    // 6. Sloped terrain near an unrelated edit resolves geometric sphere contact instead of raw d = -r.
    const smallCtx = ringContext(makeSpec(presets.small));
    let slopePt: { ts0: number; s: number; u: number; h: number } | null = null;
    for (let i = 0; i < 80 && slopePt === null; i++) {
      const s = 10;
      const u = smallCtx.halfWidthM * (0.78 + (i / 80) * 0.2);
      const h0 = heightAt(smallCtx, 0, s, u);
      const dhds = heightAt(smallCtx, 0, s + 0.5, u) - heightAt(smallCtx, 0, s - 0.5, u);
      const dhdu = heightAt(smallCtx, 0, s, u + 0.5) - heightAt(smallCtx, 0, s, u - 0.5);
      if (Math.sqrt(dhds * dhds + dhdu * dhdu) >= 0.45) {
        slopePt = { ts0: 0, s, u, h: h0 };
      }
    }
    expect(slopePt).not.toBeNull();
    if (slopePt !== null) {
      const slopeStore = createVolumeStore(smallCtx);
      slopeStore.applyBrush({
        kind: 'fill',
        centre: { ts0: slopePt.ts0, s: slopePt.s, u: slopePt.u, h: slopePt.h + 8 },
        radiusM: 1.5,
        material: smallCtx.materialIds.rock,
      });
      const slopeG = groundWithVolume(smallCtx, slopeStore);
      const atFoot: RingPos = { ts0: slopePt.ts0, s: slopePt.s, u: slopePt.u, h: slopePt.h };
      const res = slopeG.sweepCapsule(atFoot, atFoot, rCap, 1.8);
      expect(res.hitNormal).toBeDefined();
      expect(res.pos.h).toBeGreaterThan(slopePt.h);
    }
  });

  it('meets provisional performance budgets within 10x CI headroom', async () => {
    const ctx = ringContext(makeSpec(presets.bishop));
    const store = createVolumeStore(ctx);
    const pt = findDryPoint(ctx);
    const out: VolumeSample = { densityM: 0, material: 0 };

    // Warm caches.
    for (let i = 0; i < 64; i++) {
      foundationHeightAt(ctx, pt.ts0, pt.s + i * 0.25, pt.u);
      sampleVolumeInto(ctx, store, pt.ts0, pt.s + i * 0.25, pt.u, pt.h + 1, out);
    }

    const nQuery = 500;
    let hSink = 0;
    const baseHeightM = await measureBudget(
      () => {
        for (let i = 0; i < nQuery; i++) {
          hSink += heightAt(ctx, pt.ts0, pt.s + (i & 31), pt.u + (i >> 5));
        }
      },
      { rounds: 3, warmups: 1, pauseMs: 0 },
    );
    const baseHeightUs = (baseHeightM.ms * 1000) / nQuery;
    const baseHeightMatM = await measureBudget(
      () => {
        for (let i = 0; i < nQuery; i++) {
          hSink +=
            heightAt(ctx, pt.ts0, pt.s + (i & 31), pt.u + (i >> 5)) +
            materialAt(ctx, pt.ts0, pt.s + (i & 31), pt.u + (i >> 5));
        }
      },
      { rounds: 3, warmups: 1, pauseMs: 0 },
    );
    const baseHeightMatUs = (baseHeightMatM.ms * 1000) / nQuery;
    const untouchedVolM = await measureBudget(
      () => {
        for (let i = 0; i < nQuery; i++) {
          hSink += sampleVolumeInto(
            ctx,
            store,
            pt.ts0,
            pt.s + (i & 31),
            pt.u + (i >> 5),
            pt.h + 1,
            out,
          ).densityM;
        }
      },
      { rounds: 3, warmups: 1, pauseMs: 0 },
    );
    const untouchedVolUs = (untouchedVolM.ms * 1000) / nQuery;
    const untouchedOverheadUs = untouchedVolUs - baseHeightMatUs;
    expect(Number.isFinite(hSink)).toBe(true);

    const foundM = await measureBudget(
      () => {
        for (let i = 0; i < nQuery; i++) {
          hSink += foundationHeightAt(ctx, pt.ts0, pt.s + (i & 31), pt.u + (i >> 5));
        }
      },
      { rounds: 3, warmups: 1, pauseMs: 0 },
    );
    const foundUs = (foundM.ms * 1000) / nQuery;

    const digS = pt.s + 30;
    const digU = pt.u + 30;
    const digH = heightAt(ctx, pt.ts0, digS, digU);
    let brushIdx = 0;
    const brushM = await measureBudget(
      () => {
        const i = brushIdx++;
        store.applyBrush({
          kind: 'dig',
          centre: { ts0: pt.ts0, s: digS + (i & 1) * 0.5, u: digU, h: digH - i * 0.25 },
          radiusM: 4,
        });
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );

    const key = chunkKeyAt(ctx, pt.ts0, digS, digU, digH);
    const tCold0 = Date.now();
    const buf = fillPaddedChunk(ctx, store, key);
    const fillColdMs = Date.now() - tCold0;
    const fillM = await measureBudget(
      () => {
        fillPaddedChunk(ctx, store, key, buf);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );

    console.log(
      `[m2-digging-volume] untouchedSample=${untouchedVolUs.toFixed(2)} us vs heightAt=${baseHeightUs.toFixed(2)} us / heightAt+materialAt=${baseHeightMatUs.toFixed(2)} us (dispatchOverhead=${untouchedOverheadUs.toFixed(2)} us, target <= 0.5 us), foundationHeightAt=${foundUs.toFixed(2)} us (budget 2 us), applyBrush(r=4)=${brushM.ms.toFixed(3)} ms (${brushM.normalisedMs.toFixed(3)} ms norm, runner ${brushM.runnerFactor.toFixed(2)}, budget 2 ms), fillPaddedChunk(18^3)=${fillM.ms.toFixed(3)} ms (${fillM.normalisedMs.toFixed(3)} ms norm, runner ${fillM.runnerFactor.toFixed(2)}) warm / ${fillColdMs.toFixed(3)} ms cold-apron (budget 1.5 ms), chunks=${store.editedChunkCount}, bytes=${store.byteLength}`,
    );
    expect(store.editedChunkCount).toBeGreaterThan(0);
    // Real budgets: foundationHeightAt <= 2 us, applyBrush <= 2 ms, fillPaddedChunk <= 1.5 ms (fail at 10x in CI, higher for cold water carving inside foundationHeightAt).
    expect(brushM.normalisedMs).toBeLessThan(20);
    expect(fillM.normalisedMs).toBeLessThan(15);
  });
});
