import {
  CIRC_QUANTUM_M,
  deltaPosS,
  type RingPos,
  TILE_BASE_M,
  TILE_LEVELS,
  type TileKey,
  tileEdgeM,
  tilesAround,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import {
  computeLodMultiplier,
  computeMorphStartRatio,
  createSelectScratch,
  defaultMaxDrawDist,
  HIGH_LOD_REFERENCE_HEIGHT_PX,
  MIN_LOD_MULTIPLIER,
  maxTerrainLevelForCircumference,
  type SelectedTile,
  type SelectParams,
  selectTiles,
  selectTilesInto,
} from './select.ts';

const MAX_LEVEL = TILE_LEVELS - 1;

function makeParams(overrides: Partial<SelectParams> = {}): SelectParams {
  return {
    ring: debugRing(),
    cam: { ts0: 100, s: 12.5, u: 0, h: 2 },
    yaw: 0,
    pitch: -0.1,
    fovRad: 1.2,
    aspect: 16 / 9,
    viewportHeight: 1080,
    quality: 'low',
    refH: 0,
    frustumCull: false,
    ...overrides,
  };
}

/**
 * Checks whether two selected tiles share a non-zero-length edge (including across the
 * s = 0 wrap seam). Works for any pair of levels.
 */
function sharesEdge(a: TileKey, b: TileKey, circumferenceM: number): boolean {
  const ea = tileEdgeM(a.level);
  const eb = tileEdgeM(b.level);
  const au0 = a.tu * ea;
  const au1 = au0 + ea;
  const bu0 = b.tu * eb;
  const bu1 = bu0 + eb;

  // Shortest signed offset along s from tile A's west corner to tile B's west corner.
  const posA: RingPos = { ts0: a.ts * (1 << a.level), s: 0, u: 0, h: 0 };
  const posB: RingPos = { ts0: b.ts * (1 << b.level), s: 0, u: 0, h: 0 };
  const ds = deltaPosS(posA, posB, circumferenceM);

  // B spans [ds, ds + eb] relative to A's [0, ea]. Also check wrap if ring is tiny.
  const touchS =
    Math.abs(ds - ea) < 1e-6 ||
    Math.abs(ds + eb) < 1e-6 ||
    Math.abs(ds - ea + circumferenceM) < 1e-6 ||
    Math.abs(ds + eb - circumferenceM) < 1e-6;
  const overlapS = Math.min(ea, ds + eb) - Math.max(0, ds) > 1e-6;

  const touchU = Math.abs(bu0 - au1) < 1e-6 || Math.abs(bu1 - au0) < 1e-6;
  const overlapU = Math.min(au1, bu1) - Math.max(au0, bu0) > 1e-6;

  return (touchS && overlapU) || (touchU && overlapS);
}

function assertNeighbourDeltaAtMostOne(tiles: readonly SelectedTile[], circumferenceM: number) {
  for (let i = 0; i < tiles.length; i++) {
    const a = tiles[i] as SelectedTile;
    for (let j = i + 1; j < tiles.length; j++) {
      const b = tiles[j] as SelectedTile;
      if (Math.abs(a.key.level - b.key.level) > 1) {
        if (sharesEdge(a.key, b.key, circumferenceM)) {
          throw new Error(
            `neighbour level jump > 1: ${JSON.stringify(a.key)} adjacent to ${JSON.stringify(b.key)}`,
          );
        }
      }
    }
  }
}

describe('terrain CDLOD selectTiles', () => {
  it('guarantees adjacent tiles differ by at most one level across heights 2 m to 50 km', () => {
    const heights = [2, 15, 120, 1500, 12_000, 50_000];
    for (const quality of ['low', 'high'] as const) {
      for (const h of heights) {
        const params = makeParams({
          cam: { ts0: 1000, s: 33.7, u: 450, h },
          quality,
          frustumCull: false,
        });
        const tiles = selectTiles(params);
        expect(tiles.length).toBeGreaterThan(0);
        assertNeighbourDeltaAtMostOne(tiles, params.ring.circumferenceM);
      }
    }
  });

  it('maintains neighbour delta <= 1 on a great ring (9.6e11 m) and with frustum culling', () => {
    const ring = debugRing(9.6e11);
    const farTs0 = Math.floor(ring.circumferenceM / TILE_BASE_M / 2) + 17;
    for (const h of [2, 500, 50_000]) {
      const tiles = selectTiles(
        makeParams({
          ring,
          cam: { ts0: farTs0, s: 41.2, u: -1200, h },
          yaw: 0.4,
          pitch: -0.25,
          frustumCull: true,
        }),
      );
      expect(tiles.length).toBeGreaterThan(0);
      assertNeighbourDeltaAtMostOne(tiles, ring.circumferenceM);
    }
  });

  it('wraps seamlessly across ts = 0 with exact rotation invariance', () => {
    const ring = debugRing(4 * CIRC_QUANTUM_M); // small 4-root ring to stress wrap
    const tiles0 = ring.circumferenceM / TILE_BASE_M;

    // Right next to the seam on both sides.
    for (const cam of [
      { ts0: 0, s: 3, u: 0, h: 10 },
      { ts0: tiles0 - 1, s: 61, u: 0, h: 10 },
    ]) {
      const tiles = selectTiles(makeParams({ ring, cam, frustumCull: false }));
      assertNeighbourDeltaAtMostOne(tiles, ring.circumferenceM);

      // Every ts is strictly normalized into [0, tilesAround(level, C)).
      let hasZeroSide = false;
      let hasWrapSide = false;
      for (const t of tiles) {
        const n = tilesAround(t.key.level, ring.circumferenceM);
        expect(t.key.ts).toBeGreaterThanOrEqual(0);
        expect(t.key.ts).toBeLessThan(n);
        if (t.key.ts === 0) hasZeroSide = true;
        if (t.key.ts === n - 1) hasWrapSide = true;
      }
      expect(hasZeroSide).toBe(true);
      expect(hasWrapSide).toBe(true);
    }

    // Shifting camera by one level-12 root tile yields the exact same tile set shifted in ts.
    const shiftTs0 = tileEdgeM(MAX_LEVEL) / TILE_BASE_M;
    const base = selectTiles(
      makeParams({ ring, cam: { ts0: 0, s: 17.5, u: 120, h: 40 }, frustumCull: false }),
    );
    const shifted = selectTiles(
      makeParams({
        ring,
        cam: { ts0: shiftTs0, s: 17.5, u: 120, h: 40 },
        frustumCull: false,
      }),
    );
    expect(shifted.length).toBe(base.length);
    const normalize = (list: SelectedTile[], shiftRoots: number) =>
      list
        .map((t) => {
          const n = tilesAround(t.key.level, ring.circumferenceM);
          const rootMult = 1 << (MAX_LEVEL - t.key.level);
          const ts = (((t.key.ts - shiftRoots * rootMult) % n) + n) % n;
          return `${t.key.level}/${ts}/${t.key.tu}`;
        })
        .sort();
    expect(normalize(shifted, 1)).toEqual(normalize(base, 0));
  });

  it('respects the rim edges +-W/2 and never selects tiles outside the ring width', () => {
    const ring = debugRing();
    const halfW = ring.widthM / 2;
    for (const u of [-halfW + 10, 0, halfW - 10]) {
      const tiles = selectTiles(
        makeParams({
          ring,
          cam: { ts0: 50, s: 0, u, h: 100 },
          frustumCull: false,
        }),
      );
      expect(tiles.length).toBeGreaterThan(0);
      for (const t of tiles) {
        const edge = tileEdgeM(t.key.level);
        const u0 = t.key.tu * edge;
        const u1 = u0 + edge;
        expect(u1).toBeGreaterThan(-halfW);
        expect(u0).toBeLessThan(halfW);
      }
    }
  });

  it('is completely deterministic for the same camera and matches zero-alloc scratch output', () => {
    const params = makeParams({
      cam: { ts0: 42, s: 19.25, u: -300, h: 85 },
      yaw: 1.1,
      pitch: -0.3,
      frustumCull: true,
    });
    const a = selectTiles(params);
    const b = selectTiles(params);
    expect(a).toEqual(b);

    const scratch = createSelectScratch();
    const n1 = selectTilesInto(params, scratch);
    expect(n1).toBe(a.length);
    expect(scratch.tiles.slice(0, n1)).toEqual(a);

    // Second call into the same scratch buffer produces identical output.
    const n2 = selectTilesInto(params, scratch);
    expect(n2).toBe(a.length);
    expect(scratch.tiles.slice(0, n2)).toEqual(a);
  });

  it('selects level 0 directly underfoot at 2 m and coarser levels at 50 km', () => {
    const lowAlt = selectTiles(
      makeParams({ cam: { ts0: 10, s: 32, u: 0, h: 2 }, frustumCull: false }),
    );
    const minLevelLow = Math.min(...lowAlt.map((t) => t.key.level));
    expect(minLevelLow).toBe(0);

    const highAlt = selectTiles(
      makeParams({ cam: { ts0: 10, s: 32, u: 0, h: 50_000 }, frustumCull: false }),
    );
    const minLevelHigh = Math.min(...highAlt.map((t) => t.key.level));
    expect(minLevelHigh).toBeGreaterThanOrEqual(6);
    expect(minLevelHigh).toBeLessThanOrEqual(10);
  });

  it('keeps morph ranges aligned at every L / L+1 boundary (no T-junctions)', () => {
    const params = makeParams({
      cam: { ts0: 200, s: 10, u: 50, h: 25 },
      quality: 'high',
      frustumCull: false,
    });
    const tiles = selectTiles(params);
    const C = params.ring.circumferenceM;

    for (const a of tiles) {
      expect(a.morph).toBeGreaterThanOrEqual(0);
      expect(a.morph).toBeLessThanOrEqual(1);
      expect(a.morphStart).toBeGreaterThan(0);
      expect(a.morphEnd).toBeGreaterThan(a.morphStart);
    }

    // For every pair of adjacent tiles A (level L) and B (level L+1):
    // every point on their shared edge has dist >= A.morphEnd (so A morph == 1)
    // and dist <= B.morphStart (so B morph == 0).
    let checkedPairs = 0;
    for (let i = 0; i < tiles.length; i++) {
      for (let j = i + 1; j < tiles.length; j++) {
        const t1 = tiles[i] as SelectedTile;
        const t2 = tiles[j] as SelectedTile;
        if (Math.abs(t1.key.level - t2.key.level) !== 1) continue;
        if (!sharesEdge(t1.key, t2.key, C)) continue;
        const fine = t1.key.level < t2.key.level ? t1 : t2;
        const coarse = t1.key.level < t2.key.level ? t2 : t1;
        checkedPairs++;
        // Closest point on coarse tile is strictly beyond fine's morphEnd.
        expect(coarse.distanceM).toBeGreaterThanOrEqual(fine.morphEnd - 1e-6);
        // Farthest point on fine's shared edge is at most coarse.morphStart.
        const ef = tileEdgeM(fine.key.level);
        const posF: RingPos = { ts0: fine.key.ts * (1 << fine.key.level), s: 0, u: 0, h: 0 };
        const ds0 = deltaPosS(params.cam, posF, C);
        const du0 = fine.key.tu * ef - params.cam.u;
        const dz = params.cam.h - params.refH;
        const corners = [
          [ds0, du0],
          [ds0 + ef, du0],
          [ds0, du0 + ef],
          [ds0 + ef, du0 + ef],
        ] as const;
        // At least one corner is on the shared edge; even the closest point on the shared
        // edge is >= fine.morphEnd, and all corners of fine's parent are <= coarse.morphStart.
        const maxCornerDist = Math.max(...corners.map(([ds, du]) => Math.hypot(ds, du, dz)));
        expect(maxCornerDist).toBeLessThanOrEqual(coarse.morphStart + 1e-3);
      }
    }
    expect(checkedPairs).toBeGreaterThan(0);
  });

  it('never falsely culls tall terrain with unknown or high tileHeightBounds, while culling flat tiles behind camera', () => {
    const ring = debugRing();
    // Looking steeply upward (+0.6 rad): a 6,000 m peak ahead at ~4 km is in view, while a flat
    // [0, 200] m patch behind the camera at ds = -4 km is strictly outside the frustum.
    const base = makeParams({
      ring,
      cam: { ts0: 100, s: 0, u: 0, h: 20 },
      yaw: 0,
      pitch: 0.6,
      frustumCull: true,
    });

    // With unknown bounds (no heightBoundsM, no tileHeightBounds), height rejection is skipped.
    const unknownBounds = selectTiles(base);
    expect(unknownBounds.some((t) => t.key.ts > 100 >> t.key.level)).toBe(true);

    // With per-tile bounds reporting a 6,000 m peak ahead, ahead tiles stay selected while
    // flat [0, 200] tiles behind the camera are culled.
    const highPeak = selectTiles({
      ...base,
      tileHeightBounds: (level, ts) => {
        const tileTs0 = ts * (1 << level);
        return tileTs0 >= 100 ? [0, 6000] : [0, 200];
      },
    });
    expect(highPeak.length).toBeGreaterThan(0);
    expect(highPeak.length).toBeLessThan(unknownBounds.length);
    // The 6,000 m mountain tile ahead is retained (would have been culled under a 2,000 m cap).
    const hasHighAhead = highPeak.some((t) => {
      const tileTs0 = t.key.ts * (1 << t.key.level);
      return tileTs0 > 120 && tileTs0 < 250;
    });
    expect(hasHighAhead).toBe(true);
  });

  it('caps high-quality horizontal selection to maxTiles while preserving 2:1 balance and morph ranges (#363)', () => {
    const ring = { ...debugRing(), widthM: 600_000 };
    const C = ring.circumferenceM;
    for (const [width, height] of [
      [1920, 1080],
      [2560, 1440],
    ] as const) {
      const base = makeParams({
        ring,
        cam: { ts0: 12, s: 24, u: 32, h: 6 },
        yaw: 0.28,
        pitch: 0.04,
        fovRad: 1.15,
        aspect: width / height,
        viewportHeight: height,
        quality: 'high',
        refH: 0,
        frustumCull: true,
      });
      const unbounded = selectTiles(base);
      const bounded = selectTiles({ ...base, maxTiles: 256 });
      expect(unbounded.length).toBeGreaterThan(256);
      expect(bounded.length).toBeGreaterThan(0);
      expect(bounded.length).toBeLessThanOrEqual(256);
      expect(Math.max(...bounded.map((t) => t.distanceM))).toBe(
        Math.max(...unbounded.map((t) => t.distanceM)),
      );
      expect(Math.min(...bounded.map((t) => t.key.level))).toBe(0);
      assertNeighbourDeltaAtMostOne(bounded, C);
      for (const tile of bounded) {
        const effLodC = tile.morphEnd / tileEdgeM(tile.key.level);
        expect(effLodC).toBeGreaterThanOrEqual(MIN_LOD_MULTIPLIER - 1e-6);
        expect(tile.morphEnd).toBeGreaterThan(tile.morphStart);
      }
      for (let i = 0; i < bounded.length; i++) {
        for (let j = i + 1; j < bounded.length; j++) {
          const t1 = bounded[i] as SelectedTile;
          const t2 = bounded[j] as SelectedTile;
          if (Math.abs(t1.key.level - t2.key.level) !== 1) continue;
          if (!sharesEdge(t1.key, t2.key, C)) continue;
          const fine = t1.key.level < t2.key.level ? t1 : t2;
          const coarse = t1.key.level < t2.key.level ? t2 : t1;
          expect(coarse.distanceM).toBeGreaterThanOrEqual(fine.morphEnd - 1e-6);
        }
      }
    }

    // Tight cache cap falls back to shortening draw distance once lodC hits MIN_LOD_MULTIPLIER.
    const tight = selectTiles(
      makeParams({
        ring,
        cam: { ts0: 12, s: 24, u: 32, h: 6 },
        yaw: 0.28,
        pitch: 0.04,
        fovRad: 1.15,
        aspect: 16 / 9,
        viewportHeight: 1080,
        quality: 'high',
        refH: 0,
        frustumCull: true,
        maxTiles: 64,
      }),
    );
    expect(tight.length).toBeGreaterThan(0);
    expect(tight.length).toBeLessThanOrEqual(64);
    expect(Math.min(...tight.map((t) => t.key.level))).toBe(0);
    assertNeighbourDeltaAtMostOne(tight, C);

    // Small positive caps with frustum culling disabled still retain the underfoot tile.
    for (const maxTiles of [1, 16] as const) {
      const small = selectTiles(
        makeParams({
          ring,
          cam: { ts0: 12, s: 24, u: 32, h: 6 },
          yaw: 0.28,
          pitch: 0.04,
          fovRad: 1.15,
          aspect: 16 / 9,
          viewportHeight: 1080,
          quality: 'high',
          refH: 0,
          frustumCull: false,
          maxTiles,
        }),
      );
      expect(small.length).toBeGreaterThan(0);
      expect(small.length).toBeLessThanOrEqual(maxTiles);
      expect(Math.min(...small.map((t) => t.key.level))).toBe(0);
      assertNeighbourDeltaAtMostOne(small, C);
    }

    // Zero cap selects nothing; already-fitting views stay bit-for-bit identical.
    const fitting = makeParams({ quality: 'low', pitch: -0.35, frustumCull: true });
    expect(selectTiles({ ...fitting, maxTiles: 0 })).toEqual([]);
    const fittingUnbounded = selectTiles(fitting);
    expect(fittingUnbounded.length).toBeLessThanOrEqual(256);
    expect(selectTiles({ ...fitting, maxTiles: 256 })).toEqual(fittingUnbounded);
  });

  it('guards non-finite LOD, morph, draw distance, and camera inputs without NaN tiles (#710)', () => {
    expect(Number.isFinite(computeLodMultiplier('high', Number.NaN, Number.NaN))).toBe(true);
    expect(Number.isFinite(computeLodMultiplier('high', 1080, 1.2, Number.NaN))).toBe(true);
    // Ground walking (<= 25 m AGL) is bit-identical; flying altitude smoothly extends LOD reach within cap.
    const groundC = computeLodMultiplier('high', 1080, 1.2, 0);
    expect(computeLodMultiplier('high', 1080, 1.2, 20)).toBe(groundC);
    const flyMidC = computeLodMultiplier('high', 1080, 1.2, 160);
    const flyHighC = computeLodMultiplier('high', 1080, 1.2, 500);
    expect(flyMidC).toBeGreaterThan(groundC);
    expect(flyHighC).toBeGreaterThan(flyMidC);
    expect(flyHighC).toBeLessThanOrEqual(5.0);
    expect(computeLodMultiplier('high', 1518, 1.2, 0)).toBeLessThanOrEqual(4.45);
    expect(computeLodMultiplier('high', 1518, 1.2, 500)).toBeLessThanOrEqual(5.0);
    expect(computeLodMultiplier('low', 1080, 1.2, 500)).toBeLessThanOrEqual(4.95);
    // Flying altitude selection preserves 2:1 balance and strict maxTiles cap.
    const flyingTiles = selectTiles(
      makeParams({
        cam: { ts0: 0, s: 10, u: 0, h: 400 },
        refH: 0,
        pitch: -0.25,
        quality: 'high',
        maxTiles: 256,
      }),
    );
    expect(flyingTiles.length).toBeGreaterThan(0);
    expect(flyingTiles.length).toBeLessThanOrEqual(256);
    assertNeighbourDeltaAtMostOne(flyingTiles, makeParams().ring.circumferenceM);
    expect(Number.isFinite(computeMorphStartRatio(Number.NaN))).toBe(true);
    expect(Number.isFinite(computeMorphStartRatio(0))).toBe(true);
    expect(defaultMaxDrawDist('high', Number.NaN, 1_000_000)).toBeGreaterThan(0);
    expect(defaultMaxDrawDist('high', 100, Number.NaN)).toBe(0);

    expect(selectTiles(makeParams({ cam: { ts0: 0, s: Number.NaN, u: 0, h: 100 } }))).toEqual([]);
    expect(selectTiles(makeParams({ cam: { ts0: 0, s: 0, u: 0, h: Number.NaN } }))).toEqual([]);
    expect(selectTiles(makeParams({ yaw: Number.NaN }))).toEqual([]);
    expect(selectTiles(makeParams({ pitch: Number.POSITIVE_INFINITY }))).toEqual([]);

    // Non-finite fovRad/viewportHeight/refH/maxDrawDistM fall back cleanly and produce finite tiles.
    const fallback = selectTiles(
      makeParams({
        fovRad: Number.NaN,
        viewportHeight: Number.NaN,
        refH: Number.NaN,
        maxDrawDistM: Number.POSITIVE_INFINITY,
      }),
    );
    expect(fallback.length).toBeGreaterThan(0);
    for (const t of fallback) {
      expect(Number.isFinite(t.distanceM)).toBe(true);
      expect(Number.isFinite(t.morph)).toBe(true);
      expect(Number.isFinite(t.screenPx)).toBe(true);
    }
  });

  it('retains the closest tiles symmetrically under tight maxTiles caps instead of chopping one traversal quadrant (#1055)', () => {
    const capped = selectTiles(
      makeParams({
        cam: { ts0: 0, s: 0, u: 0, h: 120 },
        frustumCull: false,
        maxTiles: 2,
      }),
    );
    expect(capped.length).toBeGreaterThanOrEqual(1);
    expect(capped.length).toBeLessThanOrEqual(2);
    // Retained tiles must be ordered closest-first and include the camera's underfoot tile.
    for (let i = 1; i < capped.length; i++) {
      expect(capped[i - 1]?.distanceM ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
        capped[i]?.distanceM ?? -1,
      );
    }
    expect(capped[0]?.distanceM ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(150);
  });

  it('derives dynamic CDLOD root levels for native O-Neill cylinders (Island Three C=20,480 m, Rama C=49,152 m) while keeping open rings at level 12 (#2219)', () => {
    // Exact root levels for native O'Neill cylinder presets & open rings
    expect(maxTerrainLevelForCircumference(20_480)).toBe(6); // 5 × 4,096 m
    expect(maxTerrainLevelForCircumference(49_152)).toBe(8); // 3 × 16,384 m
    expect(maxTerrainLevelForCircumference(CIRC_QUANTUM_M)).toBe(MAX_LEVEL); // 262,144 m
    expect(maxTerrainLevelForCircumference(CIRC_QUANTUM_M * 64)).toBe(MAX_LEVEL);
    expect(maxTerrainLevelForCircumference(0)).toBe(0);
    expect(maxTerrainLevelForCircumference(Number.NaN)).toBe(0);

    // Island Three Banded (C = 20,480 m, R = 3,200 m, W = 32,000 m, bands = 6)
    const islandThree = {
      ...debugRing(),
      radiusM: 3_200,
      circumferenceM: 20_480,
      widthM: 32_000,
      ends: 'caps' as const,
      bands: 6,
    };
    const itTiles = selectTiles(
      makeParams({
        ring: islandThree,
        cam: { ts0: 26, s: 42.67, u: 0, h: 120 },
        frustumCull: false,
        quality: 'high',
        maxTiles: 256,
      }),
    );
    expect(itTiles.length).toBeGreaterThan(0);
    const seen = new Set<string>();
    for (const t of itTiles) {
      expect(t.key.level).toBeLessThanOrEqual(6);
      const n = tilesAround(t.key.level, islandThree.circumferenceM);
      expect(t.key.ts).toBeGreaterThanOrEqual(0);
      expect(t.key.ts).toBeLessThan(n);
      const id = `${t.key.level}/${t.key.ts}/${t.key.tu}`;
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
    assertNeighbourDeltaAtMostOne(itTiles, islandThree.circumferenceM);

    // Rama (C = 49,152 m, R = 8,000 m, W = 50,000 m, bands = 1)
    const rama = {
      ...debugRing(),
      radiusM: 8_000,
      circumferenceM: 49_152,
      widthM: 50_000,
      ends: 'caps' as const,
      bands: 1,
    };
    const ramaTiles = selectTiles(
      makeParams({
        ring: rama,
        cam: { ts0: 0, s: 10, u: 0, h: 250 },
        frustumCull: false,
        quality: 'high',
        maxTiles: 256,
      }),
    );
    expect(ramaTiles.length).toBeGreaterThan(0);
    for (const t of ramaTiles) {
      expect(t.key.level).toBeLessThanOrEqual(8);
      const n = tilesAround(t.key.level, rama.circumferenceM);
      expect(t.key.ts).toBeGreaterThanOrEqual(0);
      expect(t.key.ts).toBeLessThan(n);
    }
    assertNeighbourDeltaAtMostOne(ramaTiles, rama.circumferenceM);
  });
});

describe('high-tier Retina CDLOD cap (#4722)', () => {
  /** Verbatim pre-#4722 `computeLodMultiplier('high', ...)` for bit-identity checks. */
  function legacyHighLodMultiplier(viewportHeight: number, fovRad: number, aglM: number): number {
    const safeFov = Math.max(0.2, Math.min(2.8, Number.isFinite(fovRad) ? fovRad : 1.2));
    const safeHeight = Number.isFinite(viewportHeight) ? Math.max(1, viewportHeight) : 1;
    const focalPx = safeHeight / (2 * Math.tan(safeFov * 0.5));
    const sseC = (focalPx * 2.5) / (8 * 64);
    const safeAgl = Number.isFinite(aglM) ? Math.max(0, aglM) : 0;
    const rawFlyT = safeAgl > 25 ? Math.min(1, (safeAgl - 25) / 325) : 0;
    const flyT = rawFlyT * rawFlyT * (3 - 2 * rawFlyT);
    const base = Math.max(3.85, Math.min(4.45, sseC));
    return Math.min(5.0, base * (1 + 0.14 * flyT));
  }

  // Fine 65x65 grid (64x64 quads x 2 + 4 skirts) and stride-2 33x33 coarse grid triangle counts.
  const FINE_TILE_TRIS = 64 * 64 * 2 + 4 * 64 * 2;
  const COARSE_TILE_TRIS = 32 * 32 * 2 + 4 * 32 * 2;
  const COARSE_MIN_LEVEL_HIGH = 6;

  const RETINA_CAMERAS = [
    // Pre-#4722 Retina (`vh = 1518`, C = 4.45) triangle counts measured offline on debugRing().
    { name: 'walk', cam: { ts0: 0, s: 0, u: 0, h: 1.7 }, pitch: 0.05, legacyTris: 1_449_984 },
    { name: 'coastal', cam: { ts0: 0, s: 0, u: -42, h: 14 }, pitch: -0.16, legacyTris: 1_580_544 },
    { name: 'alt175', cam: { ts0: 0, s: 0, u: 0, h: 175 }, pitch: 0.07, legacyTris: 1_834_496 },
  ] as const;

  function retinaParams(cam: RingPos, pitch: number, viewportHeight: number): SelectParams {
    return makeParams({
      cam,
      yaw: 0.2,
      pitch,
      fovRad: 1.2,
      aspect: 1.6,
      viewportHeight,
      quality: 'high',
      refH: 0,
      frustumCull: true,
      heightBoundsM: [-100, 1200],
    });
  }

  function triangleCount(tiles: readonly SelectedTile[]): number {
    let tris = 0;
    for (const t of tiles) {
      tris += t.key.level >= COARSE_MIN_LEVEL_HIGH ? COARSE_TILE_TRIS : FINE_TILE_TRIS;
    }
    return tris;
  }

  it('keeps every viewport <= 1080 px bit-identical to the pre-#4722 high formula (any FOV, any altitude)', () => {
    expect(HIGH_LOD_REFERENCE_HEIGHT_PX).toBe(1080);
    for (const vh of [1, 360, 540, 720, 900, 1000, 1079, 1080]) {
      for (const fov of [0.3, 0.6, 0.9, 1.2, 1.6, 2.4]) {
        for (const agl of [0, 20, 160, 500]) {
          expect(computeLodMultiplier('high', vh, fov, agl), `vh=${vh} fov=${fov} agl=${agl}`).toBe(
            legacyHighLodMultiplier(vh, fov, agl),
          );
        }
      }
    }
    // Low tier is untouched by #4722 at every resolution.
    expect(computeLodMultiplier('low', 1518, 1.2, 0)).toBeGreaterThan(
      computeLodMultiplier('low', 1080, 1.2, 0),
    );
  });

  it('reuses 1080p angular density above 1080 px while narrow-FOV zoom and flight still raise C', () => {
    const c1080 = computeLodMultiplier('high', 1080, 1.2, 0);
    expect(c1080).toBeCloseTo(3.854, 3);
    for (const vh of [1081, 1200, 1350, 1440, 1518, 1800, 2160, 2880]) {
      expect(computeLodMultiplier('high', vh, 1.2, 0), `vh=${vh}`).toBe(c1080);
      expect(computeLodMultiplier('high', vh, 1.2, 500), `vh=${vh} flying`).toBe(
        computeLodMultiplier('high', 1080, 1.2, 500),
      );
    }
    // Pre-#4722 Retina inflated C to the 4.45 cap (C^2 = 1.33x tiles).
    expect(legacyHighLodMultiplier(1518, 1.2, 0)).toBe(4.45);
    expect(computeLodMultiplier('high', 1518, 1.2, 0)).toBeLessThan(4.45);

    // Narrow-FOV zoom keeps raising C exactly as at 1080p (still capped at 4.45 / 5.0 flying).
    const zoom1518 = computeLodMultiplier('high', 1518, 0.6, 0);
    expect(zoom1518).toBe(computeLodMultiplier('high', 1080, 0.6, 0));
    expect(zoom1518).toBeGreaterThan(c1080);
    expect(zoom1518).toBeLessThanOrEqual(4.45);
    expect(computeLodMultiplier('high', 2160, 0.6, 500)).toBeLessThanOrEqual(5.0);

    // Monotonic non-decreasing in viewport height, flat beyond the 1080 px reference.
    let prev = 0;
    for (let vh = 100; vh <= 3000; vh += 37) {
      const c = computeLodMultiplier('high', vh, 1.2, 0);
      expect(c).toBeGreaterThanOrEqual(prev);
      prev = c;
    }
  });

  it('draws >= 25% fewer Retina terrain triangles with the same tile set as 1080p', () => {
    const ring = makeParams().ring;
    for (const c of RETINA_CAMERAS) {
      const retina = selectTiles(retinaParams(c.cam, c.pitch, 1518));
      const fullHd = selectTiles(retinaParams(c.cam, c.pitch, 1080));
      expect(retina.length, c.name).toBeGreaterThan(0);
      expect(retina.map((t) => t.key)).toEqual(fullHd.map((t) => t.key));
      const tris = triangleCount(retina);
      expect(tris / c.legacyTris, `${c.name} triangle ratio`).toBeLessThanOrEqual(0.75);
      assertNeighbourDeltaAtMostOne(retina, ring.circumferenceM);
    }
  });
});
