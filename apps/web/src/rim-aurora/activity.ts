// Deterministic Ringworld magnetospheric aurora activity & eclipse/twilight/rimwall model
// (`?flags=rim-aurora`, Refs #736). Uses `@arcward/light` + `@arcward/detmath` (0 banned Math/Date/**).
import { floorMod, fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '@arcward/render';
import type {
  AuroraActivityInput,
  AuroraCurtainRenderInput,
  AuroraPaletteId,
} from './render-bridge.ts';

export interface RimAuroraComputeResult {
  readonly activity: AuroraActivityInput;
  readonly curtains: readonly AuroraCurtainRenderInput[];
  readonly stormPercent: number;
  readonly phaseLabel: 'QUIET' | 'TWILIGHT' | 'ECLIPSE' | 'RIM-STORM';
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

/**
 * Overflow-safe circumferential wrap for `pos` onto `[0, circM)`.
 * Uses modular `TILE_BASE_M` arithmetic so huge `ts0 = 1e305` and `s = 1e308` stay finite (`-0 -> 0`).
 */
export function wrapRimAuroraAbsS(pos: RingPos, circM: number): number {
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

/**
 * Evaluates geomagnetic aurora intensity, eclipse/twilight enhancement, rim proximity, and
 * deterministic aurora curtain arcs flanking both Ringworld rimwalls around `pos`.
 * `cylinderSources` is the page's `?flags=cylinder-light-sources`: with it, a closed cylinder that
 * lists light sources is lit by them (`frameLightAtInto`), as the frame light is; otherwise, and on
 * any other ring, by the ring's scheme.
 */
export function computeRimAuroraActivity(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
  timeS: number,
  cylinderSources: boolean,
): RimAuroraComputeResult {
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
    return {
      activity: { skyLight: 0.5, eclipseBoost: 0, activityLevel: 0 },
      curtains: [],
      stormPercent: 0,
      phaseLabel: 'QUIET',
    };
  }
  const posTs0 = ownFiniteNumber(pos, 'ts0');
  const posS = ownFiniteNumber(pos, 's');
  const posU = ownFiniteNumber(pos, 'u');
  const posH = ownFiniteNumber(pos, 'h');
  if (posTs0 === null || posS === null || posU === null || posH === null) {
    return {
      activity: { skyLight: 0.5, eclipseBoost: 0, activityLevel: 0 },
      curtains: [],
      stormPercent: 0,
      phaseLabel: 'QUIET',
    };
  }

  const airDensity = Number.isFinite(spec.atmosphere?.density) ? spec.atmosphere.density : 0;
  if (airDensity <= 0.005) {
    return {
      activity: { skyLight: 0, eclipseBoost: 0, activityLevel: 0 },
      curtains: [],
      stormPercent: 0,
      phaseLabel: 'QUIET',
    };
  }

  const C = spec.circumferenceM;
  const halfW = spec.widthM * 0.5;
  const absU = posU < 0 ? -posU : posU;
  const clampedU = clamp(posU, -halfW, halfW);
  const absS = wrapRimAuroraAbsS(pos as RingPos, C);
  const safeTime = Number.isFinite(timeS) ? timeS : 0;

  frameLightAtInto(spec, absS, clampedU, safeTime, lightScratch, cylinderSources);
  const skyLight = clamp(
    Number.isFinite(lightScratch.skyLight) ? lightScratch.skyLight : 0.5,
    0,
    1,
  );

  const twilightFactor = smoothstep(0.75, 0.06, skyLight);
  const eclipseFactor =
    !lightScratch.sunVisible && skyLight < 0.72 ? smoothstep(0.72, 0.04, skyLight) : 0;
  const rimFrac = clamp(absU / halfW, 0, 1);
  const rimFactor = smoothstep(0.35, 0.92, rimFrac);

  const activityLevel = cleanZero(
    clamp(0.18 + twilightFactor * 0.62 + eclipseFactor * 0.55 + rimFactor * 0.35, 0, 1.45),
  );
  const eclipseBoost = cleanZero(clamp(eclipseFactor, 0, 1));
  const stormPercent = Math.round(clamp(activityLevel / 1.45, 0, 1) * 100);

  let phaseLabel: RimAuroraComputeResult['phaseLabel'] = 'QUIET';
  if (eclipseBoost >= 0.3) phaseLabel = 'ECLIPSE';
  else if (rimFactor >= 0.45 && activityLevel >= 0.45) phaseLabel = 'RIM-STORM';
  else if (twilightFactor >= 0.3) phaseLabel = 'TWILIGHT';

  if (skyLight > 0.94 && eclipseBoost <= 0.15) {
    return {
      activity: { skyLight: cleanZero(skyLight), eclipseBoost, activityLevel },
      curtains: [],
      stormPercent,
      phaseLabel: 'QUIET',
    };
  }

  // Place deterministic curtains along both rimwall auroral ovals plus local zenith arcs during storms.
  const rimOffset = clamp(halfW * 0.78, 800, halfW * 0.92);
  const spanM = clamp(spec.radiusM * 0.035, 2400, 32_000);
  const baseAltM = clamp(spec.rimWallHeightM ? spec.rimWallHeightM * 0.08 : 1600, 900, 14_000);
  const ribbonHM = clamp(baseAltM * 0.9, 900, 12_000);

  const palettePrimary: AuroraPaletteId =
    eclipseBoost >= 0.35 ? 'solar-storm' : rimFactor >= 0.45 ? 'violet-magenta' : 'emerald-teal';
  const paletteSecondary: AuroraPaletteId =
    eclipseBoost >= 0.25 ? 'violet-magenta' : 'emerald-teal';

  const curtains: AuroraCurtainRenderInput[] = [];
  const offsetsS = [-1.1, -0.45, 0.35, 1.05];
  for (let i = 0; i < offsetsS.length; i++) {
    const sShift = (offsetsS[i] ?? 0) * spanM * 0.85;
    const curtainS = floorMod(absS + sShift, C);
    curtains.push({
      pos: fromAbsS(curtainS, C, rimOffset, 0),
      spanS: spanM,
      ribbonHeightM: ribbonHM,
      baseAltitudeM: baseAltM,
      intensity: cleanZero(clamp(0.55 + activityLevel * 0.55, 0.2, 1.35)),
      palette: i % 2 === 0 ? palettePrimary : paletteSecondary,
      phaseOffset: cleanZero((i * 0.25) % 1),
    });
    curtains.push({
      pos: fromAbsS(curtainS, C, -rimOffset, 0),
      spanS: spanM,
      ribbonHeightM: ribbonHM,
      baseAltitudeM: baseAltM,
      intensity: cleanZero(clamp(0.55 + activityLevel * 0.55, 0.2, 1.35)),
      palette: i % 2 === 0 ? paletteSecondary : palettePrimary,
      phaseOffset: cleanZero((i * 0.25 + 0.125) % 1),
    });
  }

  if (activityLevel >= 0.55) {
    curtains.push({
      pos: fromAbsS(floorMod(absS + spanM * 0.3, C), C, clampedU * 0.4, 0),
      spanS: spanM * 1.15,
      ribbonHeightM: ribbonHM * 1.15,
      baseAltitudeM: baseAltM * 1.1,
      intensity: cleanZero(clamp(0.45 + activityLevel * 0.5, 0.2, 1.3)),
      palette: palettePrimary,
      phaseOffset: 0.37,
    });
  }

  return {
    activity: { skyLight: cleanZero(skyLight), eclipseBoost, activityLevel },
    curtains,
    stormPercent,
    phaseLabel,
  };
}
