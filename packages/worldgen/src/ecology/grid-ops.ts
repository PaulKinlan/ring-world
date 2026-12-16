// Ecology grid mutations and zero-alloc sampling/mass queries.
import { floorMod } from '@arcward/core';
import type { EcologyGrid, SampleEcologyOptions } from './grid-types.ts';
import { ECOLOGY_Q_MAX } from './layout.ts';

/**
 * Applies an integer abundance delta to `(col, row, speciesSlot)`, wrapping `col` modulo `cols`,
 * clamping `row` to `[0, rows - 1]`, and saturating the stored value to `[0, ECOLOGY_Q_MAX]`.
 */
export function applyCellDelta(
  grid: EcologyGrid,
  col: number,
  row: number,
  speciesSlot: number,
  deltaQ16: number,
): number {
  if (grid.inStep) {
    throw new Error('applyCellDelta: cannot mutate grid while grid.inStep is true');
  }
  const { cols, rows, speciesCount } = grid.layout;
  if (!Number.isInteger(speciesSlot) || speciesSlot < 0 || speciesSlot >= speciesCount) {
    throw new RangeError(`applyCellDelta: speciesSlot ${speciesSlot} out of [0, ${speciesCount})`);
  }
  if (!Number.isFinite(deltaQ16)) {
    throw new RangeError(`applyCellDelta: deltaQ16 must be finite, got ${deltaQ16}`);
  }
  if (!Number.isInteger(col) || !Number.isInteger(row)) {
    throw new RangeError(`applyCellDelta: col=${col} row=${row} must be integers`);
  }
  const wrappedCol = floorMod(col, cols);
  const clampedRow = row < 0 ? 0 : row >= rows ? rows - 1 : row;
  const idx = (wrappedCol * rows + clampedRow) * speciesCount + speciesSlot;
  const cur = grid.current[idx] as number;
  const nextVal = Math.round(cur + deltaQ16);
  const clamped = nextVal <= 0 ? 0 : Math.min(nextVal, ECOLOGY_Q_MAX);
  grid.current[idx] = clamped;
  return clamped;
}

/** Sets per-cell environmental damage (`0` healthy .. `ECOLOGY_Q_MAX` devastated). */
export function setCellDamage(
  grid: EcologyGrid,
  col: number,
  row: number,
  damageQ16: number,
): void {
  if (grid.inStep) {
    throw new Error('setCellDamage: cannot mutate grid while grid.inStep is true');
  }
  const { cols, rows } = grid.layout;
  if (!Number.isInteger(col) || !Number.isInteger(row)) {
    throw new RangeError(`setCellDamage: col=${col} row=${row} must be integers`);
  }
  if (!Number.isFinite(damageQ16)) {
    throw new RangeError(`setCellDamage: damageQ16 must be finite, got ${damageQ16}`);
  }
  const wrappedCol = floorMod(col, cols);
  const clampedRow = row < 0 ? 0 : row >= rows ? rows - 1 : row;
  const clamped = Math.max(0, Math.min(ECOLOGY_Q_MAX, Math.round(damageQ16)));
  grid.damageQ16[wrappedCol * rows + clampedRow] = clamped;
}

/**
 * Allocation-free query normalizing `grid.current` species abundances into `[0, 1]` inside `out`
 * at `(sNorm, uNorm)` (wrapping `sNorm` toroidally via `floorMod`, clamping `uNorm` to `[-1, 1]`).
 */
export function sampleEcologyInto(
  grid: EcologyGrid,
  sNorm: number,
  uNorm: number,
  out: Float32Array,
  opts?: Readonly<SampleEcologyOptions>,
): Float32Array {
  const { cols, rows, speciesCount } = grid.layout;
  if (!Number.isSafeInteger(cols) || cols <= 0 || !Number.isSafeInteger(rows) || rows <= 0) {
    throw new RangeError(`sampleEcologyInto: invalid layout ${cols}x${rows}`);
  }
  if (!Number.isFinite(sNorm) || !Number.isFinite(uNorm)) {
    throw new RangeError(`sampleEcologyInto: sNorm=${sNorm} uNorm=${uNorm} must be finite`);
  }
  if (out.length < speciesCount) {
    throw new RangeError(
      `sampleEcologyInto: out.length ${out.length} < speciesCount ${speciesCount}`,
    );
  }
  if (speciesCount === 0) return out;

  const sWrap = sNorm >= 0 && sNorm < 1 ? sNorm : floorMod(sNorm, 1);
  const uClamp = uNorm < -1 ? -1 : Math.min(uNorm, 1);
  const invQ = 1 / ECOLOGY_Q_MAX;
  const cur = grid.current;

  if (opts?.mode === 'nearest') {
    const col = Math.min(cols - 1, Math.floor(sWrap * cols));
    const row = Math.min(rows - 1, Math.floor((uClamp + 1) * 0.5 * rows));
    const base = (col * rows + row) * speciesCount;
    for (let sp = 0; sp < speciesCount; sp++) {
      out[sp] = (cur[base + sp] as number) * invQ;
    }
    return out;
  }

  // Bilinear interpolation across cell centres (wrapping s toroidally, clamping u at rim walls).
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

  const w00 = (1 - tx) * (1 - ty) * invQ;
  const w10 = tx * (1 - ty) * invQ;
  const w01 = (1 - tx) * ty * invQ;
  const w11 = tx * ty * invQ;

  const b00 = (c0 * rows + r0) * speciesCount;
  const b10 = (c1 * rows + r0) * speciesCount;
  const b01 = (c0 * rows + r1) * speciesCount;
  const b11 = (c1 * rows + r1) * speciesCount;

  for (let sp = 0; sp < speciesCount; sp++) {
    out[sp] =
      (cur[b00 + sp] as number) * w00 +
      (cur[b10 + sp] as number) * w10 +
      (cur[b01 + sp] as number) * w01 +
      (cur[b11 + sp] as number) * w11;
  }
  return out;
}

/** Exact integer sum of `speciesSlot` across every cell in `grid.current` (for tests/diagnostics). */
export function totalSpeciesMass(grid: EcologyGrid, speciesSlot: number): bigint {
  const { cellCount, speciesCount } = grid.layout;
  if (!Number.isInteger(speciesSlot) || speciesSlot < 0 || speciesSlot >= speciesCount) {
    throw new RangeError(
      `totalSpeciesMass: speciesSlot ${speciesSlot} out of [0, ${speciesCount})`,
    );
  }
  const cur = grid.current;
  let sum = 0n;
  for (let cell = 0; cell < cellCount; cell++) {
    sum += BigInt(cur[cell * speciesCount + speciesSlot] as number);
  }
  return sum;
}
