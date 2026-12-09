import type { CraftTier, RingSpec } from '@arcward/core';
import { clamp, dlog, dsqrt } from '@arcward/detmath';

export type CraftLoadoutId =
  | 'kzinti-scout'
  | 'thermal-soarer'
  | 'spill-interceptor'
  | 'chord-clipper'
  | 'builder-skiff';

export type RingPresetKey = 'live' | 'great' | 'small' | 'bishop';

export interface CraftLoadoutSpec {
  readonly id: CraftLoadoutId;
  readonly name: string;
  readonly role: string;
  readonly craftTier: CraftTier;
  readonly cruiseSpeedMps: number;
  readonly boostSpeedMps: number;
  readonly glideRatio: number;
  readonly ceilingScaleFactor: number;
  readonly boostCapacitorSec: number;
  readonly summary: string;
}

export interface CraftEnvelopeMetrics {
  readonly loadout: CraftLoadoutSpec;
  readonly ringLabel: string;
  readonly scaleHeightM: number;
  readonly ceilingM: number;
  readonly boostMach: number;
  readonly deltaGSpinward: number;
  readonly deltaGAntiSpinward: number;
  readonly effectiveGSpinward: number;
  readonly effectiveGAntiSpinward: number;
  readonly coriolisAccelMps2: number;
  readonly speedNorm01: number;
  readonly glideNorm01: number;
  readonly ceilingNorm01: number;
}

export interface CraftHangarSavedState {
  readonly selectedId: CraftLoadoutId;
  readonly ringPreset: RingPresetKey;
}

export const CRAFT_HANGAR_STORAGE_KEY = 'arcward.craft-hangar.v1';
const EARTH_G0_MPS2 = 9.80665;
const EARTH_SCALE_HEIGHT_M = 8500;
const SEA_LEVEL_SOUND_MPS = 340.3;

const DEFAULT_CRAFT_LOADOUT: CraftLoadoutSpec = {
  id: 'kzinti-scout',
  name: 'Kzinti Scout Flycycle',
  role: 'Agile Interceptor',
  craftTier: 'flycycle',
  cruiseSpeedMps: 72,
  boostSpeedMps: 165,
  glideRatio: 16,
  ceilingScaleFactor: 1.1,
  boostCapacitorSec: 18,
  summary:
    'Open-canopy reaction flycycle built for canyon ridge sprints and fast low-altitude banking.',
};

export const CRAFT_LOADOUTS: readonly CraftLoadoutSpec[] = [
  DEFAULT_CRAFT_LOADOUT,
  {
    id: 'thermal-soarer',
    name: 'Thermal Soarer Mk-II',
    role: 'Endurance Glider',
    craftTier: 'flycycle',
    cruiseSpeedMps: 48,
    boostSpeedMps: 115,
    glideRatio: 28,
    ceilingScaleFactor: 1.35,
    boostCapacitorSec: 26,
    summary: 'High-aspect lifting wing tuned for terminator updrafts and zero-fuel thermal climbs.',
  },
  {
    id: 'spill-interceptor',
    name: 'Spill-Mountain Interceptor',
    role: 'High-Altitude Fighter',
    craftTier: 'ship',
    cruiseSpeedMps: 280,
    boostSpeedMps: 820,
    glideRatio: 11,
    ceilingScaleFactor: 2.4,
    boostCapacitorSec: 14,
    summary:
      'Supersonic rimwall climber carrying twin plasma-pulse thrusters for mountain ridge leaps.',
  },
  {
    id: 'chord-clipper',
    name: 'Sub-Orbital Chord Clipper',
    role: 'Long-Range Courier',
    craftTier: 'ship',
    cruiseSpeedMps: 420,
    boostSpeedMps: 1350,
    glideRatio: 9,
    ceilingScaleFactor: 4.2,
    boostCapacitorSec: 22,
    summary: 'Exosphere-capable ballistic cruiser exploiting spinward/anti-spinward chord arcs.',
  },
  {
    id: 'builder-skiff',
    name: 'Builder Survey Skiff',
    role: 'Utility Hover-Craft',
    craftTier: 'flycycle',
    cruiseSpeedMps: 64,
    boostSpeedMps: 190,
    glideRatio: 19,
    ceilingScaleFactor: 1.65,
    boostCapacitorSec: 32,
    summary:
      'Magneto-stabilized surveyor balancing high capacitor endurance with gentle landing flare.',
  },
];

const LOADOUT_BY_ID: Readonly<Record<string, CraftLoadoutSpec>> = Object.fromEntries(
  CRAFT_LOADOUTS.map((l) => [l.id, l]),
);

const PRESET_SPECS: Record<
  Exclude<RingPresetKey, 'live'>,
  Pick<RingSpec, 'name' | 'radiusM' | 'gravityG' | 'spinMps' | 'atmosphere'>
> = {
  great: {
    name: 'Great Ring (Niven)',
    radiusM: 153_000_000_000,
    gravityG: 1,
    spinMps: 1_225_000,
    atmosphere: { density: 1, tintRGB: [0.55, 0.78, 1], haze: 0.25 },
  },
  small: {
    name: 'Small Ring (Halo)',
    radiusM: 5_000_000,
    gravityG: 1,
    spinMps: 7_002,
    atmosphere: { density: 1, tintRGB: [0.55, 0.78, 1], haze: 0.25 },
  },
  bishop: {
    name: 'Bishop Ring',
    radiusM: 1_000_000,
    gravityG: 1,
    spinMps: 3_132,
    atmosphere: { density: 1, tintRGB: [0.55, 0.78, 1], haze: 0.25 },
  },
};

export function normZero(v: number): number {
  return !Number.isFinite(v) || v === 0 ? 0 : v;
}

export function isCraftLoadoutId(value: unknown): value is CraftLoadoutId {
  return typeof value === 'string' && Object.hasOwn(LOADOUT_BY_ID, value);
}

export function isRingPresetKey(value: unknown): value is RingPresetKey {
  return value === 'live' || value === 'great' || value === 'small' || value === 'bishop';
}

export function getCraftLoadout(id: CraftLoadoutId): CraftLoadoutSpec {
  return LOADOUT_BY_ID[id] ?? DEFAULT_CRAFT_LOADOUT;
}

/** Computes Ringworld flight-envelope metrics deterministically using `@arcward/detmath`. */
export function evaluateCraftEnvelope(
  loadoutId: CraftLoadoutId,
  liveSpec: RingSpec | undefined,
  preset: RingPresetKey = 'live',
): CraftEnvelopeMetrics {
  const loadout = getCraftLoadout(loadoutId);
  const target =
    preset === 'live' && liveSpec
      ? {
          name: liveSpec.name || 'Live Ring',
          radiusM: liveSpec.radiusM,
          gravityG: liveSpec.gravityG,
          spinMps: liveSpec.spinMps,
          atmosphere: liveSpec.atmosphere,
        }
      : PRESET_SPECS[preset === 'live' ? 'small' : preset];

  const radiusM =
    typeof target.radiusM === 'number' && Number.isFinite(target.radiusM) && target.radiusM >= 1000
      ? target.radiusM
      : 5_000_000;
  const baseG =
    typeof target.gravityG === 'number' &&
    Number.isFinite(target.gravityG) &&
    target.gravityG > 0.05
      ? clamp(target.gravityG, 0.05, 10)
      : 1;
  const spinMps =
    typeof target.spinMps === 'number' && Number.isFinite(target.spinMps) && target.spinMps > 0
      ? target.spinMps
      : dsqrt(baseG * EARTH_G0_MPS2 * radiusM);
  const atmoDensity =
    typeof target.atmosphere?.density === 'number' && Number.isFinite(target.atmosphere.density)
      ? clamp(target.atmosphere.density, 0, 4)
      : 1;

  const scaleHeightM = normZero(EARTH_SCALE_HEIGHT_M / baseG);
  const densityFactor = atmoDensity > 0 ? dlog(1 + atmoDensity) / dlog(2) : 0.25;
  const ceilingM = normZero(
    scaleHeightM * loadout.ceilingScaleFactor * Math.max(0.25, densityFactor),
  );

  const v = loadout.boostSpeedMps;
  const deltaGSpinward = normZero((2 * spinMps * v + v * v) / (radiusM * EARTH_G0_MPS2));
  const deltaGAntiSpinward = normZero((-2 * spinMps * v + v * v) / (radiusM * EARTH_G0_MPS2));
  const effectiveGSpinward = normZero(Math.max(0, baseG + deltaGSpinward));
  const effectiveGAntiSpinward = normZero(Math.max(0, baseG + deltaGAntiSpinward));
  const omega = spinMps / radiusM;
  const coriolisAccelMps2 = normZero(2 * omega * v);
  const boostMach = normZero(v / SEA_LEVEL_SOUND_MPS);

  return {
    loadout,
    ringLabel: target.name || 'Ring',
    scaleHeightM,
    ceilingM,
    boostMach,
    deltaGSpinward,
    deltaGAntiSpinward,
    effectiveGSpinward,
    effectiveGAntiSpinward,
    coriolisAccelMps2,
    speedNorm01: clamp(v / 1400, 0.06, 1),
    glideNorm01: clamp(loadout.glideRatio / 30, 0.08, 1),
    ceilingNorm01: clamp(ceilingM / 45_000, 0.08, 1),
  };
}

export function loadCraftHangarState(
  storage?: Pick<Storage, 'getItem'> | null,
): CraftHangarSavedState {
  const fallback: CraftHangarSavedState = { selectedId: 'kzinti-scout', ringPreset: 'live' };
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const raw = target?.getItem(CRAFT_HANGAR_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
    const rec = parsed as Record<string, unknown>;
    const selectedId =
      Object.hasOwn(rec, 'selectedId') && isCraftLoadoutId(rec.selectedId)
        ? rec.selectedId
        : fallback.selectedId;
    const ringPreset =
      Object.hasOwn(rec, 'ringPreset') && isRingPresetKey(rec.ringPreset)
        ? rec.ringPreset
        : fallback.ringPreset;
    return { selectedId, ringPreset };
  } catch {
    return fallback;
  }
}

export function saveCraftHangarState(
  state: CraftHangarSavedState,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    if (!target) return;
    target.setItem(
      CRAFT_HANGAR_STORAGE_KEY,
      JSON.stringify({
        selectedId: isCraftLoadoutId(state.selectedId) ? state.selectedId : 'kzinti-scout',
        ringPreset: isRingPresetKey(state.ringPreset) ? state.ringPreset : 'live',
      }),
    );
  } catch {
    // Non-fatal in private browsing or quota-restricted environments.
  }
}
