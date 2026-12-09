// Deterministic crepuscular sunbeam shaft layout & penumbra lighting model
// (`?flags=arch-sunbeams`, Refs #736). Uses `@arcward/light` + `@arcward/detmath` (0 banned Math/Date/**).
import { floorMod, fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import { createLightSample, lightAtInto } from '@arcward/light';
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

function cleanZero(n: number): number {
  return n === 0 ? 0 : n;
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
 * Evaluates Ringworld solar illumination and synthesizes crepuscular light shafts peaking at
 * dawn/dusk terminator crossings and partial shadow-square penumbra phases.
 */
export function computeArchSunbeamShafts(
  spec: RingSpec | null | undefined,
  pos: RingPos | null | undefined,
  timeS: number,
): ArchSunbeamsComputeResult {
  if (
    !spec ||
    !pos ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0 ||
    !Number.isFinite(spec.widthM) ||
    spec.widthM <= 0 ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(pos.u) ||
    !Number.isFinite(pos.h)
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
  const clampedU = clamp(pos.u, -halfW, halfW);
  const absS = safeAbsS(pos, C);
  const safeTime = Number.isFinite(timeS) ? timeS : 0;

  lightAtInto(spec, absS, clampedU, safeTime, lightScratch);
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
  const baseH = cleanZero(clamp(pos.h - 60, -100, 4000));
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
