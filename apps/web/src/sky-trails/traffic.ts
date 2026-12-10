// Deterministic high-altitude orbital cargo contrails & Kzinti glider vapor arcs
// curving along the Ringworld Arch (`?flags=sky-trails`, Refs #736).
import { fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { dcos, dsin, floorMod } from '@arcward/detmath';
import type { SkyTrailKind, SkyTrailNodeInput } from './render-bridge.ts';

export const SKY_TRAILS_CELL_M = 16_000;
export const SKY_TRAILS_CARGO_SLOTS = 6;
export const SKY_TRAILS_GLIDER_SLOTS = 6;
const TWO_PI = 6.283185307179586;

export interface SkyTrailsSample {
  readonly trails: readonly SkyTrailNodeInput[];
  readonly cargoCount: number;
  readonly gliderCount: number;
}

function hashCellU32(seed: number, cellS: number, slot: number): number {
  let x = (seed ^ Math.imul(cellS | 0, 0x9e3779b1) ^ Math.imul(slot + 1, 0x85ebca6b)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function unitFloat(seed: number, cellS: number, slot: number, salt: number): number {
  return hashCellU32(seed, cellS + salt * 313, slot) / 4294967296;
}

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

/** Overflow-safe modular `absS` in `[0, circM)` (finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`). */
export function wrapSkyTrailsAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const rawTs0 = Number.isFinite(pos.ts0) ? Math.trunc(pos.ts0) : 0;
  const rawS = Number.isFinite(pos.s) ? pos.s : 0;
  const tilesPerRing = circM / TILE_BASE_M;
  const tilePart = Number.isInteger(tilesPerRing)
    ? floorMod(rawTs0, tilesPerRing) * TILE_BASE_M
    : floorMod(rawTs0, circM) * TILE_BASE_M;
  const tileWrapped = Number.isFinite(tilePart) ? floorMod(tilePart, circM) : 0;
  const sWrapped = Number.isFinite(rawS) ? floorMod(rawS, circM) : 0;
  const sum = tileWrapped + sWrapped;
  const wrapped = Number.isFinite(sum) ? floorMod(sum, circM) : floorMod(tileWrapped, circM);
  return normZero(wrapped);
}

/**
 * Computes deterministic high-altitude orbital cargo contrails & Kzinti glider vapor arcs
 * around `observerPos` on `spec`, gently drifting along the Arch over `timeS` (frozen when `reducedMotion`).
 */
export function buildSkyTrailsSample(
  spec: RingSpec | null | undefined,
  observerPos: RingPos | null | undefined,
  timeS: number,
  reducedMotion = false,
): SkyTrailsSample {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { trails: [], cargoCount: 0, gliderCount: 0 };
  }
  const circ = Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 0;
  const halfW = Number.isFinite(spec.widthM) ? spec.widthM * 0.5 : 0;
  if (circ <= 0 || halfW <= 0) {
    return { trails: [], cargoCount: 0, gliderCount: 0 };
  }

  const safeTime = Number.isFinite(timeS) && !reducedMotion ? floorMod(timeS, 86_400 * 365) : 0;
  const obsAbsS = wrapSkyTrailsAbsS(observerPos, circ);
  const baseCell = Math.floor(obsAbsS / SKY_TRAILS_CELL_M);
  const seedNum =
    typeof spec.seed === 'bigint'
      ? Number(spec.seed & 0xffffffffn)
      : Number.isFinite(spec.seed)
        ? (spec.seed as number) >>> 0
        : 0;
  const maxU = Math.min(halfW * 0.72, 24_000);

  const trails: SkyTrailNodeInput[] = [];
  let cargoCount = 0;
  let gliderCount = 0;

  for (let i = 0; i < SKY_TRAILS_CARGO_SLOTS + SKY_TRAILS_GLIDER_SLOTS; i++) {
    const isCargo = i < SKY_TRAILS_CARGO_SLOTS;
    const kind: SkyTrailKind = isCargo ? 'cargo' : 'glider';
    const cellOffset = (i % 3) - 1;
    const cellS = baseCell + cellOffset;

    const uFrac = unitFloat(seedNum, cellS, i, 1) * 2 - 1;
    const sFrac = unitFloat(seedNum, cellS, i, 2);
    const angle = unitFloat(seedNum, cellS, i, 3) * TWO_PI;
    const speedMps = isCargo
      ? 280 + unitFloat(seedNum, cellS, i, 4) * 220
      : 68 + unitFloat(seedNum, cellS, i, 4) * 44;

    const tanS = dcos(angle);
    const tanU = dsin(angle) * (isCargo ? 0.42 : 0.72);
    const tanH = (unitFloat(seedNum, cellS, i, 5) - 0.45) * (isCargo ? 0.03 : 0.09);

    const driftM = speedMps * safeTime;
    const rawAbsS = cellS * SKY_TRAILS_CELL_M + sFrac * SKY_TRAILS_CELL_M + tanS * driftM;
    const wrappedAbsS = floorMod(rawAbsS, circ);
    const baseU = uFrac * maxU + tanU * (driftM * 0.35);
    const wrappedU = Math.max(-maxU, Math.min(maxU, baseU));

    const altM = isCargo
      ? 4_600 + unitFloat(seedNum, cellS, i, 6) * 5_200
      : 1_300 + unitFloat(seedNum, cellS, i, 6) * 1_450;

    const lengthM = isCargo
      ? 18_000 + unitFloat(seedNum, cellS, i, 7) * 22_000
      : 6_500 + unitFloat(seedNum, cellS, i, 7) * 6_500;
    const widthM = isCargo
      ? 52 + unitFloat(seedNum, cellS, i, 8) * 36
      : 20 + unitFloat(seedNum, cellS, i, 8) * 14;
    const curveU = (unitFloat(seedNum, cellS, i, 9) * 2 - 1) * (isCargo ? 750 : 1_350);
    const intensity = isCargo
      ? 0.85 + unitFloat(seedNum, cellS, i, 10) * 0.45
      : 0.9 + unitFloat(seedNum, cellS, i, 10) * 0.4;
    const phaseSeed = unitFloat(seedNum, cellS, i, 11) * TWO_PI;

    trails.push({
      pos: fromAbsS(wrappedAbsS, circ, wrappedU, altM),
      tanS,
      tanU,
      tanH,
      lengthM,
      widthM,
      curveU,
      intensity,
      kind,
      phaseSeed,
    });
    if (isCargo) {
      cargoCount++;
    } else {
      gliderCount++;
    }
  }

  return { trails, cargoCount, gliderCount };
}
