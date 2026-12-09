// Coarse ring-wide ecology grid sizing and shared constants (task worldgen-ecology-grid, design 12).
import { dsqrt } from '@arcward/detmath';

/** Canonical feature flag name gating ecology activation downstream. */
export const ECOLOGY_FLAG = 'ecology';

/** Hard column cap on tracked species per ring (matching design 12's ~30-species target). */
export const ECOLOGY_MAX_SPECIES = 32;

/** Q0.16 unsigned fixed-point maximum (0 = absent, 65_535 = full reference carrying density). */
export const ECOLOGY_Q_MAX = 65_535;

/** Default simulated game seconds per ecology grid step (one game minute, design 12). */
export const ECOLOGY_DEFAULT_STEP_GAME_S = 60;

/** Default laptop-safe cell budget (<= 4.0 MiB per abundance buffer at 32 species). */
export const ECOLOGY_DEFAULT_MAX_CELLS = 65_536;

/** Default number of deterministic warmup steps run during `createEcologyGrid`. */
export const ECOLOGY_DEFAULT_WARMUP_STEPS = 16;

export const ECOLOGY_MIN_COLS = 4;
export const ECOLOGY_MIN_ROWS = 2;

export interface EcologyLayoutOptions {
  /** Maximum total cells `cols * rows` (must be an integer >= 8). Default `ECOLOGY_DEFAULT_MAX_CELLS`. */
  readonly maxCells?: number;
  /** Optional target cell edge length in metres (clamped upward if needed to stay within `maxCells`). */
  readonly targetCellSizeM?: number;
}

export interface EcologyGridLayout {
  /** Columns around the ring circumference `s` (toroidal wrap, `>= 4`). */
  readonly cols: number;
  /** Rows across the ring width `u` (reflective no-flux rim walls, `>= 2`). */
  readonly rows: number;
  /** Nominal square cell edge size in metres (`widthM / rows`). */
  readonly cellSizeM: number;
  /** Total cells (`cols * rows <= maxCells`). */
  readonly cellCount: number;
  /** Tracked species slots per cell (`0..ECOLOGY_MAX_SPECIES`). */
  readonly speciesCount: number;
  readonly circumferenceM: number;
  readonly widthM: number;
}

/**
 * Derives coarse ecology grid dimensions continuously from physical ring dimensions without
 * branching on open `ringClass` ids. Targets square aspect ratios (`circumferenceM / cols ≈ widthM / rows`)
 * while strictly guaranteeing `cols >= 4`, `rows >= 2`, and `cols * rows <= maxCells`.
 */
export function computeEcologyLayout(
  circumferenceM: number,
  widthM: number,
  speciesCount: number,
  opts: EcologyLayoutOptions = {},
): EcologyGridLayout {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    throw new RangeError(`computeEcologyLayout: invalid circumferenceM ${circumferenceM}`);
  }
  if (!Number.isFinite(widthM) || widthM <= 0) {
    throw new RangeError(`computeEcologyLayout: invalid widthM ${widthM}`);
  }
  if (!Number.isInteger(speciesCount) || speciesCount < 0) {
    throw new RangeError(`computeEcologyLayout: invalid speciesCount ${speciesCount}`);
  }
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const maxCells = safeOpts.maxCells ?? ECOLOGY_DEFAULT_MAX_CELLS;
  if (!Number.isSafeInteger(maxCells) || maxCells < ECOLOGY_MIN_COLS * ECOLOGY_MIN_ROWS) {
    throw new RangeError(`computeEcologyLayout: invalid maxCells ${maxCells}`);
  }

  const targetCellSizeM = safeOpts.targetCellSizeM;
  if (targetCellSizeM !== undefined) {
    if (!Number.isFinite(targetCellSizeM) || targetCellSizeM <= 0) {
      throw new RangeError(`computeEcologyLayout: invalid targetCellSizeM ${targetCellSizeM}`);
    }
  }

  const maxRowsAllowed = Math.floor(maxCells / ECOLOGY_MIN_COLS);
  const aspect = circumferenceM / widthM;
  const prod = maxCells * widthM;
  const ratio = Number.isFinite(prod)
    ? prod / circumferenceM
    : maxCells * (widthM / circumferenceM);
  const maxSquareRows = Number.isFinite(ratio) ? Math.floor(dsqrt(ratio)) : maxRowsAllowed;

  let rows: number;
  if (targetCellSizeM !== undefined) {
    const rawRequested = widthM / targetCellSizeM;
    const requestedRows = Number.isFinite(rawRequested) ? Math.round(rawRequested) : maxRowsAllowed;
    rows = Math.min(requestedRows, Math.max(ECOLOGY_MIN_ROWS, maxSquareRows));
  } else {
    rows = maxSquareRows;
  }
  rows = Math.max(ECOLOGY_MIN_ROWS, Math.min(maxRowsAllowed, rows));

  const maxColsForRows = Math.floor(maxCells / rows);
  const rawCols = rows * aspect;
  let cols = Number.isFinite(rawCols) ? Math.round(rawCols) : maxColsForRows;
  if (targetCellSizeM !== undefined) {
    const rawTargetCols = circumferenceM / targetCellSizeM;
    const targetCols = Number.isFinite(rawTargetCols)
      ? Math.max(ECOLOGY_MIN_COLS, Math.round(rawTargetCols))
      : maxColsForRows;
    cols = Math.min(cols, targetCols);
  }
  cols = Math.max(ECOLOGY_MIN_COLS, Math.min(maxColsForRows, cols));

  const cellSizeM = widthM / rows;
  const clampedSpecies = Math.min(speciesCount, ECOLOGY_MAX_SPECIES);

  return {
    cols,
    rows,
    cellSizeM,
    cellCount: cols * rows,
    speciesCount: clampedSpecies,
    circumferenceM,
    widthM,
  };
}
