// Tests for `render-planted-groves-arch` (#4941, design 56): a small grove changes nothing;
// a large one changes exactly its texels.
import { type OverviewData, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import { getPlantContext } from '../life/placement/density.ts';
import { generateOverview, overviewSize } from '../overview/overview.ts';
import {
  GROVE_FULL_S,
  GROVE_SAPLING_S,
  type GrovePos,
  groveExtent,
  groveFit,
  groveLineage,
  type Planting,
  plantingFit,
} from './index.ts';
import {
  applyGrovesToOverview,
  GROVE_OVERVIEW_MARK_BLEND,
  groveOverviewPatches,
  undoGroveOverviewPatches,
} from './overview.ts';

const DAY_S = 86_400;

interface World {
  ctx: RingContext;
  overview: OverviewData;
  planting: Planting;
  texS: number;
  texU: number;
}

/** A ring, its overview, and a planting at the best place a lattice scan finds on land. */
function world(preset: object, id = 'p1'): World {
  const { spec } = ringSpecFromName('amber-hollow', preset as never) as { spec: RingSpec };
  const ctx = ringContext(spec);
  const [width, height] = overviewSize(spec);
  const overview = generateOverview(ctx, width, height);
  const texS = spec.circumferenceM / width;
  const texU = spec.widthM / height;
  let best: { speciesIndex: number; pos: GrovePos; score: number } | null = null;
  for (let i = 0; i < 300 && (!best || best.score < 0.95); i++) {
    const pos: GrovePos = {
      ts0: Math.floor(((i * 0.618034) % 1) * ctx.tilesAround0),
      s: 17,
      u: (((i * 0.3819) % 1) * 1.6 - 0.8) * ctx.halfWidthM,
    };
    // Only where the overview texel is land, so the patch is not skipped as water.
    const x = Math.floor((pos.ts0 * TILE_BASE_M + pos.s) / texS);
    const y = Math.floor((pos.u + ctx.halfWidthM) / texU);
    if (overview.albedo[(y * width + x) * 4 + 3] === 255) continue;
    for (const speciesIndex of getPlantContext(ctx).treeIndices) {
      const score = groveFit(ctx, groveLineage(ctx, speciesIndex), pos).score;
      if (!best || score > best.score) best = { speciesIndex, pos, score };
    }
  }
  if (!best) throw new Error('no land found');
  return {
    ctx,
    overview,
    planting: { id, speciesIndex: best.speciesIndex, pos: best.pos, plantedAtS: 0 },
    texS,
    texU,
  };
}

const ring = world(presets.small as never);
const cylinder = world(cylinderPresets.islandThree as never);

describe('groves on the arch: a ring (texels are kilometres across)', () => {
  it('a small grove changes nothing', () => {
    const { ctx, overview, planting } = ring;
    expect(ring.texS).toBeGreaterThan(1000);
    for (const days of [0, 1, 7, 20]) {
      expect(groveOverviewPatches(ctx, overview, [planting], days * DAY_S)).toEqual([]);
    }
    expect(groveOverviewPatches(ctx, overview, [], GROVE_FULL_S)).toEqual([]);
  });

  it('a full-grown grove changes exactly its own texel', () => {
    const { ctx, overview, planting, texS, texU } = ring;
    const patches = groveOverviewPatches(ctx, overview, [planting], GROVE_FULL_S);
    expect(patches.length).toBe(1);
    const p = patches[0] as (typeof patches)[number];
    expect(p.x).toBe(Math.floor((planting.pos.ts0 * TILE_BASE_M + planting.pos.s) / texS));
    expect(p.y).toBe(Math.floor((planting.pos.u + ctx.halfWidthM) / texU));
    expect(p.offset).toBe((p.y * overview.width + p.x) * 4);
    expect(p.rgb).not.toEqual(p.before);
    expect(p.before).toEqual([...overview.albedo.subarray(p.offset, p.offset + 3)]);
  });

  it('to scale only, the same grove is too small to see', () => {
    const { ctx, overview, planting } = ring;
    const honest = groveOverviewPatches(ctx, overview, [planting], 90 * DAY_S, { mark: false });
    expect(honest).toEqual([]);
  });

  it('a planting that fails leaves no mark', () => {
    const { ctx, overview, planting } = ring;
    const wet: Planting = {
      ...planting,
      id: 'off',
      pos: { ...planting.pos, u: ctx.halfWidthM * 3 },
    };
    expect(plantingFit(ctx, wet).score).toBe(0);
    expect(groveOverviewPatches(ctx, overview, [wet], 90 * DAY_S)).toEqual([]);
  });

  it('applies in place, touches nothing else, and can be undone', () => {
    const { ctx, overview, planting } = ring;
    const original = overview.albedo.slice();
    const patches = applyGrovesToOverview(ctx, overview, [planting], GROVE_FULL_S);
    let changed = 0;
    for (let i = 0; i < original.length; i++) if (original[i] !== overview.albedo[i]) changed++;
    expect(changed).toBeGreaterThan(0);
    expect(changed).toBeLessThanOrEqual(3);
    const p = patches[0] as (typeof patches)[number];
    expect([...overview.albedo.subarray(p.offset, p.offset + 3)]).toEqual([...p.rgb]);
    expect(overview.albedo[p.offset + 3]).toBe(original[p.offset + 3]);
    // The mark moves the texel towards the plant's leaf colour by the stated strength.
    const fit = plantingFit(ctx, planting).score;
    expect(GROVE_OVERVIEW_MARK_BLEND * fit).toBeGreaterThan(0.1);
    undoGroveOverviewPatches(overview, patches);
    expect(overview.albedo).toEqual(original);
  });

  it('a band of rows gets only its own texels, at band offsets', () => {
    const { ctx, overview, planting } = ring;
    const full = groveOverviewPatches(ctx, overview, [planting], GROVE_FULL_S);
    const y = (full[0] as (typeof full)[number]).y;
    const w = overview.width;
    const band: OverviewData = {
      ...overview,
      rows: [y, y + 1],
      albedo: overview.albedo.slice(y * w * 4, (y + 1) * w * 4),
      heights: overview.heights.slice(y * w, (y + 1) * w),
    };
    const inBand = groveOverviewPatches(ctx, band, [planting], GROVE_FULL_S);
    expect(inBand.length).toBe(1);
    expect(inBand[0]?.offset).toBe((full[0] as (typeof full)[number]).x * 4);
    expect(inBand[0]?.rgb).toEqual(full[0]?.rgb);
    const other: OverviewData = { ...band, rows: [y + 1, y + 2] };
    expect(groveOverviewPatches(ctx, other, [planting], GROVE_FULL_S)).toEqual([]);
  });
});

describe('groves on the arch: a cylinder world (texels are metres across)', () => {
  it('a grove is a patch to scale that grows with it, and stays inside its extent', () => {
    const { ctx, overview, planting, texS, texU } = cylinder;
    expect(texS).toBeLessThan(20);
    const fit = plantingFit(ctx, planting);
    const cS = planting.pos.ts0 * TILE_BASE_M + planting.pos.s;
    const cU = planting.pos.u + ctx.halfWidthM;
    let last = 0;
    for (const timeS of [GROVE_SAPLING_S, GROVE_FULL_S]) {
      const patches = groveOverviewPatches(ctx, overview, [planting], timeS, { mark: false });
      expect(patches.length).toBeGreaterThan(last);
      last = patches.length;
      const R = groveExtent(planting, fit, timeS).radiusM;
      for (const p of patches) {
        // Every changed texel overlaps the grove's bounding box.
        let dx = Math.abs((p.x + 0.5) * texS - cS);
        dx = Math.min(dx, ctx.spec.circumferenceM - dx);
        expect(dx).toBeLessThanOrEqual(R + texS);
        expect(Math.abs((p.y + 0.5) * texU - cU)).toBeLessThanOrEqual(R + texU);
      }
    }
    expect(last).toBeGreaterThan(8);
  });

  it('the order of the records does not matter', () => {
    const { ctx, overview, planting } = cylinder;
    const other: Planting = {
      ...planting,
      id: 'p2',
      pos: { ...planting.pos, s: planting.pos.s + 30 },
    };
    const ab = groveOverviewPatches(ctx, overview, [planting, other], GROVE_FULL_S);
    const ba = groveOverviewPatches(ctx, overview, [other, planting], GROVE_FULL_S);
    expect(ab.length).toBeGreaterThan(0);
    expect(ba.map((p) => [p.x, p.y])).toEqual(ab.map((p) => [p.x, p.y]));
    for (let i = 0; i < ab.length; i++) {
      for (let c = 0; c < 3; c++) {
        expect(Math.abs((ab[i]?.rgb[c] ?? 0) - (ba[i]?.rgb[c] ?? 0))).toBeLessThanOrEqual(1);
      }
    }
  });
});
