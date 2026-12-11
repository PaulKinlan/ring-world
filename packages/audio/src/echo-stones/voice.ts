// Zero-allocation procedural harmonic/formant synthesizer for Resonance Echo-Stones
// (`docs/tasks/audio-echo-stones.md`, Refs #193).
// Rule: nothing reachable from `render()`, `trigger()`, or `stop()` allocates heap memory.
import { airDensityScale, DEFAULT_AIR_THICKNESS_M } from '../ambience/params.ts';
import { cueDirectionFromPan } from '../soundscape/cues.ts';
import {
  clamp01,
  clampFinite,
  flushDenormal,
  safeSampleRate,
  TptSvf,
  TWO_PI,
  writeConstantPowerPan,
  XorShift32,
} from '../soundscape/dsp.ts';
import {
  DEFAULT_ECHO_STONE_PARAMS,
  ECHO_AUDIBLE_RANGE_M,
  ECHO_DUCK_ATTACK_S,
  ECHO_DUCK_GAIN,
  ECHO_DUCK_RELEASE_S,
  ECHO_HUM_MAX_LINEAR,
  ECHO_PLAYBACK_DURATION_S,
  ECHO_PROXIMITY_HUM_RANGE_M,
  ECHO_STOP_FADE_S,
  ECHO_STRIKE_ATTACK_S,
  ECHO_STRIKE_HOLD_TAU_S,
  ECHO_STRIKE_MAX_HOLD_S,
  ECHO_STRIKE_MAX_VOICES,
  ECHO_STRIKE_RELEASE_S,
  type EchoCadence,
  type EchoStonePlaybackParams,
  type EchoStoneRenderFrame,
  type EchoTimbre,
  echoDistanceAttenuation,
  emptyEchoStoneParams,
  emptyEchoStoneRenderFrame,
  normalizeEchoStrikeVelocity,
  patinaCutoffHz,
  resolveEchoCadenceId,
  resolveEchoTimbreId,
  sanitizeEchoSeed,
  sanitizeEchoStoneParams,
  sanitizeEchoStrikeHz,
} from './types.ts';
import { ECHO_STONES_WASM_MAX_FRAMES, getEchoStonesWasmKernel } from './wasm/index.ts';

interface TimbreProfile {
  readonly baseHz: number;
  readonly humHz: number;
  readonly r1: number;
  readonly r2: number;
  readonly r3: number;
  readonly w0: number;
  readonly w1: number;
  readonly w2: number;
  readonly w3: number;
  readonly f1Hz: number;
  readonly q1: number;
  readonly f2Hz: number;
  readonly q2: number;
  readonly breathMix: number;
  readonly attackS: number;
  readonly releaseS: number;
  readonly bodyMix: number;
  readonly formantMix: number;
  readonly shimmerMix: number;
}

interface CadenceProfile {
  readonly semitones: readonly [number, number, number, number];
  readonly durationsS: readonly [number, number, number, number];
  readonly vowelScale: readonly [number, number, number, number];
}

const DEFAULT_TIMBRE: TimbreProfile = {
  baseHz: 440,
  humHz: 220,
  r1: 2.0,
  r2: 3.01,
  r3: 5.42,
  w0: 0.44,
  w1: 0.24,
  w2: 0.16,
  w3: 0.16,
  f1Hz: 620,
  q1: 4.0,
  f2Hz: 2450,
  q2: 5.0,
  breathMix: 0.06,
  attackS: 0.045,
  releaseS: 0.14,
  bodyMix: 0.36,
  formantMix: 0.74,
  shimmerMix: 0.24,
};

const TIMBRE_PROFILES: readonly TimbreProfile[] = [
  // 0: crystal — luminous glass/crystalline vocal chime
  DEFAULT_TIMBRE,
  // 1: brass — warm weathered horn/bell resonance
  {
    baseHz: 261.63,
    humHz: 130.81,
    r1: 2.0,
    r2: 3.0,
    r3: 7.5,
    w0: 0.42,
    w1: 0.26,
    w2: 0.18,
    w3: 0.14,
    f1Hz: 480,
    q1: 3.2,
    f2Hz: 2050,
    q2: 4.0,
    breathMix: 0.07,
    attackS: 0.065,
    releaseS: 0.15,
    bodyMix: 0.38,
    formantMix: 0.72,
    shimmerMix: 0.22,
  },
  // 2: basalt — deep monolithic stone/cave vocal drone
  {
    baseHz: 196.0,
    humHz: 98.0,
    r1: 2.0,
    r2: 3.5,
    r3: 11.5,
    w0: 0.44,
    w1: 0.24,
    w2: 0.16,
    w3: 0.16,
    f1Hz: 360,
    q1: 3.6,
    f2Hz: 2150,
    q2: 4.2,
    breathMix: 0.09,
    attackS: 0.09,
    releaseS: 0.18,
    bodyMix: 0.42,
    formantMix: 0.68,
    shimmerMix: 0.24,
  },
  // 3: reed — intimate breathy vocal woodwind
  {
    baseHz: 329.63,
    humHz: 164.81,
    r1: 3.0,
    r2: 5.0,
    r3: 7.5,
    w0: 0.42,
    w1: 0.26,
    w2: 0.18,
    w3: 0.14,
    f1Hz: 540,
    q1: 4.5,
    f2Hz: 2300,
    q2: 4.8,
    breathMix: 0.11,
    attackS: 0.055,
    releaseS: 0.14,
    bodyMix: 0.35,
    formantMix: 0.75,
    shimmerMix: 0.22,
  },
];

const DEFAULT_CADENCE: CadenceProfile = {
  semitones: [0, 7, 12, 7],
  durationsS: [0.85, 0.85, 1.1, 1.0],
  vowelScale: [1.0, 1.14, 1.24, 1.02],
};

const CADENCE_PROFILES: readonly CadenceProfile[] = [
  // 0: beacon — open 5th + octave call-and-return
  DEFAULT_CADENCE,
  // 1: welcome — warm ascending major 6th
  {
    semitones: [0, 4, 7, 9],
    durationsS: [0.8, 0.85, 0.95, 1.2],
    vowelScale: [0.94, 1.04, 1.14, 1.1],
  },
  // 2: warning — descending tritone/minor 3rd resolve
  {
    semitones: [7, 6, 3, 0],
    durationsS: [0.75, 0.8, 0.9, 1.35],
    vowelScale: [1.2, 1.1, 0.92, 0.84],
  },
  // 3: wonder — Lydian shimmering ascent
  {
    semitones: [0, 2, 6, 11],
    durationsS: [0.9, 0.8, 0.95, 1.15],
    vowelScale: [0.92, 1.08, 1.22, 1.28],
  },
  // 4: farewell — gentle descending major pentatonic
  {
    semitones: [12, 9, 7, 4],
    durationsS: [0.85, 0.85, 0.95, 1.15],
    vowelScale: [1.16, 1.06, 0.96, 0.86],
  },
  // 5: mystery — minor 7th suspended question
  {
    semitones: [0, 3, 7, 10],
    durationsS: [0.95, 0.85, 0.85, 1.15],
    vowelScale: [0.88, 1.0, 1.12, 1.2],
  },
];

const PEAK_CEILING = 0.85;
const HUM_LFO_HZ = 0.42;
const WARMTH_LFO_HZ = 1.35;
const HUM_SMOOTH_S = 0.025;
const CADENCE_DRIVE = 0.46;
const STRIKE_DRIVE = 0.42;

interface StrikeSlot {
  active: boolean;
  releasing: boolean;
  noteId: number;
  timbreId: number;
  hz: number;
  velocity: number;
  velGain: number;
  patina: number;
  hasPanOverride: boolean;
  panL: number;
  panR: number;
  elapsedSamples: number;
  releaseTotal: number;
  releaseRemaining: number;
  releaseStartEnv: number;
  currentEnv: number;
  p0: number;
  p1: number;
  p2: number;
  p3: number;
  pShimmer: number;
  warmthLfoPhase: number;
  r1: number;
  r2: number;
  r3: number;
  w0: number;
  w1: number;
  w2: number;
  w3: number;
  bodyMix: number;
  formantMix: number;
  upperSoften: number;
  breathGain: number;
  shimmerGain: number;
  warmthDepth: number;
  readonly f1: TptSvf;
  readonly f2: TptSvf;
  readonly patinaLp: TptSvf;
  readonly rng: XorShift32;
}

function createStrikeSlot(): StrikeSlot {
  return {
    active: false,
    releasing: false,
    noteId: 0,
    timbreId: 0,
    hz: 440,
    velocity: 0.8,
    velGain: 0.8,
    patina: 0,
    hasPanOverride: false,
    panL: Math.SQRT1_2,
    panR: Math.SQRT1_2,
    elapsedSamples: 0,
    releaseTotal: 1,
    releaseRemaining: 0,
    releaseStartEnv: 0,
    currentEnv: 0,
    p0: 0,
    p1: 0,
    p2: 0,
    p3: 0,
    pShimmer: 0,
    warmthLfoPhase: 0,
    r1: 2,
    r2: 3,
    r3: 5,
    w0: 0.44,
    w1: 0.24,
    w2: 0.16,
    w3: 0.16,
    bodyMix: 0.36,
    formantMix: 0.74,
    upperSoften: 1,
    breathGain: 0.06,
    shimmerGain: 0.24,
    warmthDepth: 0,
    f1: new TptSvf(),
    f2: new TptSvf(),
    patinaLp: new TptSvf(),
    rng: new XorShift32(1),
  };
}

function softLimit(raw: number): number {
  if (!Number.isFinite(raw) || raw === 0) return 0;
  const abs = raw < 0 ? -raw : raw;
  const limited = (PEAK_CEILING * raw) / (PEAK_CEILING + abs);
  const flushed = flushDenormal(limited);
  return flushed === 0 ? 0 : flushed;
}

function wrapPhase(p: number): number {
  return p >= TWO_PI ? p - TWO_PI : p;
}

/**
 * Allocation-free harmonic/formant cadence + spatial proximity hum synthesizer.
 * Safe inside an `AudioWorkletProcessor` or offline Node test render.
 */
export class EchoStoneVoice {
  readonly sampleRate: number;
  frames = 0;

  readonly #sanitized: EchoStonePlaybackParams = emptyEchoStoneParams();
  readonly #frame: EchoStoneRenderFrame = emptyEchoStoneRenderFrame();
  readonly #panScratch = new Float32Array(2);

  readonly #formant1 = new TptSvf();
  readonly #formant2 = new TptSvf();
  readonly #patinaLp = new TptSvf();
  readonly #rng = new XorShift32(1);

  readonly #noteFreqHz = new Float64Array(4);
  readonly #noteStartSamples = new Int32Array(4);
  readonly #noteEndSamples = new Int32Array(4);
  readonly #noteVowel = new Float64Array(4);
  readonly #noteF1Coeff = new Float64Array(12);
  readonly #noteF2Coeff = new Float64Array(12);

  readonly #humSmoothAlpha: number;
  readonly #totalPlaySamples: number;
  readonly #duckAttackRatePerS: number;
  readonly #duckReleaseRatePerS: number;
  readonly #strikeAttackSamples: number;
  readonly #strikeHoldDecayRate: number;
  readonly #strikeTransientDecayRate: number;
  readonly #strikeMaxHoldSamples: number;
  readonly #strikeDefaultReleaseSamples: number;
  readonly #strikeStopReleaseSamples: number;
  readonly #strikeSlots: readonly StrikeSlot[];

  // Active triggered cadence state.
  #playing = false;
  #stopping = false;
  #playSample = 0;
  #stopFadeTotal = 1;
  #stopFadeRemaining = 0;
  #activeTimbreId = 0;
  #activePatina = 0;
  #formantSeedScale = 1;
  #configuredNoteIndex = -1;
  #configuredPatina = Number.NaN;
  #activeStrikeCount = 0;
  #nextStrikeNoteId = 0;

  // Oscillator phase accumulators (zero-allocation scalars).
  #p0 = 0;
  #p1 = 0;
  #p2 = 0;
  #p3 = 0;
  #pShimmer = 0;
  #warmthLfoPhase = 0;

  // Proximity hum oscillators & envelope.
  #humPhase1 = 0;
  #humPhase2 = 0;
  #humLfoPhase = 0;
  #humGain = 0;

  // Ducking & telemetry state.
  #duckGain = 1;
  #humLevel = 0;
  #activeProgress = 0;

  constructor(
    sampleRate: number,
    initialParams: Readonly<Partial<EchoStonePlaybackParams>> = DEFAULT_ECHO_STONE_PARAMS,
  ) {
    const sr = safeSampleRate(sampleRate);
    this.sampleRate = sr;
    sanitizeEchoStoneParams(initialParams, this.#sanitized);
    this.#humSmoothAlpha = 1 - Math.exp(-1 / (HUM_SMOOTH_S * sr));
    this.#totalPlaySamples = Math.max(1, Math.round(ECHO_PLAYBACK_DURATION_S * sr));
    this.#duckAttackRatePerS = (1 - ECHO_DUCK_GAIN) / ECHO_DUCK_ATTACK_S;
    this.#duckReleaseRatePerS = (1 - ECHO_DUCK_GAIN) / ECHO_DUCK_RELEASE_S;
    this.#strikeAttackSamples = Math.max(1, Math.round(ECHO_STRIKE_ATTACK_S * sr));
    this.#strikeHoldDecayRate = 1 / (ECHO_STRIKE_HOLD_TAU_S * sr);
    this.#strikeTransientDecayRate = 1 / (0.14 * sr);
    this.#strikeMaxHoldSamples = Math.max(1, Math.round(ECHO_STRIKE_MAX_HOLD_S * sr));
    this.#strikeDefaultReleaseSamples = Math.max(1, Math.round(ECHO_STRIKE_RELEASE_S * sr));
    this.#strikeStopReleaseSamples = Math.max(1, Math.round(ECHO_STOP_FADE_S * sr));
    const slots: StrikeSlot[] = [];
    for (let i = 0; i < ECHO_STRIKE_MAX_VOICES; i++) {
      slots.push(createStrikeSlot());
    }
    this.#strikeSlots = slots;
    this.#configureFilters(0, 1, 0);
  }

  get isPlaying(): boolean {
    return this.#playing;
  }

  get activeStrikeCount(): number {
    return this.#activeStrikeCount;
  }

  get duckGain(): number {
    return this.#duckGain;
  }

  get humLevel(): number {
    return this.#humLevel;
  }

  get activeProgress(): number {
    return this.#activeProgress;
  }

  /** Returns a shallow clone of the latest sanitized playback params (diagnostics/tests only). */
  paramsSnapshot(): EchoStonePlaybackParams {
    return { ...this.#sanitized };
  }

  /**
   * Triggers a deterministic 3.8 s 4-note harmonic/formant cadence.
   * Zero heap allocations; identical `(timbre, cadence, seed, patina)` produces bit-identical output.
   */
  trigger(timbre: EchoTimbre, cadence: EchoCadence, seed: number, patina: number): void {
    const timbreId = resolveEchoTimbreId(timbre);
    const cadenceId = resolveEchoCadenceId(cadence);
    const safeSeed = sanitizeEchoSeed(seed);
    const safePatina = clampFinite(patina, 0, 1, 0);

    const tProfile = TIMBRE_PROFILES[timbreId] ?? DEFAULT_TIMBRE;
    const cProfile = CADENCE_PROFILES[cadenceId] ?? DEFAULT_CADENCE;

    // Deterministic per-stone subtle pitch transposition (-3..+3 semitones) & formant color (±6%).
    const mixed = Math.imul(safeSeed ^ 0x9e37_79b9, 0x85eb_ca6b) >>> 0;
    const transposeSemis = ((mixed % 7) - 3) * 0.5;
    const formantJitter = 0.94 + (((mixed >>> 8) & 0xff) / 255) * 0.12;

    this.#activeTimbreId = timbreId;
    this.#activePatina = safePatina;
    this.#formantSeedScale = formantJitter;
    this.#rng.rng = (safeSeed ^ 0x517c_c1b7) >>> 0 || 1;

    const sr = this.sampleRate;
    let cursor = 0;
    for (let i = 0; i < 4; i++) {
      const semi = (cProfile.semitones[i] ?? 0) + transposeSemis;
      this.#noteFreqHz[i] = tProfile.baseHz * 2 ** (semi / 12);
      this.#noteVowel[i] = cProfile.vowelScale[i] ?? 1;
      this.#noteStartSamples[i] = cursor;
      const durSamples = Math.max(
        1,
        Math.round((cProfile.durationsS[i] ?? ECHO_PLAYBACK_DURATION_S / 4) * sr),
      );
      cursor =
        i === 3 ? this.#totalPlaySamples : Math.min(this.#totalPlaySamples, cursor + durSamples);
      this.#noteEndSamples[i] = cursor;
    }

    // Precompute all 4 note formant coefficients once on trigger (patina is fixed per trigger).
    for (let i = 0; i < 4; i++) {
      const vScale = this.#noteVowel[i] ?? 1;
      const f1 = tProfile.f1Hz * vScale * formantJitter;
      const f2 = tProfile.f2Hz * vScale * formantJitter * (1 - 0.16 * safePatina);
      this.#formant1.set(f1, tProfile.q1, sr);
      this.#formant2.set(f2, tProfile.q2, sr);
      const off = i * 3;
      this.#noteF1Coeff[off] = this.#formant1.a1;
      this.#noteF1Coeff[off + 1] = this.#formant1.a2;
      this.#noteF1Coeff[off + 2] = this.#formant1.a3;
      this.#noteF2Coeff[off] = this.#formant2.a1;
      this.#noteF2Coeff[off + 1] = this.#formant2.a2;
      this.#noteF2Coeff[off + 2] = this.#formant2.a3;
    }

    // Reset cadence oscillators and resonators so repeated identical triggers are bit-identical.
    this.#p0 = 0;
    this.#p1 = 0;
    this.#p2 = 0;
    this.#p3 = 0;
    this.#pShimmer = 0;
    this.#warmthLfoPhase = 0;
    this.#formant1.reset();
    this.#formant2.reset();
    this.#patinaLp.reset();
    this.#configuredNoteIndex = -1;
    this.#configuredPatina = Number.NaN;

    this.#playSample = 0;
    this.#stopping = false;
    this.#stopFadeRemaining = 0;
    this.#playing = true;
    this.#activeProgress = 0;

    this.#configureFilters(timbreId, this.#noteVowel[0] ?? 1, safePatina);
    this.#configuredNoteIndex = 0;
    this.#configuredPatina = safePatina;
  }

  /**
   * Strikes one polyphonic resonant Echo-Stone formant note on demand with zero heap allocations.
   * Returns the assigned positive `noteId`, or `0` if `hz`/`velocity` are non-audible.
   */
  strike(
    timbre: EchoTimbre,
    hz: number,
    velocity = 0.8,
    patina = 0,
    seed = 1,
    pan?: number,
    explicitNoteId?: number,
  ): number {
    const safeHz = sanitizeEchoStrikeHz(hz);
    const vel = normalizeEchoStrikeVelocity(velocity);
    if (safeHz <= 0 || vel <= 0) return 0;

    const timbreId = resolveEchoTimbreId(timbre);
    const safePatina = clampFinite(patina, 0, 1, 0);
    const safeSeed = sanitizeEchoSeed(seed);
    const tProfile = TIMBRE_PROFILES[timbreId] ?? DEFAULT_TIMBRE;

    let slot: StrikeSlot | null = null;
    const slots = this.#strikeSlots;
    for (let i = 0; i < slots.length; i++) {
      const candidate = slots[i];
      if (candidate && !candidate.active) {
        slot = candidate;
        break;
      }
    }
    if (!slot) {
      // Steal cleanly: prefer a releasing slot with lowest envelope, else lowest active envelope.
      let bestReleasing: StrikeSlot | null = null;
      let bestAny: StrikeSlot | null = null;
      for (let i = 0; i < slots.length; i++) {
        const candidate = slots[i];
        if (!candidate) continue;
        if (candidate.releasing) {
          if (!bestReleasing || candidate.currentEnv < bestReleasing.currentEnv) {
            bestReleasing = candidate;
          }
        } else if (!bestAny || candidate.currentEnv < bestAny.currentEnv) {
          bestAny = candidate;
        }
      }
      slot = bestReleasing ?? bestAny;
      if (slot?.active) {
        this.#activeStrikeCount = Math.max(0, this.#activeStrikeCount - 1);
      }
    }
    if (!slot) return 0;

    const mixed = Math.imul(safeSeed ^ 0x9e37_79b9, 0x85eb_ca6b) >>> 0;
    const formantJitter = 0.94 + (((mixed >>> 8) & 0xff) / 255) * 0.12;
    const noteId =
      typeof explicitNoteId === 'number' && Number.isFinite(explicitNoteId) && explicitNoteId > 0
        ? Math.trunc(explicitNoteId)
        : ++this.#nextStrikeNoteId;

    const sr = this.sampleRate;
    const brightBoost = 1 + 0.14 * vel;
    const f1 = tProfile.f1Hz * formantJitter * brightBoost;
    const f2 = tProfile.f2Hz * formantJitter * (1 - 0.16 * safePatina) * brightBoost;

    slot.active = true;
    slot.releasing = false;
    slot.noteId = noteId;
    slot.timbreId = timbreId;
    slot.hz = safeHz;
    slot.velocity = vel;
    slot.velGain = 0.08 + 0.92 * vel * vel;
    slot.patina = safePatina;
    if (typeof pan === 'number' && Number.isFinite(pan)) {
      slot.hasPanOverride = true;
      writeConstantPowerPan(clampFinite(pan, -1, 1, 0), false, this.#panScratch, 0);
      slot.panL = this.#panScratch[0] ?? Math.SQRT1_2;
      slot.panR = this.#panScratch[1] ?? Math.SQRT1_2;
    } else {
      slot.hasPanOverride = false;
      slot.panL = Math.SQRT1_2;
      slot.panR = Math.SQRT1_2;
    }
    slot.elapsedSamples = 0;
    slot.releaseTotal = this.#strikeDefaultReleaseSamples;
    slot.releaseRemaining = 0;
    slot.releaseStartEnv = 0;
    slot.currentEnv = 0;
    slot.p0 = 0;
    slot.p1 = 0;
    slot.p2 = 0;
    slot.p3 = 0;
    slot.pShimmer = 0;
    slot.warmthLfoPhase = 0;
    slot.r1 = tProfile.r1;
    slot.r2 = tProfile.r2;
    slot.r3 = tProfile.r3;
    slot.w0 = tProfile.w0;
    slot.w1 = tProfile.w1;
    slot.w2 = tProfile.w2;
    slot.w3 = tProfile.w3;
    slot.bodyMix = tProfile.bodyMix;
    slot.formantMix = tProfile.formantMix;
    slot.upperSoften = 1 - 0.5 * safePatina;
    slot.breathGain = tProfile.breathMix * (1 - 0.45 * safePatina);
    slot.shimmerGain = tProfile.shimmerMix * (1 - 0.65 * safePatina);
    slot.warmthDepth = safePatina * 0.004;
    slot.rng.rng = (safeSeed ^ 0x517c_c1b7 ^ Math.imul(noteId, 0x27d4_eb2d)) >>> 0 || 1;

    slot.f1.set(f1, tProfile.q1, sr);
    slot.f2.set(f2, tProfile.q2, sr);
    slot.patinaLp.set(patinaCutoffHz(safePatina), Math.SQRT1_2, sr);
    slot.f1.reset();
    slot.f2.reset();
    slot.patinaLp.reset();

    this.#activeStrikeCount++;
    return noteId;
  }

  /** Initiates a click-free damped release on a struck note by `noteId`. Idempotent. */
  releaseStrike(noteId: number): boolean {
    if (typeof noteId !== 'number' || !Number.isFinite(noteId) || noteId <= 0) return false;
    const targetId = Math.trunc(noteId);
    const slots = this.#strikeSlots;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (slot?.active && slot.noteId === targetId && !slot.releasing) {
        this.#beginSlotRelease(slot, this.#strikeDefaultReleaseSamples);
        return true;
      }
    }
    return false;
  }

  #beginSlotRelease(slot: StrikeSlot, totalSamples: number): void {
    if (!slot.active || slot.releasing) return;
    if (slot.currentEnv <= 1e-6) {
      this.#deactivateStrikeSlot(slot);
      return;
    }
    slot.releasing = true;
    slot.releaseStartEnv = slot.currentEnv;
    slot.releaseTotal = Math.max(1, totalSamples);
    slot.releaseRemaining = slot.releaseTotal;
  }

  #deactivateStrikeSlot(slot: StrikeSlot): void {
    if (!slot.active) return;
    slot.active = false;
    slot.releasing = false;
    slot.currentEnv = 0;
    slot.releaseRemaining = 0;
    slot.f1.reset();
    slot.f2.reset();
    slot.patinaLp.reset();
    this.#activeStrikeCount = Math.max(0, this.#activeStrikeCount - 1);
  }

  /** Initiates a click-free `60 ms` raised-cosine fadeout on active cadence & struck notes. Idempotent. */
  stop(): void {
    if (this.#playing && !this.#stopping) {
      this.#stopping = true;
      this.#stopFadeTotal = Math.max(1, Math.round(ECHO_STOP_FADE_S * this.sampleRate));
      this.#stopFadeRemaining = this.#stopFadeTotal;
    }
    if (this.#activeStrikeCount > 0) {
      const slots = this.#strikeSlots;
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        if (slot?.active && !slot.releasing) {
          this.#beginSlotRelease(slot, this.#strikeStopReleaseSamples);
        }
      }
    }
  }

  /** Hard-resets all oscillators, filters, and envelopes to clean idle state. */
  reset(): void {
    this.#playing = false;
    this.#stopping = false;
    this.#playSample = 0;
    this.#stopFadeRemaining = 0;
    this.#p0 = 0;
    this.#p1 = 0;
    this.#p2 = 0;
    this.#p3 = 0;
    this.#pShimmer = 0;
    this.#warmthLfoPhase = 0;
    this.#humPhase1 = 0;
    this.#humPhase2 = 0;
    this.#humLfoPhase = 0;
    this.#humGain = 0;
    this.#duckGain = 1;
    this.#humLevel = 0;
    this.#activeProgress = 0;
    this.#configuredNoteIndex = -1;
    this.#configuredPatina = Number.NaN;
    this.#formant1.reset();
    this.#formant2.reset();
    this.#patinaLp.reset();
    const slots = this.#strikeSlots;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (!slot) continue;
      slot.active = false;
      slot.releasing = false;
      slot.currentEnv = 0;
      slot.releaseRemaining = 0;
      slot.f1.reset();
      slot.f2.reset();
      slot.patinaLp.reset();
    }
    this.#activeStrikeCount = 0;
  }

  #configureFilters(timbreId: number, vowelScale: number, patina: number): void {
    const profile = TIMBRE_PROFILES[timbreId] ?? DEFAULT_TIMBRE;
    const sr = this.sampleRate;
    const f1 = profile.f1Hz * vowelScale * this.#formantSeedScale;
    const f2 = profile.f2Hz * vowelScale * this.#formantSeedScale * (1 - 0.16 * patina);
    this.#formant1.set(f1, profile.q1, sr);
    this.#formant2.set(f2, profile.q2, sr);
    this.#patinaLp.set(patinaCutoffHz(patina), Math.SQRT1_2, sr);
  }

  #finishCadence(): void {
    this.#playing = false;
    this.#stopping = false;
    this.#playSample = 0;
    this.#stopFadeRemaining = 0;
    this.#activeProgress = 0;
    this.#formant1.reset();
    this.#formant2.reset();
    this.#patinaLp.reset();
  }

  #advanceDuck(blockFrames: number, duckActive: boolean): void {
    const dtS = blockFrames / this.sampleRate;
    if (duckActive) {
      this.#duckGain = Math.max(ECHO_DUCK_GAIN, this.#duckGain - this.#duckAttackRatePerS * dtS);
    } else {
      this.#duckGain = Math.min(1, this.#duckGain + this.#duckReleaseRatePerS * dtS);
    }
  }

  #writeFrame(
    direction: EchoStoneRenderFrame['direction'],
    outFrame?: EchoStoneRenderFrame,
  ): Readonly<EchoStoneRenderFrame> {
    const f = this.#frame;
    f.duckGain = this.#duckGain;
    f.humLevel = this.#humLevel;
    f.activeProgress = this.#activeProgress;
    f.direction = direction;
    if (outFrame) {
      outFrame.duckGain = f.duckGain;
      outFrame.humLevel = f.humLevel;
      outFrame.activeProgress = f.activeProgress;
      outFrame.direction = f.direction;
      return outFrame;
    }
    return f;
  }

  #advanceSilentStrikes(count: number): void {
    const slots = this.#strikeSlots;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (!slot?.active) continue;
      if (slot.releasing) {
        slot.releaseRemaining -= count;
        if (slot.releaseRemaining <= 0) {
          this.#deactivateStrikeSlot(slot);
        } else {
          slot.f1.reset();
          slot.f2.reset();
          slot.patinaLp.reset();
        }
      } else {
        slot.elapsedSamples += count;
        if (slot.elapsedSamples >= this.#strikeMaxHoldSamples) {
          this.#deactivateStrikeSlot(slot);
        } else {
          slot.f1.reset();
          slot.f2.reset();
          slot.patinaLp.reset();
        }
      }
    }
  }

  #stepStrikeSlot(
    slot: StrikeSlot,
    nyquistSafe: number,
    twoPiOverSr: number,
    warmthLfoInc: number,
    strikeGain: number,
  ): number {
    let env = 0;
    if (slot.releasing) {
      if (slot.releaseRemaining <= 0) {
        this.#deactivateStrikeSlot(slot);
        return 0;
      }
      const frac = slot.releaseRemaining / slot.releaseTotal;
      env = slot.releaseStartEnv * (0.5 - 0.5 * Math.cos(Math.PI * frac));
      slot.releaseRemaining--;
    } else {
      const elapsed = slot.elapsedSamples;
      if (elapsed < this.#strikeAttackSamples) {
        env = 0.5 - 0.5 * Math.cos(Math.PI * (elapsed / this.#strikeAttackSamples));
      } else {
        env = Math.exp(-(elapsed - this.#strikeAttackSamples) * this.#strikeHoldDecayRate);
      }
      slot.elapsedSamples++;
      if (
        elapsed >= this.#strikeAttackSamples &&
        (slot.elapsedSamples >= this.#strikeMaxHoldSamples || env < 1e-5)
      ) {
        slot.currentEnv = env;
        this.#beginSlotRelease(slot, this.#strikeDefaultReleaseSamples);
      }
    }
    slot.currentEnv = env;

    slot.warmthLfoPhase = wrapPhase(slot.warmthLfoPhase + warmthLfoInc);
    const pitchMul =
      slot.warmthDepth > 0 ? 1 + slot.warmthDepth * Math.sin(slot.warmthLfoPhase) : 1;
    const baseF = slot.hz * pitchMul;
    const f0Hz = Math.min(nyquistSafe, baseF);
    const f1Hz = Math.min(nyquistSafe, baseF * slot.r1);
    const f2Hz = Math.min(nyquistSafe, baseF * slot.r2);
    const f3Hz = Math.min(nyquistSafe, baseF * slot.r3);
    const shimmerHz = Math.min(nyquistSafe, 2_750 + (baseF % 950));

    slot.p0 = wrapPhase(slot.p0 + f0Hz * twoPiOverSr);
    slot.p1 = wrapPhase(slot.p1 + f1Hz * twoPiOverSr);
    slot.p2 = wrapPhase(slot.p2 + f2Hz * twoPiOverSr);
    slot.p3 = wrapPhase(slot.p3 + f3Hz * twoPiOverSr);
    slot.pShimmer = wrapPhase(slot.pShimmer + shimmerHz * twoPiOverSr);

    const body = Math.sin(slot.p0);
    const h1 = Math.sin(slot.p1);
    const h2 = Math.sin(slot.p2);
    const h3 = Math.sin(slot.p3);
    const transient =
      1 + 0.65 * slot.velocity * Math.exp(-slot.elapsedSamples * this.#strikeTransientDecayRate);
    const breath = slot.rng.next() * slot.breathGain * transient;
    const shimmer = Math.sin(slot.pShimmer) * slot.shimmerGain * transient;

    const exciter =
      slot.w0 * body +
      slot.w1 * h1 +
      slot.w2 * slot.upperSoften * h2 +
      slot.w3 * slot.upperSoften * h3 +
      breath +
      shimmer;
    const formants = 0.58 * slot.f1.stepBand(exciter) + 0.48 * slot.f2.stepBand(exciter);
    const voiced = slot.bodyMix * body + slot.formantMix * formants + shimmer * 0.65;
    const warm = slot.patinaLp.stepLow(voiced);
    const out = warm * env * slot.velGain * strikeGain;

    if (slot.releasing && slot.releaseRemaining <= 0) {
      this.#deactivateStrikeSlot(slot);
    }
    return out;
  }

  /**
   * Renders `n` samples into `left` (and `right` if provided) with zero heap allocations.
   * When `outFrame` is omitted, returns a reused internal `EchoStoneRenderFrame` reference.
   */
  render(
    left: Float32Array,
    right: Float32Array | null,
    n: number,
    params: Readonly<Partial<EchoStonePlaybackParams>>,
    outFrame?: EchoStoneRenderFrame,
  ): Readonly<EchoStoneRenderFrame> {
    if (
      !(left instanceof Float32Array) ||
      (right !== null && !(right instanceof Float32Array)) ||
      !Number.isFinite(n) ||
      n <= 0
    ) {
      return this.#writeFrame(this.#frame.direction, outFrame);
    }
    const count = Math.min(Math.floor(n), left.length, right ? right.length : left.length);
    if (count <= 0) {
      return this.#writeFrame(this.#frame.direction, outFrame);
    }

    const s = sanitizeEchoStoneParams(params, this.#sanitized);
    const direction = cueDirectionFromPan(s.pan);
    const rawAir = airDensityScale(s.airDensity, 0, DEFAULT_AIR_THICKNESS_M);
    const airScale = Math.min(rawAir, 1.25);
    const cadAtten = echoDistanceAttenuation(s.distanceM, ECHO_AUDIBLE_RANGE_M);
    const humAtten = s.active
      ? echoDistanceAttenuation(s.distanceM, ECHO_PROXIMITY_HUM_RANGE_M)
      : 0;
    const airAudible = airScale > 0 && s.gain > 0;
    const cadenceAudible = airAudible && cadAtten > 0;
    const hasActiveStrikes = this.#activeStrikeCount > 0;
    const audible = cadenceAudible || (airAudible && hasActiveStrikes);
    const humTarget =
      cadenceAudible && humAtten > 0
        ? Math.min(ECHO_HUM_MAX_LINEAR, ECHO_HUM_MAX_LINEAR * humAtten * airScale * s.gain)
        : 0;

    // Advance ducking envelope for this block.
    const duckActive = this.#playing && !this.#stopping && cadenceAudible;
    this.#advanceDuck(count, duckActive);

    // Exact-silence fast path for vacuum rings, out-of-range distance, gain === 0, or full idle.
    if (
      !audible ||
      (!this.#playing && !hasActiveStrikes && humTarget <= 0 && this.#humGain <= 1e-7)
    ) {
      for (let i = 0; i < count; i++) {
        left[i] = 0;
        if (right) right[i] = 0;
      }
      if (!airAudible || !cadenceAudible) {
        this.#humGain = 0;
        this.#formant1.reset();
        this.#formant2.reset();
        this.#patinaLp.reset();
      }
      if (!airAudible && hasActiveStrikes) {
        this.#advanceSilentStrikes(count);
      }
      if (this.#playing) {
        this.#playSample += count;
        if (this.#stopping) {
          this.#stopFadeRemaining -= count;
        }
        if (
          this.#playSample >= this.#totalPlaySamples ||
          (this.#stopping && this.#stopFadeRemaining <= 0)
        ) {
          this.#finishCadence();
        } else {
          this.#activeProgress = clamp01(this.#playSample / this.#totalPlaySamples);
        }
      } else {
        this.#activeProgress = 0;
      }
      this.#humLevel = 0;
      this.frames += count;
      return this.#writeFrame(direction, outFrame);
    }

    // Constant-power stereo pan (collapsing to equal-power mono when `mono: true` or `right === null`).
    const hasRight = right !== null;
    const mono = s.mono || !hasRight;
    writeConstantPowerPan(s.pan, mono, this.#panScratch, 0);
    const panL = this.#panScratch[0] ?? Math.SQRT1_2;
    const panR = this.#panScratch[1] ?? Math.SQRT1_2;

    const sr = this.sampleRate;
    const nyquistSafe = sr * 0.44;
    const invSr = 1 / sr;
    const twoPiOverSr = TWO_PI * invSr;

    // Proximity hum setup (uses nearby stone timbre even when not actively triggered).
    const humTimbre = TIMBRE_PROFILES[resolveEchoTimbreId(s.timbre)] ?? DEFAULT_TIMBRE;
    const humInc1 = Math.min(nyquistSafe, humTimbre.humHz) * twoPiOverSr;
    const humInc2 = Math.min(nyquistSafe, humTimbre.humHz * 1.4983) * twoPiOverSr;
    const humLfoInc = HUM_LFO_HZ * twoPiOverSr;
    const humAlpha = this.#humSmoothAlpha;
    let humG = this.#humGain;
    let humP1 = this.#humPhase1;
    let humP2 = this.#humPhase2;
    let humLfo = this.#humLfoPhase;
    let maxHum = 0;

    // Active cadence profile & constants.
    const tProfile = TIMBRE_PROFILES[this.#activeTimbreId] ?? DEFAULT_TIMBRE;
    const patina = this.#activePatina;
    const cadSpatialGain = CADENCE_DRIVE * cadAtten * airScale * s.gain;
    const upperSoften = 1 - 0.5 * patina;
    const breathGain = tProfile.breathMix * (1 - 0.45 * patina);
    const shimmerGain = tProfile.shimmerMix * (1 - 0.65 * patina);
    const attackSamples = Math.max(1, Math.round(tProfile.attackS * sr));
    const releaseSamples = Math.max(1, Math.round(tProfile.releaseS * sr));
    const warmthLfoInc = WARMTH_LFO_HZ * twoPiOverSr;
    const warmthDepth = patina * 0.004;

    const noteStart = this.#noteStartSamples;
    const noteEnd = this.#noteEndSamples;
    const noteFreq = this.#noteFreqHz;
    const noteVowel = this.#noteVowel;
    const f1 = this.#formant1;
    const f2 = this.#formant2;
    const lp = this.#patinaLp;
    const rng = this.#rng;
    const strikeSlots = this.#strikeSlots;
    const strikeSpatialGain = STRIKE_DRIVE * airScale * s.gain;

    const kernel = getEchoStonesWasmKernel();
    if (kernel && !hasActiveStrikes) {
      const S = kernel.stateF64;
      const I = kernel.stateI32;

      // Sync precomputed cadence schedule and filter coefficients when playing (or on boundary).
      if (this.#playing) {
        if (patina !== this.#configuredPatina) {
          this.#configureFilters(
            this.#activeTimbreId,
            noteVowel[Math.max(0, this.#configuredNoteIndex)] ?? 1,
            patina,
          );
          this.#configuredPatina = patina;
        }
        S[0] = noteFreq[0] ?? 0;
        S[1] = noteFreq[1] ?? 0;
        S[2] = noteFreq[2] ?? 0;
        S[3] = noteFreq[3] ?? 0;
        for (let k = 0; k < 4; k++) {
          const srcOff = k * 3;
          const dstOff = 4 + k * 6;
          S[dstOff] = this.#noteF1Coeff[srcOff] ?? 0;
          S[dstOff + 1] = this.#noteF1Coeff[srcOff + 1] ?? 0;
          S[dstOff + 2] = this.#noteF1Coeff[srcOff + 2] ?? 0;
          S[dstOff + 3] = this.#noteF2Coeff[srcOff] ?? 0;
          S[dstOff + 4] = this.#noteF2Coeff[srcOff + 1] ?? 0;
          S[dstOff + 5] = this.#noteF2Coeff[srcOff + 2] ?? 0;
        }
        S[28] = lp.a1;
        S[29] = lp.a2;
        S[30] = lp.a3;
        I[0] = noteStart[0] ?? 0;
        I[1] = noteStart[1] ?? 0;
        I[2] = noteStart[2] ?? 0;
        I[3] = noteStart[3] ?? 0;
        I[4] = noteEnd[0] ?? 0;
        I[5] = noteEnd[1] ?? 0;
        I[6] = noteEnd[2] ?? 0;
        I[7] = noteEnd[3] ?? 0;
      }

      S[31] = f1.ic1;
      S[32] = f1.ic2;
      S[33] = f2.ic1;
      S[34] = f2.ic2;
      S[35] = lp.ic1;
      S[36] = lp.ic2;
      S[37] = this.#p0;
      S[38] = this.#p1;
      S[39] = this.#p2;
      S[40] = this.#p3;
      S[41] = this.#pShimmer;
      S[42] = this.#warmthLfoPhase;
      S[43] = humP1;
      S[44] = humP2;
      S[45] = humLfo;
      S[46] = humG;
      S[47] = 0;

      S[48] = humTarget;
      S[49] = humAlpha;
      S[50] = humInc1;
      S[51] = humInc2;
      S[52] = humLfoInc;
      S[53] = panL;
      S[54] = panR;
      S[55] = nyquistSafe;
      S[56] = twoPiOverSr;
      S[57] = cadSpatialGain;
      S[58] = upperSoften;
      S[59] = breathGain;
      S[60] = shimmerGain;
      S[61] = attackSamples;
      S[62] = releaseSamples;
      S[63] = warmthLfoInc;
      S[64] = warmthDepth;

      S[65] = tProfile.r1;
      S[66] = tProfile.r2;
      S[67] = tProfile.r3;
      S[68] = tProfile.w0;
      S[69] = tProfile.w1;
      S[70] = tProfile.w2;
      S[71] = tProfile.w3;
      S[72] = tProfile.bodyMix;
      S[73] = tProfile.formantMix;

      I[8] = rng.rng | 0;
      I[9] = this.#playing ? 1 : 0;
      I[10] = this.#stopping ? 1 : 0;
      I[11] = this.#playSample | 0;
      I[12] = this.#totalPlaySamples | 0;
      I[13] = this.#stopFadeTotal | 0;
      I[14] = this.#stopFadeRemaining | 0;
      I[15] = this.#configuredNoteIndex | 0;

      const flags = (hasRight ? 1 : 0) | (mono ? 2 : 0);
      let offset = 0;
      let peakHum = 0;
      while (offset < count) {
        const chunk = Math.min(count - offset, ECHO_STONES_WASM_MAX_FRAMES);
        kernel.renderBlock(chunk, flags);
        kernel.copyOutputs(left, right, offset, chunk, mono);
        const cHum = S[47] ?? 0;
        if (cHum > peakHum) peakHum = cHum;
        offset += chunk;
      }

      f1.ic1 = S[31] ?? 0;
      f1.ic2 = S[32] ?? 0;
      f2.ic1 = S[33] ?? 0;
      f2.ic2 = S[34] ?? 0;
      lp.ic1 = S[35] ?? 0;
      lp.ic2 = S[36] ?? 0;
      this.#p0 = S[37] ?? 0;
      this.#p1 = S[38] ?? 0;
      this.#p2 = S[39] ?? 0;
      this.#p3 = S[40] ?? 0;
      this.#pShimmer = S[41] ?? 0;
      this.#warmthLfoPhase = S[42] ?? 0;
      this.#humPhase1 = S[43] ?? 0;
      this.#humPhase2 = S[44] ?? 0;
      this.#humLfoPhase = S[45] ?? 0;
      this.#humGain = S[46] ?? 0;

      rng.rng = (I[8] ?? 1) >>> 0 || 1;
      const stillPlaying = (I[9] ?? 0) !== 0;
      const nextNote = I[15] ?? -1;
      if (stillPlaying) {
        this.#playing = true;
        this.#stopping = (I[10] ?? 0) !== 0;
        this.#playSample = I[11] ?? 0;
        this.#stopFadeRemaining = I[14] ?? 0;
        if (nextNote !== this.#configuredNoteIndex && nextNote >= 0 && nextNote < 4) {
          const cOff = nextNote * 3;
          f1.a1 = this.#noteF1Coeff[cOff] ?? f1.a1;
          f1.a2 = this.#noteF1Coeff[cOff + 1] ?? f1.a2;
          f1.a3 = this.#noteF1Coeff[cOff + 2] ?? f1.a3;
          f2.a1 = this.#noteF2Coeff[cOff] ?? f2.a1;
          f2.a2 = this.#noteF2Coeff[cOff + 1] ?? f2.a2;
          f2.a3 = this.#noteF2Coeff[cOff + 2] ?? f2.a3;
          this.#configuredNoteIndex = nextNote;
        }
        this.#activeProgress = clamp01(this.#playSample / this.#totalPlaySamples);
      } else {
        this.#playing = false;
        this.#stopping = false;
        this.#playSample = 0;
        this.#stopFadeRemaining = 0;
        this.#activeProgress = 0;
      }
      this.#humLevel = peakHum;
      this.frames += count;
      return this.#writeFrame(direction, outFrame);
    }

    let p0 = this.#p0;
    let p1 = this.#p1;
    let p2 = this.#p2;
    let p3 = this.#p3;
    let pShimmer = this.#pShimmer;
    let warmthPhase = this.#warmthLfoPhase;

    for (let i = 0; i < count; i++) {
      // 1. Subtle continuous proximity hum (ducked quietly beneath active cadence).
      const effectiveHumTarget = this.#playing ? humTarget * 0.35 : humTarget;
      humG += (effectiveHumTarget - humG) * humAlpha;
      let humSample = 0;
      if (humG > 1e-7) {
        humP1 = wrapPhase(humP1 + humInc1);
        humP2 = wrapPhase(humP2 + humInc2);
        humLfo = wrapPhase(humLfo + humLfoInc);
        const breath = 0.68 + 0.32 * Math.sin(humLfo);
        humSample = (0.72 * Math.sin(humP1) + 0.28 * Math.sin(humP2)) * breath * humG;
        const absHum = humSample < 0 ? -humSample : humSample;
        if (absHum > maxHum) maxHum = absHum;
      }

      // 2. Active 4-note resonant harmonic/formant cadence.
      let cadSample = 0;
      if (this.#playing) {
        const samplePos = this.#playSample;
        if (
          samplePos >= this.#totalPlaySamples ||
          (this.#stopping && this.#stopFadeRemaining <= 0)
        ) {
          this.#finishCadence();
        } else {
          // Locate current note index 0..3.
          let noteIdx = 0;
          if (samplePos >= (noteEnd[2] ?? this.#totalPlaySamples)) noteIdx = 3;
          else if (samplePos >= (noteEnd[1] ?? this.#totalPlaySamples)) noteIdx = 2;
          else if (samplePos >= (noteEnd[0] ?? this.#totalPlaySamples)) noteIdx = 1;

          if (noteIdx !== this.#configuredNoteIndex || patina !== this.#configuredPatina) {
            this.#configureFilters(this.#activeTimbreId, noteVowel[noteIdx] ?? 1, patina);
            this.#configuredNoteIndex = noteIdx;
            this.#configuredPatina = patina;
          }

          const nStart = noteStart[noteIdx] ?? 0;
          const nEnd = noteEnd[noteIdx] ?? this.#totalPlaySamples;
          const localPos = samplePos - nStart;
          const remPos = nEnd - samplePos;

          // Click-free smooth note attack & release envelope.
          let env = 1;
          if (localPos < attackSamples) {
            const a = localPos / attackSamples;
            env = 0.5 - 0.5 * Math.cos(Math.PI * a);
          } else if (remPos < releaseSamples) {
            const r = remPos / releaseSamples;
            env = 0.5 - 0.5 * Math.cos(Math.PI * r);
          } else {
            // Gentle vocal sustain contour across the middle of the note.
            const span = Math.max(1, nEnd - nStart);
            const norm = localPos / span;
            env = 0.78 + 0.22 * Math.cos(Math.PI * norm * 0.65);
          }

          // Subtle slow patina pitch warmth (tape/stone drift).
          warmthPhase = wrapPhase(warmthPhase + warmthLfoInc);
          const pitchMul = warmthDepth > 0 ? 1 + warmthDepth * Math.sin(warmthPhase) : 1;
          const baseF = (noteFreq[noteIdx] ?? 330) * pitchMul;

          const f0Hz = Math.min(nyquistSafe, baseF);
          const f1Hz = Math.min(nyquistSafe, baseF * tProfile.r1);
          const f2Hz = Math.min(nyquistSafe, baseF * tProfile.r2);
          const f3Hz = Math.min(nyquistSafe, baseF * tProfile.r3);
          const shimmerHz = Math.min(nyquistSafe, 2_750 + (baseF % 950));

          p0 = wrapPhase(p0 + f0Hz * twoPiOverSr);
          p1 = wrapPhase(p1 + f1Hz * twoPiOverSr);
          p2 = wrapPhase(p2 + f2Hz * twoPiOverSr);
          p3 = wrapPhase(p3 + f3Hz * twoPiOverSr);
          pShimmer = wrapPhase(pShimmer + shimmerHz * twoPiOverSr);

          const body = Math.sin(p0);
          const h1 = Math.sin(p1);
          const h2 = Math.sin(p2);
          const h3 = Math.sin(p3);
          const breath = rng.next() * breathGain;
          const shimmer = Math.sin(pShimmer) * shimmerGain;

          const exciter =
            tProfile.w0 * body +
            tProfile.w1 * h1 +
            tProfile.w2 * upperSoften * h2 +
            tProfile.w3 * upperSoften * h3 +
            breath +
            shimmer;

          const formants = 0.58 * f1.stepBand(exciter) + 0.48 * f2.stepBand(exciter);
          const voiced = tProfile.bodyMix * body + tProfile.formantMix * formants + shimmer * 0.65;
          const warm = lp.stepLow(voiced);

          let stopGain = 1;
          if (this.#stopping) {
            const frac = this.#stopFadeRemaining / this.#stopFadeTotal;
            stopGain = 0.5 - 0.5 * Math.cos(Math.PI * frac);
            this.#stopFadeRemaining--;
          }

          cadSample = warm * env * stopGain * cadSpatialGain;
          this.#playSample++;

          if (
            this.#playSample >= this.#totalPlaySamples ||
            (this.#stopping && this.#stopFadeRemaining <= 0)
          ) {
            this.#finishCadence();
          }
        }
      }

      // 3. Polyphonic struck notes, constant-power pan, and bounded soft-limit output.
      let mixL = (humSample + cadSample) * panL;
      let mixR = mono ? mixL : (humSample + cadSample) * panR;
      if (this.#activeStrikeCount > 0) {
        for (let k = 0; k < strikeSlots.length; k++) {
          const slot = strikeSlots[k];
          if (!slot?.active) continue;
          const sample = this.#stepStrikeSlot(
            slot,
            nyquistSafe,
            twoPiOverSr,
            warmthLfoInc,
            strikeSpatialGain,
          );
          if (mono || !slot.hasPanOverride) {
            mixL += sample * panL;
            if (!mono) mixR += sample * panR;
          } else {
            mixL += sample * slot.panL;
            mixR += sample * slot.panR;
          }
        }
        if (mono) mixR = mixL;
      }

      const outL = softLimit(mixL);
      left[i] = outL;
      if (hasRight) {
        right[i] = mono ? outL : softLimit(mixR);
      }
    }

    // Flush filter and envelope denormals at block boundary.
    f1.flush();
    f2.flush();
    lp.flush();
    if (this.#activeStrikeCount > 0) {
      for (let k = 0; k < strikeSlots.length; k++) {
        const slot = strikeSlots[k];
        if (!slot?.active) continue;
        slot.f1.flush();
        slot.f2.flush();
        slot.patinaLp.flush();
      }
    }
    this.#p0 = p0;
    this.#p1 = p1;
    this.#p2 = p2;
    this.#p3 = p3;
    this.#pShimmer = pShimmer;
    this.#warmthLfoPhase = warmthPhase;
    this.#humPhase1 = humP1;
    this.#humPhase2 = humP2;
    this.#humLfoPhase = humLfo;
    this.#humGain = humG <= 1e-7 && humTarget === 0 ? 0 : flushDenormal(humG);
    this.#humLevel = maxHum;
    this.#activeProgress = this.#playing ? clamp01(this.#playSample / this.#totalPlaySamples) : 0;
    this.frames += count;

    return this.#writeFrame(direction, outFrame);
  }
}
