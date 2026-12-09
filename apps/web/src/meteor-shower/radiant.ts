// Deterministic radiant meteoroid streak generator & dusk/umbra daylight sampler
// for `?flags=meteor-shower` (`@arcward/light` + `@arcward/detmath`, Refs #736).
import { fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { dcos, dsin, floorMod } from '@arcward/detmath';
import { createLightSample, lightAtInto } from '@arcward/light';
import type { MeteorIonPalette, MeteorStreakInput } from './render-bridge.ts';

export const METEOR_CELL_M = 20_000;
export const METEOR_STREAKS_COUNT = 10;
export const METEOR_DAYLIGHT_CUTOFF = 0.65;
const TWO_PI = 6.283185307179586;

const sharedLightSample = createLightSample();

export interface MeteorRadiantSample {
  readonly daylight: number;
  readonly streaks: readonly MeteorStreakInput[];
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
  return hashCellU32(seed, cellS + salt * 271, slot) / 4294967296;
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
 * Evaluates local Ringworld solar visibility (`0` umbra .. `1` bright noon) via `@arcward/light`
 * and produces deterministic radiant meteoroid ablation streaks when dusk/umbra conditions hold.
 */
export function buildMeteorRadiantSample(
  spec: RingSpec,
  observerPos: RingPos,
  ringTimeS: number,
  reducedMotion = false,
): MeteorRadiantSample {
  const circ = spec && Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 0;
  const halfW = spec && Number.isFinite(spec.widthM) ? spec.widthM * 0.5 : 0;
  const airDensity =
    spec && Number.isFinite(spec.atmosphere?.density) ? spec.atmosphere.density : 0;
  if (circ <= 0 || halfW <= 0 || airDensity <= 0.005) {
    return { daylight: 1, streaks: [], activeCount: 0 };
  }

  const obsAbsS = safeAbsS(observerPos, circ);
  const safeRingTime = Number.isFinite(ringTimeS) ? ringTimeS : 0;

  let daylight = 0;
  try {
    lightAtInto(spec, obsAbsS, observerPos.u, safeRingTime, sharedLightSample);
    daylight = Number.isFinite(sharedLightSample.sunVisible)
      ? Math.min(Math.max(sharedLightSample.sunVisible, 0), 1)
      : 0;
  } catch {
    daylight = 0;
  }

  if (daylight > METEOR_DAYLIGHT_CUTOFF) {
    return { daylight, streaks: [], activeCount: 0 };
  }

  const baseCell = Math.floor(obsAbsS / METEOR_CELL_M);
  const seedNum =
    typeof spec.seed === 'bigint'
      ? Number(spec.seed & 0xffffffffn)
      : Number.isFinite(spec.seed)
        ? (spec.seed as number) >>> 0
        : 0;
  const maxU = Math.min(halfW * 0.72, 24_000);
  const animPhase = reducedMotion ? 0 : safeRingTime;

  // Radiant shared direction with gentle per-streak scatter so shower arcs read cohesively.
  const radiantAz = unitFloat(seedNum, 0, 0, 17) * TWO_PI;
  const baseDirS = dcos(radiantAz);
  const baseDirU = dsin(radiantAz);

  const streaks: MeteorStreakInput[] = [];
  const palettes: readonly MeteorIonPalette[] = ['bolide', 'emerald', 'amber'];

  for (let i = 0; i < METEOR_STREAKS_COUNT; i++) {
    const slotEpoch = reducedMotion ? 0 : Math.floor(animPhase * 0.08 + i * 0.13);
    const cellS = baseCell + ((i % 3) - 1);
    const sFrac = unitFloat(seedNum, cellS + slotEpoch * 19, i, 1);
    const uFrac = unitFloat(seedNum, cellS + slotEpoch * 19, i, 2) * 2 - 1;

    const jitter = (unitFloat(seedNum, cellS, i, 3) - 0.5) * 0.24;
    const az = radiantAz + jitter;
    const dirS = dcos(az) * 0.88 + baseDirS * 0.12;
    const dirU = dsin(az) * 0.88 + baseDirU * 0.12;
    const dirH = -(0.28 + unitFloat(seedNum, cellS, i, 4) * 0.34);

    const driftM = reducedMotion ? 0 : (animPhase * 620 + i * 400) % 9_000;
    const rawAbsS = cellS * METEOR_CELL_M + sFrac * METEOR_CELL_M + dirS * driftM;
    const wrappedAbsS = floorMod(rawAbsS, circ);
    const altM = 4_200 + unitFloat(seedNum, cellS, i, 5) * 6_400;
    const wrappedU = Math.max(-maxU, Math.min(maxU, uFrac * maxU));

    const lengthM = 6_500 + unitFloat(seedNum, cellS, i, 6) * 11_000;
    const widthM = 38 + unitFloat(seedNum, cellS, i, 7) * 52;
    const dropM = 280 + unitFloat(seedNum, cellS, i, 8) * 420;
    const intensity = 1.05 + unitFloat(seedNum, cellS, i, 9) * 0.55;
    const palette = palettes[i % palettes.length] ?? 'bolide';
    const phaseSeed = unitFloat(seedNum, cellS, i, 10) * TWO_PI;

    streaks.push({
      pos: fromAbsS(wrappedAbsS, circ, wrappedU, altM),
      dirS,
      dirU,
      dirH,
      lengthM,
      widthM,
      dropM,
      intensity,
      palette,
      phaseSeed,
    });
  }

  return {
    daylight,
    streaks,
    activeCount: streaks.length,
  };
}
