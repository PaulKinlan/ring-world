// Contracts, cue formatting, and parameter sanitization for `@arcward/audio/survival`
// (`?flags=survival`, docs/tasks/audio-survival.md).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Canonical feature flag gating procedural survival audio (`?flags=survival`). */
export const AUDIO_SURVIVAL_FLAG = 'survival';

/** Real per-128-frame DSP render budget (ms). */
export const BUDGET_SURVIVAL_AUDIO_BLOCK_MS = 0.25;

/** Vacuum threshold below which external acoustic transmission vanishes completely. */
export const SURVIVAL_VACUUM_DENSITY = 0.005;

export const SURVIVAL_CUE_KINDS = [
  'visor-seal',
  'pressurize',
  'depressurize',
  'shelter-warmth',
  'stamina-recover',
  'hypothermia-chime',
] as const;

export type SurvivalCueKind = (typeof SURVIVAL_CUE_KINDS)[number];

export interface SurvivalAudioParams {
  /** Ambient atmospheric density (`0` in hard vacuum). */
  airDensity: number;
  /** True when the explorer's suit helmet is sealed & pressurized (enables bone-conducted visor cues). */
  pressurized: boolean;
  /** Normalized enclosed shelter factor `[0, 1]`. */
  shelterEnclosure: number;
  /** Thermal comfort `[0, 1]` (`0` freezing -> `1` warm). */
  warmth: number;
  /** Physical exertion `[0, 1]` scaling breath rate & heartbeat BPM. */
  exertion: number;
  /** Suit/ambient oxygen reserve `[0, 1]`. */
  oxygen: number;
  /** Collapse output to equal-power mono when true. */
  mono: boolean;
}

export interface SurvivalAudioCueEvent {
  readonly kind: SurvivalCueKind;
  readonly label: string;
  readonly pan: number;
  readonly direction: 'left' | 'center' | 'right';
  readonly text: string;
}

const VALID_CUES = new Set<string>(SURVIVAL_CUE_KINDS);

const CUE_LABELS: Record<SurvivalCueKind, string> = {
  'visor-seal': 'Visor sealed',
  pressurize: 'Suit pressurized',
  depressurize: 'Suit venting',
  'shelter-warmth': 'Shelter warmth',
  'stamina-recover': 'Breath steady',
  'hypothermia-chime': 'Low temperature alert',
};

export function emptySurvivalAudioParams(): SurvivalAudioParams {
  return {
    airDensity: 1.2,
    pressurized: false,
    shelterEnclosure: 0,
    warmth: 0.75,
    exertion: 0,
    oxygen: 1,
    mono: false,
  };
}

/** Validates and clamps `patch` into `out` without allocating a new object if `out` is reused. */
export function sanitizeSurvivalAudioParams(
  patch: Readonly<Partial<SurvivalAudioParams>> | null | undefined,
  out: SurvivalAudioParams = emptySurvivalAudioParams(),
): SurvivalAudioParams {
  const s = patch && typeof patch === 'object' ? patch : {};
  out.airDensity = clampFinite(s.airDensity, 0, 5, 1.2);
  out.pressurized = Boolean(s.pressurized);
  out.shelterEnclosure = clamp01(s.shelterEnclosure ?? 0);
  out.warmth = clamp01(s.warmth ?? 0.75);
  out.exertion = clamp01(s.exertion ?? 0);
  out.oxygen = clamp01(s.oxygen ?? 1);
  out.mono = Boolean(s.mono);
  return out;
}

/** Merges defined finite fields from `patch` into `target` cleanly without allocation. */
export function mergeSurvivalAudioParams(
  target: SurvivalAudioParams,
  patch: Readonly<Partial<SurvivalAudioParams>> | null | undefined,
): SurvivalAudioParams {
  if (!patch || typeof patch !== 'object') return target;
  if (patch.airDensity !== undefined) {
    target.airDensity = clampFinite(patch.airDensity, 0, 5, target.airDensity);
  }
  if (patch.pressurized !== undefined) target.pressurized = Boolean(patch.pressurized);
  if (patch.shelterEnclosure !== undefined) {
    target.shelterEnclosure = clampFinite(patch.shelterEnclosure, 0, 1, target.shelterEnclosure);
  }
  if (patch.warmth !== undefined) {
    target.warmth = clampFinite(patch.warmth, 0, 1, target.warmth);
  }
  if (patch.exertion !== undefined) {
    target.exertion = clampFinite(patch.exertion, 0, 1, target.exertion);
  }
  if (patch.oxygen !== undefined) {
    target.oxygen = clampFinite(patch.oxygen, 0, 1, target.oxygen);
  }
  if (patch.mono !== undefined) target.mono = Boolean(patch.mono);
  return target;
}

/** Returns true if `kind` is a known `SurvivalCueKind`. */
export function isSurvivalCueKind(kind: unknown): kind is SurvivalCueKind {
  return typeof kind === 'string' && VALID_CUES.has(kind);
}

/** Formats directional WCAG caption copy for a survival audio cue. */
export function formatSurvivalCue(kind: SurvivalCueKind, pan: number): SurvivalAudioCueEvent {
  const safeKind: SurvivalCueKind = isSurvivalCueKind(kind) ? kind : 'visor-seal';
  const safePan = clampFinite(pan, -1, 1, 0);
  const direction: SurvivalAudioCueEvent['direction'] =
    safePan <= -0.25 ? 'left' : safePan >= 0.25 ? 'right' : 'center';
  const label = CUE_LABELS[safeKind];
  const dirText = direction === 'center' ? '' : ` (${direction})`;
  return {
    kind: safeKind,
    label,
    pan: safePan,
    direction,
    text: `${label}${dirText}`,
  };
}
