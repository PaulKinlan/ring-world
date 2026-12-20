// Shared types, material acoustic profiles, and caption formatters for Wave M4-C
// modular building acoustics (`packages/audio/src/building/types.ts`, #1453).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Feature flag enabling opt-in Wave M4-C building acoustics (`?flags=building`). */
export const AUDIO_BUILDING_FLAG = 'building';

/** Real CPU budget target per 128-frame stereo audio quantum in milliseconds. */
export const BUDGET_BUILDING_AUDIO_BLOCK_MS = 0.25;

export const BUILDING_PART_AUDIO_KINDS = [
  'timber-beam',
  'stone-wall',
  'roof-slate',
  'alloy-strut',
  'shelter-beacon',
  'floor',
  'stair',
  'door-frame',
  'window-wall',
  'arch',
  'post',
  'fence',
  'railing',
  'bridge-deck',
  'lamp',
  'roof-ridge',
  'ramp',
  'column',
  'platform',
  'canopy',
] as const;

export type BuildingPartAudioKind = (typeof BUILDING_PART_AUDIO_KINDS)[number];
export type BuildingAudioTriggerAction = 'place' | 'remove';

export interface BuildingAudioParams {
  /** Exterior wind strength in `[0, 1]` driving shelter-muffled wind ambience. */
  windStrength: number;
  /** Enclosed-shelter factor in `[0, 1]` (`0` exposed, `1` enclosed sanctuary muffling high freqs). */
  shelterEnclosure: number;
  /** Warm crystalline hearth hum gain in `[0, 1]` near an active shelter beacon. */
  beaconWarmth: number;
  /** Local atmospheric density in `[0, 1]` (`<= 0.005` enforces exact vacuum silence). */
  airDensity: number;
  /** Collapses stereo output identically across channels when enabled. */
  mono: boolean;
}

export interface BuildingAudioCueEvent {
  readonly kind: BuildingPartAudioKind;
  readonly action: BuildingAudioTriggerAction;
  readonly pan: number;
  readonly enclosed: boolean;
  readonly caption: string;
}

export function emptyBuildingAudioParams(): BuildingAudioParams {
  return {
    windStrength: 0,
    shelterEnclosure: 0,
    beaconWarmth: 0,
    airDensity: 1,
    mono: false,
  };
}

export function sanitizeBuildingAudioParams(
  src: Readonly<Partial<BuildingAudioParams>> | null | undefined,
  out: BuildingAudioParams = emptyBuildingAudioParams(),
): BuildingAudioParams {
  const s = src && typeof src === 'object' ? src : {};
  out.windStrength = clamp01(s.windStrength ?? 0);
  out.shelterEnclosure = clamp01(s.shelterEnclosure ?? 0);
  out.beaconWarmth = clamp01(s.beaconWarmth ?? 0);
  out.airDensity = clampFinite(s.airDensity, 0, 1.5, 1);
  out.mono = Boolean(s.mono);
  return out;
}

export function mergeBuildingAudioParams(
  target: BuildingAudioParams,
  patch: Readonly<Partial<BuildingAudioParams>> | null | undefined,
): void {
  if (!patch || typeof patch !== 'object') return;
  if (patch.windStrength !== undefined) target.windStrength = clamp01(patch.windStrength);
  if (patch.shelterEnclosure !== undefined) {
    target.shelterEnclosure = clamp01(patch.shelterEnclosure);
  }
  if (patch.beaconWarmth !== undefined) target.beaconWarmth = clamp01(patch.beaconWarmth);
  if (patch.airDensity !== undefined) target.airDensity = clampFinite(patch.airDensity, 0, 1.5, 1);
  if (patch.mono !== undefined) target.mono = Boolean(patch.mono);
}

const PART_LABELS: Record<BuildingPartAudioKind, string> = {
  'timber-beam': 'Timber beam',
  'stone-wall': 'Stone wall',
  'roof-slate': 'Roof slate',
  'alloy-strut': 'Alloy strut',
  'shelter-beacon': 'Shelter beacon',
  floor: 'Floor',
  stair: 'Stair',
  'door-frame': 'Door frame',
  'window-wall': 'Window wall',
  arch: 'Arch',
  post: 'Post',
  fence: 'Fence',
  railing: 'Railing',
  'bridge-deck': 'Bridge deck',
  lamp: 'Lamp',
  'roof-ridge': 'Roof ridge',
  ramp: 'Ramp',
  column: 'Column',
  platform: 'Platform',
  canopy: 'Canopy',
};

/** Runtime type guard for valid building part audio kinds (prototype-safe). */
export function isBuildingPartAudioKind(kind: unknown): kind is BuildingPartAudioKind {
  return typeof kind === 'string' && Object.hasOwn(PART_LABELS, kind);
}

export function formatBuildingCue(
  kind: BuildingPartAudioKind,
  action: BuildingAudioTriggerAction,
  pan: number,
  enclosed: boolean,
): BuildingAudioCueEvent {
  const clampedPan = clampFinite(pan, -1, 1, 0);
  const dir = clampedPan < -0.2 ? 'left' : clampedPan > 0.2 ? 'right' : 'ahead';
  const verb = action === 'place' ? 'placed' : 'removed';
  const suffix = enclosed ? ' — shelter enclosed' : '';
  const label = isBuildingPartAudioKind(kind) ? PART_LABELS[kind] : 'Building part';
  return {
    kind,
    action,
    pan: clampedPan,
    enclosed,
    caption: `${label} ${verb} (${dir})${suffix}`,
  };
}
