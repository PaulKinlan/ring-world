import { CIRC_QUANTUM_M, TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  HF_MAX_BLITS,
  HF_NO_DATA,
  HF_REACH_TEXELS,
  HF_RECENTRE_TEXELS,
  HF_SNAP_TEXELS,
  HF_STEPS,
  HF_TEXELS,
  HF_USABLE_TEXELS,
  type HfBlit,
  type HfMarchParams,
  type HfVisibility,
  hfHalfM,
  hfMarch,
  hfNeedsRecentre,
  hfPlanBlits,
  hfSnapCentre,
  hfTexelM,
  hfTileLevel,
  hfUsable,
  hfVisibility,
} from './heightfield-math.ts';

const blits = (): HfBlit[] =>
  Array.from({ length: HF_MAX_BLITS }, () => ({ layer: 0, x0: 0, y0: 0, span: 0, srcPerDst: 0 }));

describe('height-field shadow levels', () => {
  it('doubles the texel and the ground covered with each level', () => {
    expect(hfTexelM(0)).toBe(2);
    expect(hfTexelM(1)).toBe(4);
    expect(hfTexelM(7)).toBe(256);
    expect(hfHalfM(0)).toBe(256);
    expect(hfHalfM(7)).toBe(32768);
    for (let i = 0; i < 8; i++) expect(hfHalfM(i) * 2).toBe(HF_TEXELS * hfTexelM(i));
  });

  it('matches each level to the terrain tile level with the same sample spacing', () => {
    // A level-L tile is 64 * 2^L metres over 64 quads: samples 2^L metres apart.
    for (let i = 0; i < 8; i++) {
      const tileLevel = hfTileLevel(i);
      expect(tileLevel).toBe(i + 1);
      expect((TILE_BASE_M * 2 ** tileLevel) / 64).toBe(hfTexelM(i));
    }
  });

  it('snaps a centre to whole snap steps and keeps the camera near it', () => {
    for (const level of [0, 3, 7]) {
      const snap = HF_SNAP_TEXELS * hfTexelM(level);
      for (const cam of [0, 1, snap / 2 - 0.01, snap / 2 + 0.01, -3.3 * snap, 1e9 + 17]) {
        const c = hfSnapCentre(cam, level);
        expect(c % snap === 0, `${cam} at level ${level}`).toBe(true);
        expect(Math.abs(cam - c)).toBeLessThanOrEqual(snap / 2);
      }
    }
  });

  it('does not move a level for a move of less than a texel across a snap boundary', () => {
    // The camera walks back and forth over the line where the snapped centre changes.
    const level = 0;
    const snap = HF_SNAP_TEXELS * hfTexelM(level);
    let centre = hfSnapCentre(snap / 2 - 0.5, level);
    let moves = 0;
    for (let i = 0; i < 100; i++) {
      const cam = snap / 2 + (i % 2 === 0 ? 0.5 : -0.5);
      if (hfNeedsRecentre(cam, 0, centre, 0, level)) {
        centre = hfSnapCentre(cam, level);
        moves++;
      }
    }
    expect(moves).toBe(0);
    // It does move once the camera is past the limit, and then the camera is well inside.
    const far = centre + (HF_RECENTRE_TEXELS + 1) * hfTexelM(level);
    expect(hfNeedsRecentre(far, 0, centre, 0, level)).toBe(true);
    expect(hfNeedsRecentre(far, 0, hfSnapCentre(far, level), 0, level)).toBe(false);
    expect(hfNeedsRecentre(0, -far, 0, centre, level)).toBe(true);
  });

  it('trusts a level only where a march from there still finds its heights', () => {
    expect(HF_USABLE_TEXELS).toBe(HF_TEXELS / 2 - HF_RECENTRE_TEXELS);
    expect(hfUsable(0, 0, 2)).toBe(true);
    expect(hfUsable((HF_USABLE_TEXELS - 1) * hfTexelM(2), 0, 2)).toBe(true);
    expect(hfUsable(HF_USABLE_TEXELS * hfTexelM(2), 0, 2)).toBe(false);
    expect(hfUsable(0, -(HF_USABLE_TEXELS + 1) * hfTexelM(2), 2)).toBe(false);
  });
});

describe('filling a level from terrain tiles', () => {
  const C = CIRC_QUANTUM_M * 4;

  it('covers the level exactly with matching tiles when they are all resident', () => {
    const out = blits();
    const level = 0;
    const ideal = hfTileLevel(level);
    const n = hfPlanBlits(level, 0, 0, C, (tl) => (tl === ideal ? 7 : -1), out);
    // Centred on a tile corner the 512 m square is 4 x 4 tiles of 128 m.
    expect(n).toBe(16);
    const covered = new Uint8Array(HF_TEXELS * HF_TEXELS);
    for (const b of out.slice(0, n)) {
      expect(b.layer).toBe(7);
      expect(b.span).toBe(64);
      expect(b.srcPerDst).toBe(1);
      expect(Number.isInteger(b.x0) && Number.isInteger(b.y0)).toBe(true);
      for (let y = b.y0; y < b.y0 + b.span; y++)
        for (let x = b.x0; x < b.x0 + b.span; x++)
          covered[y * HF_TEXELS + x] = (covered[y * HF_TEXELS + x] ?? 0) + 1;
    }
    expect(covered.every((c) => c === 1)).toBe(true);
  });

  it('lists coarser tiles first so finer data is drawn over them', () => {
    const out = blits();
    const level = 1;
    const ideal = hfTileLevel(level);
    const n = hfPlanBlits(level, 0, 0, C, (tl) => tl, out);
    const levels = out.slice(0, n).map((b) => b.layer);
    expect(levels[0]).toBe(ideal + 3);
    expect(levels[n - 1]).toBe(ideal - 1);
    for (let i = 1; i < n; i++)
      expect(levels[i] as number).toBeLessThanOrEqual(levels[i - 1] as number);
    // Samples per texel: a finer tile has 2, the matching one 1, coarser ones a fraction.
    for (const b of out.slice(0, n)) expect(b.srcPerDst).toBe(2 ** (ideal - b.layer));
    expect(n).toBeLessThanOrEqual(HF_MAX_BLITS);
  });

  it('asks for tiles by their wrapped index on either side of the seam', () => {
    const out = blits();
    const level = 0;
    const ideal = hfTileLevel(level);
    const around = C / (TILE_BASE_M * 2 ** ideal);
    const asked: number[] = [];
    const n = hfPlanBlits(
      level,
      0,
      0,
      C,
      (tl, ts) => {
        if (tl === ideal) asked.push(ts);
        return tl === ideal ? 1 : -1;
      },
      out,
    );
    expect(n).toBe(16);
    expect(new Set(asked)).toEqual(new Set([around - 2, around - 1, 0, 1]));
    for (const ts of asked) expect(ts >= 0 && ts < around).toBe(true);
    // The rectangles are placed by the unwrapped index: the two tiles behind the seam sit on the left.
    expect(Math.min(...out.slice(0, n).map((b) => b.x0))).toBe(0);
    expect(Math.max(...out.slice(0, n).map((b) => b.x0))).toBe(192);
  });

  it('leaves out tile levels that do not fit round a small ring', () => {
    const out = blits();
    const small = TILE_BASE_M * 2 ** 9; // a ring 32,768 m round: level 10 tiles do not exist
    const seen = new Set<number>();
    hfPlanBlits(
      7,
      0,
      0,
      small,
      (tl) => {
        seen.add(tl);
        return -1;
      },
      out,
    );
    expect(Math.max(...seen)).toBeLessThanOrEqual(9);
  });

  it('writes nothing when no tile is resident', () => {
    expect(hfPlanBlits(3, 4096, -8192, C, () => -1, blits())).toBe(0);
  });
});

describe('the march towards the star', () => {
  const vis: HfVisibility = { full: 0, far: 0 };
  const sun = (elevationRad: number, azimuthRad = 0): HfMarchParams => ({
    sunX: Math.cos(elevationRad) * Math.cos(azimuthRad),
    sunY: Math.cos(elevationRad) * Math.sin(azimuthRad),
    sunZ: Math.sin(elevationRad),
    sunAngularRadius: 0.0047,
  });

  it('hands over to the level above exactly where its own reach ends', () => {
    expect(HF_STEPS).toBe(HF_REACH_TEXELS);
    // A level's reach is the start of the far half of the level above.
    expect(HF_REACH_TEXELS * hfTexelM(2)).toBe((HF_REACH_TEXELS * hfTexelM(3)) / 2);
  });

  it('is fully lit on flat ground and with the star overhead', () => {
    const flat = () => 0;
    expect(hfMarch(flat, 0, 10, -20, 0, sun(0.05), vis).full).toBe(1);
    expect(vis.far).toBe(1);
    const bumpy = (s: number) => 30 * Math.sin(s / 40);
    expect(hfMarch(bumpy, 0, 10, 0, bumpy(10), sun(Math.PI / 2), vis).full).toBe(1);
  });

  it('is dark when the star is below the horizon, and lit where there is no ground', () => {
    expect(hfMarch(() => 0, 0, 0, 0, 0, sun(-0.01), vis).full).toBe(0);
    expect(vis.far).toBe(0);
    expect(hfMarch(() => 1000, 0, 0, 0, HF_NO_DATA, sun(0.2), vis).full).toBe(1);
    // Ground with no data along the way hides nothing.
    expect(hfMarch(() => HF_NO_DATA, 0, 0, 0, 0, sun(0.2), vis).full).toBe(1);
  });

  it('puts the shadow edge of a ridge where the exact horizon puts it, within one texel', () => {
    // A smooth ridge running along u, 60 m high and 240 m wide, with the star along +s.
    const H = 60;
    const W = 240;
    const ridgeAt = 0;
    const ridge = (s: number) => {
      const x = (s - ridgeAt) / (W / 2);
      return Math.abs(x) >= 1 ? 0 : H * 0.5 * (1 + Math.cos(Math.PI * x));
    };
    // Exact: a point is lit when no ground further towards the star rises above the ray.
    const exactLit = (s: number, tanE: number) => {
      const h = ridge(s);
      // Only the ridge itself can be in the way: scan it, and nothing else.
      for (let x = Math.max(s + 0.02, ridgeAt - W / 2); x < ridgeAt + W / 2; x += 0.02) {
        if (ridge(x) > h + (x - s) * tanE) return false;
      }
      return true;
    };
    const exactEdgeAt = (tanE: number) => {
      // Walk away from the star, starting on the crest, to the far end of the shadow.
      for (let s = ridgeAt - 1; s > ridgeAt - 3000; s -= 0.05) {
        if (!exactLit(s, tanE) && exactLit(s - 0.05, tanE)) return s;
      }
      return Number.NaN;
    };
    const edgeOf = (visAt: (s: number) => number) => {
      for (let s = ridgeAt - 1; s > ridgeAt - 3000; s -= 0.05) {
        if (visAt(s) < 0.5 && visAt(s - 0.05) >= 0.5) return s;
      }
      return Number.NaN;
    };

    // One level by itself, with the whole shadow inside its reach.
    const cases: [level: number, elevationsDeg: number[]][] = [
      [0, [20, 26, 32]],
      [1, [10, 14, 22]],
    ];
    for (const [level, elevations] of cases) {
      const texel = hfTexelM(level);
      for (const elevationDeg of elevations) {
        const e = (elevationDeg * Math.PI) / 180;
        const exactEdge = exactEdgeAt(Math.tan(e));
        const length = ridgeAt - exactEdge;
        expect(length, `${elevationDeg} deg`).toBeGreaterThan(8 * texel);
        expect(length, `${elevationDeg} deg`).toBeLessThan(HF_REACH_TEXELS * texel);
        const full = (s: number) => hfMarch(ridge, level, s, 0, ridge(s), sun(e), vis).full;
        const marchEdge = edgeOf(full);
        expect(
          Math.abs(marchEdge - exactEdge),
          `level ${level}, star at ${elevationDeg} deg: march ${marchEdge.toFixed(2)} m, exact ${exactEdge.toFixed(2)} m`,
        ).toBeLessThanOrEqual(texel);
        // Deep in the shadow it is dark; well past it, lit.
        expect(full(exactEdge + length * 0.5)).toBeLessThan(0.05);
        expect(full(exactEdge - 6 * texel)).toBeGreaterThan(0.95);
      }
    }

    // A long shadow, far beyond level 0's reach: the levels above carry it. The edge is
    // then only as sharp as the level whose far half spans that distance.
    for (const elevationDeg of [3, 5, 8]) {
      const e = (elevationDeg * Math.PI) / 180;
      const exactEdge = exactEdgeAt(Math.tan(e));
      const length = ridgeAt - exactEdge;
      expect(length).toBeGreaterThan(HF_REACH_TEXELS * hfTexelM(0));
      let carrier = 0;
      while (HF_REACH_TEXELS * hfTexelM(carrier) < length) carrier++;
      expect(carrier).toBeGreaterThan(0);
      const combined = (s: number) => hfVisibility(ridge, 0, 8, s, 0, ridge(s), sun(e), vis);
      const marchEdge = edgeOf(combined);
      expect(
        Math.abs(marchEdge - exactEdge),
        `star at ${elevationDeg} deg, ${length.toFixed(0)} m shadow carried by level ${carrier}: march ${marchEdge.toFixed(2)} m, exact ${exactEdge.toFixed(2)} m`,
      ).toBeLessThanOrEqual(hfTexelM(carrier));
      expect(combined(exactEdge + length * 0.5)).toBeLessThan(0.05);
    }
  });

  it('follows the star round the compass', () => {
    // The same ridge, seen with the star along -u: the shadow falls towards +u.
    const ridge = (_s: number, u: number) => {
      const x = u / 100;
      return Math.abs(x) >= 1 ? 0 : 40 * 0.5 * (1 + Math.cos(Math.PI * x));
    };
    const p = sun(0.2, -Math.PI / 2);
    expect(hfMarch(ridge, 0, 0, 150, ridge(0, 150), p, vis).full).toBeLessThan(0.05);
    expect(hfMarch(ridge, 0, 0, -150, ridge(0, -150), p, vis).full).toBe(1);
  });

  it('reports the far half of the reach separately', () => {
    // A wall 150 texels of level 0 away is beyond level 0's reach, and in the far half of level 1's.
    const wallAt = 300;
    const wall = (s: number) => (s > wallAt ? 400 : 0);
    const p = sun(0.3);
    expect(hfMarch(wall, 0, 0, 0, 0, p, vis).full).toBe(1);
    hfMarch(wall, 1, 0, 0, 0, p, vis);
    expect(vis.full).toBeLessThan(0.05);
    expect(vis.far).toBeLessThan(0.05);
    // A wall close by is seen in full but is not in the far half.
    const near = (s: number) => (s > 40 && s < 60 ? 400 : 0);
    hfMarch(near, 1, 0, 0, 0, p, vis);
    expect(vis.full).toBeLessThan(0.05);
    expect(vis.far).toBe(1);
  });

  it('lights elevated receivers above a terrain shadow while keeping ground points dark', () => {
    // 60 m ridge centred at s = 150 m on flat ground (h = 0), sun at 10 deg.
    const ridge = (s: number) => {
      const x = (s - 150) / 120;
      return Math.abs(x) >= 1 ? 0 : 30 * (1 + Math.cos(Math.PI * x));
    };
    const p = sun((10 * Math.PI) / 180);
    // At s = 0, ground (0 m) and low points (10 m) stay below the 60 m ridge's shadow (~33.5 m ceiling),
    // while a 100 m receiver sits well above the occluder and sees the star.
    expect(hfVisibility(ridge, 0, 4, 0, 0, 0, p, vis, 0)).toBeLessThan(0.05);
    expect(hfVisibility(ridge, 0, 4, 0, 0, 0, p, vis, 10)).toBeLessThan(0.05);
    expect(hfVisibility(ridge, 0, 4, 0, 0, 0, p, vis, 100)).toBeGreaterThan(0.95);
  });
});
