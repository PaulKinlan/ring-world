// Planted groves on the arch (idea G6, design 56, task `render-planted-groves-arch`, #4941).
// A grove changes the cover colour of the overview texels it stands in. The result is a
// small patch list, so the overview is never rebuilt; the caller uploads only those texels.
import { floorMod, type OverviewData, TILE_BASE_M } from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import { type CompiledPlantSpecies, getPlantContext } from '../life/placement/density.ts';
import { OVERVIEW_PLANT_MAX_BLEND, OVERVIEW_TREE_BARK_WEIGHT } from '../overview/plants/palette.ts';
import { groveExtent } from './extent.ts';
import { plantingFit } from './plants.ts';
import type { Planting } from './types.ts';

/** Honest cover below this share of a texel changes nothing. */
export const GROVE_OVERVIEW_MIN_COVER = 0.02;
/**
 * Strength of the mark a full-grown grove leaves on its own texel when the texel is far
 * larger than the grove (every ring: a texel there is kilometres across, a grove 192 m).
 * Not to scale, on purpose, so that a grove can be found on the arch (proposed decision
 * `2026-12-11-groves-mark-the-arch`). Multiplied by the grove's fit.
 */
export const GROVE_OVERVIEW_MARK_BLEND = 0.6;

const INV_255 = 1 / 255;

export interface GroveOverviewOptions {
  /** Leave the not-to-scale mark of full-grown groves out: honest cover only. Default true (marks on). */
  readonly mark?: boolean;
}

/** One changed texel of the overview. */
export interface GroveOverviewPatch {
  /** Texel column and row in the full overview map. */
  readonly x: number;
  readonly y: number;
  /** Byte offset of the texel's R in `overview.albedo` (which may be a band of rows). */
  readonly offset: number;
  /** New albedo bytes. Alpha (the water mask) is never changed. */
  readonly rgb: readonly [number, number, number];
  /** The bytes that were there, so the patch can be undone. */
  readonly before: readonly [number, number, number];
}

interface TexelSum {
  x: number;
  y: number;
  /** Blend weight so far, 0..1, and the weighted colour sum. */
  w: number;
  r: number;
  g: number;
  b: number;
}

function leafColour(sp: CompiledPlantSpecies): [number, number, number] {
  const [a, b] = sp.data.leafColours;
  const bark = sp.data.barkColour;
  const k = OVERVIEW_TREE_BARK_WEIGHT;
  return [0, 1, 2].map((i) => {
    const leaf = ((a[i] as number) + (b[i] as number)) * 0.5;
    return leaf + ((bark[i] as number) - leaf) * k;
  }) as [number, number, number];
}

/**
 * The overview texels that planted groves change at ring time `timeS`, as a patch list.
 * Pure: reads `overview` and changes nothing.
 *
 * - To scale: a grove tints each texel by the share of it the grove covers. On a cylinder
 *   world texels are metres across and a grove is a visible patch; on a ring a texel is
 *   kilometres across and this share is nothing.
 * - Mark (on unless `opts.mark === false`): a full-grown grove also marks the one texel it
 *   stands in, at `GROVE_OVERVIEW_MARK_BLEND` times its fit.
 *
 * Water texels (alpha 255) are never changed. `overview` may be a band of rows; only texels
 * in its rows are returned.
 */
export function groveOverviewPatches(
  ctx: RingContext,
  overview: Readonly<OverviewData>,
  plantings: readonly Planting[],
  timeS: number,
  opts?: GroveOverviewOptions,
): GroveOverviewPatch[] {
  const out: GroveOverviewPatch[] = [];
  if (!overview || !plantings || plantings.length === 0 || !Number.isFinite(timeS)) return out;
  const { width, height } = overview;
  const [rowStart, rowEnd] = overview.rows;
  const circumferenceM = ctx.spec.circumferenceM;
  const ringWidthM = ctx.halfWidthM * 2;
  if (!(width > 0) || !(height > 0) || !(circumferenceM > 0) || !(ringWidthM > 0)) return out;
  const texS = circumferenceM / width;
  const texU = ringWidthM / height;
  const texArea = texS * texU;
  const mark = opts?.mark !== false;
  const pctx = getPlantContext(ctx);
  const sums = new Map<number, TexelSum>();
  const marks: {
    id: string;
    x: number;
    y: number;
    want: number;
    colour: readonly [number, number, number];
  }[] = [];

  const add = (x: number, y: number, w: number, c: readonly [number, number, number]): void => {
    if (y < rowStart || y >= rowEnd || !(w > 0)) return;
    const id = y * width + x;
    let t = sums.get(id);
    if (!t) {
      t = { x, y, w: 0, r: 0, g: 0, b: 0 };
      sums.set(id, t);
    }
    t.w += w;
    t.r += c[0] * w;
    t.g += c[1] * w;
    t.b += c[2] * w;
  };

  for (const planting of plantings) {
    const sp = pctx.species[planting?.speciesIndex] as CompiledPlantSpecies | undefined;
    if (!sp?.isTree || !planting.pos) continue;
    const { pos } = planting;
    if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s) || !Number.isFinite(pos.u)) continue;
    const extent = groveExtent(planting, plantingFit(ctx, planting), timeS);
    const R = extent.radiusM;
    if (!(R > 0) || !(extent.density > 0)) continue;
    const colour = leafColour(sp);
    const cS = floorMod(pos.ts0 * TILE_BASE_M + pos.s, circumferenceM);
    const cU = pos.u + ctx.halfWidthM;

    // To scale: spread the grove's disc over the texels it touches by point sampling.
    const n = Math.min(128, Math.max(16, Math.ceil((4 * R) / Math.min(texS, texU))));
    const step = (2 * R) / n;
    const share = (step * step * extent.density) / texArea;
    if (share * n * n >= GROVE_OVERVIEW_MIN_COVER * 0.25) {
      for (let j = 0; j < n; j++) {
        const dy = -R + (j + 0.5) * step;
        const y = Math.floor((cU + dy) / texU);
        if (y < 0 || y >= height) continue;
        for (let i = 0; i < n; i++) {
          const dx = -R + (i + 0.5) * step;
          if (dx * dx + dy * dy > R * R) continue;
          add(floorMod(Math.floor((cS + dx) / texS), width), y, share, colour);
        }
      }
    }

    // The mark: a full-grown grove's own texel, whatever the scale. Laid on after every
    // grove's to-scale cover is in, so the order of the records does not matter.
    if (mark && (extent.stage === 'grove' || extent.stage === 'mature')) {
      marks.push({
        id: String(planting.id),
        x: Math.min(width - 1, Math.floor(cS / texS)),
        y: Math.min(height - 1, Math.max(0, Math.floor(cU / texU))),
        want: GROVE_OVERVIEW_MARK_BLEND * extent.density,
        colour,
      });
    }
  }

  marks.sort((a, b) => b.want - a.want || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const m of marks) {
    const have = sums.get(m.y * width + m.x)?.w ?? 0;
    if (m.want > have) add(m.x, m.y, m.want - have, m.colour);
  }

  for (const t of [...sums.values()].sort((a, b) => a.y - b.y || a.x - b.x)) {
    if (t.w < GROVE_OVERVIEW_MIN_COVER) continue;
    const offset = ((t.y - rowStart) * width + t.x) * 4;
    if ((overview.albedo[offset + 3] as number) === 255) continue; // water
    const blend = Math.min(1, t.w) * OVERVIEW_PLANT_MAX_BLEND;
    const before: [number, number, number] = [
      overview.albedo[offset] as number,
      overview.albedo[offset + 1] as number,
      overview.albedo[offset + 2] as number,
    ];
    const target = [t.r / t.w, t.g / t.w, t.b / t.w];
    const rgb = before.map((byte, i) => {
      const a = byte * INV_255;
      const v = a + ((target[i] as number) - a) * blend;
      return Math.round(Math.min(1, Math.max(0, v)) * 255);
    }) as [number, number, number];
    if (rgb[0] === before[0] && rgb[1] === before[1] && rgb[2] === before[2]) continue;
    out.push({ x: t.x, y: t.y, offset, rgb, before });
  }
  return out;
}

/**
 * Writes the grove patches for ring time `timeS` into `overview.albedo` in place and returns
 * them (a small list: upload just those texels). Call it on an overview without grove
 * patches; to move to a later time, `undoGroveOverviewPatches` first, then apply again.
 */
export function applyGrovesToOverview(
  ctx: RingContext,
  overview: OverviewData,
  plantings: readonly Planting[],
  timeS: number,
  opts?: GroveOverviewOptions,
): GroveOverviewPatch[] {
  const patches = groveOverviewPatches(ctx, overview, plantings, timeS, opts);
  for (const p of patches) overview.albedo.set(p.rgb, p.offset);
  return patches;
}

/** Puts back the bytes `applyGrovesToOverview` replaced. */
export function undoGroveOverviewPatches(
  overview: OverviewData,
  patches: readonly GroveOverviewPatch[],
): void {
  for (const p of patches) overview.albedo.set(p.before, p.offset);
}
