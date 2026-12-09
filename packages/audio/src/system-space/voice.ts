// Zero-allocation procedural AudioWorklet voice for Wave M6-A/B system-space acoustics
// (`docs/tasks/audio-system-space.md`, `docs/design/25-audio.md`, `29-leaving-the-ring.md`).
import { clamp01, clampFinite, safeSampleRate, writeConstantPowerPan } from '../soundscape/dsp.ts';
import { type RingHarmonicPalette, ringPaletteFromSeed } from '../stings/types.ts';
import {
  computeSystemSpaceMixTargets,
  emptySystemSpaceAudioParams,
  emptySystemSpaceMixTargets,
  mergeSystemSpaceAudioParams,
  type SystemSpaceAudioEventKind,
  type SystemSpaceAudioParams,
} from './types.ts';
import {
  EVENT_CODE_DOCK_SEAL,
  EVENT_CODE_GATE_JUMP,
  EVENT_CODE_NONE,
  EVENT_CODE_PLASMA_ENTRY,
  EVENT_CODE_RIM_LAUNCH,
  F64_EV_DUR,
  F64_EV_ELAPSED,
  F64_EV_INTENSITY,
  F64_EV_PAN_L,
  F64_EV_PAN_R,
  F64_EV_PARTIAL_FREQ,
  F64_EV_PARTIAL_PHASE,
  F64_SMOOTHS_BASE,
  F64_SVF_CABIN,
  F64_SVF_EVENT_PLASMA,
  F64_SVF_PLASMA_RUMBLE,
  F64_SVF_PLASMA_SHOCK,
  I32_EV_CODE,
  I32_RNG,
  MAX_EVENT_SLOTS,
  PARTIALS_PER_EVENT,
  renderSystemSpaceBlockWasm,
  STATE_F64_LEN,
  STATE_I32_LEN,
} from './wasm/index.ts';

function eventCode(kind: SystemSpaceAudioEventKind): number {
  switch (kind) {
    case 'rim-launch':
      return EVENT_CODE_RIM_LAUNCH;
    case 'plasma-entry':
      return EVENT_CODE_PLASMA_ENTRY;
    case 'gate-jump':
      return EVENT_CODE_GATE_JUMP;
    case 'dock-seal':
      return EVENT_CODE_DOCK_SEAL;
    default:
      return EVENT_CODE_NONE;
  }
}

function setSvfCoeffs(
  stateF64: Float64Array,
  base: number,
  cutoffHz: number,
  q: number,
  sampleRate: number,
): void {
  const sr = safeSampleRate(sampleRate);
  const maxFc = sr * 0.45;
  const minFc = Math.min(20, maxFc);
  const fc = clampFinite(cutoffHz, minFc, maxFc, Math.min(1000, maxFc));
  const safeQ = clampFinite(q, 0.5, 40, Math.SQRT1_2);
  const g = Math.tan((Math.PI * fc) / sr);
  const a1 = 1 / (1 + g * (g + 1 / safeQ));
  const a2 = g * a1;
  stateF64[base + 2] = a1;
  stateF64[base + 3] = a2;
  stateF64[base + 4] = g * a2;
}

function resetSvfState(stateF64: Float64Array, base: number): void {
  stateF64[base] = 0;
  stateF64[base + 1] = 0;
}

export class SystemSpaceVoice {
  readonly #sr: number;
  readonly #dt: number;
  readonly #panScratch = new Float32Array(2);
  readonly #eventPanScratch = new Float32Array(2);
  readonly #evPan = new Float32Array(MAX_EVENT_SLOTS);
  readonly #mixTargets = emptySystemSpaceMixTargets();
  readonly #params = emptySystemSpaceAudioParams();

  // Contiguous flat state mirrored directly to WASM linear memory / TS DSP fallback (zero alloc).
  readonly #stateF64 = new Float64Array(STATE_F64_LEN);
  readonly #stateI32 = new Int32Array(STATE_I32_LEN);

  #palette: RingHarmonicPalette;
  #activeVoices = 0;
  #totalEvents = 0;

  constructor(
    sampleRate = 48_000,
    seed = 0x9e37_79b9,
    initialParams?: Readonly<Partial<SystemSpaceAudioParams>>,
  ) {
    this.#sr = safeSampleRate(sampleRate);
    this.#dt = 1 / this.#sr;
    this.#stateI32[I32_RNG] = seed >>> 0 || 1;
    this.#stateF64[F64_SMOOTHS_BASE + 3] = 54;
    this.#palette = ringPaletteFromSeed(seed);
    if (initialParams) mergeSystemSpaceAudioParams(this.#params, initialParams);

    setSvfCoeffs(this.#stateF64, F64_SVF_CABIN, 320, 1.4, this.#sr);
    setSvfCoeffs(this.#stateF64, F64_SVF_PLASMA_SHOCK, 840, 2.2, this.#sr);
    setSvfCoeffs(this.#stateF64, F64_SVF_EVENT_PLASMA, 840, 2.2, this.#sr);
    setSvfCoeffs(this.#stateF64, F64_SVF_PLASMA_RUMBLE, 220, 0.9, this.#sr);
  }

  get activeVoices(): number {
    return this.#activeVoices;
  }

  get totalEvents(): number {
    return this.#totalEvents;
  }

  get seed(): number {
    return this.#palette.seed;
  }

  setSeed(seed: number): void {
    this.#palette = ringPaletteFromSeed(seed >>> 0);
  }

  triggerEvent(kind: SystemSpaceAudioEventKind, pan = 0, intensity = 0.85): void {
    const code = eventCode(kind);
    if (code === EVENT_CODE_NONE) return;
    const safeIntensity = clamp01(clampFinite(intensity, 0, 1, 0.85));
    if (safeIntensity <= 0) return;
    const safePan = clampFinite(pan, -1, 1, 0);

    // Pick free slot, or steal oldest slot with shortest remaining time.
    let targetSlot = -1;
    let bestProgress = -1;
    for (let i = 0; i < MAX_EVENT_SLOTS; i++) {
      if ((this.#stateI32[I32_EV_CODE + i] ?? 0) === EVENT_CODE_NONE) {
        targetSlot = i;
        break;
      }
      const dur = this.#stateF64[F64_EV_DUR + i] || 1;
      const prog = (this.#stateF64[F64_EV_ELAPSED + i] ?? 0) / dur;
      if (prog > bestProgress) {
        bestProgress = prog;
        targetSlot = i;
      }
    }
    if (targetSlot < 0) targetSlot = 0;

    this.#stateI32[I32_EV_CODE + targetSlot] = code;
    this.#stateF64[F64_EV_ELAPSED + targetSlot] = 0;
    this.#stateF64[F64_EV_INTENSITY + targetSlot] = safeIntensity;
    this.#evPan[targetSlot] = safePan;
    this.#totalEvents++;

    const baseOffset = targetSlot * PARTIALS_PER_EVENT;
    for (let p = 0; p < PARTIALS_PER_EVENT; p++) {
      this.#stateF64[F64_EV_PARTIAL_PHASE + baseOffset + p] = 0;
    }

    if (code === EVENT_CODE_GATE_JUMP) {
      this.#stateF64[F64_EV_DUR + targetSlot] = 2.8;
      const ivs = this.#palette.intervals;
      const root = this.#palette.rootHz;
      // Pick root, 3rd/4th color tone, 5th, and high 9th/octave for open harmonic shimmer.
      const s0 = ivs[0] ?? 0;
      const s1 = ivs[2] ?? 4;
      const s2 = ivs[4] ?? 7;
      const s3 = ivs[6] ?? 14;
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset] = root * 0.5 * 2 ** (s0 / 12);
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset + 1] = root * 2 ** (s1 / 12);
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset + 2] = root * 2 ** (s2 / 12);
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset + 3] = root * 2 ** (s3 / 12);
    } else if (code === EVENT_CODE_RIM_LAUNCH) {
      this.#stateF64[F64_EV_DUR + targetSlot] = 1.1;
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset] = 96;
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset + 1] = 144;
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset + 2] = 288;
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset + 3] = 432;
    } else if (code === EVENT_CODE_PLASMA_ENTRY) {
      this.#stateF64[F64_EV_DUR + targetSlot] = 1.4;
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset] = 180;
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset + 1] = 360;
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset + 2] = 720;
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset + 3] = 1080;
    } else {
      // dock-seal
      this.#stateF64[F64_EV_DUR + targetSlot] = 0.9;
      const root = this.#palette.rootHz;
      const fifth = this.#palette.intervals[4] ?? 7;
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset] = root;
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset + 1] = root * 2 ** (fifth / 12);
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset + 2] = 84;
      this.#stateF64[F64_EV_PARTIAL_FREQ + baseOffset + 3] = 126;
    }
  }

  /**
   * Renders `frames` stereo samples into `left` (and optional `right`).
   * Strictly zero heap allocations; outputs exact `0` when dormant or unpressurized in vacuum.
   */
  render(
    left: Float32Array,
    right: Float32Array | null,
    frames: number,
    patch?: Readonly<Partial<SystemSpaceAudioParams>>,
  ): void {
    if (
      !(left instanceof Float32Array) ||
      (right !== null && !(right instanceof Float32Array)) ||
      !Number.isFinite(frames) ||
      frames <= 0
    ) {
      return;
    }
    const n = Math.min(Math.floor(frames), left.length, right ? right.length : left.length);
    if (n <= 0) return;

    if (patch) mergeSystemSpaceAudioParams(this.#params, patch);
    const p = this.#params;
    const mix = computeSystemSpaceMixTargets(p, this.#mixTargets);

    const masterTarget = p.active ? clampFinite(p.masterGain, 0, 2, 0.75) : 0;
    const f64 = this.#stateF64;
    const i32 = this.#stateI32;

    // Drain stale one-shot triggers once the dormant voice has fully faded to silence.
    if (!p.active && (f64[F64_SMOOTHS_BASE + 4] ?? 0) < 1e-6) {
      i32[I32_EV_CODE] = EVENT_CODE_NONE;
      i32[I32_EV_CODE + 1] = EVENT_CODE_NONE;
      i32[I32_EV_CODE + 2] = EVENT_CODE_NONE;
      i32[I32_EV_CODE + 3] = EVENT_CODE_NONE;
    }

    // Count active polyphonic event slots before clearing inactive state.
    let activeEvents = 0;
    for (let k = 0; k < MAX_EVENT_SLOTS; k++) {
      if ((i32[I32_EV_CODE + k] ?? 0) !== EVENT_CODE_NONE) activeEvents++;
    }

    const sCab = f64[F64_SMOOTHS_BASE] ?? 0;
    const sLn = f64[F64_SMOOTHS_BASE + 1] ?? 0;
    const sPl = f64[F64_SMOOTHS_BASE + 2] ?? 0;
    const sMst = f64[F64_SMOOTHS_BASE + 4] ?? 0;

    const silentNow =
      mix.cabinMix <= 0 &&
      mix.launchMix <= 0 &&
      mix.plasmaMix <= 0 &&
      activeEvents === 0 &&
      sCab < 1e-6 &&
      sLn < 1e-6 &&
      sPl < 1e-6 &&
      sMst < 1e-6;

    if (silentNow) {
      f64[F64_SMOOTHS_BASE] = 0;
      f64[F64_SMOOTHS_BASE + 1] = 0;
      f64[F64_SMOOTHS_BASE + 2] = 0;
      f64[F64_SMOOTHS_BASE + 4] = 0;
      this.#activeVoices = 0;
      resetSvfState(f64, F64_SVF_CABIN);
      resetSvfState(f64, F64_SVF_PLASMA_SHOCK);
      resetSvfState(f64, F64_SVF_EVENT_PLASMA);
      resetSvfState(f64, F64_SVF_PLASMA_RUMBLE);
      for (let i = 0; i < n; i++) {
        left[i] = 0;
        if (right) right[i] = 0;
      }
      return;
    }

    const sr = this.#sr;
    const dt = this.#dt;
    const perSampleK = Math.min(1, 1 - Math.exp(-1 / (sr * 0.025)));

    // Precompute panning & plasma filter tuning once per block.
    writeConstantPowerPan(p.dockPan, p.mono, this.#panScratch, 0);
    const dockL = this.#panScratch[0] ?? Math.SQRT1_2;
    const dockR = this.#panScratch[1] ?? Math.SQRT1_2;
    if (activeEvents > 0) {
      for (let k = 0; k < MAX_EVENT_SLOTS; k++) {
        if ((i32[I32_EV_CODE + k] ?? 0) === EVENT_CODE_NONE) continue;
        writeConstantPowerPan(this.#evPan[k] ?? 0, p.mono, this.#eventPanScratch, 0);
        f64[F64_EV_PAN_L + k] = this.#eventPanScratch[0] ?? Math.SQRT1_2;
        f64[F64_EV_PAN_R + k] = this.#eventPanScratch[1] ?? Math.SQRT1_2;
      }
    }

    if (mix.plasmaMix > 0.001) {
      const shockFc = 620 + mix.plasmaMix * 980;
      setSvfCoeffs(f64, F64_SVF_PLASMA_SHOCK, shockFc, 2.1, sr);
    }

    const needCabin = mix.cabinMix > 0.001 || sCab > 1e-5;
    const needLaunch = mix.launchMix > 0.001 || sLn > 1e-5;
    const needPlasma = mix.plasmaMix > 0.001 || sPl > 1e-5;

    renderSystemSpaceBlockWasm(
      f64,
      i32,
      left,
      right,
      n,
      dt,
      perSampleK,
      mix.cabinMix,
      mix.launchMix,
      mix.plasmaMix,
      mix.launchHz,
      masterTarget,
      p.launchSpeedFactor,
      dockL,
      dockR,
      needCabin,
      needLaunch,
      needPlasma,
      activeEvents > 0,
      p.mono,
    );

    let voiceCount = 0;
    if ((f64[F64_SMOOTHS_BASE] ?? 0) > 0.002) voiceCount++;
    if ((f64[F64_SMOOTHS_BASE + 1] ?? 0) > 0.002) voiceCount++;
    if ((f64[F64_SMOOTHS_BASE + 2] ?? 0) > 0.002) voiceCount++;
    for (let k = 0; k < MAX_EVENT_SLOTS; k++) {
      if ((i32[I32_EV_CODE + k] ?? 0) !== EVENT_CODE_NONE) voiceCount++;
    }
    this.#activeVoices = voiceCount;
  }
}
