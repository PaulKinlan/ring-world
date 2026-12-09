// Compact ecology-slot pigment and canopy-gain palette for the whole-ring plant overview overlay
// (task `worldgen-overview-plants`, design 03 & 12). Pure Layer-4 exact arithmetic.
import type { RingKey } from '@arcward/core';
import { clamp, lerp } from '@arcward/detmath';
import type { EcologyGrid } from '../../ecology/index.ts';
import type { TreeOfLife } from '../../life/tree-of-life/index.ts';

/** Canonical feature flag gating plant-cover tinting over `OverviewData.albedo`. */
export const OVERVIEW_PLANTS_FLAG = 'overview-plants';

/** Default upper cap on linear canopy opacity in `[0, 1]` so macro-terrain stays legible. */
export const OVERVIEW_PLANT_MAX_BLEND = 0.78;

/** Default half-saturation constant for `cover = maxBlend * B / (B + halfSat)`. */
export const OVERVIEW_PLANT_HALF_SAT = 0.45;

/** Default linear mix weight of `plant.barkColour` into tree leaf midpoint (`0` for groundcover). */
export const OVERVIEW_TREE_BARK_WEIGHT = 0.15;

/** Default relative canopy gain for tree ecology slots. */
export const OVERVIEW_TREE_CANOPY_GAIN = 1.0;

/** Default relative canopy gain for groundcover (or `plant`-less terrestrial/wall producer) slots. */
export const OVERVIEW_GROUNDCOVER_CANOPY_GAIN = 0.55;

/** Altitude above water where overview treeline taper begins (metres, matching `density.ts`). */
export const OVERVIEW_PLANT_ALT_START_M = 1400;

/** Altitude above water where overview plant cover reaches 0 (metres, matching `density.ts`). */
export const OVERVIEW_PLANT_ALT_END_M = 2100;

/** Minimum shoreline taper multiplier at `heightAboveWaterM = 0` (matching `density.ts`). */
export const OVERVIEW_PLANT_SHORE_MIN = 0.55;

/** Height above water where shoreline taper reaches `1.0` (metres, matching `density.ts`). */
export const OVERVIEW_PLANT_SHORE_HEIGHT_M = 6;

export interface OverviewPlantPaletteOptions {
  /** Linear mix weight of `barkColour` into tree leaf midpoint in `[0, 1]`. Default 0.15. */
  readonly barkWeight?: number;
  /** Relative canopy gain for tree producer slots (`>= 0`). Default 1.0. */
  readonly treeCanopyGain?: number;
  /** Relative canopy gain for groundcover / non-tree terrestrial producer slots (`>= 0`). Default 0.55. */
  readonly groundcoverCanopyGain?: number;
}

export interface OverviewPlantPalette {
  readonly ringKey: RingKey;
  readonly speciesCount: number;
  /** `1` for terrestrial/wall producer slots; `0` for fauna, `'sea'`, and `'air'`. */
  readonly mask: Uint8Array;
  /** `1` when active and `species.plant?.kind === 'tree'`, else `0`. */
  readonly isTree: Uint8Array;
  /** Pre-clamped linear red channel in `[0, 1]` indexed by ecology slot. */
  readonly r: Float32Array;
  /** Pre-clamped linear green channel in `[0, 1]` indexed by ecology slot. */
  readonly g: Float32Array;
  /** Pre-clamped linear blue channel in `[0, 1]` indexed by ecology slot. */
  readonly b: Float32Array;
  /** Non-negative relative canopy weight per ecology slot (`0` whenever `mask[i] === 0`). */
  readonly canopyGain: Float32Array;
}

const INV_2 = 0.5;

function finiteOrZero(v: number): number {
  return Number.isFinite(v) ? v : 0;
}

function clampUnitChannel(v: number): number {
  return Number.isFinite(v) ? clamp(v, 0, 1) : 0;
}

/**
 * Builds the flat per-ecology-slot pigment and canopy-gain table for `applyOverviewPlants`.
 * Selects only terrestrial and wall `producer` slots (`habitat !== 'sea' && habitat !== 'air'`).
 */
export function buildOverviewPlantPalette(
  tree: TreeOfLife,
  grid: Pick<EcologyGrid, 'ringKey' | 'foodWeb'>,
  opts?: Readonly<OverviewPlantPaletteOptions>,
): OverviewPlantPalette {
  if (!tree?.biosphere || !Array.isArray(tree.species)) {
    throw new RangeError('buildOverviewPlantPalette: tree must be a valid TreeOfLife');
  }
  if (!grid?.foodWeb || !Array.isArray(grid.foodWeb.species)) {
    throw new RangeError('buildOverviewPlantPalette: grid must have a valid foodWeb');
  }
  if (tree.biosphere.ringKey !== grid.ringKey) {
    throw new Error(
      `buildOverviewPlantPalette: ringKey mismatch (tree=${tree.biosphere.ringKey}, grid=${grid.ringKey})`,
    );
  }
  const barkWeight = opts?.barkWeight ?? OVERVIEW_TREE_BARK_WEIGHT;
  if (!Number.isFinite(barkWeight) || barkWeight < 0 || barkWeight > 1) {
    throw new RangeError(
      `buildOverviewPlantPalette: barkWeight (${barkWeight}) must be finite in [0, 1]`,
    );
  }
  const treeCanopyGain = opts?.treeCanopyGain ?? OVERVIEW_TREE_CANOPY_GAIN;
  if (!Number.isFinite(treeCanopyGain) || treeCanopyGain < 0) {
    throw new RangeError(
      `buildOverviewPlantPalette: treeCanopyGain (${treeCanopyGain}) must be finite and >= 0`,
    );
  }
  const groundcoverCanopyGain = opts?.groundcoverCanopyGain ?? OVERVIEW_GROUNDCOVER_CANOPY_GAIN;
  if (!Number.isFinite(groundcoverCanopyGain) || groundcoverCanopyGain < 0) {
    throw new RangeError(
      `buildOverviewPlantPalette: groundcoverCanopyGain (${groundcoverCanopyGain}) must be finite and >= 0`,
    );
  }

  const entries = grid.foodWeb.species;
  const speciesCount = entries.length;
  const mask = new Uint8Array(speciesCount);
  const isTree = new Uint8Array(speciesCount);
  const r = new Float32Array(speciesCount);
  const g = new Float32Array(speciesCount);
  const b = new Float32Array(speciesCount);
  const canopyGain = new Float32Array(speciesCount);

  for (let i = 0; i < speciesCount; i++) {
    const entry = entries[i];
    if (!entry) {
      throw new Error(`buildOverviewPlantPalette: missing foodWeb entry at slot ${i}`);
    }
    const sp = Number.isInteger(entry.speciesIndex) ? tree.species[entry.speciesIndex] : undefined;
    if (sp === undefined || sp.id !== entry.id) {
      throw new Error(
        `buildOverviewPlantPalette: foodWeb slot ${i} (speciesIndex=${entry.speciesIndex}, id=${entry.id}) does not match tree.species`,
      );
    }

    if (entry.role !== 'producer' || entry.habitat === 'sea' || entry.habitat === 'air') {
      continue;
    }

    mask[i] = 1;
    const plant = sp.plant;
    if (plant !== undefined) {
      const leaf0 = plant.leafColours?.[0];
      const leaf1 = plant.leafColours?.[1];
      let cr = (finiteOrZero(leaf0?.[0] ?? 0) + finiteOrZero(leaf1?.[0] ?? 0)) * INV_2;
      let cg = (finiteOrZero(leaf0?.[1] ?? 0) + finiteOrZero(leaf1?.[1] ?? 0)) * INV_2;
      let cb = (finiteOrZero(leaf0?.[2] ?? 0) + finiteOrZero(leaf1?.[2] ?? 0)) * INV_2;
      if (plant.kind === 'tree') {
        isTree[i] = 1;
        const bark = plant.barkColour;
        cr = lerp(cr, finiteOrZero(bark?.[0] ?? 0), barkWeight);
        cg = lerp(cg, finiteOrZero(bark?.[1] ?? 0), barkWeight);
        cb = lerp(cb, finiteOrZero(bark?.[2] ?? 0), barkWeight);
        canopyGain[i] = treeCanopyGain;
      } else {
        canopyGain[i] = groundcoverCanopyGain;
      }
      r[i] = clampUnitChannel(cr);
      g[i] = clampUnitChannel(cg);
      b[i] = clampUnitChannel(cb);
    } else {
      const baseCol = sp.baseColour;
      r[i] = clampUnitChannel(baseCol?.[0] ?? 0);
      g[i] = clampUnitChannel(baseCol?.[1] ?? 0);
      b[i] = clampUnitChannel(baseCol?.[2] ?? 0);
      canopyGain[i] = groundcoverCanopyGain;
    }
  }

  return {
    ringKey: grid.ringKey,
    speciesCount,
    mask,
    isTree,
    r,
    g,
    b,
    canopyGain,
  };
}
