import { normalisePos, type RingPos, type RingSpec } from '@arcward/core';
import { clamp, dcos, dsin, dsqrt, floorMod } from '@arcward/detmath';

export type ChordPresetId = 'live' | 'great' | 'small' | 'bishop';

export type ChordAdvisory = 'NOMINAL' | 'RIM_RISK' | 'CORONA_CAUTION';

export interface ChordPresetSpec {
  readonly id: ChordPresetId;
  readonly label: string;
  readonly radiusM: number;
  readonly widthM: number;
  readonly circumferenceM: number;
  readonly gravityG: number;
  readonly spinMps: number;
  readonly starInside: boolean;
}

export interface ChordPlanInput {
  readonly spec?: RingSpec;
  readonly pos?: RingPos;
  readonly presetId?: ChordPresetId;
  readonly arcDeg: number;
  readonly craftSpeedMps?: number;
}

export interface ChordPlanResult {
  readonly presetId: ChordPresetId;
  readonly presetLabel: string;
  readonly arcDeg: number;
  readonly phiRad: number;
  readonly radiusM: number;
  readonly widthM: number;
  readonly startAbsSM: number;
  readonly targetAbsSM: number;
  readonly lateralOffsetM: number;
  readonly rimwallDistM: number;
  readonly chordDistM: number;
  readonly rimArcM: number;
  readonly sagittaDropM: number;
  readonly minAxisDistM: number;
  readonly launchDeltaVMps: number;
  readonly minEffectiveG: number;
  readonly flycycleRimTimeS: number;
  readonly shipRimTimeS: number;
  readonly chordFlightTimeS: number;
  readonly savedVsFlycycleS: number;
  readonly savedVsShipS: number;
  readonly coronaWarning: boolean;
  readonly rimwallRisk: boolean;
  readonly advisory: ChordAdvisory;
}

export interface ChordPlannerPrefs {
  readonly presetId: ChordPresetId;
  readonly arcDeg: number;
}

export const CHORD_PLANNER_STORAGE_KEY = 'arcward.chord-planner.v1';
export const FLYCYCLE_CRUISE_MPS = 90;
export const SHIP_CRUISE_MPS = 600;
export const MIN_ARC_DEG = 1;
export const MAX_ARC_DEG = 160;
const EARTH_G_MS2 = 9.80665;
const DEFAULT_ARC_DEG = 45;

export const CHORD_PRESETS: Record<Exclude<ChordPresetId, 'live'>, ChordPresetSpec> = {
  great: {
    id: 'great',
    label: 'Great Ring',
    radiusM: 153_000_000_000,
    widthM: 1_600_000_000,
    circumferenceM: 2 * Math.PI * 153_000_000_000,
    gravityG: 1,
    spinMps: 1_225_000,
    starInside: true,
  },
  small: {
    id: 'small',
    label: 'Small Ring',
    radiusM: 5_000_000,
    widthM: 320_000,
    circumferenceM: 2 * Math.PI * 5_000_000,
    gravityG: 1,
    spinMps: 7_000,
    starInside: false,
  },
  bishop: {
    id: 'bishop',
    label: 'Bishop Ring',
    radiusM: 1_000_000,
    widthM: 500_000,
    circumferenceM: 2 * Math.PI * 1_000_000,
    gravityG: 1,
    spinMps: 3_130,
    starInside: false,
  },
};

export function normZero(v: number): number {
  return !Number.isFinite(v) || v === 0 ? 0 : v;
}

function absVal(v: number): number {
  return v < 0 ? -v : v;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function resolveChordPreset(presetId: ChordPresetId, liveSpec?: RingSpec): ChordPresetSpec {
  if (presetId !== 'live') {
    return CHORD_PRESETS[presetId];
  }
  const fallback = CHORD_PRESETS.great;
  if (!liveSpec) return fallback;
  const radiusM =
    Number.isFinite(liveSpec.radiusM) && liveSpec.radiusM > 1000
      ? liveSpec.radiusM
      : fallback.radiusM;
  const widthM =
    Number.isFinite(liveSpec.widthM) && liveSpec.widthM > 1000 ? liveSpec.widthM : fallback.widthM;
  const circumferenceM =
    Number.isFinite(liveSpec.circumferenceM) && liveSpec.circumferenceM > 1000
      ? liveSpec.circumferenceM
      : 2 * Math.PI * radiusM;
  const gravityG = clamp(finiteOr(liveSpec.gravityG, 1), 0.05, 15);
  const spinMps =
    Number.isFinite(liveSpec.spinMps) && liveSpec.spinMps > 0
      ? liveSpec.spinMps
      : dsqrt(gravityG * EARTH_G_MS2 * radiusM);
  const starInside = liveSpec.light.kind === 'squares' || liveSpec.ringClass === 'great';
  return {
    id: 'live',
    label: `Live (${liveSpec.name || liveSpec.ringClass})`,
    radiusM,
    widthM,
    circumferenceM,
    gravityG,
    spinMps,
    starInside,
  };
}

/**
 * Computes Ringworld ballistic-chord flight telemetry across `1°..160°` arc hops
 * using deterministic `@arcward/detmath` primitives.
 */
export function computeChordPlan(input: ChordPlanInput): ChordPlanResult {
  const presetId: ChordPresetId = input.presetId ?? 'live';
  const preset = resolveChordPreset(presetId, input.spec);
  const arcDeg = normZero(clamp(finiteOr(input.arcDeg, DEFAULT_ARC_DEG), MIN_ARC_DEG, MAX_ARC_DEG));
  const phiRad = arcDeg * (Math.PI / 180);
  const halfPhi = phiRad * 0.5;

  const pos = input.pos
    ? normalisePos(
        {
          ts0: Number.isFinite(input.pos.ts0) ? Number.parseInt(String(input.pos.ts0), 10) || 0 : 0,
          s: finiteOr(input.pos.s, 0),
          u: finiteOr(input.pos.u, 0),
          h: finiteOr(input.pos.h, 0),
        },
        preset.circumferenceM,
      )
    : { ts0: 0, s: 0, u: 0, h: 0 };

  const startAbsSM = normZero(pos.ts0 * 262_144 + pos.s);
  const rimArcM = normZero(preset.radiusM * phiRad);
  const targetAbsSM = normZero(floorMod(startAbsSM + rimArcM, preset.circumferenceM));

  const halfWidthM = preset.widthM * 0.5;
  const lateralOffsetM = normZero(pos.u);
  const absU = absVal(lateralOffsetM);
  const rimwallDistM = normZero(halfWidthM > absU ? halfWidthM - absU : 0);
  const rimwallRisk = rimwallDistM <= Math.min(halfWidthM * 0.08, 5000);

  const sinHalf = dsin(halfPhi);
  const cosHalf = dcos(halfPhi);
  const chordDistM = normZero(2 * preset.radiusM * sinHalf);
  const sagittaDropM = normZero(preset.radiusM * (1 - cosHalf));
  const minAxisDistM = normZero(preset.radiusM * cosHalf);

  // Turning inertial spin vector inward by phi/2 yields unpowered chord traversal at vSpin.
  const launchDeltaVMps = normZero(2 * preset.spinMps * dsin(phiRad * 0.25));
  const minEffectiveG = normZero(preset.gravityG * cosHalf);

  // Chord shuttle speed defaults to at least spin-deflection speed or supplied craft boost speed.
  const craftSpeedMps =
    typeof input.craftSpeedMps === 'number' &&
    Number.isFinite(input.craftSpeedMps) &&
    input.craftSpeedMps > 1
      ? input.craftSpeedMps
      : preset.spinMps;

  const flycycleRimTimeS = normZero(rimArcM / FLYCYCLE_CRUISE_MPS);
  const shipRimTimeS = normZero(rimArcM / SHIP_CRUISE_MPS);
  const chordFlightTimeS = normZero(chordDistM / craftSpeedMps);
  const savedVsFlycycleS = normZero(flycycleRimTimeS - chordFlightTimeS);
  const savedVsShipS = normZero(shipRimTimeS - chordFlightTimeS);

  // Internal star thermal corona hazard zone inside 0.30 * R perihelion (~>= 145 deg arc).
  const coronaWarning = preset.starInside && minAxisDistM <= preset.radiusM * 0.3;

  let advisory: ChordAdvisory = 'NOMINAL';
  if (coronaWarning) {
    advisory = 'CORONA_CAUTION';
  } else if (rimwallRisk) {
    advisory = 'RIM_RISK';
  }

  return {
    presetId: preset.id,
    presetLabel: preset.label,
    arcDeg,
    phiRad,
    radiusM: preset.radiusM,
    widthM: preset.widthM,
    startAbsSM,
    targetAbsSM,
    lateralOffsetM,
    rimwallDistM,
    chordDistM,
    rimArcM,
    sagittaDropM,
    minAxisDistM,
    launchDeltaVMps,
    minEffectiveG,
    flycycleRimTimeS,
    shipRimTimeS,
    chordFlightTimeS,
    savedVsFlycycleS,
    savedVsShipS,
    coronaWarning,
    rimwallRisk,
    advisory,
  };
}

function isValidPresetId(v: unknown): v is ChordPresetId {
  return v === 'live' || v === 'great' || v === 'small' || v === 'bishop';
}

export function loadChordPlannerPrefs(
  storage?: Pick<Storage, 'getItem'> | null,
): ChordPlannerPrefs {
  const defaults: ChordPlannerPrefs = { presetId: 'live', arcDeg: DEFAULT_ARC_DEG };
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const raw = target?.getItem(CHORD_PLANNER_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const rec = parsed as Record<string, unknown>;
    const presetId =
      Object.hasOwn(rec, 'presetId') && isValidPresetId(rec.presetId)
        ? rec.presetId
        : defaults.presetId;
    const arcDeg =
      Object.hasOwn(rec, 'arcDeg') && typeof rec.arcDeg === 'number' && Number.isFinite(rec.arcDeg)
        ? normZero(clamp(rec.arcDeg, MIN_ARC_DEG, MAX_ARC_DEG))
        : defaults.arcDeg;
    return { presetId, arcDeg };
  } catch {
    return defaults;
  }
}

export function saveChordPlannerPrefs(
  prefs: ChordPlannerPrefs,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const clean: ChordPlannerPrefs = {
      presetId: isValidPresetId(prefs.presetId) ? prefs.presetId : 'live',
      arcDeg: normZero(clamp(finiteOr(prefs.arcDeg, DEFAULT_ARC_DEG), MIN_ARC_DEG, MAX_ARC_DEG)),
    };
    target?.setItem(CHORD_PLANNER_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Non-fatal in private browsing or quota-restricted environments.
  }
}
