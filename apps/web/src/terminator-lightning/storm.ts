// Deterministic Terminator storm-front cell builder & twilight front activity evaluator
// for `?flags=rim-lightning` (`@arcward/light` + `@arcward/detmath`, Refs #736).
import { fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { dcos, dsin, floorMod } from '@arcward/detmath';
import { createLightSample, lightAtInto } from '@arcward/light';
import type { TerminatorStormCellInput } from './render-bridge.ts';

export const RIM_LIGHTNING_CELL_M = 22_000;
export const RIM_LIGHTNING_MAX_CELLS = 8;
const TWO_PI = 6.283185307179586;

const sharedLightSample = createLightSample();

export interface TerminatorStormSample {
  readonly stormActivity: number;
  readonly cells: readonly TerminatorStormCellInput[];
  readonly activeCount: number;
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
  return hashCellU32(seed, cellS + salt * 293, slot) / 4294967296;
}

function safeAbsS(pos: RingPos, circM: number): number {
  const tilesPerRing = circM / TILE_BASE_M;
  if (!Number.isFinite(tilesPerRing) || tilesPerRing <= 0) return 0;
  const rawTs0 = Number.isFinite(pos.ts0) ? floorMod(pos.ts0, tilesPerRing) : 0;
  const rawS = Number.isFinite(pos.s) ? pos.s : 0;
  const total = rawTs0 * TILE_BASE_M + rawS;
  return Number.isFinite(total) ? floorMod(total, circM) : 0;
}

/**
 * Evaluates Terminator thermal contrast using `@arcward/light` (`sunVisible` twilight band
 * `0.02..0.80`) and builds storm-front electrical cells & sprite halos around `observerPos`.
 */
export function buildTerminatorStormSample(
  spec: RingSpec,
  observerPos: RingPos,
  ringTimeS: number,
  reducedMotion = false,
): TerminatorStormSample {
  const circ = spec && Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 0;
  const halfW = spec && Number.isFinite(spec.widthM) ? spec.widthM * 0.5 : 0;
  const airDensity =
    spec && Number.isFinite(spec.atmosphere?.density) ? spec.atmosphere.density : 0;
  if (circ <= 0 || halfW <= 0 || airDensity <= 0.005) {
    return { stormActivity: 0, cells: [], activeCount: 0 };
  }

  const obsAbsS = safeAbsS(observerPos, circ);
  const safeRingTime = Number.isFinite(ringTimeS) ? ringTimeS : 0;

  let sunVis = 0.25;
  try {
    lightAtInto(spec, obsAbsS, observerPos.u, safeRingTime, sharedLightSample);
    sunVis = Number.isFinite(sharedLightSample.sunVisible)
      ? Math.min(Math.max(sharedLightSample.sunVisible, 0), 1)
      : 0.25;
  } catch {
    sunVis = 0.25;
  }

  // Terminator electrical storm fronts ignite along the hot-to-cold dusk/dawn transition
  // and deep umbra cloud decks, fading to zero in clear bright midday (sunVis >= 0.85).
  if (sunVis >= 0.85) {
    return { stormActivity: 0, cells: [], activeCount: 0 };
  }

  // Bell curve peaking cleanly at sunVis ~ 0.35 twilight terminator, remaining subtle in umbra.
  const twilightFactor = Math.min(1, Math.max(0.28, 1.0 - Math.abs(sunVis - 0.32) * 1.45));
  const stormActivity = Math.min(1.25, twilightFactor * Math.min(1.2, Math.max(0.4, airDensity)));

  if (stormActivity <= 0.02) {
    return { stormActivity: 0, cells: [], activeCount: 0 };
  }

  const baseCell = Math.floor(obsAbsS / RIM_LIGHTNING_CELL_M);
  const seedNum =
    typeof spec.seed === 'bigint'
      ? Number(spec.seed & 0xffffffffn)
      : Number.isFinite(spec.seed)
        ? (spec.seed as number) >>> 0
        : 0;
  const maxU = Math.min(halfW * 0.72, 26_000);
  const calmPhase = reducedMotion ? 0 : safeRingTime;

  const cells: TerminatorStormCellInput[] = [];
  for (let i = 0; i < RIM_LIGHTNING_MAX_CELLS; i++) {
    const cellS = baseCell + ((i % 3) - 1);
    const sFrac = unitFloat(seedNum, cellS, i, 1);
    const uFrac = unitFloat(seedNum, cellS, i, 2) * 2 - 1;
    const az = unitFloat(seedNum, cellS, i, 3) * TWO_PI;

    const driftM = reducedMotion ? 0 : (calmPhase * 32) % 8_000;
    const rawAbsS = cellS * RIM_LIGHTNING_CELL_M + sFrac * RIM_LIGHTNING_CELL_M + driftM;
    const wrappedAbsS = floorMod(rawAbsS, circ);
    const wrappedU = Math.max(-maxU, Math.min(maxU, uFrac * maxU));

    const axisS = dcos(az) * 0.08;
    const axisU = dsin(az) * 0.08;
    const axisH = 0.99;

    const baseH = 380 + unitFloat(seedNum, cellS, i, 4) * 520;
    const heightM = 3_600 + unitFloat(seedNum, cellS, i, 5) * 2_400;
    const widthM = 240 + unitFloat(seedNum, cellS, i, 6) * 240;
    const spriteOffsetM = 2_000 + unitFloat(seedNum, cellS, i, 7) * 1_600;
    const intensity = 0.85 + unitFloat(seedNum, cellS, i, 8) * 0.55;
    const phaseSeed = unitFloat(seedNum, cellS, i, 9) * TWO_PI;

    cells.push({
      pos: fromAbsS(wrappedAbsS, circ, wrappedU, baseH),
      axisS,
      axisU,
      axisH,
      heightM,
      widthM,
      spriteOffsetM,
      intensity,
      phaseSeed,
    });
  }

  return {
    stormActivity,
    cells,
    activeCount: cells.length,
  };
}
