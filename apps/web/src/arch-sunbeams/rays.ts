// Deterministic crepuscular sunbeam shaft layout & penumbra lighting model
// (`?flags=arch-sunbeams`, Refs #736). Uses `@arcward/light` + `@arcward/detmath` (0 banned Math/Date/**).
import { floorMod, fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '@arcward/render';
import type {
  SunbeamLightingInput,
  SunbeamPaletteId,
  SunbeamShaftRenderInput,
} from './render-bridge.ts';

export interface ArchSunbeamsComputeResult {
  readonly lighting: SunbeamLightingInput;
  readonly shafts: readonly SunbeamShaftRenderInput[];
  readonly rayCount: number;
  readonly phaseLabel: 'FULL-ECLIPSE' | 'TERMINATOR' | 'PENUMBRA' | 'ZENITH';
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
export function wrapArchSunbeamsAbsS(pos: RingPos, circM: number): number {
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
 * Evaluates Ringworld solar illumination and synthesizes crepuscular light shafts peaking at
 * dawn/dusk terminator crossings and partial shadow-square penumbra phases. `cylinderSources` is the page's `?flags=cylinder-light-sources`: with it, a closed cylinder that lists light sources is lit by them (`frameLightAtInto`), as the frame light is; otherwise, and on any other ring, by the ring's scheme.
 */
export function computeArchSunbeamShafts(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
  timeS: number,
  cylinderSources: boolean,
): ArchSunbeamsComputeResult {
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
      lighting: {
        skyLight: 0,
        sunVisible: false,
        sunDirLocal: [0.2, 0.08, 0.96],
        penumbraFactor: 0,
      },
      shafts: [],
      rayCount: 0,
      phaseLabel: 'FULL-ECLIPSE',
    };
  }
  const posTs0 = ownFiniteNumber(pos, 'ts0');
  const posS = ownFiniteNumber(pos, 's');
  const posU = ownFiniteNumber(pos, 'u');
  const posH = ownFiniteNumber(pos, 'h');
  if (posTs0 === null || posS === null || posU === null || posH === null) {
    return {
      lighting: {
        skyLight: 0,
        sunVisible: false,
        sunDirLocal: [0.2, 0.08, 0.96],
        penumbraFactor: 0,
      },
      shafts: [],
      rayCount: 0,
      phaseLabel: 'FULL-ECLIPSE',
    };
  }

  const airDensity = Number.isFinite(spec.atmosphere?.density) ? spec.atmosphere.density : 0;
  if (airDensity <= 0.005) {
    return {
      lighting: {
        skyLight: 0,
        sunVisible: false,
        sunDirLocal: [0.2, 0.08, 0.96],
        penumbraFactor: 0,
      },
      shafts: [],
      rayCount: 0,
      phaseLabel: 'FULL-ECLIPSE',
    };
  }

  const C = spec.circumferenceM;
  const halfW = spec.widthM * 0.5;
  const clampedU = clamp(posU, -halfW, halfW);
  const absS = wrapArchSunbeamsAbsS(pos as RingPos, C);
  const safeTime = Number.isFinite(timeS) ? timeS : 0;

  frameLightAtInto(spec, absS, clampedU, safeTime, lightScratch, cylinderSources);
  const skyLight = clamp(
    Number.isFinite(lightScratch.skyLight) ? lightScratch.skyLight : 0.5,
    0,
    1,
  );
  const sunVisible = Boolean(lightScratch.sunVisible);
  const sunDirLocal: readonly [number, number, number] = [
    cleanZero(clamp(lightScratch.sunDirLocal[0] ?? 0.2, -1, 1)),
    cleanZero(clamp(lightScratch.sunDirLocal[1] ?? 0.08, -1, 1)),
    cleanZero(clamp(lightScratch.sunDirLocal[2] ?? 0.96, 0.12, 1)),
  ];

  if (!sunVisible && skyLight <= 0.03) {
    return {
      lighting: {
        skyLight: cleanZero(skyLight),
        sunVisible: false,
        sunDirLocal,
        penumbraFactor: 0,
      },
      shafts: [],
      rayCount: 0,
      phaseLabel: 'FULL-ECLIPSE',
    };
  }

  const lowSun = smoothstep(0.95, 0.25, skyLight);
  const penumbraEdge = smoothstep(0.03, 0.35, skyLight) * smoothstep(0.95, 0.45, skyLight);
  const penumbraFactor = cleanZero(clamp(0.28 + lowSun * 0.55 + penumbraEdge * 0.65, 0.15, 1.45));

  let phaseLabel: ArchSunbeamsComputeResult['phaseLabel'] = 'ZENITH';
  if (!sunVisible) phaseLabel = 'PENUMBRA';
  else if (skyLight < 0.72) phaseLabel = 'TERMINATOR';

  const palette: SunbeamPaletteId =
    phaseLabel === 'TERMINATOR' || phaseLabel === 'PENUMBRA' ? 'amber-gold' : 'zenith-crisp';

  const offsets: ReadonlyArray<readonly [number, number, number]> = [
    [180, -90, 0.95],
    [320, 140, 1.05],
    [520, -210, 0.85],
    [760, 260, 0.9],
    [-280, 160, 0.8],
    [980, -340, 0.75],
    [1350, 120, 0.85],
    [1720, -180, 0.7],
  ];

  const shafts: SunbeamShaftRenderInput[] = [];
  const baseH = cleanZero(clamp(posH - 60, -100, 4000));
  const shaftLengthM = phaseLabel === 'ZENITH' ? 950 : 1400;

  for (let i = 0; i < offsets.length; i++) {
    const entry = offsets[i];
    if (!entry) continue;
    const dsOff = entry[0];
    const duOff = entry[1];
    const weight = entry[2];
    const targetS = floorMod(absS + dsOff, C);
    const targetU = clamp(clampedU + duOff, -halfW, halfW);
    shafts.push({
      pos: fromAbsS(targetS, C, targetU, baseH),
      radiusM: cleanZero(36 + (i % 3) * 14),
      lengthM: shaftLengthM,
      intensity: cleanZero(clamp(penumbraFactor * weight * 0.8, 0.15, 1.35)),
      palette: i === 1 && phaseLabel === 'TERMINATOR' ? 'zenith-crisp' : palette,
      phaseOffset: cleanZero((i * 0.125) % 1),
    });
  }

  return {
    lighting: {
      skyLight: cleanZero(skyLight),
      sunVisible,
      sunDirLocal,
      penumbraFactor,
    },
    shafts,
    rayCount: shafts.length,
    phaseLabel,
  };
}
