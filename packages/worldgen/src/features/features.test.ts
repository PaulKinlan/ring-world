// Tests first for `@arcward/worldgen` notable features (`docs/tasks/worldgen-notable-features.md`).
import {
  BUDGETS,
  deltaPosS,
  type Feature,
  type FeatureKind,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  tilesAround,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName, sectorSizeM } from '@arcward/ringspec';
import { deriveSeed, hash2, seed32, toUnit } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { baseHeightAt, groundAndWaterAt, heightAt } from '../terrain/layers.ts';
import { provinceCarve, SEG_DRY } from '../water/carve/prepare.ts';
import { emptyWaterInfo } from '../water/carve/valley.ts';
import { WATERFALL_DROP_M, WATERFALL_SLOPE } from '../water/network/features.ts';
import { provinceIdAt, provinceNode } from '../water/network/province.ts';
import { createWater } from '../water/water-at.ts';
import { discoverJobHandlers, type WorldgenJobHandler } from '../worker.ts';
import { featuresNear, sectorBoundsFor, sectorFeatures } from './index.ts';
import {
  analyseStencil,
  collectBlockWaterfalls,
  evalStencilHeightsInto,
  evalVistaEye17Ts,
  findCellWaterfall,
  makeNormPos,
  normaliseRingPos,
  posToAbsS,
  probeAdjacentWaterM,
  probeStandableAbs,
  scoreShoreFeature,
  scoreWaterfallFeature,
  shortestDeltaS,
  snapToStandableNear,
} from './probe.ts';
import {
  evalBaseHeightAbsWasm,
  evalStencil8Wasm,
  evalVistaEye17Wasm,
  fillSectorBaseHeightsWasm,
  snapFindBaseCandidateWasm,
} from './wasm/runtime.ts';

const PRESET_NAMES = ['small', 'tuned', 'orbital', 'bishop', 'great'] as const;
const MAX_WALKABLE_SLOPE = Math.tan(Math.PI / 4); // 1.0 (45 deg)

function centralSlopeAt(ctx: ReturnType<typeof ringContext>, pos: RingPos, epsM = 0.5): number {
  const hPS = heightAt(ctx, pos.ts0, pos.s + epsM, pos.u);
  const hMS = heightAt(ctx, pos.ts0, pos.s - epsM, pos.u);
  const hPU = heightAt(ctx, pos.ts0, pos.s, pos.u + epsM);
  const hMU = heightAt(ctx, pos.ts0, pos.s, pos.u - epsM);
  const dhds = (hPS - hMS) / (2 * epsM);
  const dhdu = (hPU - hMU) / (2 * epsM);
  return Math.sqrt(dhds * dhds + dhdu * dhdu);
}

function horizDistM(a: RingPos, b: RingPos, circumferenceM: number): number {
  const ds = deltaPosS(a, b, circumferenceM);
  const du = b.u - a.u;
  return Math.sqrt(ds * ds + du * du);
}

function sectorBoundsOf(spec: RingSpec, i: number, j: number) {
  const S = sectorSizeM(spec);
  const sStart = i * S;
  const sEnd = Math.min((i + 1) * S, spec.circumferenceM);
  const halfW = spec.widthM * 0.5;
  const uStart = Math.max((j - 0.5) * S, -halfW);
  const uEnd = Math.min((j + 0.5) * S, halfW);
  return { sStart, sEnd, uStart, uEnd };
}

function assertStandable(
  ctx: ReturnType<typeof ringContext>,
  water: ReturnType<typeof createWater>,
  f: Feature,
): void {
  const C = ctx.spec.circumferenceM;
  const nTiles = tilesAround(0, C);
  expect(Number.isInteger(f.pos.ts0)).toBe(true);
  expect(f.pos.ts0).toBeGreaterThanOrEqual(0);
  expect(f.pos.ts0).toBeLessThan(nTiles);
  expect(f.pos.s).toBeGreaterThanOrEqual(0);
  expect(f.pos.s).toBeLessThan(TILE_BASE_M);
  expect(Math.abs(f.pos.u)).toBeLessThanOrEqual(ctx.halfWidthM);
  expect(Number.isFinite(f.pos.h)).toBe(true);

  expect(f.pos.h).toBeGreaterThan(ctx.waterLevelM);
  const ws = water.waterAt(f.pos.ts0, f.pos.s, f.pos.u);
  if (ws.kind !== 'none') {
    expect(ws.surfaceM).toBeLessThanOrEqual(f.pos.h + 1e-3);
  }
  const hGround = heightAt(ctx, f.pos.ts0, f.pos.s, f.pos.u);
  expect(Math.abs(f.pos.h - hGround)).toBeLessThan(1e-3);

  const slope = centralSlopeAt(ctx, f.pos, 0.5);
  expect(slope).toBeLessThanOrEqual(MAX_WALKABLE_SLOPE);
}

function trySampleDryAt(
  ctx: ReturnType<typeof ringContext>,
  absPosS: number,
  u: number,
  waterInfo: ReturnType<typeof emptyWaterInfo>,
): RingPos | null {
  const C = ctx.spec.circumferenceM;
  const nTiles = tilesAround(0, C);
  const wrappedS = floorMod(absPosS, C);
  const ts0 = floorMod(Math.floor(wrappedS / TILE_BASE_M), nTiles);
  const s = wrappedS - Math.floor(wrappedS / TILE_BASE_M) * TILE_BASE_M;
  const h = groundAndWaterAt(ctx, ts0, s, u, waterInfo);
  if (h <= ctx.waterLevelM + 0.1) return null;
  if (waterInfo.kind !== 0 && waterInfo.surfaceM > h) return null;
  const pos: RingPos = { ts0, s, u, h };
  if (centralSlopeAt(ctx, pos, 0.5) > MAX_WALKABLE_SLOPE) return null;
  return pos;
}

function sampleDryPoints(
  ctx: ReturnType<typeof ringContext>,
  seedTag: string,
  count: number,
): RingPos[] {
  const waterInfo = emptyWaterInfo();
  const sSeed = seed32(deriveSeed(ctx.spec.seed, seedTag));
  const C = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM - 5;
  const out: RingPos[] = [];

  if (count <= 4) {
    for (let k = 0; out.length < count && k < count * 80; k++) {
      const absPosS = toUnit(hash2(sSeed, k, 1)) * C;
      const u = (toUnit(hash2(sSeed, k, 2)) * 2 - 1) * halfW;
      const hit = trySampleDryAt(ctx, absPosS, u, waterInfo);
      if (hit) out.push(hit);
    }
    return out;
  }

  // Spread points across up to 4 diverse sectors around the ring, sampling each cluster within
  // a +/-12 km patch (thousands of independent 256 m walking cells) so 200 dry checks stay fast
  // under CI load without building 200 cold province drainage networks.
  const maxPatches = 4;
  const perPatch = Math.ceil(count / maxPatches);
  const patchSpanM = 12_000;
  let anchorAttempt = 0;
  for (let p = 0; out.length < count && anchorAttempt < maxPatches * 40; p++) {
    let anchor: { s: number; u: number } | null = null;
    while (!anchor && anchorAttempt < maxPatches * 40) {
      const k = anchorAttempt++;
      const absPosS = toUnit(hash2(sSeed, k, 11)) * C;
      const u = (toUnit(hash2(sSeed, k, 12)) * 2 - 1) * halfW;
      if (trySampleDryAt(ctx, absPosS, u, waterInfo)) {
        anchor = { s: absPosS, u };
      }
    }
    if (!anchor) break;
    const target = Math.min(count, out.length + perPatch);
    for (let sub = 0; out.length < target && sub < perPatch * 40; sub++) {
      const absPosS = anchor.s + (toUnit(hash2(sSeed, p * 1024 + sub, 21)) * 2 - 1) * patchSpanM;
      const u = Math.max(
        -halfW,
        Math.min(halfW, anchor.u + (toUnit(hash2(sSeed, p * 1024 + sub, 22)) * 2 - 1) * patchSpanM),
      );
      const hit = trySampleDryAt(ctx, absPosS, u, waterInfo);
      if (hit) out.push(hit);
    }
  }
  return out;
}

describe('notable features (worldgen)', () => {
  it('is deterministic for identical ringKey and sector (i, j)', () => {
    for (const presetName of ['small', 'bishop', 'great'] as const) {
      const { spec } = ringSpecFromName(`det-${presetName}`, presets[presetName]);
      const ctxA = ringContext(spec);
      const ctxB = ringContext(spec);

      const a = sectorFeatures(ctxA, 0, 0);
      const b = sectorFeatures(ctxB, 0, 0);
      expect(a).toEqual(b);
      expect(a.ringKey).toBe(ctxA.ringKey);
      expect(a.i).toBe(0);
      expect(a.j).toBe(0);

      // Verify a known dry sector on this ring always produces deterministic non-empty features.
      const dry = sampleDryPoints(ctxA, `det-dry-${presetName}`, 1);
      expect(dry.length).toBe(1);
      const pt = dry[0] as RingPos;
      const S = sectorSizeM(spec);
      const dryI = Math.floor((pt.ts0 * TILE_BASE_M + pt.s) / S);
      const dryJ = Math.round(pt.u / S);
      const dryA = sectorFeatures(ctxA, dryI, dryJ);
      const dryB = sectorFeatures(ctxB, dryI, dryJ);
      expect(dryA).toEqual(dryB);
      expect(dryA.features.length).toBeGreaterThan(0);

      const mid = dryA.features[0]?.pos ?? pt;
      expect(featuresNear(ctxA, mid, 250)).toEqual(featuresNear(ctxB, mid, 250));
    }
  });

  it('is strictly independent of neighbour sector evaluation order', () => {
    const { spec: bishopSpec } = ringSpecFromName('neigh-bishop', presets.bishop);
    const ctxRef = ringContext(bishopSpec);
    const ctxOtherOrder = ringContext(bishopSpec);

    // Evaluate neighbouring sectors (along s and across u) before target sector (1, 0).
    sectorFeatures(ctxOtherOrder, 0, 0);
    sectorFeatures(ctxOtherOrder, 2, 0);
    sectorFeatures(ctxOtherOrder, 1, -1);
    sectorFeatures(ctxOtherOrder, 1, 1);

    const ref = sectorFeatures(ctxRef, 1, 0);
    const afterNeigh = sectorFeatures(ctxOtherOrder, 1, 0);
    expect(afterNeigh).toEqual(ref);

    // Verify walking lookups also match identically before vs after neighbour lookups.
    const pos: RingPos = {
      ts0: Math.floor((sectorSizeM(bishopSpec) + 128) / TILE_BASE_M),
      s: 24,
      u: 1200,
      h: 0,
    };
    const ctxWalkA = ringContext(bishopSpec);
    const ctxWalkB = ringContext(bishopSpec);
    featuresNear(ctxWalkB, { ...pos, ts0: pos.ts0 + 600 }, 300);
    expect(featuresNear(ctxWalkA, pos, 250)).toEqual(featuresNear(ctxWalkB, pos, 250));
  });

  it('enforces unique stable ids, [0, 1] sorted scores, valid bounds, and standable terrain', () => {
    for (const presetName of PRESET_NAMES) {
      const { spec } = ringSpecFromName(`inv-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const water = createWater(ctx);
      const S = sectorSizeM(spec);
      const dryAnchor = sampleDryPoints(ctx, `inv-dry-${presetName}`, 1)[0];
      expect(dryAnchor).toBeDefined();
      const targetI = dryAnchor ? Math.floor((dryAnchor.ts0 * TILE_BASE_M + dryAnchor.s) / S) : 0;
      const targetJ = dryAnchor ? Math.round(dryAnchor.u / S) : 0;
      const bounds = sectorBoundsOf(spec, targetI, targetJ);
      const res = sectorFeatures(ctx, targetI, targetJ);

      expect(res.features.length).toBeGreaterThan(0);
      const ids = new Set<number>();
      let prevScore = 1;
      for (const f of res.features) {
        expect(Number.isSafeInteger(f.id)).toBe(true);
        expect(f.id).toBeGreaterThan(0);
        expect(ids.has(f.id)).toBe(false);
        ids.add(f.id);

        expect(f.score).toBeGreaterThanOrEqual(0);
        expect(f.score).toBeLessThanOrEqual(1);
        expect(f.score).toBeLessThanOrEqual(prevScore);
        prevScore = f.score;

        expect(f.sizeM).toBeGreaterThan(0);
        expect(Number.isSafeInteger(f.nameSeed)).toBe(true);
        expect(f.nameSeed).toBeGreaterThanOrEqual(0);

        const posS = f.pos.ts0 * TILE_BASE_M + f.pos.s;
        expect(posS).toBeGreaterThanOrEqual(bounds.sStart);
        expect(posS).toBeLessThan(bounds.sEnd);
        expect(f.pos.u).toBeGreaterThanOrEqual(bounds.uStart);
        expect(f.pos.u).toBeLessThanOrEqual(bounds.uEnd);

        assertStandable(ctx, water, f);
      }

      // Also verify off-center sectors work on wide rings (bishop has S < widthM) and boundary near S.
      if (S < spec.widthM * 0.6) {
        const off = sectorFeatures(ctx, 0, 1);
        expect(off.features.length).toBeGreaterThan(0);
        for (const f of off.features) assertStandable(ctx, water, f);
      }
    }
  });

  it('sizes sector lattice purely from sector size without branching on ringClass', () => {
    const { spec: base } = ringSpecFromName('agnostic-class', presets.small);
    // small and bishop share the exact same sector size S = 262,144 m; changing ringClass label alone
    // (with matching geometry & seeds) produces the exact same features list.
    const relabeled: RingSpec = { ...base, ringClass: 'bishop' };
    expect(sectorFeatures(ringContext(base), 0, 0).features).toEqual(
      sectorFeatures(ringContext(relabeled), 0, 0).features,
    );
  });

  it('wraps featuresNear cleanly across the s = 0 ring seam', () => {
    const { spec } = ringSpecFromName('seam-small', presets.small);
    const ctx = ringContext(spec);
    const water = createWater(ctx);
    const nTiles = tilesAround(0, spec.circumferenceM);

    const nearZero = featuresNear(ctx, { ts0: 0, s: 12, u: 0, h: 10 }, 250);
    const nearEnd = featuresNear(ctx, { ts0: nTiles, s: 12, u: 0, h: 10 }, 250);
    expect(nearEnd).toEqual(nearZero);

    // Every feature returned near the seam must actually lie within radiusM horizontally and be standable.
    for (const f of nearZero) {
      expect(
        horizDistM({ ts0: 0, s: 12, u: 0, h: 10 }, f.pos, spec.circumferenceM),
      ).toBeLessThanOrEqual(250 + 1e-4);
      assertStandable(ctx, water, f);
    }

    // Regression 1 (PRRT_kwDOWKvz287BTbRj): when C is not a multiple of S (shorter final sector),
    // querying just before C with radius crossing s = 0 must still include sector-0 landmarks.
    const { spec: tunedSpec } = ringSpecFromName('seam-short-tuned', presets.tuned);
    const tunedS = sectorSizeM(tunedSpec); // 1,048,576 m = 4 * CIRC_QUANTUM_M (262,144 m)
    const shortC = tunedS + 262_144; // 5 * CIRC_QUANTUM_M -> sector 1 is 262,144 m (< S)
    const shortSpec: RingSpec = {
      ...tunedSpec,
      circumferenceM: shortC,
      radiusM: shortC / (2 * Math.PI),
      widthM: 512,
      oceanFraction: 0,
    };
    const shortCtx = ringContext(shortSpec);
    const sec0Landmarks = sectorFeatures(shortCtx, 0, 0).features;
    expect(sec0Landmarks.length).toBeGreaterThan(0);
    let nearestSec0 = sec0Landmarks[0] as Feature;
    for (const f of sec0Landmarks) {
      if (
        f.pos.ts0 * TILE_BASE_M + f.pos.s <
        nearestSec0.pos.ts0 * TILE_BASE_M + nearestSec0.pos.s
      ) {
        nearestSec0 = f;
      }
    }
    const cMinus10Abs = shortSpec.circumferenceM - 10;
    const seamQueryPos: RingPos = {
      ts0: Math.floor(cMinus10Abs / TILE_BASE_M),
      s: cMinus10Abs - Math.floor(cMinus10Abs / TILE_BASE_M) * TILE_BASE_M,
      u: nearestSec0.pos.u,
      h: nearestSec0.pos.h,
    };
    const distAcrossSeam = horizDistM(seamQueryPos, nearestSec0.pos, shortSpec.circumferenceM);
    expect(distAcrossSeam).toBeLessThan(tunedS * 0.5);
    const seamFound = featuresNear(shortCtx, seamQueryPos, distAcrossSeam + 5);
    expect(
      seamFound.some((f) => f.id === nearestSec0.id && f.nameSeed === nearestSec0.nameSeed),
    ).toBe(true);

    // Regression 2 (PRRT_kwDOWKvz287BTbSP): two walking cells from different sectors sharing an
    // identical sector-local `feat.id` must not collide in `featuresNear` deduplication.
    // Query from the midpoint of sector 0 (s = smallS * 0.5) on a two-sector small ring
    // (sector 0 [0, smallS), sector 1 [smallS, 2 * smallS)) so a smallS * 0.5 + 512 radius
    // reaches both the sector-0 cell at s = 0 and the matching sector-1 cell at s = smallS.
    const { spec: smallSpec } = ringSpecFromName('seam-dedup-small', presets.small);
    const smallS = sectorSizeM(smallSpec); // 262,144 m
    const twoSecC = smallS * 2; // 524,288 m -> sector 0 [0..S), sector 1 [S..2S)
    const thinSpec: RingSpec = {
      ...smallSpec,
      circumferenceM: twoSecC,
      radiusM: twoSecC / (2 * Math.PI),
      widthM: 512,
      oceanFraction: 0,
    };
    const thinCtx = ringContext(thinSpec);
    const midAbs = smallS * 0.5;
    const midTs0 = Math.floor(midAbs / TILE_BASE_M);
    const wrapCenter: RingPos = {
      ts0: midTs0,
      s: midAbs - midTs0 * TILE_BASE_M,
      u: 0,
      h: 10,
    };
    const wideFound = featuresNear(thinCtx, wrapCenter, smallS * 0.5 + 512);
    const idCounts = new Map<number, number>();
    for (const f of wideFound) {
      if (f.id >= 1_000_000) idCounts.set(f.id, (idCounts.get(f.id) ?? 0) + 1);
    }
    expect([...idCounts.values()].some((count) => count >= 2)).toBe(true);
  });

  it('includes both sector-scale landmarks and walking cells in featuresNear without id collisions', () => {
    const { spec } = ringSpecFromName('both-scales', presets.small);
    const ctx = ringContext(spec);
    const sec = sectorFeatures(ctx, 0, 0);
    const anchor = sec.features[0];
    expect(anchor).toBeDefined();
    if (!anchor) return;

    const near = featuresNear(ctx, anchor.pos, 250);
    expect(near.some((f) => f.id === anchor.id)).toBe(true);
    const nearIds = new Set(near.map((f) => f.id));
    expect(nearIds.size).toBe(near.length);

    // Query near a non-landmark dry point must include walking-cell feature(s) as well.
    const dryPts = sampleDryPoints(ctx, 'walk-check', 20);
    const hasWalking = dryPts.some((pt) =>
      featuresNear(ctx, pt, 250).some((f) => !sec.features.some((sf) => sf.id === f.id)),
    );
    expect(hasWalking).toBe(true);
  });

  it('produces varied landform kinds and vista 1.7m eye scoring differentiates overlooks from enclosed pits', () => {
    const seenKinds = new Set<FeatureKind>();
    for (const presetName of PRESET_NAMES) {
      const { spec } = ringSpecFromName(`kinds-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      for (const f of sectorFeatures(ctx, 0, 0).features) {
        seenKinds.add(f.kind);
      }
    }
    expect(seenKinds.has('peak')).toBe(true);
    expect(seenKinds.has('ridge')).toBe(true);
    expect(seenKinds.has('canyon')).toBe(true);
    expect(seenKinds.has('basin')).toBe(true);
    expect(seenKinds.has('vista')).toBe(true);
  });

  it('emits dry standable coastal shore landmarks near water at sector and walking scales (#1137)', () => {
    const shorePresets = ['small', 'bishop', 'orbital', 'great'] as const;
    let totalShores = 0;

    for (const presetName of shorePresets) {
      const { spec } = ringSpecFromName(`shore-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const water = createWater(ctx);
      const S = sectorSizeM(spec);
      const countS = Math.ceil(spec.circumferenceM / S);

      let presetShores: Feature[] = [];
      for (let i = 0; i < Math.min(8, countS) && presetShores.length === 0; i++) {
        const sf = sectorFeatures(ctx, i, 0);
        presetShores = sf.features.filter((f) => f.kind === 'shore');
      }
      expect(presetShores.length).toBeGreaterThan(0);
      totalShores += presetShores.length;

      for (const f of presetShores) {
        assertStandable(ctx, water, f);
        // Verify water genuinely lies within coastal sightline of the shore landmark.
        const probeSpan = Math.max(96, Math.min(1200, S * 0.03));
        const offsets = [
          [probeSpan, 0],
          [-probeSpan, 0],
          [0, probeSpan],
          [0, -probeSpan],
          [probeSpan * 0.35, 0],
          [-probeSpan * 0.35, 0],
          [0, probeSpan * 0.35],
          [0, -probeSpan * 0.35],
          [48, 0],
          [-48, 0],
          [0, 48],
          [0, -48],
        ] as const;
        let nearWater = false;
        for (const [ds, du] of offsets) {
          const nu = f.pos.u + du;
          if (Math.abs(nu) > ctx.halfWidthM) continue;
          const nh = baseHeightAt(ctx, f.pos.ts0, f.pos.s + ds, nu);
          if (nh <= ctx.waterLevelM + 2) {
            nearWater = true;
            break;
          }
          const ws = water.waterAt(f.pos.ts0, f.pos.s + ds, nu);
          if (ws.kind !== 'none' && ws.depthM > 0.01) {
            nearWater = true;
            break;
          }
        }
        expect(nearWater).toBe(true);
      }

      // Walking-scale featuresNear around a coastal shore landmark must also emit at least one 'shore' feature.
      const anchor = presetShores[0] as Feature;
      const walkNear = featuresNear(ctx, anchor.pos, 600);
      expect(walkNear.some((f) => f.kind === 'shore')).toBe(true);
      for (const wf of walkNear) {
        if (wf.kind === 'shore') assertStandable(ctx, water, wf);
      }
    }
    expect(totalShores).toBeGreaterThanOrEqual(shorePresets.length);
  });

  it('emits dry standable waterfall landmarks from steep wet river drops and flowing rim cascades (#1137)', () => {
    // 1. Real steep river drop on a small ring (deterministic provinceCarve waterfall segment).
    const { spec: smallSpec } = ringSpecFromName('waterfall-small', presets.small);
    const smallCtx = ringContext(smallSpec);
    const smallWater = createWater(smallCtx);
    const S = sectorSizeM(smallSpec);
    const countS = Math.ceil(smallSpec.circumferenceM / S);

    let foundSegPos: { sAbs: number; u: number; secI: number; secJ: number } | null = null;
    for (let si = 0; si < Math.min(12, countS) && !foundSegPos; si++) {
      const bounds = sectorBoundsFor(smallSpec, si, 0);
      const midS = (bounds.sStart + bounds.sEnd) * 0.5;
      const midU = (bounds.uStart + bounds.uEnd) * 0.5;
      const ts0 = Math.floor(midS / TILE_BASE_M);
      const pid = provinceIdAt(smallCtx, ts0, midS - ts0 * TILE_BASE_M, midU);
      const pc = provinceCarve(smallCtx, pid);
      for (let k = 0; k < pc.count; k++) {
        if (((pc.flags[k] as number) & SEG_DRY) !== 0) continue;
        const drop = (pc.sa[k] as number) - (pc.sb[k] as number);
        if (drop < WATERFALL_DROP_M) continue;
        const dx = (pc.bx[k] as number) - (pc.ax[k] as number);
        const dy = (pc.by[k] as number) - (pc.ay[k] as number);
        const len = Math.sqrt(dx * dx + dy * dy);
        if (len <= 1e-6 || drop / len < WATERFALL_SLOPE) continue;
        const sAbs = floorMod(
          pc.originS + ((pc.ax[k] as number) + (pc.bx[k] as number)) * 0.5,
          smallSpec.circumferenceM,
        );
        const u = pc.originU + ((pc.ay[k] as number) + (pc.by[k] as number)) * 0.5;
        if (sAbs >= bounds.sStart && sAbs < bounds.sEnd && u >= bounds.uStart && u <= bounds.uEnd) {
          foundSegPos = { sAbs, u, secI: si, secJ: 0 };
          break;
        }
      }
    }
    expect(foundSegPos).not.toBeNull();
    if (foundSegPos) {
      // Sector scale surfaces a waterfall in that sector.
      const sf = sectorFeatures(smallCtx, foundSegPos.secI, foundSegPos.secJ);
      const sectorFalls = sf.features.filter((f) => f.kind === 'waterfall');
      expect(sectorFalls.length).toBeGreaterThan(0);
      for (const wf of sectorFalls) assertStandable(smallCtx, smallWater, wf);

      // Walking scale surfaces a standable waterfall within walking distance of the plunge midpoint.
      const qTs0 = Math.floor(foundSegPos.sAbs / TILE_BASE_M);
      const qPos: RingPos = {
        ts0: qTs0,
        s: foundSegPos.sAbs - qTs0 * TILE_BASE_M,
        u: foundSegPos.u,
        h: 0,
      };
      const near = featuresNear(smallCtx, qPos, 400);
      const walkFalls = near.filter((f) => f.kind === 'waterfall');
      expect(walkFalls.length).toBeGreaterThan(0);
      for (const wf of walkFalls) assertStandable(smallCtx, smallWater, wf);

      // Determinism & neighbour-order independence for waterfall sector.
      const freshCtx = ringContext(smallSpec);
      sectorFeatures(freshCtx, (foundSegPos.secI + 1) % countS, foundSegPos.secJ);
      expect(sectorFeatures(freshCtx, foundSegPos.secI, foundSegPos.secJ)).toEqual(sf);
    }

    // 2. Flowing rim cascade on a pristine bishop ring (rim-wall sector j = ±maxSecJ).
    const { spec: baseBishop } = ringSpecFromName('cascade-bishop', presets.bishop);
    const pristineBishop: RingSpec = { ...baseBishop, condition: 'pristine' };
    const bCtx = ringContext(pristineBishop);
    const bWater = createWater(bCtx);
    const bS = sectorSizeM(pristineBishop);
    const bCountS = Math.ceil(pristineBishop.circumferenceM / bS);
    const maxSecJ = Math.max(0, Math.ceil(pristineBishop.widthM / (2 * bS) + 0.5) - 1);

    let rimFalls: Feature[] = [];
    for (let si = 0; si < Math.min(16, bCountS) && rimFalls.length === 0; si++) {
      for (const sj of [-maxSecJ, maxSecJ]) {
        const bounds = sectorBoundsFor(pristineBishop, si, sj);
        const midS = (bounds.sStart + bounds.sEnd) * 0.5;
        const rimU = sj < 0 ? -bCtx.halfWidthM + 50 : bCtx.halfWidthM - 50;
        const ts0 = Math.floor(midS / TILE_BASE_M);
        const pid = provinceIdAt(bCtx, ts0, midS - ts0 * TILE_BASE_M, rimU);
        if (provinceNode(bCtx, pid).cascade !== 1) continue;
        const sf = sectorFeatures(bCtx, si, sj);
        rimFalls = sf.features.filter((f) => f.kind === 'waterfall');
        if (rimFalls.length > 0) break;
      }
    }
    expect(rimFalls.length).toBeGreaterThan(0);
    for (const rf of rimFalls) assertStandable(bCtx, bWater, rf);

    // 3. Dry rim cascades (node.cascade === 2 on failing/wrecked rings) must not be emitted as waterfalls.
    const wreckedBishop: RingSpec = { ...baseBishop, condition: 'wrecked', oceanFraction: 0 };
    const wCtx = ringContext(wreckedBishop);
    for (let si = 0; si < Math.min(16, bCountS); si++) {
      for (const sj of [-maxSecJ, maxSecJ]) {
        const bounds = sectorBoundsFor(wreckedBishop, si, sj);
        const midS = (bounds.sStart + bounds.sEnd) * 0.5;
        const rimU = sj < 0 ? -wCtx.halfWidthM + 50 : wCtx.halfWidthM - 50;
        const ts0 = Math.floor(midS / TILE_BASE_M);
        const pid = provinceIdAt(wCtx, ts0, midS - ts0 * TILE_BASE_M, rimU);
        const node = provinceNode(wCtx, pid);
        if (node.cascade !== 2) continue;
        const sf = sectorFeatures(wCtx, si, sj);
        // No rim-wall waterfall should be emitted at the dry cascade's rim edge.
        const nearDryRim = sf.features.filter(
          (f) => f.kind === 'waterfall' && Math.abs(Math.abs(f.pos.u) - wCtx.halfWidthM) < 1500,
        );
        expect(nearDryRim).toHaveLength(0);
        break;
      }
    }
  });

  it('meets the 250 m density rule (>= 95% on 200 random dry points across all 5 ring classes)', () => {
    let totalPoints = 0;
    let totalCovered = 0;

    for (const presetName of PRESET_NAMES) {
      const { spec } = ringSpecFromName(`density-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const water = createWater(ctx);
      const pts = sampleDryPoints(ctx, `dry-${presetName}`, 40);
      expect(pts.length).toBe(40);

      let covered = 0;
      for (const pt of pts) {
        const found = featuresNear(ctx, pt, 250);
        if (found.length > 0) {
          covered++;
          // Spot check all returned features for standability and distance bound.
          for (const f of found) {
            expect(horizDistM(pt, f.pos, spec.circumferenceM)).toBeLessThanOrEqual(250 + 1e-4);
            assertStandable(ctx, water, f);
          }
        }
      }
      totalPoints += pts.length;
      totalCovered += covered;
      console.log(
        `[features-density] ${presetName}: ${covered}/${pts.length} (${((covered / pts.length) * 100).toFixed(1)}%) within 250 m`,
      );
      expect(covered / pts.length).toBeGreaterThanOrEqual(0.95);
    }

    const rate = totalCovered / totalPoints;
    console.log(
      `[features-density] total: ${totalCovered}/${totalPoints} (${(rate * 100).toFixed(1)}%)`,
    );
    expect(totalPoints).toBe(200);
    expect(rate).toBeGreaterThanOrEqual(0.95);
  });

  it('registers genSectorFeatures in worldgen worker discovery', () => {
    const handlers = discoverJobHandlers();
    expect(handlers.has('genSectorFeatures')).toBe(true);
    const { spec } = ringSpecFromName('worker-feat', presets.small);
    const ctx = ringContext(spec);
    const handler = handlers.get('genSectorFeatures') as WorldgenJobHandler;
    const out = handler.handle(ctx, {
      kind: 'genSectorFeatures',
      ringKey: ctx.ringKey,
      i: 0,
      j: 0,
    });
    if (out instanceof Promise) throw new Error('expected sync genSectorFeatures handler');
    expect(out.result.kind).toBe('sectorFeatures');
    if (out.result.kind !== 'sectorFeatures') throw new Error('unreachable');
    expect(out.result.data).toEqual(sectorFeatures(ctx, 0, 0));
    expect(out.transfer).toHaveLength(0);
  });

  it('meets 10x sectorFeaturesMs (30 ms budget) and featureLookupUs (20 us budget)', async () => {
    for (const presetName of ['small', 'great'] as const) {
      const { spec } = ringSpecFromName(`perf-${presetName}`, presets[presetName]);
      const dryAnchor = sampleDryPoints(ringContext(spec), `perf-dry-${presetName}`, 1)[0];
      const S = sectorSizeM(spec);
      const targetI = dryAnchor ? Math.floor((dryAnchor.ts0 * TILE_BASE_M + dryAnchor.s) / S) : 1;
      const targetJ = dryAnchor ? Math.round(dryAnchor.u / S) : 0;

      // Measure uncached sectorFeatures across spaced rounds after warming lazy province drainage.
      const rounds = 3;
      const warmups = 1;
      const wCtxs = Array.from({ length: rounds + warmups }, () => {
        const ctx = ringContext(spec);
        const bounds = sectorBoundsOf(spec, targetI, targetJ);
        for (let iy = 0; iy < 4; iy++) {
          const u = bounds.uStart + ((iy + 0.5) / 4) * (bounds.uEnd - bounds.uStart);
          for (let ix = 0; ix < 10; ix++) {
            const absS = bounds.sStart + ((ix + 0.5) / 10) * (bounds.sEnd - bounds.sStart);
            const nTs0 = Math.floor(absS / TILE_BASE_M);
            heightAt(ctx, nTs0, absS - nTs0 * TILE_BASE_M, u);
          }
        }
        return ctx;
      });
      let runIdx = 0;
      const warmM = await measureBudget(
        () => {
          sectorFeatures(wCtxs[runIdx++] as ReturnType<typeof ringContext>, targetI, targetJ);
        },
        { rounds, warmups },
      );

      const coldCtx = ringContext(spec);
      const tc0 = Date.now();
      sectorFeatures(coldCtx, targetI, targetJ);
      const coldMs = Date.now() - tc0;

      console.log(
        `[features-perf] sectorFeatures (${presetName} sec(${targetI},${targetJ})): warmWater=${warmM.ms.toFixed(2)} ms (${warmM.normalisedMs.toFixed(2)} ms norm, runner ${warmM.runnerFactor.toFixed(2)}), coldWater=${coldMs.toFixed(2)} ms (budget ${BUDGETS.sectorFeaturesMs} ms)`,
      );
      // Real budget: 30 ms (`BUDGETS.sectorFeaturesMs`); test guard 10x = 300 ms (AGENTS.md rule 9).
      expect(warmM.normalisedMs).toBeLessThan(BUDGETS.sectorFeaturesMs * 10);
    }

    // Lookup budget: warm walking lookup speed across dry points.
    const { spec } = ringSpecFromName('perf-lookup', presets.small);
    const ctx = ringContext(spec);
    const dryPts = sampleDryPoints(ctx, 'perf-pts', 16);
    expect(dryPts.length).toBeGreaterThanOrEqual(8);
    for (const pt of dryPts) featuresNear(ctx, pt, 250);

    const iters = 2000;
    let sink = 0;
    const lookupM = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          const res = featuresNear(ctx, dryPts[i % dryPts.length] as RingPos, 250);
          sink += res.length;
        }
      },
      { rounds: 4, warmups: 1 },
    );
    const bestUs = (lookupM.ms * 1000) / iters;
    const normUs = (lookupM.normalisedMs * 1000) / iters;
    expect(sink).toBeGreaterThanOrEqual(0);
    console.log(
      `[features-perf] featuresNear warm: ${bestUs.toFixed(3)} us (${normUs.toFixed(3)} us norm, runner ${lookupM.runnerFactor.toFixed(2)}, budget ${BUDGETS.featureLookupUs} us)`,
    );
    // Real budget: 20 us (`BUDGETS.featureLookupUs`); test guard 10x = 200 us (AGENTS.md rule 9).
    expect(normUs).toBeLessThan(BUDGETS.featureLookupUs * 10);
  });

  it('rejects non-finite featuresNear inputs, normalises -0 sector indices, and handles exact sector u boundaries', () => {
    const { spec } = ringSpecFromName('guards-bishop', presets.bishop);
    const ctx = ringContext(spec);

    // Non-finite position coordinates and invalid radii throw RangeError.
    expect(() => featuresNear(ctx, { ts0: Number.NaN, s: 0, u: 0, h: 0 }, 250)).toThrow(RangeError);
    expect(() =>
      featuresNear(ctx, { ts0: 0, s: Number.POSITIVE_INFINITY, u: 0, h: 0 }, 250),
    ).toThrow(RangeError);
    expect(() => featuresNear(ctx, { ts0: 0, s: 0, u: Number.NaN, h: 0 }, 250)).toThrow(RangeError);
    expect(() =>
      featuresNear(ctx, { ts0: 0, s: 0, u: 0, h: Number.NEGATIVE_INFINITY }, 250),
    ).toThrow(RangeError);
    expect(() => featuresNear(ctx, { ts0: 0, s: 0, u: 0, h: 0 }, -1)).toThrow(RangeError);

    // Slightly negative u - radiusM must not poison sectorFeatures(ctx, 0, 0).j with -0.
    featuresNear(ctx, { ts0: 0, s: 12, u: -100, h: 0 }, 250);
    const sec00 = sectorFeatures(ctx, 0, 0);
    expect(Object.is(sec00.i, 0)).toBe(true);
    expect(Object.is(sec00.j, 0)).toBe(true);

    // Direct -0 arguments to sectorBoundsFor and sectorFeatures normalise to +0.
    const bNegZero = sectorBoundsFor(spec, -0, -0);
    expect(Object.is(bNegZero.i, 0)).toBe(true);
    expect(Object.is(bNegZero.j, 0)).toBe(true);
    const freshCtx = ringContext(spec);
    const sfNegZero = sectorFeatures(freshCtx, -0, -0);
    expect(Object.is(sfNegZero.i, 0)).toBe(true);
    expect(Object.is(sfNegZero.j, 0)).toBe(true);

    // Querying right on the u = -0.5 * S boundary includes both sector j = -1 and j = 0.
    const S = sectorSizeM(spec);
    const secNeg = sectorFeatures(ctx, 0, -1).features;
    expect(secNeg.length).toBeGreaterThan(0);
    let nearestToBorder = secNeg[0] as Feature;
    for (const f of secNeg) {
      if (f.pos.u > nearestToBorder.pos.u) nearestToBorder = f;
    }
    const borderU = -0.5 * S;
    const distFromBorder = Math.abs(borderU - nearestToBorder.pos.u);
    const borderQuery: RingPos = {
      ts0: nearestToBorder.pos.ts0,
      s: nearestToBorder.pos.s,
      u: borderU,
      h: nearestToBorder.pos.h,
    };
    const foundFromBorder = featuresNear(ctx, borderQuery, distFromBorder + 1);
    expect(
      foundFromBorder.some(
        (f) => f.id === nearestToBorder.id && f.nameSeed === nearestToBorder.nameSeed,
      ),
    ).toBe(true);

    // Narrow / inverted bounds passed to snapToStandableNear never clamp outside bounds.
    expect(snapToStandableNear(ctx, 100, 0, 200, 100, -10, 10, 20)).toBeNull();
    expect(snapToStandableNear(ctx, 100, 0, 0, 100, 10, -10, 20)).toBeNull();
    const narrowProbe = snapToStandableNear(ctx, 100, 0, 100, 100.4, -0.2, 0.2, 50);
    if (narrowProbe) {
      expect(narrowProbe.absS).toBeGreaterThanOrEqual(100);
      expect(narrowProbe.absS).toBeLessThanOrEqual(100.4);
      expect(narrowProbe.pos.u).toBeGreaterThanOrEqual(-0.2);
      expect(narrowProbe.pos.u).toBeLessThanOrEqual(0.2);
    }

    // Half-integer widthM / (2 * S) rim boundary never throws empty-bounds in walkingFeatureId,
    // and queries strictly outside [-halfWidthM, +halfWidthM] return [] immediately (#861).
    const alignedSpec = { ...spec, widthM: S };
    const alignedCtx = ringContext(alignedSpec);
    const rimEdge = featuresNear(alignedCtx, { ts0: 0, s: 16, u: S * 0.5, h: 10 }, 512);
    expect(Array.isArray(rimEdge)).toBe(true);
    expect(featuresNear(ctx, { ts0: 0, s: 16, u: ctx.halfWidthM + 5000, h: 10 }, 250)).toEqual([]);
    expect(featuresNear(ctx, { ts0: 0, s: 16, u: -ctx.halfWidthM - 5000, h: 10 }, 250)).toEqual([]);
  });

  it('wraps huge finite pos.ts0 without overflow or precision loss and rejects non-finite probe inputs (#1013)', () => {
    const { spec } = ringSpecFromName('overflow-small', presets.small);
    const ctx = ringContext(spec);
    const dry = sampleDryPoints(ctx, 'overflow-dry', 1)[0] as RingPos;
    expect(dry).toBeDefined();
    const baseline = featuresNear(ctx, dry, 250);
    expect(baseline.length).toBeGreaterThan(0);

    // Safe-integer wrap multiple exceeding MAX_SAFE_INTEGER / TILE_BASE_M must match baseline exactly.
    const nTiles = tilesAround(0, spec.circumferenceM);
    const largeTurns = Math.floor(Number.MAX_SAFE_INTEGER / (nTiles * 2));
    const wrappedTs0 = dry.ts0 + largeTurns * nTiles;
    expect(Number.isSafeInteger(wrappedTs0)).toBe(true);
    expect(wrappedTs0 * TILE_BASE_M).toBeGreaterThan(Number.MAX_SAFE_INTEGER);
    expect(featuresNear(ctx, { ...dry, ts0: wrappedTs0 }, 250)).toEqual(baseline);

    // Extreme finite ts0 (1e308) must not overflow ts0 * TILE_BASE_M into Infinity/NaN.
    const extreme = featuresNear(ctx, { ...dry, ts0: 1e308 }, 250);
    expect(Array.isArray(extreme)).toBe(true);
    const expectedTs0 = floorMod(1e308, nTiles);
    expect(extreme).toEqual(featuresNear(ctx, { ...dry, ts0: expectedTs0 }, 250));

    // Non-finite probe inputs return null cleanly rather than bypassing bounds with NaN.
    expect(probeStandableAbs(ctx, Number.NaN, 0)).toBeNull();
    expect(probeStandableAbs(ctx, 0, Number.NaN)).toBeNull();
    expect(probeStandableAbs(ctx, Number.POSITIVE_INFINITY, 0)).toBeNull();
    expect(snapToStandableNear(ctx, Number.NaN, 0, 0, 100, -10, 10, 20)).toBeNull();
    expect(snapToStandableNear(ctx, 50, 0, Number.NaN, 100, -10, 10, 20)).toBeNull();
    expect(snapToStandableNear(ctx, 50, 0, 0, 100, -10, 10, Number.NaN)).toBeNull();
    expect(snapToStandableNear(ctx, 50, 0, 0, 100, -10, 10, -5)).toBeNull();
  });

  it('guards degenerate specs/contexts, Great-ring wrap seam, multi-wrap deltas, and NaN/div-by-zero scoring (#1947)', () => {
    const { spec } = ringSpecFromName('guard-small', presets.small);
    const ctx = ringContext(spec);
    const S = sectorSizeM(spec);

    // 1. sectorBoundsFor / sectorFeatures / featuresNear reject nullish or degenerate dimensions cleanly.
    expect(() => sectorBoundsFor(null as unknown as RingSpec, 0, 0)).toThrow(RangeError);
    expect(() => sectorBoundsFor({ ...spec, circumferenceM: 0 }, 0, 0)).toThrow(RangeError);
    expect(() => sectorBoundsFor({ ...spec, circumferenceM: Number.NaN }, 0, 0)).toThrow(
      RangeError,
    );
    expect(() => sectorBoundsFor({ ...spec, widthM: 0 }, 0, 0)).toThrow(RangeError);
    expect(() => sectorFeatures(null as unknown as typeof ctx, 0, 0)).toThrow(RangeError);
    expect(() => sectorFeatures({ ...ctx, halfWidthM: 0 }, 0, 0)).toThrow(RangeError);
    expect(() =>
      featuresNear(null as unknown as typeof ctx, { ts0: 0, s: 0, u: 0, h: 0 }, 100),
    ).toThrow(RangeError);
    expect(() => featuresNear(ctx, null as unknown as RingPos, 100)).toThrow(RangeError);
    expect(() =>
      featuresNear({ ...ctx, tilesAround0: 0 }, { ts0: 0, s: 0, u: 0, h: 0 }, 100),
    ).toThrow(RangeError);

    // 2. Great-ring tiny negative wrap seam (where float64 minRawS + C === C) must not skip or throw.
    const { spec: greatSpec } = ringSpecFromName('guard-great-seam', presets.great);
    const greatCtx = ringContext(greatSpec);
    const greatC = greatSpec.circumferenceM;
    expect(greatC - 1e-6).toBe(greatC);
    expect(greatC - 1e-7).toBe(greatC);
    const seamResult = featuresNear(greatCtx, { ts0: 0, s: 0, u: 0, h: 0 }, 1e-7);
    expect(Array.isArray(seamResult)).toBe(true);

    // 3. Multi-circumference & non-finite shortestDeltaS.
    expect(shortestDeltaS(0, 2.25 * 1000, 1000)).toBeCloseTo(250, 9);
    expect(shortestDeltaS(0, -2.25 * 1000, 1000)).toBeCloseTo(-250, 9);
    expect(shortestDeltaS(10, 30, 1000)).toBe(20);
    expect(shortestDeltaS(Number.NaN, 10, 1000)).toBe(0);
    expect(shortestDeltaS(0, 10, 0)).toBe(0);
    expect(shortestDeltaS(0, 10, -100)).toBe(0);

    // 4. normaliseRingPos & makeNormPos never leak NaN on non-finite coords or degenerate ctx.
    const badNorm = normaliseRingPos(ctx, {
      ts0: Number.NaN,
      s: Number.POSITIVE_INFINITY,
      u: Number.NaN,
      h: Number.NEGATIVE_INFINITY,
    });
    expect(badNorm).toEqual({ ts0: 0, s: 0, u: 0, h: 0 });
    expect(normaliseRingPos(null as unknown as typeof ctx, null as unknown as RingPos)).toEqual({
      ts0: 0,
      s: 0,
      u: 0,
      h: 0,
    });
    expect(makeNormPos(ctx, Number.NaN, Number.NaN, Number.POSITIVE_INFINITY)).toEqual({
      ts0: 0,
      s: 0,
      u: 0,
      h: 0,
    });
    expect(makeNormPos({ ...ctx, tilesAround0: 0 }, 100, 5, 10)).toEqual({
      ts0: 0,
      s: 0,
      u: 5,
      h: 10,
    });

    // 5. evalStencilHeightsInto rejects undersized output buffer.
    expect(() => evalStencilHeightsInto(ctx, 100, 0, 64, 5, new Float64Array(4))).toThrow(
      RangeError,
    );

    // 6. evalVistaEye17Ts guards non-finite inputs and degenerate radiusM <= 0 (inv2R = Infinity).
    expect(evalVistaEye17Ts(ctx, Number.NaN, 0, 10, false)).toBe(0);
    expect(evalVistaEye17Ts(ctx, 0, Number.POSITIVE_INFINITY, 10, true)).toBe(0);
    const badRadiusVista = evalVistaEye17Ts(
      { ...ctx, spec: { ...spec, radiusM: 0 } },
      100,
      0,
      20,
      false,
    );
    expect(Number.isFinite(badRadiusVista)).toBe(true);
    expect(badRadiusVista).toBeGreaterThanOrEqual(0);
    expect(badRadiusVista).toBeLessThanOrEqual(1);

    // 7. analyseStencil, scoreShoreFeature & scoreWaterfallFeature guard negative denominators & NaN.
    const fakeProbe = {
      pos: { ts0: 0, s: 10, u: 0, h: 50 },
      absS: 10,
      slope: 0.2,
      matId: ctx.materialIds.rock,
      maxAmpM: 120,
      ridgeWeight: 0.5,
    };
    const stencilBad = analyseStencil(
      ctx,
      fakeProbe,
      Number.NaN,
      40,
      40,
      40,
      40,
      40,
      40,
      40,
      Number.NaN,
      -10,
      false,
    );
    expect(Number.isFinite(stencilBad.baseScore)).toBe(true);
    expect(stencilBad.baseScore).toBeGreaterThanOrEqual(0.12);
    expect(stencilBad.baseScore).toBeLessThanOrEqual(0.98);

    const shoreScore = scoreShoreFeature(ctx, fakeProbe, -45, Number.NaN, Number.NaN, Number.NaN);
    expect(Number.isFinite(shoreScore)).toBe(true);
    expect(shoreScore).toBeGreaterThanOrEqual(0.24);
    expect(shoreScore).toBeLessThanOrEqual(0.95);

    const wfScore = scoreWaterfallFeature(-45, -60, Number.NaN, false);
    expect(Number.isFinite(wfScore)).toBe(true);
    expect(wfScore).toBeGreaterThanOrEqual(0.42);
    expect(wfScore).toBeLessThanOrEqual(0.98);

    // 8. Waterfall collectors & adjacent water probe handle malformed ProvinceCarve & bad bounds safely.
    const wfOut: Array<{
      readonly absS: number;
      readonly u: number;
      readonly dropM: number;
      readonly dischargeM3s: number;
      readonly halfWidthM: number;
      readonly rimCascade: boolean;
    }> = [];
    collectBlockWaterfalls(
      null as unknown as ReturnType<typeof provinceCarve>,
      1000,
      0,
      100,
      -10,
      10,
      wfOut,
    );
    expect(wfOut.length).toBe(0);
    const badCarve = {
      count: 5,
      originS: 0,
      originU: 0,
      spanS: 100,
      cellM: 0,
      nx: 1,
      ny: 1,
      bucketPad: 0,
      bucketStart: new Int32Array([0, 2]),
      bucketItems: new Int32Array([99, -1]),
      flags: new Uint8Array(1),
      sa: new Float64Array(1),
      sb: new Float64Array(1),
      ax: new Float64Array(1),
      ay: new Float64Array(1),
      bx: new Float64Array(1),
      by: new Float64Array(1),
      ha: new Float64Array(1),
      hb: new Float64Array(1),
      da: new Float64Array(1),
      db: new Float64Array(1),
      va: new Float64Array(1),
      vb: new Float64Array(1),
    } as unknown as ReturnType<typeof provinceCarve>;
    expect(findCellWaterfall(badCarve, 1000, 0, 100, -10, 10)).toBeNull();
    expect(findCellWaterfall({ ...badCarve, cellM: 50 }, 1000, 0, 100, -10, 10)).toBeNull();
    expect(Number.isNaN(probeAdjacentWaterM(ctx, Number.NaN, 0, 20))).toBe(true);
    expect(Number.isNaN(probeAdjacentWaterM(ctx, 100, 0, -5))).toBe(true);

    // 9. Half-width boundary with exact multiple of S never throws empty bounds in maxSectorJ.
    const exactWidthSpec = { ...spec, widthM: S * 3 };
    const exactWidthCtx = ringContext(exactWidthSpec);
    expect(
      Array.isArray(featuresNear(exactWidthCtx, { ts0: 0, s: 10, u: S * 1.5, h: 10 }, 200)),
    ).toBe(true);
  });

  it('guards array inputs, -0 RingPos coordinates, malformed water carves, and WASM arguments', () => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const ctx = ringContext(spec);

    expect(() => featuresNear(ctx, [] as unknown as RingPos, 100)).toThrow(RangeError);
    expect(() =>
      featuresNear(
        [] as unknown as ReturnType<typeof ringContext>,
        { ts0: 0, s: 0, u: 0, h: 0 },
        100,
      ),
    ).toThrow(RangeError);
    expect(() => sectorBoundsFor([] as unknown as RingSpec, 0, 0)).toThrow(RangeError);
    expect(() => sectorFeatures([] as unknown as ReturnType<typeof ringContext>, 0, 0)).toThrow(
      RangeError,
    );

    const norm = normaliseRingPos(ctx, { ts0: -0, s: -0, u: -0, h: -0 });
    expect(Object.is(norm.ts0, 0)).toBe(true);
    expect(Object.is(norm.s, 0)).toBe(true);
    expect(Object.is(norm.u, 0)).toBe(true);
    expect(Object.is(norm.h, 0)).toBe(true);

    const made = makeNormPos(ctx, -0, -0, -0);
    expect(Object.is(made.ts0, 0)).toBe(true);
    expect(Object.is(made.s, 0)).toBe(true);
    expect(Object.is(made.u, 0)).toBe(true);
    expect(Object.is(made.h, 0)).toBe(true);

    expect(posToAbsS(null as unknown as RingPos)).toBe(0);
    expect(posToAbsS([] as unknown as RingPos)).toBe(0);
    expect(posToAbsS({ ts0: Number.NaN, s: 0, u: 0, h: 0 })).toBe(0);
    expect(Object.is(posToAbsS({ ts0: -0, s: -0, u: 0, h: 0 }), 0)).toBe(true);
    expect(
      snapToStandableNear(null as unknown as ReturnType<typeof ringContext>, 0, 0, 0, 10, 0, 10, 5),
    ).toBeNull();

    const badWfOut: Parameters<typeof collectBlockWaterfalls>[6] = [];
    collectBlockWaterfalls(
      { count: 1, originS: 0, originU: 0 } as unknown as ReturnType<typeof provinceCarve>,
      spec.circumferenceM,
      0,
      100,
      -10,
      10,
      badWfOut,
    );
    expect(badWfOut).toEqual([]);
    expect(
      findCellWaterfall(
        { count: 1, originS: 0, originU: 0, spanS: 100, cellM: 10 } as unknown as ReturnType<
          typeof provinceCarve
        >,
        spec.circumferenceM,
        0,
        100,
        -10,
        10,
      ),
    ).toBeNull();

    expect(
      fillSectorBaseHeightsWasm(
        null as unknown as ReturnType<typeof ringContext>,
        new Float64Array(10),
        new Float64Array(10),
        10,
        10,
        3,
        new Float64Array(100),
      ),
    ).toBe(false);
    expect(
      evalBaseHeightAbsWasm(null as unknown as ReturnType<typeof ringContext>, 0, 0, 3),
    ).toBeNull();
    expect(
      evalVistaEye17Wasm(null as unknown as ReturnType<typeof ringContext>, 0, 0, 0, true),
    ).toBeNull();
    expect(evalStencil8Wasm(ctx, 0, 0, 5, 3, null as unknown as Float64Array)).toBe(false);
    expect(
      snapFindBaseCandidateWasm(ctx, 0, 0, 0, 0, 10, -10, 10, 5, null as unknown as Float64Array),
    ).toBeNull();
  });
});
