// Types, constants, quality-tier voice budgets, and pure sanitizers for the Unified Multi-Voice
// AudioWorklet Mixer & Lock-Free SAB Parameter Ring-Buffer (`packages/audio/src/unified-worklet/`).

export const UNIFIED_WORKLET_PROCESSOR_NAME = 'arcward-unified-mixer';

/** Quality-tier polyphonic cue voice ceilings matching `docs/design/25-audio.md`. */
export const UNIFIED_VOICE_BUDGETS = {
  low: 32,
  high: 64,
} as const;

export type UnifiedQualityTier = keyof typeof UNIFIED_VOICE_BUDGETS;

/** Closed vocabulary of procedural one-shot cue voices mixed inside the unified worklet. */
export const UNIFIED_CUE_VOICE_KINDS = [
  'chime',
  'echo',
  'drip',
  'footstep',
  'cairn',
  'sting',
] as const;

export type UnifiedCueVoiceKind = (typeof UNIFIED_CUE_VOICE_KINDS)[number];

const VOICE_KIND_TO_INDEX: Readonly<Record<UnifiedCueVoiceKind, number>> = {
  chime: 0,
  echo: 1,
  drip: 2,
  footstep: 3,
  cairn: 4,
  sting: 5,
};

export function isUnifiedCueVoiceKind(raw: unknown): raw is UnifiedCueVoiceKind {
  return typeof raw === 'string' && Object.hasOwn(VOICE_KIND_TO_INDEX, raw);
}

export function cueVoiceKindToCode(kind: UnifiedCueVoiceKind): number {
  return VOICE_KIND_TO_INDEX[kind] ?? 0;
}

export function cueVoiceCodeToKind(code: number): UnifiedCueVoiceKind {
  const idx = Number.isFinite(code) ? Math.floor(code) : 0;
  return UNIFIED_CUE_VOICE_KINDS[idx] ?? 'chime';
}

export function isUnifiedQualityTier(raw: unknown): raw is UnifiedQualityTier {
  return raw === 'low' || raw === 'high';
}

/** Continuous mix & environmental parameters streamed lock-free into `UnifiedMixerProcessor`. */
export interface UnifiedMixerParams {
  /** Master output gain in `[0, 2]`. Default `0.85`. */
  masterGain: number;
  /** Normalized wind intensity in `[0, 1]`. Default `0.2`. */
  windStrength: number;
  /** Wind bed linear gain in `[0, 2]`. Default `0.7`. */
  windGain: number;
  /** Harmonic ambient drone bed gain in `[0, 2]`. Default `0.45`. */
  ambientGain: number;
  /** Water/surf proximity in `[0, 1]`. Default `0`. */
  waterProximity: number;
  /** Water flow turbulence in `[0, 1]`. Default `0.25`. */
  waterFlow: number;
  /** Stereo pan for water bed in `[-1, 1]`. Default `0`. */
  waterPan: number;
  /** Water/surf linear gain in `[0, 2]`. Default `0.75`. */
  waterGain: number;
  /** Surface air density in atmospheres (`[0, 4]`, `0` = vacuum). Default `1`. */
  airDensity: number;
  /** Ring atmosphere slab thickness in metres (`[0, 500_000]`). Default `12_000`. */
  airThicknessM: number;
  /** Listener height above datum in metres (`[-50_000, 1_000_000]`). Default `0`. */
  heightM: number;
  /** Acoustic shelter / enclosure muffling in `[0, 1]`. Default `0`. */
  shelter: number;
  /** Underwater submersion factor in `[0, 1]`. Default `0`. */
  submerged: number;
  /** Sidechain ducking amount in `[0, 1]` (`0` = no duck, `1` = max duck). Default `0`. */
  duck: number;
  /** Stereo-to-mono fold-down (`30-accessibility.md`). Default `false`. */
  mono: boolean;
}

/** One-shot procedural voice trigger routed through the SPSC ring-buffer or batched message port. */
export interface UnifiedVoiceTrigger {
  kind: UnifiedCueVoiceKind;
  /** Base pitch in Hz (`[40, 8_000]`). */
  freqHz: number;
  /** Trigger velocity / linear gain in `[0, 1]`. */
  gain: number;
  /** Stereo pan in `[-1, 1]`. */
  pan: number;
  /** Decay envelope time in seconds (`[0.03, 6.0]`). */
  decayS: number;
  /** Deterministic stealing priority (`[0, 10]`, higher resists voice stealing). */
  priority: number;
}

export interface UnifiedWorkletStats {
  readonly blocks: number;
  readonly activeVoices: number;
  readonly maxVoices: number;
  readonly stolenVoices: number;
  readonly droppedTriggers: number;
  readonly seqlockTornReads: number;
  readonly sabActive: boolean;
  readonly underruns: number | null;
  readonly peakAbs: number;
}

export type UnifiedWorkletMessage =
  | { readonly type: 'params'; readonly patch: Readonly<Partial<UnifiedMixerParams>> }
  | { readonly type: 'trigger'; readonly trigger: Readonly<Partial<UnifiedVoiceTrigger>> }
  | {
      readonly type: 'triggerBatch';
      readonly triggers: readonly Readonly<Partial<UnifiedVoiceTrigger>>[];
    }
  | { readonly type: 'tier'; readonly tier: UnifiedQualityTier }
  | { readonly type: 'reset' }
  | { readonly type: 'stats'; readonly id: number }
  | { readonly type: 'stop' };

function clamp(v: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return v < lo ? lo : v > hi ? hi : v;
}

/** Returns a fresh default `UnifiedMixerParams` object. */
export function emptyUnifiedMixerParams(): UnifiedMixerParams {
  return {
    masterGain: 0.85,
    windStrength: 0.2,
    windGain: 0.7,
    ambientGain: 0.45,
    waterProximity: 0,
    waterFlow: 0.25,
    waterPan: 0,
    waterGain: 0.75,
    airDensity: 1,
    airThicknessM: 12_000,
    heightM: 0,
    shelter: 0,
    submerged: 0,
    duck: 0,
    mono: false,
  };
}

/** Sanitizes a partial patch into `out` (or a new defaults object), guarding NaN/Inf/bounds. */
export function sanitizeUnifiedMixerParams(
  patch: Readonly<Partial<UnifiedMixerParams>> | null | undefined,
  base: UnifiedMixerParams = emptyUnifiedMixerParams(),
): UnifiedMixerParams {
  if (!patch || typeof patch !== 'object') return { ...base };
  return {
    masterGain: clamp(patch.masterGain, 0, 2, base.masterGain),
    windStrength: clamp(patch.windStrength, 0, 1, base.windStrength),
    windGain: clamp(patch.windGain, 0, 2, base.windGain),
    ambientGain: clamp(patch.ambientGain, 0, 2, base.ambientGain),
    waterProximity: clamp(patch.waterProximity, 0, 1, base.waterProximity),
    waterFlow: clamp(patch.waterFlow, 0, 1, base.waterFlow),
    waterPan: clamp(patch.waterPan, -1, 1, base.waterPan),
    waterGain: clamp(patch.waterGain, 0, 2, base.waterGain),
    airDensity: clamp(patch.airDensity, 0, 4, base.airDensity),
    airThicknessM: clamp(patch.airThicknessM, 0, 500_000, base.airThicknessM),
    heightM: clamp(patch.heightM, -50_000, 1_000_000, base.heightM),
    shelter: clamp(patch.shelter, 0, 1, base.shelter),
    submerged: clamp(patch.submerged, 0, 1, base.submerged),
    duck: clamp(patch.duck, 0, 1, base.duck),
    mono: typeof patch.mono === 'boolean' ? patch.mono : base.mono,
  };
}

/** Writes a sanitized `UnifiedVoiceTrigger` into `out` with zero heap allocations. */
export function sanitizeUnifiedVoiceTriggerInto(
  raw: Readonly<Partial<UnifiedVoiceTrigger>> | null | undefined,
  out: UnifiedVoiceTrigger,
): UnifiedVoiceTrigger {
  const src = raw && typeof raw === 'object' ? raw : undefined;
  out.kind = isUnifiedCueVoiceKind(src?.kind) ? src.kind : 'chime';
  out.freqHz = clamp(src?.freqHz, 40, 8_000, 440);
  out.gain = clamp(src?.gain, 0, 1, 0.5);
  out.pan = clamp(src?.pan, -1, 1, 0);
  out.decayS = clamp(src?.decayS, 0.03, 6.0, 0.8);
  out.priority = clamp(src?.priority, 0, 10, 5);
  return out;
}

export function createScratchVoiceTrigger(): UnifiedVoiceTrigger {
  return {
    kind: 'chime',
    freqHz: 440,
    gain: 0.5,
    pan: 0,
    decayS: 0.8,
    priority: 5,
  };
}
