// Zero-allocation procedural synthesizer for M2 personal craft audio (`Refs #1099, Refs #331`).
// Synthesizes:
// - Flycycle: detuned twin-rotor/turbine hum + ground-effect / water-skim wash
// - Personal Ship: deep harmonic resonant drive + Mach aerodynamic slipstream
// - Suit boost: crisp mid-air jet-dash surge
// - Boost chord swells across all active tiers + vacuum muffling (exact 0 slipstream in vacuum)
// Rule: nothing reachable from `render()` or `reset()` allocates heap memory.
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
  CRAFT_FLYCYCLE_BOOST_MPS,
  CRAFT_GROUND_WASH_MAX_ALT_M,
  CRAFT_PEAK_CEILING,
  CRAFT_SHIP_BOOST_MPS,
  type CraftAudioFrame,
  type CraftAudioParams,
  computeCraftSlipstreamFactor,
  DEFAULT_CRAFT_AUDIO_PARAMS,
  emptyCraftAudioFrame,
  emptyCraftAudioParams,
  isCraftAudioActive,
  sanitizeCraftAudioParams,
} from './types.ts';
import { getCraftAudioWasmKernel, MAX_CRAFT_WASM_CHUNK } from './wasm/index.ts';

const MASTER_SMOOTH_S = 0.045;
const BOOST_ATTACK_S = 0.16;
const BOOST_RELEASE_S = 0.3;
const SPEED_SMOOTH_S = 0.06;

function softLimit(raw: number): number {
  if (raw === 0) return 0;
  if (!Number.isFinite(raw)) {
    return raw > 0 ? CRAFT_PEAK_CEILING : raw < 0 ? -CRAFT_PEAK_CEILING : 0;
  }
  const abs = raw < 0 ? -raw : raw;
  const limited = (CRAFT_PEAK_CEILING * raw) / (CRAFT_PEAK_CEILING + abs);
  const flushed = flushDenormal(limited);
  return flushed === 0 ? 0 : flushed;
}

function wrapPhase(p: number): number {
  return p >= TWO_PI ? p - TWO_PI : p;
}

/**
 * Allocation-free Web Audio DSP voice for Flycycle, Personal Ship, and Suit boost.
 * Safe inside an `AudioWorkletProcessor` or offline Node test render.
 */
export class CraftAudioVoice {
  readonly sampleRate: number;
  frames = 0;

  readonly #sanitized: CraftAudioParams = emptyCraftAudioParams();
  readonly #frame: CraftAudioFrame = emptyCraftAudioFrame();
  readonly #panScratch = new Float32Array(2);

  readonly #engineFilter = new TptSvf();
  readonly #slipFilter = new TptSvf();
  readonly #hullLp = new TptSvf();
  readonly #rng = new XorShift32(0x4352_4146);

  readonly #masterAlpha: number;
  readonly #boostAttackPerS: number;
  readonly #boostReleasePerS: number;

  // Smoothed continuous control state.
  #masterEnv = 0;
  #boostEnv = 0;
  #smoothedSpeed = 0;
  #wasActive = false;
  #lastEngineCut = -1;
  #lastEngineQ = -1;
  #lastSlipCut = -1;
  #lastHullCut = -1;

  // Oscillator phase accumulators.
  #pRotorL = 0;
  #pRotorR = 0;
  #pTurbine = 0;
  #pDriveSub = 0;
  #pChord1 = 0;
  #pChord2 = 0;
  #pChord3 = 0;

  constructor(
    sampleRate: number,
    initialParams: Readonly<Partial<CraftAudioParams>> = DEFAULT_CRAFT_AUDIO_PARAMS,
  ) {
    const sr = safeSampleRate(sampleRate);
    this.sampleRate = sr;
    sanitizeCraftAudioParams(initialParams, this.#sanitized);
    this.#masterAlpha = 1 - Math.exp(-1 / (MASTER_SMOOTH_S * sr));
    this.#boostAttackPerS = 1 / BOOST_ATTACK_S;
    this.#boostReleasePerS = 1 / BOOST_RELEASE_S;
    this.#engineFilter.set(420, 1.4, sr);
    this.#slipFilter.set(850, 1.1, sr);
    this.#hullLp.set(6_000, Math.SQRT1_2, sr);
  }

  /** Returns a shallow clone of the latest sanitized params (tests/diagnostics only). */
  paramsSnapshot(): CraftAudioParams {
    return { ...this.#sanitized };
  }

  /** Hard-resets all internal filter, oscillator, and envelope states to idle zero. */
  reset(): void {
    this.#masterEnv = 0;
    this.#boostEnv = 0;
    this.#smoothedSpeed = 0;
    this.#wasActive = false;
    this.#lastEngineCut = -1;
    this.#lastEngineQ = -1;
    this.#lastSlipCut = -1;
    this.#lastHullCut = -1;
    this.#pRotorL = 0;
    this.#pRotorR = 0;
    this.#pTurbine = 0;
    this.#pDriveSub = 0;
    this.#pChord1 = 0;
    this.#pChord2 = 0;
    this.#pChord3 = 0;
    this.#engineFilter.reset();
    this.#slipFilter.reset();
    this.#hullLp.reset();
    this.#frame.engineLevel = 0;
    this.#frame.slipstreamLevel = 0;
    this.#frame.boostLevel = 0;
    this.#frame.outputLevel = 0;
  }

  #writeFrame(
    engineLevel: number,
    slipstreamLevel: number,
    boostLevel: number,
    outputLevel: number,
    outFrame?: CraftAudioFrame,
  ): Readonly<CraftAudioFrame> {
    const f = this.#frame;
    f.engineLevel = engineLevel;
    f.slipstreamLevel = slipstreamLevel;
    f.boostLevel = boostLevel;
    f.outputLevel = outputLevel;
    if (outFrame) {
      outFrame.engineLevel = engineLevel;
      outFrame.slipstreamLevel = slipstreamLevel;
      outFrame.boostLevel = boostLevel;
      outFrame.outputLevel = outputLevel;
      return outFrame;
    }
    return f;
  }

  /**
   * Renders `n` stereo or mono samples into `left` (and `right` if provided) with zero allocations.
   * When `outFrame` is omitted, returns a reused internal `CraftAudioFrame` reference.
   */
  render(
    left: Float32Array,
    right: Float32Array | null,
    n: number,
    params: Readonly<Partial<CraftAudioParams>>,
    outFrame?: CraftAudioFrame,
  ): Readonly<CraftAudioFrame> {
    if (
      !(left instanceof Float32Array) ||
      (right !== null && !(right instanceof Float32Array)) ||
      !Number.isFinite(n) ||
      n <= 0
    ) {
      return this.#writeFrame(
        this.#frame.engineLevel,
        this.#frame.slipstreamLevel,
        this.#frame.boostLevel,
        this.#frame.outputLevel,
        outFrame,
      );
    }
    const count = Math.min(Math.floor(n), left.length, right ? right.length : left.length);
    if (count <= 0) {
      return this.#writeFrame(
        this.#frame.engineLevel,
        this.#frame.slipstreamLevel,
        this.#frame.boostLevel,
        this.#frame.outputLevel,
        outFrame,
      );
    }

    const s = sanitizeCraftAudioParams(params, this.#sanitized);
    const active = isCraftAudioActive(s);
    const targetMaster = active ? s.gain : 0;

    // Fast exact-silence path when inactive/muted and envelopes have fully decayed.
    if (targetMaster <= 0 && this.#masterEnv <= 1e-6) {
      this.#masterEnv = 0;
      this.#boostEnv = 0;
      if (this.#wasActive) {
        this.#smoothedSpeed = 0;
        this.#engineFilter.reset();
        this.#slipFilter.reset();
        this.#hullLp.reset();
        this.#lastEngineCut = -1;
        this.#lastEngineQ = -1;
        this.#lastSlipCut = -1;
        this.#lastHullCut = -1;
        this.#wasActive = false;
      }
      for (let i = 0; i < count; i++) {
        left[i] = 0;
        if (right) right[i] = 0;
      }
      this.frames += count;
      return this.#writeFrame(0, 0, 0, 0, outFrame);
    }
    this.#wasActive = true;

    const sr = this.sampleRate;
    const nyquistSafe = sr * 0.44;
    const twoPiOverSr = TWO_PI / sr;
    const dtS = count / sr;

    // Smooth monotonic boost chord swell envelope (`160 ms` attack, `300 ms` release).
    const boostOn = active && s.boostActive;
    if (boostOn) {
      this.#boostEnv = Math.min(1, this.#boostEnv + this.#boostAttackPerS * dtS);
    } else {
      this.#boostEnv = Math.max(0, this.#boostEnv - this.#boostReleasePerS * dtS);
    }
    const boostEnv = this.#boostEnv;

    // Smooth speed per block for glitch-free pitch tracking.
    const speedBlockAlpha = 1 - Math.exp(-dtS / SPEED_SMOOTH_S);
    this.#smoothedSpeed += (s.speedMps - this.#smoothedSpeed) * speedBlockAlpha;
    const spd = this.#smoothedSpeed;

    const isShip = s.tier === 'ship';
    const isFlycycle = s.tier === 'flycycle';
    const isSuit = s.tier === 'suit';

    const speedNorm = isShip
      ? clamp01(spd / CRAFT_SHIP_BOOST_MPS)
      : isFlycycle
        ? clamp01(spd / CRAFT_FLYCYCLE_BOOST_MPS)
        : clamp01(spd / 24);

    // Aerodynamic slipstream scales strictly by `airDensity` -> exact `0` in vacuum!
    const slipFactor = computeCraftSlipstreamFactor(spd, s.airDensity, s.tier);
    const inVacuum = s.airDensity <= 0;
    const airMedium = clamp01(Math.sqrt(Math.min(s.airDensity, 4)));

    // Ground-effect hover cushion / water skim wash (`flycycle` close to surface).
    const groundProximity =
      isFlycycle && s.altAglM < CRAFT_GROUND_WASH_MAX_ALT_M
        ? clamp01(1 - s.altAglM / CRAFT_GROUND_WASH_MAX_ALT_M)
        : 0;
    const waterSpray = groundProximity > 0 && s.overWater ? groundProximity * airMedium : 0;

    // Configure 3 pre-allocated TPT SVF filters once per block only when cutoffs/Q change.
    const engineCutoff = isShip
      ? 180 + 520 * speedNorm + 260 * boostEnv
      : isFlycycle
        ? 240 + 920 * speedNorm + 380 * boostEnv
        : 480 + 950 * boostEnv;
    const engineQ = isFlycycle ? 2.1 : isShip ? 1.5 : 1.2;
    const clampedEngineCut = Math.min(nyquistSafe, engineCutoff);
    if (Math.abs(clampedEngineCut - this.#lastEngineCut) > 0.5 || engineQ !== this.#lastEngineQ) {
      this.#engineFilter.set(clampedEngineCut, engineQ, sr);
      this.#lastEngineCut = clampedEngineCut;
      this.#lastEngineQ = engineQ;
    }

    const slipCutoff = isShip
      ? 360 + 2_400 * speedNorm + 650 * boostEnv
      : isFlycycle
        ? 440 + 1_550 * speedNorm + (s.overWater ? 650 : 0)
        : 900 + 1_100 * boostEnv;
    const clampedSlipCut = Math.min(nyquistSafe, slipCutoff);
    if (Math.abs(clampedSlipCut - this.#lastSlipCut) > 0.5) {
      this.#slipFilter.set(clampedSlipCut, 1.15, sr);
      this.#lastSlipCut = clampedSlipCut;
    }

    // In vacuum, external air conduction disappears so the cockpit hull muffles high frequencies.
    const hullCutoff = inVacuum
      ? isShip
        ? 420 + 220 * boostEnv
        : 520 + 280 * boostEnv
      : 6_500 + 2_500 * airMedium;
    const clampedHullCut = Math.min(nyquistSafe, hullCutoff);
    if (Math.abs(clampedHullCut - this.#lastHullCut) > 0.5) {
      this.#hullLp.set(clampedHullCut, Math.SQRT1_2, sr);
      this.#lastHullCut = clampedHullCut;
    }

    // Compute oscillator phase increments (strictly Nyquist-clamped).
    const baseHz = isShip
      ? 46 + 52 * speedNorm + 28 * boostEnv
      : isFlycycle
        ? 68 + 115 * speedNorm + 44 * boostEnv
        : 120 + 140 * boostEnv;
    const incRotorL = Math.min(nyquistSafe, baseHz) * twoPiOverSr;
    const incRotorR = Math.min(nyquistSafe, baseHz * (isFlycycle ? 1.018 : 1.005)) * twoPiOverSr;
    const incTurbine =
      Math.min(nyquistSafe, baseHz * (isFlycycle ? 3.01 : isShip ? 2.0 : 4.2)) * twoPiOverSr;
    const incDriveSub = Math.min(nyquistSafe, baseHz * (isShip ? 1.5 : 0.5)) * twoPiOverSr;

    // Harmonic boost chord swells (root + fifth + ninth, subtly tracking capacitor `energy`).
    const chordRootHz = (isShip ? 110 : isFlycycle ? 146.83 : 196) * (0.92 + 0.14 * s.energy);
    const incChord1 = Math.min(nyquistSafe, chordRootHz) * twoPiOverSr;
    const incChord2 = Math.min(nyquistSafe, chordRootHz * 1.5) * twoPiOverSr;
    const incChord3 = Math.min(nyquistSafe, chordRootHz * 2.25) * twoPiOverSr;

    // Comfort-clamped bank tilt stereo pan (centered constant-power when `mono: true` or `right === null`).
    const hasRight = right !== null;
    const mono = s.mono || !hasRight;
    const bankPan = mono ? 0 : clampFinite(s.rollRad * 1.35, -0.45, 0.45, 0);
    writeConstantPowerPan(bankPan, mono, this.#panScratch, 0);
    const panL = this.#panScratch[0] ?? Math.SQRT1_2;
    const panR = this.#panScratch[1] ?? Math.SQRT1_2;

    // Component gains.
    const vacEngineScale = inVacuum ? 0.58 : 1.0;
    const engineGain = isSuit
      ? 0.22 * boostEnv
      : (isShip ? 0.24 + 0.12 * speedNorm : 0.2 + 0.14 * speedNorm + 0.08 * groundProximity) *
        vacEngineScale;
    const slipGain = slipFactor > 0 ? 0.34 * slipFactor + 0.12 * waterSpray : 0;
    const chordGain =
      boostEnv > 0 ? (isShip ? 0.2 : 0.17) * boostEnv * (0.7 + 0.3 * vacEngineScale) : 0;

    const engF = this.#engineFilter;
    const slipF = this.#slipFilter;
    const hullF = this.#hullLp;
    const rng = this.#rng;
    const mAlpha = this.#masterAlpha;
    const rotorDiffScale = inVacuum ? 0.35 : 0.85;

    let maxEngine = 0;
    let maxSlip = 0;
    let maxOut = 0;

    const kernel = getCraftAudioWasmKernel();
    if (kernel !== null) {
      const f64 = kernel.memF64;
      f64[0] = this.#masterEnv;
      f64[1] = this.#pRotorL;
      f64[2] = this.#pRotorR;
      f64[3] = this.#pTurbine;
      f64[4] = this.#pDriveSub;
      f64[5] = this.#pChord1;
      f64[6] = this.#pChord2;
      f64[7] = this.#pChord3;
      f64[8] = engF.ic1;
      f64[9] = engF.ic2;
      f64[10] = slipF.ic1;
      f64[11] = slipF.ic2;
      f64[12] = hullF.ic1;
      f64[13] = hullF.ic2;

      f64[17] = targetMaster;
      f64[18] = mAlpha;
      f64[19] = incRotorL;
      f64[20] = incRotorR;
      f64[21] = incTurbine;
      f64[22] = incDriveSub;
      f64[23] = incChord1;
      f64[24] = incChord2;
      f64[25] = incChord3;
      f64[26] = engineGain;
      f64[27] = slipGain;
      f64[28] = chordGain;
      f64[29] = panL;
      f64[30] = panR;
      f64[31] = rotorDiffScale;
      f64[32] = engF.a1;
      f64[33] = engF.a2;
      f64[34] = engF.a3;
      f64[35] = slipF.a1;
      f64[36] = slipF.a2;
      f64[37] = slipF.a3;
      f64[38] = hullF.a1;
      f64[39] = hullF.a2;
      f64[40] = hullF.a3;
      kernel.memI32[82] = rng.rng | 0;

      const tierCode = isFlycycle ? 0 : isShip ? 1 : 2;
      const flags = tierCode | (hasRight ? 4 : 0) | (mono ? 8 : 0);
      const outLBuf = kernel.outL;
      const outRBuf = kernel.outR;

      let offset = 0;
      while (offset < count) {
        const chunk = Math.min(MAX_CRAFT_WASM_CHUNK, count - offset);
        kernel.exports.renderBlock(chunk, flags);
        if ((f64[14] ?? 0) > maxEngine) maxEngine = f64[14] ?? 0;
        if ((f64[15] ?? 0) > maxSlip) maxSlip = f64[15] ?? 0;
        if ((f64[16] ?? 0) > maxOut) maxOut = f64[16] ?? 0;

        if (chunk === 128 && offset === 0) {
          left.set(kernel.outL128);
          if (right !== null) right.set(kernel.outR128);
        } else if (chunk === MAX_CRAFT_WASM_CHUNK) {
          left.set(outLBuf, offset);
          if (right !== null) right.set(outRBuf, offset);
        } else {
          for (let k = 0; k < chunk; k++) {
            left[offset + k] = outLBuf[k] ?? 0;
            if (right !== null) right[offset + k] = outRBuf[k] ?? 0;
          }
        }
        offset += chunk;
      }

      this.#masterEnv = f64[0] ?? 0;
      this.#pRotorL = f64[1] ?? 0;
      this.#pRotorR = f64[2] ?? 0;
      this.#pTurbine = f64[3] ?? 0;
      this.#pDriveSub = f64[4] ?? 0;
      this.#pChord1 = f64[5] ?? 0;
      this.#pChord2 = f64[6] ?? 0;
      this.#pChord3 = f64[7] ?? 0;
      engF.ic1 = f64[8] ?? 0;
      engF.ic2 = f64[9] ?? 0;
      slipF.ic1 = f64[10] ?? 0;
      slipF.ic2 = f64[11] ?? 0;
      hullF.ic1 = f64[12] ?? 0;
      hullF.ic2 = f64[13] ?? 0;
      rng.rng = (kernel.memI32[82] ?? 1) >>> 0 || 1;
      this.frames += count;
      return this.#writeFrame(maxEngine, maxSlip, boostEnv, maxOut, outFrame);
    }

    let mEnv = this.#masterEnv;
    let pL = this.#pRotorL;
    let pR = this.#pRotorR;
    let pT = this.#pTurbine;
    let pSub = this.#pDriveSub;
    let pC1 = this.#pChord1;
    let pC2 = this.#pChord2;
    let pC3 = this.#pChord3;

    for (let i = 0; i < count; i++) {
      mEnv += (targetMaster - mEnv) * mAlpha;

      // 1. Engine / twin-rotor / resonant drive core.
      pL = wrapPhase(pL + incRotorL);
      pR = wrapPhase(pR + incRotorR);
      pT = wrapPhase(pT + incTurbine);
      pSub = wrapPhase(pSub + incDriveSub);

      const sL = Math.sin(pL);
      const sR = Math.sin(pR);
      const sT = Math.sin(pT);
      const sSub = Math.sin(pSub);

      let engRawL: number;
      let engRawR: number;
      if (isFlycycle) {
        const whine = engF.stepBand(sT * 0.65 + sL * 0.35);
        engRawL = (0.46 * sL + 0.18 * sR + 0.26 * whine + 0.16 * sSub) * engineGain;
        engRawR = (0.18 * sL + 0.46 * sR + 0.26 * whine + 0.16 * sSub) * engineGain;
      } else if (isShip) {
        const drive = engF.stepLow(0.5 * sL + 0.35 * sSub + 0.25 * sT);
        engRawL = (0.55 * drive + 0.35 * sL + 0.2 * sSub) * engineGain;
        engRawR = (0.55 * drive + 0.35 * sR + 0.2 * sSub) * engineGain;
      } else {
        // Suit mid-air jet dash: warm filtered thruster burst + turbine whistle.
        const jetNoise = engF.stepBand(rng.next() * 0.8 + sT * 0.35);
        engRawL = (0.72 * jetNoise + 0.28 * sL) * engineGain;
        engRawR = engRawL;
      }

      const absEng = Math.max(Math.abs(engRawL), Math.abs(engRawR)) * mEnv;
      if (absEng > maxEngine) maxEngine = absEng;

      // 2. Aerodynamic slipstream noise — strictly 0 when `slipGain === 0` (vacuum / low speed).
      let slipSample = 0;
      if (slipGain > 0) {
        const nSample = rng.next();
        slipSample = slipF.stepBand(nSample) * slipGain;
        const absSlip = Math.abs(slipSample) * mEnv;
        if (absSlip > maxSlip) maxSlip = absSlip;
      }

      // 3. Boost chord swell (warm fifth + ninth resonance).
      let chordSample = 0;
      if (chordGain > 0) {
        pC1 = wrapPhase(pC1 + incChord1);
        pC2 = wrapPhase(pC2 + incChord2);
        pC3 = wrapPhase(pC3 + incChord3);
        chordSample =
          (0.5 * Math.sin(pC1) + 0.32 * Math.sin(pC2) + 0.18 * Math.sin(pC3)) * chordGain;
      }

      // 4. Hull low-pass conduction (muffles smoothly in vacuum) + stereo pan / mono collapse.
      const engCore = mono ? 0.5 * (engRawL + engRawR) : engRawL;
      const monoCoreL = hullF.stepLow(engCore + chordSample);
      const rawL = (monoCoreL + slipSample) * panL * mEnv;
      const outL = softLimit(rawL);
      left[i] = outL;
      const absL = outL < 0 ? -outL : outL;
      if (absL > maxOut) maxOut = absL;

      if (hasRight) {
        if (mono) {
          right[i] = outL;
        } else {
          // Preserve subtle port/starboard rotor stereo spread on Flycycle & Ship.
          const rotorDiff = (engRawR - engRawL) * (inVacuum ? 0.35 : 0.85);
          const rawR = (monoCoreL + rotorDiff + slipSample) * panR * mEnv;
          const outR = softLimit(rawR);
          right[i] = outR;
          const absR = outR < 0 ? -outR : outR;
          if (absR > maxOut) maxOut = absR;
        }
      }
    }

    // Flush filter & envelope denormals at block boundary.
    engF.flush();
    slipF.flush();
    hullF.flush();
    if (slipGain === 0) slipF.reset();
    this.#masterEnv = mEnv <= 1e-6 && targetMaster === 0 ? 0 : flushDenormal(mEnv);
    this.#pRotorL = pL;
    this.#pRotorR = pR;
    this.#pTurbine = pT;
    this.#pDriveSub = pSub;
    this.#pChord1 = pC1;
    this.#pChord2 = pC2;
    this.#pChord3 = pC3;
    this.frames += count;

    return this.#writeFrame(maxEngine, maxSlip, boostEnv, maxOut, outFrame);
  }
}
