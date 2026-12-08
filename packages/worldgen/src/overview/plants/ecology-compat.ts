// Temporary structural mirror of `worldgen-ecology-grid` (#537, PR #558) matching
// `docs/tasks/worldgen-ecology-grid.md` and PR #558's column-major layout verbatim while PR #558
// completes review & merge. Deleted as soon as PR #558 lands on `main`, swapping imports
// directly to `../../ecology/index.ts`.
import { floorMod, type RingKey } from '@arcward/core';
import type { EcologicalRole, Habitat, TreeOfLife } from '../../life/tree-of-life/index.ts';

export const ECOLOGY_Q_MAX = 65_535;
const INV_Q_MAX = 1 / ECOLOGY_Q_MAX;

export interface EcologyGridLayout {
  readonly cols: number;
  readonly rows: number;
  readonly cellSizeM: number;
  readonly cellCount: number;
  readonly speciesCount: number;
  readonly circumferenceM: number;
  readonly widthM: number;
}

export interface EcologySpeciesEntry {
  readonly speciesIndex: number;
  readonly id: string;
  readonly lineageIndex: number;
  readonly habitat: Habitat;
  readonly role: EcologicalRole;
}

export interface EcologyFoodWeb {
  readonly species: readonly EcologySpeciesEntry[];
}

export interface EcologyGrid {
  readonly ringKey: RingKey;
  readonly layout: EcologyGridLayout;
  readonly foodWeb: EcologyFoodWeb;
  /** Column-major species abundances in Q0.16 (`(col * rows + row) * speciesCount + slot`). */
  current: Uint16Array;
  next: Uint16Array;
  readonly damageQ16: Uint16Array;
  stepIndex: number;
}

/** Bilinear toroidal-s / clamped-u read of `grid.current` normalized to `[0, 1]`. */
export function sampleEcologyInto(
  grid: EcologyGrid,
  sNorm: number,
  uNorm: number,
  out: Float32Array,
): Float32Array {
  const { cols, rows, speciesCount } = grid.layout;
  if (out.length < speciesCount) {
    throw new RangeError(
      `sampleEcologyInto: out.length ${out.length} < speciesCount ${speciesCount}`,
    );
  }
  if (speciesCount === 0) return out;

  const sWrap = sNorm >= 0 && sNorm < 1 ? sNorm : floorMod(sNorm, 1);
  const uClamp = uNorm < -1 ? -1 : Math.min(uNorm, 1);
  const cur = grid.current;

  const fx = sWrap * cols - 0.5;
  const fy = (uClamp + 1) * 0.5 * rows - 0.5;
  const c0Raw = Math.floor(fx);
  const tx = fx - c0Raw;
  const c0 = floorMod(c0Raw, cols);
  const c1 = c0 + 1 === cols ? 0 : c0 + 1;

  let r0: number;
  let r1: number;
  let ty: number;
  if (fy <= 0) {
    r0 = 0;
    r1 = 0;
    ty = 0;
  } else if (fy >= rows - 1) {
    r0 = rows - 1;
    r1 = rows - 1;
    ty = 0;
  } else {
    r0 = Math.floor(fy);
    r1 = r0 + 1;
    ty = fy - r0;
  }

  const w00 = (1 - tx) * (1 - ty) * INV_Q_MAX;
  const w10 = tx * (1 - ty) * INV_Q_MAX;
  const w01 = (1 - tx) * ty * INV_Q_MAX;
  const w11 = tx * ty * INV_Q_MAX;

  const b00 = (c0 * rows + r0) * speciesCount;
  const b10 = (c1 * rows + r0) * speciesCount;
  const b01 = (c0 * rows + r1) * speciesCount;
  const b11 = (c1 * rows + r1) * speciesCount;

  for (let i = 0; i < speciesCount; i++) {
    out[i] =
      (cur[b00 + i] as number) * w00 +
      (cur[b10 + i] as number) * w10 +
      (cur[b01 + i] as number) * w01 +
      (cur[b11 + i] as number) * w11;
  }
  return out;
}

/** Temporary test helper mirroring `createEcologyGrid` for staged draft unit tests. */
export function createMirrorEcologyGrid(
  tree: TreeOfLife,
  cols: number,
  rows: number,
  circumferenceM: number,
  widthM: number,
  fillDensityQ16 = 32_768,
): EcologyGrid {
  const species: EcologySpeciesEntry[] = tree.species.slice(0, 32).map((sp, idx) => ({
    speciesIndex: idx,
    id: sp.id,
    lineageIndex: sp.lineageIndex,
    habitat: sp.habitat,
    role: sp.role,
  }));
  const speciesCount = species.length;
  const cellCount = cols * rows;
  const current = new Uint16Array(cellCount * speciesCount);
  const next = new Uint16Array(cellCount * speciesCount);
  const damageQ16 = new Uint16Array(cellCount);
  current.fill(fillDensityQ16);
  return {
    ringKey: tree.biosphere.ringKey,
    layout: {
      cols,
      rows,
      cellSizeM: circumferenceM / cols,
      cellCount,
      speciesCount,
      circumferenceM,
      widthM,
    },
    foodWeb: { species },
    current,
    next,
    damageQ16,
    stepIndex: 0,
  };
}

/** Temporary test helper mirroring `applyCellDelta` for staged draft unit tests. */
export function applyMirrorCellDelta(
  grid: EcologyGrid,
  col: number,
  row: number,
  speciesSlot: number,
  deltaQ16: number,
): number {
  const { cols, rows, speciesCount } = grid.layout;
  const c = floorMod(Math.trunc(col), cols);
  const r = Math.max(0, Math.min(rows - 1, Math.trunc(row)));
  const off = (c * rows + r) * speciesCount + speciesSlot;
  const nextVal = Math.max(
    0,
    Math.min(ECOLOGY_Q_MAX, (grid.current[off] ?? 0) + Math.trunc(deltaQ16)),
  );
  grid.current[off] = nextVal;
  return nextVal;
}

/** Temporary test helper mirroring `setCellDamage` + producer depression step for staged draft tests. */
export function setMirrorCellDamage(
  grid: EcologyGrid,
  col: number,
  row: number,
  damageQ16: number,
): void {
  const { cols, rows } = grid.layout;
  const c = floorMod(Math.trunc(col), cols);
  const r = Math.max(0, Math.min(rows - 1, Math.trunc(row)));
  grid.damageQ16[c * rows + r] = Math.max(0, Math.min(ECOLOGY_Q_MAX, Math.trunc(damageQ16)));
}

export function stepMirrorEcologyGrid(grid: EcologyGrid): void {
  const { cols, rows, speciesCount } = grid.layout;
  const cellCount = cols * rows;
  for (let cell = 0; cell < cellCount; cell++) {
    const dmg = grid.damageQ16[cell] ?? 0;
    const base = cell * speciesCount;
    for (let s = 0; s < speciesCount; s++) {
      const cur = grid.current[base + s] ?? 0;
      const entry = grid.foodWeb.species[s];
      if (entry?.role === 'producer' && dmg > 0) {
        const survQ16 = ECOLOGY_Q_MAX - ((dmg * 3) >> 2);
        grid.next[base + s] = (Math.imul(cur, survQ16) >>> 0) >>> 16;
      } else {
        grid.next[base + s] = cur;
      }
    }
  }
  const tmp = grid.current;
  grid.current = grid.next;
  grid.next = tmp;
  grid.stepIndex += 1;
}
