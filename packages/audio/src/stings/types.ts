// Types, ring-seeded modal palette, and WCAG captions for procedural UI & earned-moment stings
// (`docs/design/25-audio.md`, `docs/design/30-accessibility.md`, #1263).
import { ringSeedToAudioSeed } from '../ambience/params.ts';
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const STING_KINDS = [
  'ui-click',
  'survey-tick',
  'waypoint-lock',
  'discovery',
  'dawn',
  'arch-reveal',
] as const;

export type StingKind = (typeof STING_KINDS)[number];
export type StingCategory = 'ui' | 'music';

export interface StingParams {
  /** Linear gain for UI cues (`ui-click`, `survey-tick`, `waypoint-lock`) in `[0, 2]`. */
  uiGain: number;
  /** Linear gain for rare earned moments (`discovery`, `dawn`, `arch-reveal`) in `[0, 2]`. */
  musicGain: number;
  /** Collapse stereo shimmer to identical L/R mono output (`30-accessibility.md`). */
  mono: boolean;
}

export interface StingTriggerOptions {
  /** Stereo pan in `[-1, 1]`. Default `0`. */
  readonly pan?: number;
  /** Optional normalized intensity/signal in `[0, 1]` (shifts `survey-tick` pitch and bloom depth). */
  readonly intensity?: number;
  /** Override ring seed for this cue. */
  readonly seed?: bigint | number;
}

export interface StingCaptionEvent {
  readonly kind: StingKind;
  readonly category: StingCategory;
  readonly label: string;
}

export interface RingHarmonicPalette {
  /** Deterministic uint32 seed derived from `ring.seed`. */
  readonly seed: number;
  /** Root frequency in Hz (`[196, 330]`). */
  readonly rootHz: number;
  /** Semitone intervals for the ring's contemplative modal scale. */
  readonly intervals: readonly number[];
  readonly modeName: 'lydian' | 'dorian' | 'pentatonic' | 'open-fifth';
}

const DEFAULT_MODE = {
  name: 'lydian' as const,
  intervals: [0, 2, 4, 6, 7, 11, 14] as readonly number[],
};

const MODES: readonly {
  readonly name: RingHarmonicPalette['modeName'];
  readonly intervals: readonly number[];
}[] = [
  DEFAULT_MODE,
  { name: 'dorian', intervals: [0, 2, 3, 7, 9, 12, 14] },
  { name: 'pentatonic', intervals: [0, 2, 5, 7, 9, 12, 14] },
  { name: 'open-fifth', intervals: [0, 7, 12, 14, 19, 24, 26] },
];

export const STING_DURATIONS_S: Readonly<Record<StingKind, number>> = {
  'ui-click': 0.024,
  'survey-tick': 0.065,
  'waypoint-lock': 0.34,
  discovery: 2.6,
  dawn: 3.4,
  'arch-reveal': 3.2,
};

export function isStingKind(v: unknown): v is StingKind {
  return typeof v === 'string' && (STING_KINDS as readonly string[]).includes(v);
}

export function stingCategory(kind: StingKind): StingCategory {
  return kind === 'ui-click' || kind === 'survey-tick' || kind === 'waypoint-lock' ? 'ui' : 'music';
}

export function emptyStingParams(): StingParams {
  return {
    uiGain: 0.7,
    musicGain: 0.65,
    mono: false,
  };
}

function ownProp<T extends object, K extends keyof T>(obj: T, key: K): T[K] | undefined {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export function sanitizeStingParams(
  patch: Readonly<Partial<StingParams>> | null | undefined,
  out: StingParams = emptyStingParams(),
): StingParams {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return out;
  out.uiGain = clampFinite(ownProp(patch, 'uiGain'), 0, 2, out.uiGain);
  out.musicGain = clampFinite(ownProp(patch, 'musicGain'), 0, 2, out.musicGain);
  const mono = ownProp(patch, 'mono');
  if (typeof mono === 'boolean') out.mono = mono;
  return out;
}

export function ringPaletteFromSeed(seed: bigint | number = 0x9e37_79b9): RingHarmonicPalette {
  const s = ringSeedToAudioSeed(seed);
  // Mix seed bits cleanly (SplitMix32-style finalizer) so adjacent ring seeds produce distinct palettes.
  let h = (s ^ 0x9e37_79b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85eb_ca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2_ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;

  const mode = MODES[h % MODES.length] ?? DEFAULT_MODE;
  // Twelve discrete semitone roots spanning G3 (196 Hz) to E4 (329.6 Hz).
  const rootSemis = (h >>> 8) % 10;
  const rootHz = 196 * 2 ** (rootSemis / 12);
  return {
    seed: s,
    rootHz,
    intervals: mode.intervals,
    modeName: mode.name,
  };
}

export function formatStingCaption(kind: StingKind): StingCaptionEvent | null {
  switch (kind) {
    case 'ui-click':
    case 'survey-tick':
      return null;
    case 'waypoint-lock':
      return { kind, category: 'ui', label: 'Waypoint locked' };
    case 'discovery':
      return { kind, category: 'music', label: 'Discovery harmonic chime' };
    case 'dawn':
      return { kind, category: 'music', label: 'Dawn chord rising' };
    case 'arch-reveal':
      return { kind, category: 'music', label: 'Arch horizon chord' };
  }
}

export function sanitizeIntensity(v: number | undefined, fallback = 0.7): number {
  return clamp01(Number.isFinite(v) ? (v as number) : fallback);
}
