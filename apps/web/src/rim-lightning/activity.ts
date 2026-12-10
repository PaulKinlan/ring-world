// Deterministic rimwall atmospheric sheet-lightning & storm-front activity model
// (`?flags=rim-lightning`, Refs #2331). Uses `@arcward/light` + `@arcward/detmath`.
// Strictly obeys WCAG 2.3.1 pulse rate <= 0.22 Hz (calm sheet glow / slow squall swells).
import { floorMod, fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import { createLightSample, lightAtInto } from '@arcward/light';
import {
  RIM_LIGHTNING_WCAG_MAX_HZ,
  type RimLightningActivityInput,
  type RimLightningCellRenderInput,
  type RimLightningPaletteId,
} from './render-bridge.ts';

export interface RimLightningComputeResult {
  readonly activity: RimLightningActivityInput;
  readonly cells: readonly RimLightningCellRenderInput[];
  readonly stormPercent: number;
  readonly pulseHz: number;
  readonly phaseLabel: 'CALM' | 'CHARGING' | 'SQUALL-LINE' | 'ECLIPSE-SURGE';
}

const lightScratch = createLightSample();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownFiniteNumber(rec: Record<string, unknown>, key: string): number | null {
  if (!Object.hasOwn(rec, key)) return null;
  const v = rec[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
}

function roundToPercent(fraction: number): number {
  const scaled = clamp(fraction, 0, 1) * 100;
  const floored = Math.floor(scaled);
  return scaled - floored >= 0.5 ? floored + 1 : floored;
}

/**
 * Overflow-safe circumferential wrap for `pos` onto `[0, circM)`.
 * Uses modular `TILE_BASE_M` arithmetic so huge `ts0 = 1e305` and `s = 1e308` stay finite (`-0 -> 0`).
 */
export function wrapRimLightningAbsS(pos: RingPos, circM: number): number {
  if (!isPlainRecord(pos) || !Number.isFinite(circM) || circM <= 0) return 0;
  const ts0 = ownFiniteNumber(pos, 'ts0');
  const s = ownFiniteNumber(pos, 's');
  if (ts0 === null || s === null) return 0;
  const absProd = ts0 * TILE_BASE_M;
  if (Number.isFinite(absProd) && Number.isFinite(absProd + s)) {
    return cleanZero(floorMod(absProd + s, circM));
  }
  const tileRem = floorMod(TILE_BASE_M, circM);
  const ts0Mod = floorMod(ts0, circM);
  const prod = ts0Mod * tileRem;
  const wrappedS = floorMod(s, circM);
  const total = Number.isFinite(prod)
    ? floorMod(floorMod(prod, circM) + wrappedS, circM)
    : wrappedS;
  return Number.isFinite(total) ? cleanZero(total) : 0;
}

function emptyCalmResult(skyLight: number): RimLightningComputeResult {
  const cleanSky = cleanZero(clamp(skyLight, 0, 1));
  return {
    activity: {
      skyLight: cleanSky,
      stormIntensity: 0,
      eclipseBoost: 0,
      pulseHz: 0.12,
    },
    cells: [],
    stormPercent: 0,
    pulseHz: 0.12,
    phaseLabel: 'CALM',
  };
}

/**
 * Evaluates rimwall storm-cell intensity, twilight/eclipse surge, rimwall proximity, and
 * deterministic anvil sheet-lightning cells flanking both rimwall slopes around `pos`.
 */
export function computeRimLightningActivity(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
  timeS: number,
): RimLightningComputeResult {
  if (
    !isPlainRecord(spec) ||
    !isPlainRecord(pos) ||
    typeof spec.circumferenceM !== 'number' ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    typeof spec.widthM !== 'number' ||
    !Number.isFinite(spec.widthM) ||
    spec.widthM <= 0
  ) {
    return emptyCalmResult(0.5);
  }

  const posTs0 = ownFiniteNumber(pos, 'ts0');
  const posS = ownFiniteNumber(pos, 's');
  const posU = ownFiniteNumber(pos, 'u');
  const posH = ownFiniteNumber(pos, 'h');
  if (posTs0 === null || posS === null || posU === null || posH === null) {
    return emptyCalmResult(0.5);
  }

  if (spec.condition === 'wrecked' || spec.ends === 'caps') {
    return emptyCalmResult(0);
  }

  const airDensity = Number.isFinite(spec.atmosphere?.density) ? spec.atmosphere.density : 0;
  if (airDensity <= 0.02) {
    return emptyCalmResult(0);
  }

  const C = spec.circumferenceM;
  const halfW = spec.widthM * 0.5;
  const absU = posU < 0 ? -posU : posU;
  const clampedU = clamp(posU, -halfW, halfW);
  const absS = wrapRimLightningAbsS(pos as RingPos, C);
  const safeTime = Number.isFinite(timeS) ? timeS : 0;

  lightAtInto(spec, absS, clampedU, safeTime, lightScratch);
  const skyLight = clamp(
    Number.isFinite(lightScratch.skyLight) ? lightScratch.skyLight : 0.5,
    0,
    1,
  );

  const twilightFactor = smoothstep(0.78, 0.08, skyLight);
  const eclipseFactor =
    !lightScratch.sunVisible && skyLight < 0.72 ? smoothstep(0.72, 0.04, skyLight) : 0;
  const rimFrac = clamp(absU / halfW, 0, 1);
  const rimFactor = smoothstep(0.38, 0.94, rimFrac);

  const stormIntensity = cleanZero(
    clamp(0.16 + twilightFactor * 0.56 + eclipseFactor * 0.58 + rimFactor * 0.4, 0, 1.45),
  );
  const eclipseBoost = cleanZero(clamp(eclipseFactor, 0, 1));
  const stormPercent = roundToPercent(stormIntensity / 1.45);
  const pulseHz = cleanZero(
    clamp(0.11 + clamp(stormIntensity / 1.45, 0, 1) * 0.11, 0.1, RIM_LIGHTNING_WCAG_MAX_HZ),
  );

  let phaseLabel: RimLightningComputeResult['phaseLabel'] = 'CALM';
  if (eclipseBoost >= 0.3) phaseLabel = 'ECLIPSE-SURGE';
  else if (rimFactor >= 0.45 && stormIntensity >= 0.48) phaseLabel = 'SQUALL-LINE';
  else if (twilightFactor >= 0.25 || stormIntensity >= 0.22) phaseLabel = 'CHARGING';

  if (skyLight > 0.94 && eclipseBoost <= 0.12) {
    return {
      activity: {
        skyLight: cleanZero(skyLight),
        stormIntensity,
        eclipseBoost,
        pulseHz,
      },
      cells: [],
      stormPercent,
      pulseHz,
      phaseLabel: 'CALM',
    };
  }

  // Place deterministic storm anvil cells flanking both rimwall ridges around `pos`.
  const rimOffset = clamp(halfW * 0.82, 850, halfW * 0.94);
  const spanM = clamp(spec.radiusM * 0.032, 2200, 30_000);
  const baseAltM = clamp(spec.rimWallHeightM ? spec.rimWallHeightM * 0.065 : 1100, 600, 12_000);
  const sheetHM = clamp(baseAltM * 1.15, 900, 14_000);

  const palettePrimary: RimLightningPaletteId =
    eclipseBoost >= 0.35 ? 'amber-anvil' : rimFactor >= 0.45 ? 'ice-violet' : 'cobalt-cyan';
  const paletteSecondary: RimLightningPaletteId =
    eclipseBoost >= 0.25 ? 'ice-violet' : 'cobalt-cyan';

  const cells: RimLightningCellRenderInput[] = [];
  const offsetsS = [-1.15, -0.42, 0.38, 1.08];
  for (let i = 0; i < offsetsS.length; i++) {
    const sShift = (offsetsS[i] ?? 0) * spanM * 0.85;
    const cellS = floorMod(absS + sShift, C);
    cells.push({
      pos: fromAbsS(cellS, C, rimOffset, 0),
      spanS: spanM,
      sheetHeightM: sheetHM,
      baseAltitudeM: baseAltM,
      intensity: cleanZero(clamp(0.5 + stormIntensity * 0.55, 0.2, 1.35)),
      palette: i % 2 === 0 ? palettePrimary : paletteSecondary,
      phaseOffset: cleanZero((i * 0.25) % 1),
    });
    cells.push({
      pos: fromAbsS(cellS, C, -rimOffset, 0),
      spanS: spanM,
      sheetHeightM: sheetHM,
      baseAltitudeM: baseAltM,
      intensity: cleanZero(clamp(0.5 + stormIntensity * 0.55, 0.2, 1.35)),
      palette: i % 2 === 0 ? paletteSecondary : palettePrimary,
      phaseOffset: cleanZero((i * 0.25 + 0.125) % 1),
    });
  }

  if (stormIntensity >= 0.55) {
    cells.push({
      pos: fromAbsS(floorMod(absS + spanM * 0.28, C), C, clampedU * 0.45, 0),
      spanS: spanM * 1.12,
      sheetHeightM: sheetHM * 1.1,
      baseAltitudeM: baseAltM * 1.08,
      intensity: cleanZero(clamp(0.42 + stormIntensity * 0.48, 0.2, 1.3)),
      palette: palettePrimary,
      phaseOffset: 0.37,
    });
  }

  return {
    activity: {
      skyLight: cleanZero(skyLight),
      stormIntensity,
      eclipseBoost,
      pulseHz,
    },
    cells,
    stormPercent,
    pulseHz,
    phaseLabel,
  };
}
