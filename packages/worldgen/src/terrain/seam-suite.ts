// Shared seam test suite run in both Node and Chromium (task worldgen-terrain step 1).
import {
  childKeys,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_LEVELS,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  type TileData,
  tileEdgeM,
  tilesAround,
  wrapTs,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { Pcg32, seedFromName } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import { heightAt, omittedOctaveBound, sampleCoarse } from './layers.ts';
import { generateTile } from './tile.ts';

function hIndex(col: number, row: number): number {
  return row * TILE_HEIGHT_SAMPLES + col;
}

function mIndex(col: number, row: number): number {
  return row * TILE_MATERIAL_SAMPLES + col;
}

/** Check exact bit-for-bit edge and border overlap between (ts, tu) and (ts+1, tu). */
function assertEastWestSeam(west: TileData, east: TileData): void {
  // Overlapping columns in the 67x67 height grid (border = 1):
  // west col 64, 65 (shared edge), 66  <->  east col 0, 1 (shared edge), 2
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    for (let d = 0; d < 3; d++) {
      const a = west.heights[hIndex(TILE_QUADS + d, row)] as number;
      const b = east.heights[hIndex(d, row)] as number;
      if (!Object.is(a, b)) {
        expect(
          Object.is(a, b),
          `east-west height seam mismatch at row=${row} d=${d}: ${a} vs ${b}`,
        ).toBe(true);
      }
    }
  }
  // Shared edge material vertices: west col 64 <-> east col 0
  for (let row = 0; row < TILE_MATERIAL_SAMPLES; row++) {
    const a = west.material[mIndex(TILE_QUADS, row)] as number;
    const b = east.material[mIndex(0, row)] as number;
    if (a !== b) expect(a, `east-west material seam mismatch at row=${row}`).toBe(b);
  }
}

/** Check exact bit-for-bit edge and border overlap between (ts, tu) and (ts, tu+1). */
function assertSouthNorthSeam(south: TileData, north: TileData): void {
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    for (let d = 0; d < 3; d++) {
      const a = south.heights[hIndex(col, TILE_QUADS + d)] as number;
      const b = north.heights[hIndex(col, d)] as number;
      if (!Object.is(a, b)) {
        expect(
          Object.is(a, b),
          `south-north height seam mismatch at col=${col} d=${d}: ${a} vs ${b}`,
        ).toBe(true);
      }
    }
  }
  for (let col = 0; col < TILE_MATERIAL_SAMPLES; col++) {
    const a = south.material[mIndex(col, TILE_QUADS)] as number;
    const b = north.material[mIndex(col, 0)] as number;
    if (a !== b) expect(a, `south-north material seam mismatch at col=${col}`).toBe(b);
  }
}

/** Sample coordinate (ts0, s, u) of tile vertex (vx, vy) in [0..TILE_QUADS]. */
function vertexCoord(
  ctx: RingContext,
  level: number,
  ts: number,
  tu: number,
  vx: number,
  vy: number,
): { ts0: number; s: number; u: number } {
  const step = 1 << level;
  const tilesPerEdge = 1 << level;
  const offsetM = vx * step;
  const carry = Math.floor(offsetM / TILE_BASE_M);
  const ts0 = wrapTs(ts * tilesPerEdge + carry, 0, ctx.spec.circumferenceM);
  const s = offsetM - carry * TILE_BASE_M;
  const u = (tu * TILE_QUADS + vy) * step;
  return { ts0, s, u };
}

function interiorMean(tile: TileData): number {
  let sum = 0;
  for (let vy = 0; vy <= TILE_QUADS; vy++) {
    for (let vx = 0; vx <= TILE_QUADS; vx++) {
      sum += tile.heights[hIndex(vx + 1, vy + 1)] as number;
    }
  }
  return sum / (TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
}

export function runSeamSuite(envName: string): void {
  const presetNames = Object.keys(presets).sort();

  describe(`terrain seams (${envName})`, () => {
    for (const presetName of presetNames) {
      it(`shares edge and border samples bit for bit across all levels and ts = 0 (${presetName})`, () => {
        const rng = new Pcg32(seedFromName(`worldgen-seam-test-${presetName}`));
        const { spec } = ringSpecFromName(`seam-${presetName}`, presets[presetName]);
        const ctx = ringContext(spec);
        // Anchor one random wrap latitude and one random interior point per preset so levels
        // 0..12 reuse warm cached province drainage networks while still asserting every preset,
        // every level 0..12, the ts = 0 wrap seam, and east-west / south-north neighbor seams.
        const count0 = tilesAround(0, spec.circumferenceM);
        const maxU = spec.widthM * 0.45;
        const wrapU = (rng.nextFloat() * 2 - 1) * maxU;
        const anchorTs0 = Math.floor(rng.nextFloat() * count0);
        const anchorU = (rng.nextFloat() * 2 - 1) * maxU;
        for (let level = 0; level < TILE_LEVELS; level++) {
          const countS = tilesAround(level, spec.circumferenceM);
          const edge = tileEdgeM(level);
          const maxTu = Math.max(0, Math.floor(maxU / edge));
          const clampTu = (raw: number) => Math.max(-maxTu, Math.min(maxTu, raw));

          // 1. Wrap seam across ts = 0 (last tile before wrap vs tile 0).
          const wrapTu = maxTu > 0 ? clampTu(Math.floor(wrapU / edge)) : 0;
          const wrapWest = generateTile(ctx, { level, ts: countS - 1, tu: wrapTu });
          const wrapEast = generateTile(ctx, { level, ts: 0, tu: wrapTu });
          assertEastWestSeam(wrapWest, wrapEast);

          // 2. Random interior east-west and south-north neighbour pairs.
          const ts = Math.floor(anchorTs0 / (1 << level)) % countS;
          const tu = maxTu > 0 ? clampTu(Math.floor(anchorU / edge)) : 0;
          const base = generateTile(ctx, { level, ts, tu });
          const east = generateTile(ctx, {
            level,
            ts: wrapTs(ts + 1, level, spec.circumferenceM),
            tu,
          });
          const north = generateTile(ctx, { level, ts, tu: tu + 1 });
          assertEastWestSeam(base, east);
          assertSouthNorthSeam(base, north);

          // Verify tile shapes and exact minH/maxH bounds.
          expect(base.heights).toHaveLength(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
          expect(base.material).toHaveLength(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
          let lo = Number.POSITIVE_INFINITY;
          let hi = Number.NEGATIVE_INFINITY;
          for (let i = 0; i < base.heights.length; i++) {
            const h = base.heights[i] as number;
            if (h < lo) lo = h;
            if (h > hi) hi = h;
          }
          expect(base.minH).toBe(lo);
          expect(base.maxH).toBe(hi);
        }
      });
    }

    it('agrees between coarse tile and its four children within the omitted octaves amplitude', () => {
      const rng = new Pcg32(seedFromName('worldgen-coarse-fine-test'));
      for (const presetName of ['great', 'small', 'tuned']) {
        const { spec } = ringSpecFromName(`lod-${presetName}`, presets[presetName]);
        const ctx = ringContext(spec);
        for (let level = 1; level < TILE_LEVELS; level++) {
          const countS = tilesAround(level, spec.circumferenceM);
          const edge = tileEdgeM(level);
          const maxTu = Math.max(0, Math.floor((spec.widthM * 0.4) / edge));
          const ts = level % 2 === 0 ? countS - 1 : Math.floor(rng.nextFloat() * countS);
          const tu = maxTu > 0 ? Math.floor(rng.nextFloat() * (2 * maxTu + 1)) - maxTu : 0;

          const parent = generateTile(ctx, { level, ts, tu });
          const children = childKeys({ level, ts, tu }).map((ck) => generateTile(ctx, ck));
          const bound = omittedOctaveBound(ctx, level, level - 1);

          // Exact point-by-point check at every coincident vertex (coarse (vx, vy) vs child).
          for (let vy = 0; vy <= TILE_QUADS; vy++) {
            const childRow = vy < TILE_QUADS / 2 ? 0 : 1;
            const cy = vy < TILE_QUADS / 2 ? vy * 2 : (vy - TILE_QUADS / 2) * 2;
            for (let vx = 0; vx <= TILE_QUADS; vx++) {
              const childCol = vx < TILE_QUADS / 2 ? 0 : 1;
              const cx = vx < TILE_QUADS / 2 ? vx * 2 : (vx - TILE_QUADS / 2) * 2;
              const child = children[childRow * 2 + childCol] as TileData;
              const hp = parent.heights[hIndex(vx + 1, vy + 1)] as number;
              const hc = child.heights[hIndex(cx + 1, cy + 1)] as number;
              // Allow tiny float32 rounding epsilon (2e-3 m at km elevations).
              if (Math.abs(hc - hp) > bound + 2e-3) {
                expect(Math.abs(hc - hp)).toBeLessThanOrEqual(bound + 2e-3);
              }
            }
          }

          // Average of coarse tile vs average of its four children agrees within the omitted
          // octaves amplitude (strictly positive for every level 1..12 since TERRAIN_OCTAVES = 13).
          const parentMean = interiorMean(parent);
          const childrenMean =
            (interiorMean(children[0] as TileData) +
              interiorMean(children[1] as TileData) +
              interiorMean(children[2] as TileData) +
              interiorMean(children[3] as TileData)) /
            4;
          expect(bound).toBeGreaterThan(0);
          expect(Math.abs(childrenMean - parentMean)).toBeLessThanOrEqual(bound);
        }
      }
    });

    it('matches Math.fround(heightAt) bit for bit on level-0 tiles and within omitted bound on coarser levels', () => {
      const rng = new Pcg32(seedFromName('worldgen-heightat-seam'));
      for (const presetName of presetNames) {
        const { spec } = ringSpecFromName(`height-${presetName}`, presets[presetName]);
        const ctx = ringContext(spec);
        const count0 = tilesAround(0, spec.circumferenceM);

        // Level 0: test wrap tiles (0 and count0 - 1) and a random tile.
        for (const ts of [0, count0 - 1, Math.floor(rng.nextFloat() * count0)]) {
          const tu = Math.floor(rng.nextFloat() * 21) - 10;
          const tile = generateTile(ctx, { level: 0, ts, tu });
          for (let vy = 0; vy <= TILE_QUADS; vy += 4) {
            for (let vx = 0; vx <= TILE_QUADS; vx += 4) {
              const { ts0, s, u } = vertexCoord(ctx, 0, ts, tu, vx, vy);
              const fromFn = Math.fround(heightAt(ctx, ts0, s, u));
              const fromTile = tile.heights[hIndex(vx + 1, vy + 1)] as number;
              expect(Object.is(fromFn, fromTile)).toBe(true);
            }
          }
          // Also check the exact wrap-edge sample (vx = 64 -> next tile's s = 0).
          const edgeCoord = vertexCoord(ctx, 0, ts, tu, TILE_QUADS, TILE_QUADS);
          const edgeFn = Math.fround(heightAt(ctx, edgeCoord.ts0, edgeCoord.s, edgeCoord.u));
          const edgeTile = tile.heights[hIndex(TILE_QUADS + 1, TILE_QUADS + 1)] as number;
          expect(Object.is(edgeFn, edgeTile)).toBe(true);
        }

        // Coarser levels 1..12: tile sample matches heightAt within omitted-octave bound.
        for (let level = 1; level < TILE_LEVELS; level += 2) {
          const countL = tilesAround(level, spec.circumferenceM);
          const ts = Math.floor(rng.nextFloat() * countL);
          const tu = 0;
          const tile = generateTile(ctx, { level, ts, tu });
          const bound = omittedOctaveBound(ctx, level, 0);
          for (let vy = 0; vy <= TILE_QUADS; vy += 16) {
            for (let vx = 0; vx <= TILE_QUADS; vx += 16) {
              const { ts0, s, u } = vertexCoord(ctx, level, ts, tu, vx, vy);
              const full = Math.fround(heightAt(ctx, ts0, s, u));
              const coarse = tile.heights[hIndex(vx + 1, vy + 1)] as number;
              expect(Math.abs(full - coarse)).toBeLessThanOrEqual(bound + 2e-3);
            }
          }
        }
      }
    });

    it('wraps sampleCoarse seamlessly across sNorm = 0 and matches coarse macro height', () => {
      for (const presetName of presetNames) {
        const { spec } = ringSpecFromName(`coarse-${presetName}`, presets[presetName]);
        const ctx = ringContext(spec);
        for (const uNorm of [-0.95, -0.4, 0, 0.4, 0.95]) {
          const a = sampleCoarse(ctx, 0, uNorm);
          const b = sampleCoarse(ctx, 1, uNorm);
          const c = sampleCoarse(ctx, -1, uNorm);
          expect(a).toEqual(b);
          expect(a).toEqual(c);
          expect(a.albedo[0]).toBeGreaterThanOrEqual(0);
          expect(a.albedo[0]).toBeLessThanOrEqual(1);
          expect(a.albedo[1]).toBeGreaterThanOrEqual(0);
          expect(a.albedo[1]).toBeLessThanOrEqual(1);
          expect(a.albedo[2]).toBeGreaterThanOrEqual(0);
          expect(a.albedo[2]).toBeLessThanOrEqual(1);
          expect(a.water).toBe(a.heightM <= ctx.waterLevelM);
        }
        // Check agreement between sampleCoarse and heightAt within local terrain amplitude.
        const full = heightAt(ctx, 0, 0, 0);
        const coarse = sampleCoarse(ctx, 0, 0);
        expect(Math.abs(full - coarse.heightM)).toBeLessThanOrEqual(
          ctx.maxProvinceAmplitudeM + ctx.maxTerraceDisplacementM + 1e-6,
        );
      }
    });

    it('wraps large safe-integer ts before multiplying by step so coarse tiles stay exact (#899)', () => {
      const { spec } = ringSpecFromName('wrap-large-ts-small', presets.small);
      const ctx = ringContext(spec);
      const level = 12;
      const countL = tilesAround(level, spec.circumferenceM);
      // 2^50 + 1 (1_125_899_906_842_625) is a safe integer, but (2^50 + 1) * (1 << 12) = 2^62 + 4096
      // exceeds MAX_SAFE_INTEGER (ULP = 512), corrupting `baseTs0 + carry` on border column 0 if `ts`
      // is not wrapped modulo tilesAround(level) before multiplying by `step`.
      for (const hugeTs of [1_125_899_906_842_625, -1_125_899_906_842_625]) {
        const wrappedTs = ((hugeTs % countL) + countL) % countL;
        const canonical = generateTile(ctx, { level, ts: wrappedTs, tu: 0 });
        const wrapped = generateTile(ctx, { level, ts: hugeTs, tu: 0 });
        expect(wrapped.key).toEqual({ level, ts: hugeTs, tu: 0 });
        expect(wrapped.heights).toEqual(canonical.heights);
        expect(wrapped.material).toEqual(canonical.material);
        expect(wrapped.minH).toBe(canonical.minH);
        expect(wrapped.maxH).toBe(canonical.maxH);
      }
    });
  });
}
