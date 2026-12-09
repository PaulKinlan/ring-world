import { absS, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { clamp, dcos, dsin, floorMod } from '@arcward/detmath';
import { createLightSample, lightAtInto } from '@arcward/light';

export type DustDevilToneId = 'ochre' | 'terracotta' | 'limestone' | 'silt';

export interface DustDevilSpawnInput {
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly heightM: number;
  readonly strength: number;
  readonly tone: DustDevilToneId;
  readonly phaseOffset: number;
}

export interface DustDevilFieldSample {
  readonly devils: readonly DustDevilSpawnInput[];
  readonly sunVisible: number;
  readonly airDensity: number;
  readonly statusLabel: 'SUNLIT' | 'TWILIGHT' | 'UMBRA' | 'VACUUM';
}

const TONES: readonly DustDevilToneId[] = ['ochre', 'terracotta', 'limestone', 'silt'];
const MAX_FIELD_DEVILS = 8;
const SECTOR_STRIDE_M = 780;

function seedHash01(seed: bigint, slot: number): number {
  let x = (seed ^ BigInt(slot * 0x9e3779b1 + 17)) & 0xffffffffn;
  x = ((x >> 16n) ^ x) * 0x45d9f3bn;
  x = ((x >> 16n) ^ x) * 0x45d9f3bn;
  x = (x ^ (x >> 16n)) & 0xffffffffn;
  return Number(x) / 4_294_967_296;
}

/**
 * Generates deterministic drifting sunlit dust-devil vortices around `viewPos` gated by
 * `@arcward/light` solar insolation and `@arcward/detmath` (`0` banned `Math.*`/`Date`/`**`).
 */
export function computeDustDevilField(
  spec: RingSpec,
  viewPos: Readonly<RingPos>,
  timeS: number,
  reducedMotion = false,
): DustDevilFieldSample {
  const airDensity = Number.isFinite(spec?.atmosphere?.density)
    ? clamp(spec.atmosphere.density, 0, 2)
    : 0;
  if (airDensity <= 0.005 || !Number.isFinite(spec?.circumferenceM) || spec.circumferenceM <= 0) {
    return { devils: [], sunVisible: 0, airDensity: 0, statusLabel: 'VACUUM' };
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const light = createLightSample();
  const baseS = absS(viewPos);
  lightAtInto(spec, baseS, viewPos.u, safeTime, light);
  const sunVisible = clamp(light.sunVisible, 0, 1);

  if (sunVisible <= 0.12) {
    return { devils: [], sunVisible, airDensity, statusLabel: 'UMBRA' };
  }

  const statusLabel = sunVisible >= 0.65 ? 'SUNLIT' : 'TWILIGHT';
  const thermalGain = clamp((sunVisible - 0.1) / 0.9, 0.15, 1.2) * clamp(airDensity, 0.25, 1.3);
  const seed = typeof spec.seed === 'bigint' ? spec.seed : 736n;
  const driftTime = reducedMotion ? 0 : floorMod(safeTime, 3600);

  const devils: DustDevilSpawnInput[] = [];
  const centerCell = Math.floor(baseS / SECTOR_STRIDE_M);

  for (let idx = 0; idx < MAX_FIELD_DEVILS; idx++) {
    const cellOffset = idx - 3;
    const cell = centerCell + cellOffset;
    const h0 = seedHash01(seed, cell * 4 + 1);
    const h1 = seedHash01(seed, cell * 4 + 2);
    const h2 = seedHash01(seed, cell * 4 + 3);
    const h3 = seedHash01(seed, cell * 4 + 4);

    // Subtle sinusoidal thermal wander across the plains (frozen when reducedMotion is active).
    const wanderS = 42 * dsin(driftTime * 0.14 + h0 * 6.283185307179586);
    const wanderU = 38 * dcos(driftTime * 0.11 + h1 * 6.283185307179586);

    const worldS = (cell + 0.2 + 0.6 * h0) * SECTOR_STRIDE_M + wanderS;
    const halfWidth = Math.max(120, spec.widthM * 0.45);
    const rawU = viewPos.u + (h1 - 0.5) * 950 + wanderU;
    const clampedU = clamp(rawU, -halfWidth, halfWidth);
    const baseH = Number.isFinite(viewPos.h) ? Math.max(0, viewPos.h - 28) : 0;

    const pos = fromAbsS(worldS, spec.circumferenceM, clampedU, baseH);
    const tone = TONES[Math.floor(h2 * TONES.length) % TONES.length] ?? 'ochre';

    devils.push({
      pos,
      radiusM: 10 + h2 * 18,
      heightM: 55 + h3 * 105,
      strength: clamp((0.65 + 0.7 * h3) * thermalGain, 0.2, 1.8),
      tone,
      phaseOffset: h0,
    });
  }

  return {
    devils,
    sunVisible,
    airDensity,
    statusLabel,
  };
}
