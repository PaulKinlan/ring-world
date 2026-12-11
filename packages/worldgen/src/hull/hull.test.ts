// Deterministic tests for G10 The hull walk (`worldgen-hull`, #4951, design 60).
// Covers: determinism, every hatch connected to a verified undercroft chamber, seamless tiling
// across s = 0 and tile boundaries, hull features for survey, Option B honesty, and CPU budgets.
import { deltaPosS, type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { caveSampleInto, createCaveSample, isCavePosInOneillWindow } from '../caves/index.ts';
import { ringContext } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import { foundationHeightAt } from '../volume/foundation.ts';
import {
  createHullSurfaceSample,
  HULL_HATCH_RADIUS_M,
  HULL_MATERIALS,
  HULL_RIM_ROOT_START_FRAC,
  hullFeaturesInSector,
  hullFeaturesNear,
  hullHatches,
  hullHatchesNear,
  hullSurface,
  hullSurfaceInto,
} from './index.ts';

function makeCtx(name = 'amber-hollow', opts?: Parameters<typeof ringSpecFromName>[1]) {
  return ringContext(ringSpecFromName(name, opts).spec);
}

// Reuse immutable RingContexts across repeats so sea-level calibration doesn't dominate test runtime.
const SMALL_CTX = makeCtx('amber-hollow', presets.small);
const BISHOP_CTX = makeCtx('kestrel-arc', { ringClass: 'bishop' });
const ORBITAL_CTX = makeCtx('ochre-basin', { ringClass: 'orbital' });
const GREAT_CTX = makeCtx('seam-great', { ringClass: 'great' });
const ONEILL_CTX = makeCtx('island-three-hull', {
  ends: 'caps',
  bands: 6,
  generator: 'oneill-banded-v1',
});

describe('worldgen-hull — hatches, underside surface & survey features (#4951)', () => {
  it('is 100% deterministic across repeated calls and independent RingContext instances', () => {
    const ctxA = SMALL_CTX;
    const ctxB = makeCtx('amber-hollow', presets.small);

    const hatchesA = hullHatches(ctxA, { i: 0, j: 0 });
    const hatchesB = hullHatches(ctxB, { i: 0, j: 0 });
    expect(hatchesA).toEqual(hatchesB);

    const featsA = hullFeaturesInSector(ctxA, { i: 0, j: 0 });
    const featsB = hullFeaturesInSector(ctxB, { i: 0, j: 0 });
    expect(featsA).toEqual(featsB);
    expect(featsA.length).toBeGreaterThan(0);

    const probes: RingPos[] = [
      { ts0: 0, s: 0, u: 0, h: 0 },
      { ts0: 17, s: 23.5, u: 1_240, h: 0 },
      { ts0: ctxA.tilesAround0 - 1, s: 63.25, u: -4_096, h: 0 },
      { ts0: 64, s: 12, u: ctxA.halfWidthM * 0.92, h: 0 },
    ];
    for (const detail of ['coarse', 'medium', 'fine'] as const) {
      for (const pos of probes) {
        expect(hullSurface(ctxA, pos, detail)).toEqual(hullSurface(ctxB, pos, detail));
      }
    }
  });

  it('connects every hatch in every scanned sector directly to a carved undercroft chamber', () => {
    const configs = [SMALL_CTX, BISHOP_CTX, ORBITAL_CTX, ONEILL_CTX];

    const sample = createCaveSample();
    for (const ctx of configs) {
      let totalHatches = 0;
      const seenIds = new Set<string>();
      for (let sectorI = 0; sectorI < 4; sectorI++) {
        const list = hullHatches(ctx, sectorI);
        for (const h of list) {
          totalHatches++;
          expect(seenIds.has(h.id)).toBe(false);
          seenIds.add(h.id);

          // Must NOT be inside an O'Neill Option B glass window bay.
          expect(isCavePosInOneillWindow(ctx.spec, h.pos.ts0, h.pos.s)).toBe(false);

          // Interior anchor must sit strictly inside a real carved undercroft chamber.
          const surfH = heightAt(ctx, h.pos.ts0, h.pos.s, h.pos.u);
          const foundH = foundationHeightAt(ctx, h.pos.ts0, h.pos.s, h.pos.u);
          caveSampleInto(
            ctx,
            h.undercroftPos.ts0,
            h.undercroftPos.s,
            h.undercroftPos.u,
            h.undercroftPos.h,
            surfH,
            foundH,
            sample,
          );
          expect(sample.carveM).toBeGreaterThan(0);
          expect(sample.kind).toBe('undercroft');

          // Vertical stack order: outer hull < foundation < undercroft chamber < terrain surface.
          expect(h.pos.h).toBeLessThan(h.foundationH);
          expect(h.foundationH).toBeLessThan(h.undercroftPos.h);
          expect(h.undercroftPos.h).toBeLessThan(h.surfaceH);
          expect(h.shaftLengthM).toBeCloseTo(h.undercroftPos.h - h.pos.h, 6);
          expect(h.radiusM).toBeCloseTo(HULL_HATCH_RADIUS_M, 6);

          // Fine hull surface directly at the hatch threshold classifies as 'hatch'.
          const surf = hullSurface(ctx, h.pos, 'fine');
          expect(surf.material).toBe('hatch');
          expect(surf.featureKind).toBe('hatch');
          expect(surf.heightM).toBeCloseTo(h.pos.h, 4);
        }
      }
      // Every valid ring has sparse, non-zero reachable hatches across 4 sectors.
      expect(totalHatches).toBeGreaterThan(0);
    }
  });

  it('tiles seamlessly without discontinuities across s = 0, tile edges, and great rings', () => {
    const rings = [SMALL_CTX, GREAT_CTX];

    for (const ctx of rings) {
      const C = ctx.spec.circumferenceM;
      const uProbes = [-ctx.halfWidthM * 0.9, -2_048, -128, 0, 512, ctx.halfWidthM * 0.45];

      for (const u of uProbes) {
        // Exact equality between ts0 = 0 and ts0 = tilesAround0 (and negative wrap ts0 = -1, s = 64).
        const atZero = hullSurface(ctx, { ts0: 0, s: 0, u, h: 0 }, 'fine');
        const atWrap = hullSurface(ctx, { ts0: ctx.tilesAround0, s: 0, u, h: 0 }, 'fine');
        const atNegWrap = hullSurface(ctx, { ts0: -1, s: TILE_BASE_M, u, h: 0 }, 'fine');
        expect(atWrap).toEqual(atZero);
        expect(atNegWrap).toEqual(atZero);

        // Continuity across the s = 0 seam (+/- 0.05 m).
        const left = hullSurface(
          ctx,
          { ts0: ctx.tilesAround0 - 1, s: TILE_BASE_M - 0.05, u, h: 0 },
          'fine',
        );
        const right = hullSurface(ctx, { ts0: 0, s: 0.05, u, h: 0 }, 'fine');
        expect(Math.abs(left.heightM - right.heightM)).toBeLessThan(0.5);
        expect(Math.abs(left.datumM - right.datumM)).toBeLessThan(1e-9);
        // Normals point outward (-h) and stay unit length.
        const nLen = Math.sqrt(
          right.normalS * right.normalS +
            right.normalU * right.normalU +
            right.normalH * right.normalH,
        );
        expect(nLen).toBeCloseTo(1, 5);
        expect(right.normalH).toBeLessThan(0);

        // Continuity across an interior L0 tile boundary (ts0 = 7, s = 63.95 vs ts0 = 8, s = 0.05).
        const tL = hullSurface(ctx, { ts0: 7, s: TILE_BASE_M - 0.05, u, h: 0 }, 'fine');
        const tR = hullSurface(ctx, { ts0: 8, s: 0.05, u, h: 0 }, 'fine');
        expect(Math.abs(tL.heightM - tR.heightM)).toBeLessThan(0.5);
      }

      // Seam-safe nearby hatch query finds hatches across s = 0 without dropping wrapped neighbors.
      const s0Hatches = hullHatches(ctx, 0);
      const first = s0Hatches[0];
      if (first) {
        const shiftedPos: RingPos = {
          ts0: first.pos.ts0 - ctx.tilesAround0,
          s: first.pos.s + 12,
          u: first.pos.u,
          h: first.pos.h,
        };
        const near = hullHatchesNear(ctx, shiftedPos, 200);
        expect(near.some((h) => h.id === first.id)).toBe(true);
        const dS = deltaPosS(first.pos, shiftedPos, C);
        expect(Math.abs(dS)).toBeCloseTo(12, 4);
      }
    }
  });

  it('produces ribs, plates, patches, scars, radiators, rim-roots, spill-pipes, and Option B window frames', () => {
    const ctx = SMALL_CTX;
    const seenMaterials = new Set<string>();
    const seenFeatures = new Set<string>();

    // Scan across 6 sectors for notable hull survey features.
    for (let i = 0; i < 6; i++) {
      const feats = hullFeaturesInSector(ctx, i);
      for (const f of feats) {
        seenFeatures.add(f.kind);
        const surf = hullSurface(ctx, f.pos, 'fine');
        seenMaterials.add(surf.material);
        expect(surf.heightM).toBeLessThan(foundationHeightAt(ctx, f.pos.ts0, f.pos.s, f.pos.u));
        if (f.kind === 'rim-root') {
          expect(Math.abs(f.pos.u)).toBeGreaterThanOrEqual(
            ctx.halfWidthM * HULL_RIM_ROOT_START_FRAC - 1,
          );
        }
        if (f.kind === 'spill-pipe') {
          // Spill pipes strictly vent from deep seas above.
          expect(heightAt(ctx, f.pos.ts0, f.pos.s, f.pos.u)).toBeLessThan(ctx.waterLevelM - 1.5);
        }
      }
    }

    // Sample a fine grid offsetting off exact 64 m rib lines so deck plates, ribs, and rim roots are all sampled.
    for (let ix = 0; ix < 64; ix++) {
      for (let iu = -6; iu <= 6; iu++) {
        const u = (iu / 6) * ctx.halfWidthM * 0.96 + (iu === 6 || iu === -6 ? 0 : 19);
        const s = hullSurface(ctx, { ts0: ix * 4, s: (ix % 4) * 16 + 17, u, h: 0 }, 'fine');
        seenMaterials.add(s.material);
        expect(HULL_MATERIALS).toContain(s.material);
        expect(s.roughness).toBeGreaterThanOrEqual(0);
        expect(s.roughness).toBeLessThanOrEqual(1);
        expect(s.grip).toBeGreaterThanOrEqual(0);
        expect(s.grip).toBeLessThanOrEqual(1);
        expect(s.emissive).toBeGreaterThanOrEqual(0);
        expect(s.emissive).toBeLessThanOrEqual(1);
      }
    }

    expect(seenMaterials.has('plate')).toBe(true);
    expect(seenMaterials.has('rib')).toBe(true);
    expect(seenMaterials.has('rim-root')).toBe(true);
    expect(seenFeatures.has('hatch')).toBe(true);
    expect(seenFeatures.has('impact-scar')).toBe(true);
    expect(seenFeatures.has('radiator-field')).toBe(true);
    expect(seenFeatures.has('rim-root')).toBe(true);
    expect(seenFeatures.has('spill-pipe')).toBe(true);
    expect(seenFeatures.has('patch-bay')).toBe(true);

    // Nearby feature query returns sorted features within radius.
    const nearFeats = hullFeaturesNear(ctx, { ts0: 16, s: 0, u: 0, h: 0 }, 32_000);
    expect(nearFeats.length).toBeGreaterThan(0);

    // O'Neill Option B glass strips classify honestly as 'window-frame'.
    const oneillCtx = ONEILL_CTX;
    let foundWindow = false;
    for (let k = 0; k < 24; k++) {
      const ts0 = Math.floor((k / 24) * oneillCtx.tilesAround0);
      if (isCavePosInOneillWindow(oneillCtx.spec, ts0, 0, 0)) {
        const wSample = hullSurface(oneillCtx, { ts0, s: 0, u: 0, h: 0 }, 'fine');
        expect(wSample.material).toBe('window-frame');
        foundWindow = true;
        break;
      }
    }
    expect(foundWindow).toBe(true);
  });

  it('matches zero-alloc hullSurfaceInto, guards non-finite inputs, and stays well inside CPU budget', async () => {
    const ctx = SMALL_CTX;
    const scratch = createHullSurfaceSample();
    const pos: RingPos = { ts0: 24, s: 17.5, u: 768, h: 0 };

    hullSurfaceInto(ctx, pos, 'fine', scratch);
    expect({ ...scratch }).toEqual(hullSurface(ctx, pos, 'fine'));

    // Non-finite inputs never produce NaN.
    hullSurfaceInto(
      ctx,
      { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NaN, h: Number.NaN },
      'fine',
      scratch,
    );
    expect(Number.isFinite(scratch.heightM)).toBe(true);
    expect(Number.isFinite(scratch.normalH)).toBe(true);

    // Budget: 1,024 fine surface samples (32x32 hull tile) < 5 ms real (Rule-9 10x CI cap).
    const m = await measureBudget(
      () => {
        for (let y = 0; y < 32; y++) {
          for (let x = 0; x < 32; x++) {
            hullSurfaceInto(
              ctx,
              { ts0: 16 + (x >> 2), s: (x & 3) * 16 + 7, u: y * 16 + 7, h: 0 },
              'fine',
              scratch,
            );
          }
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );
    console.log(
      `[worldgen-hull] hullSurfaceInto(1024 fine): normalised=${m.normalisedMs.toFixed(2)} ms (raw=${m.ms.toFixed(2)} ms, budget=5 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(5 * 10);
  });
});
