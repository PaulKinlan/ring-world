// Zero-allocation procedural DSP engine for `BuildersGateProcessor`
// (`arcward-builders-gate`, 24th registered AudioWorkletProcessor, M6 Beyond the Ring).
import {
  clampFinite,
  flushDenormal,
  safeSampleRate,
  TptSvf,
  TWO_PI,
  writeConstantPowerPan,
  XorShift32,
} from '../soundscape/dsp.ts';
import {
  BUILDERS_GATE_MAX_SURGES,
  type BuildersGateSample,
  type BuildersGateSampleInput,
  type BuildersGateStats,
  type BuildersGateTargets,
  computeBuildersGateTargets,
  emptyBuildersGateSample,
  mergeBuildersGateSample,
  resolveBuildersGateChoirFreqs,
  sanitizeBuildersGateSample,
} from './types.ts';
import {
  BUILDERS_GATE_WASM_MAX_FRAMES,
  type BuildersGateWasmKernel,
  getBuildersGateWasmKernel,
} from './wasm/index.ts';

const SILENT_ENV_EPS = 1e-6;
const SMOOTH_TAU_S = 0.045;

function softClip(x: number): number {
  const ax = Math.abs(x);
  if (ax <= 0.72) return x;
  const excess = ax - 0.72;
  const shaped = 0.72 + (0.26 * excess) / (0.26 + excess);
  return x < 0 ? -shaped : shaped;
}

/**
 * Real-time zero-allocation procedural DSP engine synthesizing:
 * 1) Builders' Gate Celestial Harmonic Choir (4-partial ring-seeded choir with stereo gate panning)
 * 2) Orbital Cabin Vacuum-Boundary Hush (ultra-calm pressurized life-support whisper & gyro floor)
 * 3) Rim Launch Port Magnetic Rail Resonance (rising coil fundamental + odd harmonic)
 * 4) Polyphonic Gate-Transit Harmonic Surge (`triggerHarmonicSurge`)
 *
 * Guarantees exact `0.0000` silence in unpressurized exterior vacuum (`!cabinPressurized && airDensity <= 0.005`).
 */
export class BuildersGateEngine {
  readonly #sr: number;
  readonly #dt: number;
  readonly #smoothAlpha: number;
  readonly #sample: BuildersGateSample;
  #targets: BuildersGateTargets;

  readonly #rng: XorShift32;
  readonly #hushBp = new TptSvf();
  readonly #panScratch = new Float32Array(2);
  readonly #choirFreqs = new Float64Array(4);
  readonly #choirPhases = new Float64Array(4);

  // Fixed 4-voice polyphonic gate-surge SoA pool (0 heap allocations in renderBlock).
  readonly #surgeAmp = new Float32Array(BUILDERS_GATE_MAX_SURGES);
  readonly #surgeDecay = new Float32Array(BUILDERS_GATE_MAX_SURGES);
  readonly #surgePhaseA = new Float64Array(BUILDERS_GATE_MAX_SURGES);
  readonly #surgePhaseB = new Float64Array(BUILDERS_GATE_MAX_SURGES);
  readonly #surgeFreqA = new Float64Array(BUILDERS_GATE_MAX_SURGES);
  readonly #surgeFreqB = new Float64Array(BUILDERS_GATE_MAX_SURGES);
  readonly #surgePanL = new Float32Array(BUILDERS_GATE_MAX_SURGES);
  readonly #surgePanR = new Float32Array(BUILDERS_GATE_MAX_SURGES);
  #nextSurgeSlot = 0;

  #choirEnv = 0;
  #hushEnv = 0;
  #railEnv = 0;
  #railHzEnv = 55;
  #gainEnv = 0;
  #choirLfoPhase = 0;
  #railPhase = 0;
  #gyroPhase = 0;

  #blocks = 0;
  #surgeCount = 0;
  #peakAbs = 0;

  constructor(sampleRate: number, initialSample?: Readonly<BuildersGateSampleInput>) {
    this.#sr = safeSampleRate(sampleRate);
    this.#dt = 1 / this.#sr;
    this.#smoothAlpha = 1 - Math.exp(-this.#dt / SMOOTH_TAU_S);
    this.#sample = sanitizeBuildersGateSample(initialSample, emptyBuildersGateSample());
    this.#targets = computeBuildersGateTargets(this.#sample);
    this.#rng = new XorShift32(this.#sample.seed);
    this.#hushBp.set(290, 1.35, this.#sr);
    this.#syncChoirPalette(this.#sample.seed);
  }

  #syncChoirPalette(seed: number): void {
    const freqs = resolveBuildersGateChoirFreqs(seed);
    this.#choirFreqs[0] = freqs[0];
    this.#choirFreqs[1] = freqs[1];
    this.#choirFreqs[2] = freqs[2];
    this.#choirFreqs[3] = freqs[3];
  }

  get sample(): Readonly<BuildersGateSample> {
    return this.#sample;
  }

  get targets(): Readonly<BuildersGateTargets> {
    return this.#targets;
  }

  setSample(patch: Readonly<BuildersGateSampleInput> | null | undefined): BuildersGateTargets {
    const prevSeed = this.#sample.seed;
    mergeBuildersGateSample(this.#sample, patch);
    if (this.#sample.seed !== prevSeed) {
      this.#syncChoirPalette(this.#sample.seed);
    }
    this.#targets = computeBuildersGateTargets(this.#sample);
    return this.#targets;
  }

  /** Triggers a ring-tuned harmonic gate-crossing shimmer surge (zero-alloc, vacuum-gated). */
  triggerHarmonicSurge(strength = 0.8, pan = 0): void {
    if (!this.#targets.canConduct) return;
    const s = clampFinite(strength, 0.05, 1, 0.8);
    const p = clampFinite(pan, -1, 1, 0);
    const slot = this.#nextSurgeSlot;
    this.#nextSurgeSlot = (slot + 1) % BUILDERS_GATE_MAX_SURGES;

    const root = this.#choirFreqs[1] ?? 330;
    const ninth = this.#choirFreqs[2] ?? 495;
    this.#surgeAmp[slot] = s * 0.22;
    this.#surgeDecay[slot] = Math.exp(-this.#dt / 0.85);
    this.#surgePhaseA[slot] = 0;
    this.#surgePhaseB[slot] = 0;
    this.#surgeFreqA[slot] = root;
    this.#surgeFreqB[slot] = ninth;
    writeConstantPowerPan(p, this.#targets.monoAudio, this.#panScratch, 0);
    this.#surgePanL[slot] = this.#panScratch[0] ?? Math.SQRT1_2;
    this.#surgePanR[slot] = this.#panScratch[1] ?? Math.SQRT1_2;
    this.#surgeCount++;
  }

  reset(): void {
    this.#choirEnv = 0;
    this.#hushEnv = 0;
    this.#railEnv = 0;
    this.#gainEnv = 0;
    this.#surgeAmp.fill(0);
    this.#hushBp.reset();
    this.#peakAbs = 0;
  }

  stats(): BuildersGateStats {
    let activeSurges = 0;
    for (let i = 0; i < BUILDERS_GATE_MAX_SURGES; i++) {
      if ((this.#surgeAmp[i] ?? 0) > SILENT_ENV_EPS) activeSurges++;
    }
    return {
      blocks: this.#blocks,
      activeSurges,
      surgeCount: this.#surgeCount,
      choirEnv: this.#choirEnv,
      hushEnv: this.#hushEnv,
      railEnv: this.#railEnv,
      peakAbs: this.#peakAbs,
    };
  }

  renderBlock(outL: Float32Array, outR?: Float32Array | null): void {
    const n = outR ? Math.min(outL.length, outR.length) : outL.length;
    if (n <= 0) return;
    this.#blocks++;

    const t = this.#targets;

    // Hard exterior vacuum silence: immediately drain surges if no conduction medium exists.
    if (!t.canConduct) {
      this.#surgeAmp.fill(0);
    }

    let activeSurges = 0;
    for (let k = 0; k < BUILDERS_GATE_MAX_SURGES; k++) {
      if ((this.#surgeAmp[k] ?? 0) > SILENT_ENV_EPS) activeSurges++;
    }

    if (
      !t.active &&
      activeSurges === 0 &&
      this.#choirEnv <= SILENT_ENV_EPS &&
      this.#hushEnv <= SILENT_ENV_EPS &&
      this.#railEnv <= SILENT_ENV_EPS
    ) {
      this.#choirEnv = 0;
      this.#hushEnv = 0;
      this.#railEnv = 0;
      this.#gainEnv = 0;
      for (let i = 0; i < n; i++) {
        outL[i] = 0;
        if (outR) outR[i] = 0;
      }
      return;
    }

    const alpha = this.#smoothAlpha;
    const dt = this.#dt;
    const mono = t.monoAudio || !outR;
    const lfoRate = t.reducedMotion ? 0.06 : 0.14;
    writeConstantPowerPan(t.gatePan, mono, this.#panScratch, 0);
    const gatePanL = this.#panScratch[0] ?? Math.SQRT1_2;
    const gatePanR = this.#panScratch[1] ?? Math.SQRT1_2;

    const f0 = this.#choirFreqs[0] ?? 110;
    const f1 = this.#choirFreqs[1] ?? 330;
    const f2 = this.#choirFreqs[2] ?? 495;
    const f3 = this.#choirFreqs[3] ?? 440;

    const targetChoir = t.active ? t.gateChoir : 0;
    const targetHush = t.active ? t.orbitalCabinHush : 0;
    const targetRail = t.active ? t.railResonance : 0;
    const targetGain = t.active ? t.masterGain : 0;

    const wasmKernel = getBuildersGateWasmKernel();
    if (wasmKernel !== null) {
      this.#renderBlockWasm(
        wasmKernel,
        outL,
        outR,
        n,
        t,
        activeSurges,
        dt,
        alpha,
        mono,
        lfoRate,
        gatePanL,
        gatePanR,
        f0,
        f1,
        f2,
        f3,
        targetChoir,
        targetHush,
        targetRail,
        targetGain,
      );
      return;
    }

    let peak = this.#peakAbs;

    for (let i = 0; i < n; i++) {
      this.#choirEnv += (targetChoir - this.#choirEnv) * alpha;
      this.#hushEnv += (targetHush - this.#hushEnv) * alpha;
      this.#railEnv += (targetRail - this.#railEnv) * alpha;
      this.#railHzEnv += (t.railHz - this.#railHzEnv) * alpha;
      this.#gainEnv += (targetGain - this.#gainEnv) * alpha;

      let l = 0;
      let r = 0;

      // 1. Builders' Gate Celestial Harmonic Choir (4-partial ring-seeded pad with stereo gate pan).
      if (this.#choirEnv > SILENT_ENV_EPS) {
        this.#choirLfoPhase = (this.#choirLfoPhase + lfoRate * dt) % 1;
        const swell = 0.72 + 0.28 * Math.sin(this.#choirLfoPhase * TWO_PI);
        const p0 = ((this.#choirPhases[0] ?? 0) + f0 * dt) % 1;
        const p1 = ((this.#choirPhases[1] ?? 0) + f1 * dt) % 1;
        const p2 = ((this.#choirPhases[2] ?? 0) + f2 * dt) % 1;
        const p3 = ((this.#choirPhases[3] ?? 0) + f3 * dt) % 1;
        this.#choirPhases[0] = p0;
        this.#choirPhases[1] = p1;
        this.#choirPhases[2] = p2;
        this.#choirPhases[3] = p3;

        const choir =
          (0.36 * Math.sin(p0 * TWO_PI) +
            0.3 * Math.sin(p1 * TWO_PI) +
            0.2 * Math.sin(p2 * TWO_PI) +
            0.14 * Math.sin(p3 * TWO_PI)) *
          0.16 *
          swell *
          this.#choirEnv;
        l += choir * gatePanL;
        r += choir * gatePanR;
      }

      // 2. Orbital Cabin Vacuum-Boundary Hush (pressurized cabin air floor + subtle gyro hum).
      if (this.#hushEnv > SILENT_ENV_EPS) {
        this.#gyroPhase = (this.#gyroPhase + 62 * dt) % 1;
        const cabinAir = this.#hushBp.stepBand(this.#rng.next()) * 0.045;
        const gyro = Math.sin(this.#gyroPhase * TWO_PI) * 0.022;
        const hush = (cabinAir + gyro) * this.#hushEnv;
        l += hush;
        r += hush;
      }

      // 3. Rim Launch Port Magnetic Rail Resonance (charging coil fundamental + 3rd harmonic).
      if (this.#railEnv > SILENT_ENV_EPS) {
        this.#railPhase = (this.#railPhase + this.#railHzEnv * dt) % 1;
        const rail =
          (0.72 * Math.sin(this.#railPhase * TWO_PI) +
            0.28 * Math.sin(((this.#railPhase * 3) % 1) * TWO_PI)) *
          0.14 *
          this.#railEnv;
        l += rail * gatePanL;
        r += rail * gatePanR;
      }

      // 4. Polyphonic gate-crossing shimmer surges.
      for (let k = 0; k < BUILDERS_GATE_MAX_SURGES; k++) {
        const amp = this.#surgeAmp[k] ?? 0;
        if (amp <= SILENT_ENV_EPS) {
          this.#surgeAmp[k] = 0;
          continue;
        }
        const pa = ((this.#surgePhaseA[k] ?? 0) + (this.#surgeFreqA[k] ?? 330) * dt) % 1;
        const pb = ((this.#surgePhaseB[k] ?? 0) + (this.#surgeFreqB[k] ?? 495) * dt) % 1;
        this.#surgePhaseA[k] = pa;
        this.#surgePhaseB[k] = pb;
        const sig = (0.58 * Math.sin(pa * TWO_PI) + 0.42 * Math.sin(pb * TWO_PI)) * amp;
        l += sig * (this.#surgePanL[k] ?? Math.SQRT1_2);
        r += sig * (this.#surgePanR[k] ?? Math.SQRT1_2);
        this.#surgeAmp[k] = amp * (this.#surgeDecay[k] ?? 0.999);
      }

      const master = Math.max(this.#gainEnv, activeSurges > 0 ? t.masterGain : 0);
      const finalL = flushDenormal(softClip(l * master));
      const finalR = flushDenormal(softClip(r * master));

      if (mono) {
        const m = flushDenormal(0.5 * (finalL + finalR));
        outL[i] = m;
        if (outR) outR[i] = m;
        const am = Math.abs(m);
        if (am > peak) peak = am;
      } else {
        outL[i] = finalL;
        if (outR) outR[i] = finalR;
        const a = Math.max(Math.abs(finalL), Math.abs(finalR));
        if (a > peak) peak = a;
      }
    }

    this.#peakAbs = peak;
    if (!t.active) {
      if (this.#choirEnv <= SILENT_ENV_EPS) this.#choirEnv = 0;
      if (this.#hushEnv <= SILENT_ENV_EPS) this.#hushEnv = 0;
      if (this.#railEnv <= SILENT_ENV_EPS) this.#railEnv = 0;
    }
    this.#hushBp.flush();
  }

  #renderBlockWasm(
    kernel: BuildersGateWasmKernel,
    outL: Float32Array,
    outR: Float32Array | null | undefined,
    n: number,
    t: BuildersGateTargets,
    activeSurges: number,
    dt: number,
    alpha: number,
    mono: boolean,
    lfoRate: number,
    gatePanL: number,
    gatePanR: number,
    f0: number,
    f1: number,
    f2: number,
    f3: number,
    targetChoir: number,
    targetHush: number,
    targetRail: number,
    targetGain: number,
  ): void {
    const s = kernel.stateF64;
    const iv = kernel.stateI32;

    s[0] = dt;
    s[1] = alpha;
    s[2] = lfoRate;
    s[3] = gatePanL;
    s[4] = gatePanR;
    s[5] = targetChoir;
    s[6] = targetHush;
    s[7] = targetRail;
    s[8] = targetGain;
    s[9] = t.railHz;
    s[10] = activeSurges > 0 ? t.masterGain : 0;
    s[11] = this.#hushBp.a1;
    s[12] = this.#hushBp.a2;
    s[13] = this.#hushBp.a3;
    s[14] = f0;
    s[15] = f1;
    s[16] = f2;
    s[17] = f3;

    s[26] = this.#choirEnv;
    s[27] = this.#hushEnv;
    s[28] = this.#railEnv;
    s[29] = this.#railHzEnv;
    s[30] = this.#gainEnv;
    s[31] = this.#choirLfoPhase;
    s[32] = this.#railPhase;
    s[33] = this.#gyroPhase;
    s[34] = this.#choirPhases[0] ?? 0;
    s[35] = this.#choirPhases[1] ?? 0;
    s[36] = this.#choirPhases[2] ?? 0;
    s[37] = this.#choirPhases[3] ?? 0;
    s[38] = this.#hushBp.ic1;
    s[39] = this.#hushBp.ic2;
    s[40] = this.#peakAbs;

    if (activeSurges > 0) {
      for (let k = 0; k < BUILDERS_GATE_MAX_SURGES; k++) {
        s[18 + k] = this.#surgeFreqA[k] ?? 330;
        s[22 + k] = this.#surgeFreqB[k] ?? 495;
        s[41 + k] = this.#surgePhaseA[k] ?? 0;
        s[45 + k] = this.#surgePhaseB[k] ?? 0;
        s[49 + k] = this.#surgeAmp[k] ?? 0;
        s[53 + k] = this.#surgeDecay[k] ?? 0.999;
        s[57 + k] = this.#surgePanL[k] ?? Math.SQRT1_2;
        s[61 + k] = this.#surgePanR[k] ?? Math.SQRT1_2;
      }
    } else {
      s[49] = 0;
      s[50] = 0;
      s[51] = 0;
      s[52] = 0;
    }

    iv[0] = this.#rng.rng | 0;
    iv[1] = mono ? 1 : 0;
    iv[2] = t.active ? 1 : 0;

    let offset = 0;
    while (offset < n) {
      const chunk = Math.min(BUILDERS_GATE_WASM_MAX_FRAMES, n - offset);
      const flushEnd = offset + chunk >= n ? 1 : 0;
      kernel.renderBlock(chunk, flushEnd);
      kernel.copyOutputs(outL, outR, offset, chunk);
      offset += chunk;
    }

    this.#choirEnv = s[26] ?? 0;
    this.#hushEnv = s[27] ?? 0;
    this.#railEnv = s[28] ?? 0;
    this.#railHzEnv = s[29] ?? 55;
    this.#gainEnv = s[30] ?? 0;
    this.#choirLfoPhase = s[31] ?? 0;
    this.#railPhase = s[32] ?? 0;
    this.#gyroPhase = s[33] ?? 0;
    this.#choirPhases[0] = s[34] ?? 0;
    this.#choirPhases[1] = s[35] ?? 0;
    this.#choirPhases[2] = s[36] ?? 0;
    this.#choirPhases[3] = s[37] ?? 0;
    this.#hushBp.ic1 = s[38] ?? 0;
    this.#hushBp.ic2 = s[39] ?? 0;
    this.#peakAbs = s[40] ?? 0;
    this.#rng.rng = (iv[0] ?? 1) >>> 0 || 1;

    if (activeSurges > 0) {
      for (let k = 0; k < BUILDERS_GATE_MAX_SURGES; k++) {
        this.#surgePhaseA[k] = s[41 + k] ?? 0;
        this.#surgePhaseB[k] = s[45 + k] ?? 0;
        this.#surgeAmp[k] = s[49 + k] ?? 0;
      }
    }
  }
}
