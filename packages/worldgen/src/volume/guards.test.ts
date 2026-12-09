// Regression tests for #656: bounded aabbTouchesEdits on long sweeps, encodeVolumeChunk header
// bounds, and non-finite guards in volume ground/raycast/store adapters.
import type { RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import { decodeVolumeChunk } from './codec.ts';
import {
  ensureColumnFoundation,
  ensureColumnSurfaceMat,
  getColumnSlice,
  peekColumnSlice,
} from './column-cache.ts';
import { sampleDensityAt, sampleVolumeInto } from './field.ts';
import { baseFoundationHeightAt, foundationHeightAt, subsurfaceMaterialAt } from './foundation.ts';
import {
  createVolumeStore,
  encodeVolumeChunk,
  groundWithVolume,
  raycastVolume,
  VOLUME_CHUNK_CELL_COUNT,
  type VolumeSample,
} from './index.ts';

describe('volume guards & long-sweep bounds (#656)', () => {
  it('completes a long multi-kilometre sweepCapsule across great ring without scanning unbounded chunks', async () => {
    const ctx = ringContext(ringSpecFromName('amber-hollow', presets.great).spec);
    const store = createVolumeStore(ctx);
    const h0 = heightAt(ctx, 0, 8, 0);
    // Edit one chunk near ts0 = 0 so store.editedChunkCount > 0.
    store.applyBrush({
      kind: 'fill',
      centre: { ts0: 0, s: 8, u: 0, h: h0 + 25 },
      radiusM: 2,
      material: ctx.materialIds.rock,
    });
    expect(store.editedChunkCount).toBeGreaterThan(0);

    const listSpy = vi.spyOn(store, 'listEditedChunks');
    const colSpy = vi.spyOn(store, 'getColumnSpan');
    const recSpy = vi.spyOn(store, 'getRecord');

    const g = groundWithVolume(ctx, store);
    // Sweep 500,000 km along s far away from the edited chunk (would scan 31M+ chunk cells without short-circuit).
    const from: RingPos = { ts0: 100_000, s: 0, u: 50_000, h: 4_000 };
    const to: RingPos = { ts0: 7_900_000, s: 0, u: 50_000, h: 4_000 };
    const res = g.sweepCapsule(from, to, 0.35, 1.8);
    expect(Number.isFinite(res.pos.ts0)).toBe(true);
    expect(Number.isFinite(res.pos.s)).toBe(true);
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(colSpy).not.toHaveBeenCalled();
    expect(recSpy).not.toHaveBeenCalled();
    listSpy.mockRestore();
    colSpy.mockRestore();
    recSpy.mockRestore();

    const m = await measureBudget(
      () => {
        g.sweepCapsule(from, to, 0.35, 1.8);
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `sweepCapsule 500,000 km short-circuit: ${m.ms.toFixed(2)} ms (${m.normalisedMs.toFixed(2)} ms norm, runner ${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget: 1000 ms for a 500,000 km sweep; shared CI allows 10x per AGENTS.md rule 9.
    expect(m.normalisedMs).toBeLessThan(10_000);
  });

  it('detects an edited chunk across the ts0 = 0 seam during a long wrapped sweep', () => {
    const ctx = ringContext(ringSpecFromName('amber-hollow', presets.bishop).spec);
    const store = createVolumeStore(ctx);
    const h0 = heightAt(ctx, 0, 0, 0);
    const wallH = h0 + 60;
    // Place a solid block right on the s = 0 seam high in the sky.
    store.applyBrush({
      kind: 'fill',
      centre: { ts0: 0, s: 0, u: 0, h: wallH },
      radiusM: 3,
      material: ctx.materialIds.rock,
    });

    const g = groundWithVolume(ctx, store);
    // Long sweep across the s = 0 seam (200 m -> spans > editedChunkCount cells so it hits the edited-list path).
    const from: RingPos = { ts0: ctx.tilesAround0 - 2, s: 28, u: 0, h: wallH - 0.9 };
    const to: RingPos = { ts0: 1, s: 36, u: 0, h: wallH - 0.9 };
    const res = g.sweepCapsule(from, to, 0.35, 1.8);
    expect(res.hitNormal).toBeDefined();
  });

  it('rejects non-finite inputs cleanly in sweepCapsule, raycastVolume, and fill brush', () => {
    const ctx = ringContext(ringSpecFromName('amber-hollow', presets.bishop).spec);
    const store = createVolumeStore(ctx);
    const h0 = heightAt(ctx, 0, 8, 0);
    store.applyBrush({
      kind: 'fill',
      centre: { ts0: 0, s: 8, u: 0, h: h0 + 20 },
      radiusM: 2,
      material: ctx.materialIds.rock,
    });
    const beforeBytes = store.byteLength;

    // Non-finite fill material is rejected without mutating store.
    expect(
      store.applyBrush({
        kind: 'fill',
        centre: { ts0: 0, s: 8, u: 0, h: h0 + 30 },
        radiusM: 2,
        material: Number.NaN,
      }).touched,
    ).toEqual([]);
    expect(store.byteLength).toBe(beforeBytes);

    // Non-finite sweepCapsule inputs return finite safe position without NaN propagation.
    const g = groundWithVolume(ctx, store);
    const validFrom: RingPos = { ts0: 0, s: 8, u: 0, h: h0 + 30 };
    const badRadius = g.sweepCapsule(validFrom, validFrom, Number.NaN, 1.8);
    expect(badRadius.pos).toEqual(validFrom);
    const badHeight = g.sweepCapsule(validFrom, validFrom, 0.35, Number.POSITIVE_INFINITY);
    expect(badHeight.pos).toEqual(validFrom);
    const badFrom = g.sweepCapsule({ ts0: 0, s: Number.NaN, u: 0, h: 10 }, validFrom, 0.35, 1.8);
    expect(badFrom.pos).toEqual({ ts0: 0, s: 0, u: 0, h: 0 });

    // Huge finite u (> MAX_SAFE_INTEGER * 16) must not infinite-loop via cu++ === cu in heightAt or sweepCapsule.
    expect(Number.isFinite(g.heightAt(0, 8, 1e20))).toBe(true);
    const hugeU = g.sweepCapsule(
      { ts0: 0, s: 8, u: 1e20, h: h0 + 20 },
      { ts0: 0, s: 8, u: 1e20 - 1, h: h0 + 20 },
      0.35,
      1.8,
    );
    expect(Number.isFinite(hugeU.pos.u)).toBe(true);

    // Non-finite raycastVolume start returns miss immediately without NaN coords.
    const miss = raycastVolume(
      ctx,
      store,
      { ts0: 0, s: 8, u: Number.NaN, h: h0 + 20 },
      [0, 0, -1],
      100,
    );
    expect(miss.hit).toBe(false);
    expect(miss.pos).toEqual({ ts0: 0, s: 0, u: 0, h: 0 });
  });

  it('validates cs safe-integer and cu/ch int32 bounds in encodeVolumeChunk', () => {
    const sdf = new Int8Array(VOLUME_CHUNK_CELL_COUNT);
    expect(() => encodeVolumeChunk(Number.NaN, 0, 0, sdf, null)).toThrow(RangeError);
    expect(() => encodeVolumeChunk(1.5, 0, 0, sdf, null)).toThrow(RangeError);
    expect(() => encodeVolumeChunk(Number.MAX_SAFE_INTEGER + 1, 0, 0, sdf, null)).toThrow(
      RangeError,
    );
    expect(() => encodeVolumeChunk(0, Number.NaN, 0, sdf, null)).toThrow(RangeError);
    expect(() => encodeVolumeChunk(0, 0x8000_0000, 0, sdf, null)).toThrow(RangeError);
    expect(() => encodeVolumeChunk(0, 0, -0x8000_0001, sdf, null)).toThrow(RangeError);
    expect(() => encodeVolumeChunk(0, 0, 1.25, sdf, null)).toThrow(RangeError);
  });

  it('bounds sweepCapsule steps and probeCount when extreme displacements intersect edited chunks (#861)', async () => {
    const ctx = ringContext(ringSpecFromName('amber-hollow', presets.bishop).spec);
    const store = createVolumeStore(ctx);
    const h0 = heightAt(ctx, 0, 8, 0);
    store.applyBrush({
      kind: 'fill',
      centre: { ts0: 0, s: 8, u: 0, h: h0 + 20 },
      radiusM: 2,
      material: ctx.materialIds.rock,
    });
    const g = groundWithVolume(ctx, store);
    const start: RingPos = { ts0: 0, s: 8, u: 0, h: h0 + 25 };

    // Overflowing dh^2 (1e308) touching an edited chunk must not produce steps = Infinity.
    const overflowRes = g.sweepCapsule(start, { ts0: 0, s: 8, u: 0, h: 1e308 }, 0.35, 1.8);
    expect(Number.isFinite(overflowRes.pos.h)).toBe(true);

    // Multi-kilometre sweep + huge capsule height intersecting an edited chunk stays bounded.
    const hugeSweep = g.sweepCapsule(start, { ts0: 0, s: 8, u: 0, h: h0 + 1e7 }, 0.35, 1e9);
    expect(Number.isFinite(hugeSweep.pos.h)).toBe(true);
    // Both sweeps together. Real budget: < 100 ms; fail at 10x (AGENTS.md rule 9), corrected
    // for a slow or busy runner: one timed run took 1.0 to 1.7 s on CI and 145 ms on a desk
    // machine (#1035).
    const m = await measureBudget(
      () => {
        g.sweepCapsule(start, { ts0: 0, s: 8, u: 0, h: 1e308 }, 0.35, 1.8);
        g.sweepCapsule(start, { ts0: 0, s: 8, u: 0, h: h0 + 1e7 }, 0.35, 1e9);
      },
      { rounds: 3, warmups: 0 },
    );
    console.log(
      `sweepCapsule extreme displacement + probe cap: best ${m.ms.toFixed(2)} ms, ${m.normalisedMs.toFixed(2)} ms after runner factor ${m.runnerFactor.toFixed(2)}`,
    );
    expect(m.normalisedMs).toBeLessThan(1000);
  });

  it('keeps sampleDensityAt bit-exact with sampleVolumeInto and bounds diagonal edited sweeps (#1085)', async () => {
    const ctx = ringContext(ringSpecFromName('amber-hollow', presets.bishop).spec);
    const store = createVolumeStore(ctx);
    const h0 = heightAt(ctx, 0, 8, 0);
    const hSeam = heightAt(ctx, 0, 0, 0);

    // Floating fill, dug pit, and seam-straddling fill to cover every blend/clamp branch.
    store.applyBrush({
      kind: 'fill',
      centre: { ts0: 0, s: 8, u: 0, h: h0 + 20 },
      radiusM: 2.5,
      material: ctx.materialIds.rock,
    });
    store.applyBrush({
      kind: 'dig',
      centre: { ts0: 0, s: 12, u: 0, h: h0 - 1 },
      radiusM: 4,
    });
    store.applyBrush({
      kind: 'fill',
      centre: { ts0: 0, s: 0, u: 0, h: hSeam + 15 },
      radiusM: 2,
      material: ctx.materialIds.sand,
    });

    const out: VolumeSample = { densityM: 0, material: 0 };
    const probes: readonly [number, number, number, number][] = [
      [0, 8.25, 0.3, h0 + 20], // inside floating fill
      [0, 8.25, 0.3, h0 + 22.1], // floating fill surface blend
      [0, 8.25, 0.3, h0 + 40], // open air above edited column
      [0, 12.4, -0.2, h0 - 1.5], // inside dug pit cavity
      [0, 12.4, -0.2, h0 - 5.2], // pit floor blend
      [0, 12.4, -0.2, h0 - 200], // deep underground / foundation clamp
      [ctx.tilesAround0 - 1, 63.6, 0.1, hSeam + 15.2], // ts0 = 0 seam wrap edited
      [0, 0.25, -0.1, hSeam + 14.5], // ts0 = 0 seam wrap edited (+s side)
      [0, 50.5, 40.5, h0 + 10], // untouched column far from edits
      [0, 50.5, 40.5, h0 - 3], // untouched ground
    ];
    for (const [ts0, s, u, h] of probes) {
      const full = sampleVolumeInto(ctx, store, ts0, s, u, h, out).densityM;
      const fast = sampleDensityAt(ctx, store, ts0, s, u, h);
      const fastKnown = sampleDensityAt(ctx, store, ts0, s, u, h, heightAt(ctx, ts0, s, u));
      expect(fast).toBe(full);
      expect(fastKnown).toBe(full);
    }

    // Diagonal sweep changing (curTs0, curS, curU) every step across edited columns stays deterministic and well under 100 ms.
    const g = groundWithVolume(ctx, store);
    const diagFrom: RingPos = { ts0: 0, s: 8, u: 0, h: h0 + 25 };
    const diagTo: RingPos = { ts0: 150, s: 8, u: 10_000, h: h0 + 1e7 };
    const r1 = g.sweepCapsule(diagFrom, diagTo, 0.35, 1e9);
    const r2 = g.sweepCapsule(diagFrom, diagTo, 0.35, 1e9);
    expect(r2).toEqual(r1);
    expect(Number.isFinite(r1.pos.h)).toBe(true);

    const m = await measureBudget(
      () => {
        g.sweepCapsule(diagFrom, diagTo, 0.35, 1e9);
      },
      { rounds: 3, warmups: 1 },
    );
    console.log(
      `sweepCapsule diagonal extreme displacement: best ${m.ms.toFixed(2)} ms, ${m.normalisedMs.toFixed(2)} ms after runner factor ${m.runnerFactor.toFixed(2)}`,
    );
    // Real budget: < 100 ms; CI allows 10x per AGENTS.md rule 9.
    expect(m.normalisedMs).toBeLessThan(1000);
  });

  it('detects capsule collisions within r + GRAD_EPS_M across vertical and lateral chunk borders (#1281)', () => {
    const ctx = ringContext(ringSpecFromName('amber-hollow', presets.bishop).spec);
    const store = createVolumeStore(ctx);
    const h0 = heightAt(ctx, 0, 8, 0);
    // Pick a 16 m chunk ceiling well above natural ground (> 40 m) so open-air skip applies.
    const borderH = Math.ceil((h0 + 48) / 16) * 16;
    const upperCh = Math.floor(borderH / 16);

    // Fill a floating platform whose top reaches borderH - 0.15 m strictly inside chunk upperCh - 1.
    store.applyBrush({
      kind: 'fill',
      centre: { ts0: 0, s: 8, u: 0, h: borderH - 2.15 },
      radiusM: 2.0,
      material: ctx.materialIds.rock,
    });
    // Ensure upper chunk above borderH has no edited cells (real case when fill sits <= borderH - 0.15).
    store.deleteChunk({ cs: 0, cu: 0, ch: upperCh });
    store.deleteChunk({ cs: 0, cu: -1, ch: upperCh });
    expect(store.getColumnSpan(0, 0)?.maxCh).toBe(upperCh - 1);

    const g = groundWithVolume(ctx, store);
    // Verify the floating surface sits just below borderH inside chunk upperCh - 1 while
    // borderH + 0.10 lies in untouched chunk upperCh.
    const surfH = g.heightAt(0, 8, 0);
    expect(surfH).toBeGreaterThan(borderH - 1.2);
    expect(surfH).toBeLessThan(borderH);

    // Descend a capsule (r = 1.25 m) to feet = surfH - 0.25 m -> lowestPh = surfH + 1.0 m > borderH
    // (chunk upperCh > cachedMaxCh), while the sphere bottom extends 0.25 m into solid rock!
    const topRes = g.sweepCapsule(
      { ts0: 0, s: 8, u: 0, h: borderH + 0.5 },
      { ts0: 0, s: 8, u: 0, h: surfH - 0.25 },
      1.25,
      2.5,
    );
    expect(topRes.hitNormal).toBeDefined();
    expect(topRes.pos.h).toBeGreaterThanOrEqual(surfH - 0.05);

    // Lateral chunk border: floating wall inside cs = 1 (s >= 16) well above ground, probed by a
    // wide capsule (r = 1.25 m) whose centre stays at s = 14.95 m (both floor/ceil in cs = 0).
    const wallStore = createVolumeStore(ctx);
    const wallH = Math.ceil((h0 + 48) / 16) * 16 + 8;
    wallStore.applyBrush({
      kind: 'fill',
      centre: { ts0: 0, s: 17.5, u: 0, h: wallH },
      radiusM: 2.2,
      material: ctx.materialIds.rock,
    });
    // Remove any spilled voxels on cs = 0 so only cs = 1 holds the edited wall.
    for (const k of wallStore.listEditedChunks()) {
      if (k.cs !== 1) wallStore.deleteChunk(k);
    }
    const wg = groundWithVolume(ctx, wallStore);
    const sideRes = wg.sweepCapsule(
      { ts0: 0, s: 14.2, u: 0, h: wallH - 1.25 },
      { ts0: 0, s: 14.95, u: 0, h: wallH - 1.25 },
      1.25,
      2.5,
    );
    expect(sideRes.hitNormal).toBeDefined();
    expect(sideRes.pos.s).toBeLessThan(14.95);
  });

  it('evaluates botH remainder in heightAt instead of falling through to deep foundation (#1281)', () => {
    const ctx = ringContext(ringSpecFromName('amber-hollow', presets.bishop).spec);
    const store = createVolumeStore(ctx);
    const baseH = heightAt(ctx, 0, 8, 0);
    // Dig a shallow pocket above a chunk boundary whose bottom range.minH - 1 leaves a non-0.5m
    // remainder below topH while solid base ground lies right at [botH, botH + 0.5).
    const editCh = Math.floor(baseH / 16) + 1;
    store.applyBrush({
      kind: 'fill',
      centre: { ts0: 0, s: 8, u: 0, h: editCh * 16 + 8 },
      radiusM: 1.5,
      material: ctx.materialIds.rock,
    });
    // Carve the floating fill completely out again except one far-side voxel in the same chunk,
    // leaving (0, 8, 0) open air down to baseH while chunk editCh stays edited in column (0, 0).
    store.applyBrush({
      kind: 'dig',
      centre: { ts0: 0, s: 8, u: 0, h: editCh * 16 + 8 },
      radiusM: 2.5,
    });
    store.applyBrush({
      kind: 'fill',
      centre: { ts0: 0, s: 14, u: 14, h: editCh * 16 + 8 },
      radiusM: 1.5,
      material: ctx.materialIds.rock,
    });

    const g = groundWithVolume(ctx, store);
    const sampled = g.heightAt(0, 8, 0);
    expect(Math.abs(sampled - baseH)).toBeLessThan(0.25);
  });

  it('rejects oversized brush radiusM, extreme coordinates, and malformed ops without OOM or RangeError (#1810)', () => {
    const ctx = ringContext(ringSpecFromName('amber-hollow', presets.bishop).spec);
    const store = createVolumeStore(ctx);
    const h0 = heightAt(ctx, 0, 8, 0);

    // Huge radiusM must return EMPTY_EDIT instead of throwing RangeError / OOMing Float64Array.
    for (const radiusM of [65, 1e6, 1e308]) {
      const res = store.applyBrush({
        kind: 'dig',
        centre: { ts0: 0, s: 8, u: 0, h: h0 },
        radiusM,
      });
      expect(res.touched).toEqual([]);
      expect(res.hitFoundation).toBe(false);
      expect(res.clampedVoxels).toBe(0);
    }

    // Extreme u/h/ts0/s coordinates must return EMPTY_EDIT instead of creating un-packable chunks.
    const extremeCentres = [
      { ts0: 0, s: 8, u: 1e15, h: h0 },
      { ts0: 0, s: 8, u: 0, h: 1e15 },
      { ts0: 0, s: 8, u: -1e308, h: h0 },
      { ts0: 1e308, s: 1e308, u: 0, h: h0 },
      { ts0: 0, s: 1e308, u: 0, h: h0 },
    ];
    for (const centre of extremeCentres) {
      const res = store.applyBrush({
        kind: 'fill',
        centre,
        radiusM: 2,
        material: ctx.materialIds.rock,
      });
      expect(res.touched).toEqual([]);
    }

    // Malformed op / centre / unknown kind must return EMPTY_EDIT instead of throwing TypeError or allocating buffers.
    expect(
      store.applyBrush(null as unknown as Parameters<typeof store.applyBrush>[0]).touched,
    ).toEqual([]);
    expect(
      store.applyBrush({
        kind: 'dig',
        centre: null as unknown as { ts0: number; s: number; u: number; h: number },
        radiusM: 2,
      }).touched,
    ).toEqual([]);
    expect(
      store.applyBrush({
        kind: 'bogus' as 'dig',
        centre: { ts0: 0, s: 8, u: 0, h: h0 },
        radiusM: 2,
      }).touched,
    ).toEqual([]);

    expect(store.editedChunkCount).toBe(0);
    expect(store.byteLength).toBe(0);
  });

  it('rejects null, unsafe-integer cs, and out-of-int32 cu/ch chunk keys across store accessors (#1810)', () => {
    const ctx = ringContext(ringSpecFromName('amber-hollow', presets.bishop).spec);
    const store = createVolumeStore(ctx);

    const badKeys = [
      null as unknown as { cs: number; cu: number; ch: number },
      { cs: 1e20, cu: 0, ch: 0 },
      { cs: -1e20, cu: 0, ch: 0 },
      { cs: 0, cu: 0x8000_0000, ch: 0 },
      { cs: 0, cu: -0x8000_0001, ch: 0 },
      { cs: 0, cu: 0, ch: 0x8000_0000 },
      { cs: 0, cu: 0, ch: -0x8000_0001 },
    ];

    for (const key of badKeys) {
      expect(store.hasChunk(key)).toBe(false);
      expect(store.deleteChunk(key)).toBe(false);
      expect(() => store.packChunk(key)).toThrow(RangeError);
    }
  });

  it('guards raycastVolume extreme dir overflow/nullish inputs, codec types/detached buffers, foundation NaN & column-cache keys', () => {
    const ctx = ringContext(ringSpecFromName('amber-hollow', presets.bishop).spec);
    const store = createVolumeStore(ctx);
    const h0 = heightAt(ctx, 0, 8, 0);
    const start: RingPos = { ts0: 0, s: 8, u: 0, h: h0 + 25 };

    // Overflow-magnitude direction [0, 0, -1e200] normalizes via dhypot and hits ground accurately.
    const refHit = raycastVolume(ctx, store, start, [0, 0, -1], 80);
    const hugeHit = raycastVolume(ctx, store, start, [0, 0, -1e200], 80);
    expect(refHit.hit).toBe(true);
    expect(hugeHit.hit).toBe(true);
    expect(hugeHit.distM).toBeCloseTo(refHit.distM, 6);

    // Nullish ctx/store/start/dir and degenerate ring circumference return clean misses.
    expect(raycastVolume(null as never, store, start, [0, 0, -1], 50).hit).toBe(false);
    expect(raycastVolume(ctx, null as never, start, [0, 0, -1], 50).hit).toBe(false);
    expect(raycastVolume(ctx, store, null as never, [0, 0, -1], 50).hit).toBe(false);
    expect(raycastVolume(ctx, store, start, null as never, 50).hit).toBe(false);
    expect(
      raycastVolume(
        { ...ctx, spec: { ...ctx.spec, circumferenceM: 0 } },
        store,
        start,
        [0, 0, -1],
        50,
      ).hit,
    ).toBe(false);
    // Tiny negative dh above maxPossibleHeightM must not overflow (maxH - start.h) / dh.
    expect(
      raycastVolume(
        ctx,
        store,
        { ts0: 0, s: 8, u: 0, h: ctx.maxPossibleHeightM + 100 },
        [0, 0, -1e-308],
        1000,
      ).hit,
    ).toBe(false);

    // Codec rejects non-Int8Array sdf, invalid material, and detached ArrayBuffer with RangeError.
    const sdf = new Int8Array(VOLUME_CHUNK_CELL_COUNT);
    expect(() => encodeVolumeChunk(0, 0, 0, null as unknown as Int8Array, null)).toThrow(
      RangeError,
    );
    expect(() => encodeVolumeChunk(0, 0, 0, sdf, 'bad' as unknown as Uint8Array)).toThrow(
      RangeError,
    );
    const packed = encodeVolumeChunk(0, 0, 0, sdf, null) as ArrayBuffer & {
      transfer?: () => ArrayBuffer;
    };
    if (typeof packed.transfer === 'function') {
      packed.transfer();
      expect(() => decodeVolumeChunk(packed)).toThrow(RangeError);
    }

    // Foundation and subsurface classification stay finite on nullish ctx or non-finite coords/heights.
    expect(Number.isFinite(baseFoundationHeightAt(null as never, 0, 0, 0, Number.NaN))).toBe(true);
    expect(
      Number.isFinite(
        baseFoundationHeightAt(ctx, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN, Number.NaN),
      ),
    ).toBe(true);
    expect(Number.isFinite(foundationHeightAt(null as never, 0, 0, 0))).toBe(true);
    expect(subsurfaceMaterialAt(null as never, 0, 0, 0, 0)).toBe(0);
    expect(typeof subsurfaceMaterialAt(ctx, Number.NaN, 0, 0, Number.NaN, Number.NaN)).toBe(
      'number',
    );

    // Column cache rejects non-safe-integer coords and nullish ctx/slice cleanly.
    expect(peekColumnSlice(null as never, 0, 0)).toBeUndefined();
    expect(peekColumnSlice(ctx, Number.NaN, 0)).toBeUndefined();
    expect(() => getColumnSlice(null as never, 0, 0)).toThrow(RangeError);
    expect(() => getColumnSlice(ctx, Number.NaN, 0)).toThrow(RangeError);
    expect(() => getColumnSlice(ctx, 1.5, 0)).toThrow(RangeError);
    expect(() => ensureColumnFoundation(null as never, null as never)).toThrow(RangeError);
    expect(() => ensureColumnSurfaceMat(null as never, null as never)).toThrow(RangeError);
  });
});
