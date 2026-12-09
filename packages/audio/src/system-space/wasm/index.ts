// Lazy synchronous WebAssembly DSP runtime and pure-TypeScript AudioWorklet parity fallback
// for `@arcward/audio` `SystemSpaceVoice` (`#736`, `system-space-kernel.wat`).
//
// Strictly <= 4,096 B with zero external WASM imports and an `atob`-free pure-JS base64 decoder
// so `new WebAssembly.Module` instantiates synchronously inside `AudioWorkletGlobalScope`,
// `workerd`, Chromium, and Node without touching disallowed host globals.
import { clampFinite, flushDenormal, TWO_PI } from '../../soundscape/dsp.ts';
import { AUDIO_SYSTEM_SPACE_KERNEL_WASM_B64 } from './bytes.ts';

export const MAX_EVENT_SLOTS = 4;
export const PARTIALS_PER_EVENT = 4;

export const EVENT_CODE_NONE = 0;
export const EVENT_CODE_RIM_LAUNCH = 1;
export const EVENT_CODE_PLASMA_ENTRY = 2;
export const EVENT_CODE_GATE_JUMP = 3;
export const EVENT_CODE_DOCK_SEAL = 4;

export const MAX_WASM_FRAMES = 4096;
export const STATE_F64_LEN = 82;
export const STATE_I32_LEN = 5;

export const F64_PHASES_BASE = 0;
export const F64_SMOOTHS_BASE = 5;
export const F64_SVF_CABIN = 10;
export const F64_SVF_PLASMA_SHOCK = 15;
export const F64_SVF_EVENT_PLASMA = 20;
export const F64_SVF_PLASMA_RUMBLE = 25;
export const F64_EV_ELAPSED = 30;
export const F64_EV_DUR = 34;
export const F64_EV_INTENSITY = 38;
export const F64_EV_PAN_L = 42;
export const F64_EV_PAN_R = 46;
export const F64_EV_PARTIAL_FREQ = 50;
export const F64_EV_PARTIAL_PHASE = 66;

export const I32_RNG = 0;
export const I32_EV_CODE = 1;

const I32_MEM_BASE = 1024 >>> 2;
const OUT_L_F32_BASE = 4096 >>> 2;
const OUT_R_F32_BASE = 20480 >>> 2;

const FLAG_NEED_CABIN = 1;
const FLAG_NEED_LAUNCH = 2;
const FLAG_NEED_PLASMA = 4;
const FLAG_HAS_EVENTS = 8;
const FLAG_PAN_MONO = 16;
const FLAG_COLLAPSE_MONO = 32;

const B64_LUT = new Int16Array(128).fill(-1);
{
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < alpha.length; i++) {
    B64_LUT[alpha.charCodeAt(i)] = i;
  }
}

/** Pure-JS `atob`-free base64 decoder safe inside `AudioWorkletGlobalScope` and minimal workers. */
export function decodeSystemSpaceWasmBase64(b64: string): Uint8Array<ArrayBuffer> {
  let cleanLen = 0;
  for (let i = 0; i < b64.length; i++) {
    const c = b64.charCodeAt(i);
    if (c < 128 && (B64_LUT[c] ?? -1) >= 0) cleanLen++;
  }
  const fullQuads = cleanLen >> 2;
  const rem = cleanLen & 3;
  const byteLen = fullQuads * 3 + (rem >= 2 ? rem - 1 : 0);
  const out = new Uint8Array(new ArrayBuffer(byteLen));
  let acc = 0;
  let bits = 0;
  let w = 0;
  for (let i = 0; i < b64.length; i++) {
    const c = b64.charCodeAt(i);
    const val = c < 128 ? (B64_LUT[c] ?? -1) : -1;
    if (val < 0) continue;
    acc = (acc << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[w++] = (acc >>> bits) & 0xff;
    }
  }
  return out;
}

interface SystemSpaceWasmExports {
  readonly mem: WebAssembly.Memory;
  renderBlock(
    n: number,
    dt: number,
    perSampleK: number,
    cabinTarget: number,
    launchTarget: number,
    plasmaTarget: number,
    launchHzTarget: number,
    masterTarget: number,
    launchSpeedFactor: number,
    dockL: number,
    dockR: number,
    flags: number,
  ): void;
}

interface SystemSpaceWasmRuntime {
  readonly exports: SystemSpaceWasmExports;
  readonly i32: Int32Array;
  readonly f64: Float64Array;
  readonly f32: Float32Array;
  readonly stateF64View: Float64Array;
  readonly stateI32View: Int32Array;
  readonly outL128: Float32Array;
  readonly outR128: Float32Array;
}

let forceTsFallback = false;
let cachedRuntime: SystemSpaceWasmRuntime | null | undefined;

function getRuntime(): SystemSpaceWasmRuntime | null {
  if (forceTsFallback || typeof WebAssembly === 'undefined') return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly.Module !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeSystemSpaceWasmBase64(AUDIO_SYSTEM_SPACE_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const instance = new WebAssembly.Instance(mod);
    const exports = instance.exports as unknown as SystemSpaceWasmExports;
    const buf = exports.mem.buffer;
    const i32 = new Int32Array(buf);
    const f64 = new Float64Array(buf);
    const f32 = new Float32Array(buf);
    cachedRuntime = {
      exports,
      i32,
      f64,
      f32,
      stateF64View: f64.subarray(0, STATE_F64_LEN),
      stateI32View: i32.subarray(I32_MEM_BASE, I32_MEM_BASE + STATE_I32_LEN),
      outL128: f32.subarray(OUT_L_F32_BASE, OUT_L_F32_BASE + 128),
      outR128: f32.subarray(OUT_R_F32_BASE, OUT_R_F32_BASE + 128),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

/** Forces the pure-TypeScript fallback path in tests to verify exact parity and toggle safety. */
export function setForceSystemSpaceTsFallback(disabled: boolean): void {
  forceTsFallback = Boolean(disabled);
}

/** True when the zero-import WASM DSP kernel compiled and is active. */
export function isSystemSpaceWasmActive(): boolean {
  return getRuntime() !== null;
}

function flushSvfStateTs(stateF64: Float64Array, base: number): void {
  stateF64[base] = flushDenormal(stateF64[base] ?? 0);
  stateF64[base + 1] = flushDenormal(stateF64[base + 1] ?? 0);
}

function svfStepTs(stateF64: Float64Array, base: number, x: number, low: boolean): number {
  const ic1 = stateF64[base] ?? 0;
  const ic2 = stateF64[base + 1] ?? 0;
  const a1 = stateF64[base + 2] ?? 0;
  const a2 = stateF64[base + 3] ?? 0;
  const a3 = stateF64[base + 4] ?? 0;
  const v3 = x - ic2;
  const v1 = a1 * ic1 + a2 * v3;
  const v2 = ic2 + a2 * ic1 + a3 * v3;
  stateF64[base] = 2 * v1 - ic1;
  stateF64[base + 1] = 2 * v2 - ic2;
  return low ? v2 : v1;
}

function nextRngTs(stateI32: Int32Array): number {
  let x = stateI32[I32_RNG] ?? 1;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  stateI32[I32_RNG] = x;
  return (x >>> 0) / 2147483648 - 1;
}

/** Pure-TypeScript reference DSP block matching `system-space-kernel.wat` sample-for-sample. */
export function renderSystemSpaceBlockTs(
  stateF64: Float64Array,
  stateI32: Int32Array,
  left: Float32Array,
  right: Float32Array | null,
  n: number,
  dt: number,
  perSampleK: number,
  cabinTarget: number,
  launchTarget: number,
  plasmaTarget: number,
  launchHzTarget: number,
  masterTarget: number,
  launchSpeedFactor: number,
  dockL: number,
  dockR: number,
  needCabin: boolean,
  needLaunch: boolean,
  needPlasma: boolean,
  hasEvents: boolean,
  panMono: boolean,
): boolean {
  let phCabA = stateF64[F64_PHASES_BASE] ?? 0;
  let phCabB = stateF64[F64_PHASES_BASE + 1] ?? 0;
  let phLnA = stateF64[F64_PHASES_BASE + 2] ?? 0;
  let phLnB = stateF64[F64_PHASES_BASE + 3] ?? 0;
  let phLnPulse = stateF64[F64_PHASES_BASE + 4] ?? 0;

  let sCab = stateF64[F64_SMOOTHS_BASE] ?? 0;
  let sLn = stateF64[F64_SMOOTHS_BASE + 1] ?? 0;
  let sPl = stateF64[F64_SMOOTHS_BASE + 2] ?? 0;
  let sHz = stateF64[F64_SMOOTHS_BASE + 3] ?? 54;
  let sMst = stateF64[F64_SMOOTHS_BASE + 4] ?? 0;

  const pulseHz = 5.5 + launchSpeedFactor * 10.5;
  const collapseMono = panMono || right === null;

  for (let i = 0; i < n; i++) {
    sCab = flushDenormal(sCab + (cabinTarget - sCab) * perSampleK);
    sLn = flushDenormal(sLn + (launchTarget - sLn) * perSampleK);
    sPl = flushDenormal(sPl + (plasmaTarget - sPl) * perSampleK);
    sHz = sHz + (launchHzTarget - sHz) * perSampleK;
    sMst = flushDenormal(sMst + (masterTarget - sMst) * perSampleK);

    let outL = 0;
    let outR = 0;

    if (needCabin && sCab > 1e-6) {
      const noise = nextRngTs(stateI32);
      const duct = svfStepTs(stateF64, F64_SVF_CABIN, noise, false) * 0.11;
      phCabA = (phCabA + 68 * dt) % 1;
      phCabB = (phCabB + 102 * dt) % 1;
      const hum = 0.075 * Math.sin(TWO_PI * phCabA) + 0.032 * Math.sin(TWO_PI * phCabB);
      const monoCabin = (duct + hum) * sCab;
      const spread = panMono ? 0 : 0.015 * Math.cos(TWO_PI * phCabB) * sCab;
      outL += monoCabin + spread;
      outR += monoCabin - spread;
    }

    if (needLaunch && sLn > 1e-6) {
      phLnA = (phLnA + sHz * dt) % 1;
      phLnB = (phLnB + sHz * 1.503 * dt) % 1;
      phLnPulse = (phLnPulse + pulseHz * dt) % 1;
      const pulseMod = 0.72 + 0.28 * Math.sin(TWO_PI * phLnPulse);
      const carrier =
        0.16 * Math.sin(TWO_PI * phLnA) +
        0.07 * Math.sin(TWO_PI * phLnB) +
        0.03 * Math.sin(TWO_PI * ((phLnA * 3) % 1));
      const sig = carrier * pulseMod * sLn;
      outL += sig * dockL;
      outR += sig * dockR;
    }

    if (needPlasma && sPl > 1e-6) {
      const noise = nextRngTs(stateI32);
      const shock = svfStepTs(stateF64, F64_SVF_PLASMA_SHOCK, noise, false) * 0.28;
      const rumble = svfStepTs(stateF64, F64_SVF_PLASMA_RUMBLE, noise, true) * 0.24;
      const plasmaSig = (shock + rumble) * sPl;
      outL += plasmaSig * dockL;
      outR += plasmaSig * dockR;
    }

    if (hasEvents) {
      for (let k = 0; k < MAX_EVENT_SLOTS; k++) {
        const code = stateI32[I32_EV_CODE + k] ?? 0;
        if (code === EVENT_CODE_NONE) continue;
        const elapsed = (stateF64[F64_EV_ELAPSED + k] ?? 0) + dt;
        const dur = stateF64[F64_EV_DUR + k] || 1;
        if (elapsed >= dur) {
          stateI32[I32_EV_CODE + k] = EVENT_CODE_NONE;
          continue;
        }
        stateF64[F64_EV_ELAPSED + k] = elapsed;
        const u = elapsed / dur;
        const ampScale = stateF64[F64_EV_INTENSITY + k] ?? 0.85;
        const evL = stateF64[F64_EV_PAN_L + k] ?? Math.SQRT1_2;
        const evR = stateF64[F64_EV_PAN_R + k] ?? Math.SQRT1_2;
        const base = k * PARTIALS_PER_EVENT;

        let evSample = 0;
        if (code === EVENT_CODE_GATE_JUMP) {
          const env = Math.min(1, elapsed / 0.08) * Math.exp(-u * 2.8);
          const glide = 1 + 0.018 * u;
          for (let m = 0; m < PARTIALS_PER_EVENT; m++) {
            const f = (stateF64[F64_EV_PARTIAL_FREQ + base + m] ?? 220) * glide;
            const ph = ((stateF64[F64_EV_PARTIAL_PHASE + base + m] ?? 0) + f * dt) % 1;
            stateF64[F64_EV_PARTIAL_PHASE + base + m] = ph;
            evSample += (0.14 / (1 + m * 0.35)) * Math.sin(TWO_PI * ph);
          }
          evSample *= env * ampScale;
        } else if (code === EVENT_CODE_RIM_LAUNCH) {
          const env = Math.min(1, elapsed / 0.012) * Math.exp(-u * 4.2);
          const sweep = 1.25 - 0.55 * u;
          const f0 = (stateF64[F64_EV_PARTIAL_FREQ + base] ?? 96) * sweep;
          const f1 = (stateF64[F64_EV_PARTIAL_FREQ + base + 1] ?? 144) * sweep;
          const ph0 = ((stateF64[F64_EV_PARTIAL_PHASE + base] ?? 0) + f0 * dt) % 1;
          const ph1 = ((stateF64[F64_EV_PARTIAL_PHASE + base + 1] ?? 0) + f1 * dt) % 1;
          stateF64[F64_EV_PARTIAL_PHASE + base] = ph0;
          stateF64[F64_EV_PARTIAL_PHASE + base + 1] = ph1;
          evSample =
            (0.2 * Math.sin(TWO_PI * ph0) + 0.09 * Math.sin(TWO_PI * ph1)) * env * ampScale;
        } else if (code === EVENT_CODE_PLASMA_ENTRY) {
          const env = Math.min(1, elapsed / 0.05) * Math.exp(-u * 3.1);
          const f0 = stateF64[F64_EV_PARTIAL_FREQ + base] ?? 180;
          const ph0 = ((stateF64[F64_EV_PARTIAL_PHASE + base] ?? 0) + f0 * dt) % 1;
          stateF64[F64_EV_PARTIAL_PHASE + base] = ph0;
          const burst =
            svfStepTs(stateF64, F64_SVF_EVENT_PLASMA, nextRngTs(stateI32), false) * 0.32;
          evSample = (burst + 0.08 * Math.sin(TWO_PI * ph0)) * env * ampScale;
        } else {
          const env = Math.min(1, elapsed / 0.01) * Math.exp(-u * 4.5);
          // Single continuous phase slot (base) for both chime notes; only the frequency switches.
          const mIdx = u > 0.32 ? base + 1 : base;
          const f = stateF64[F64_EV_PARTIAL_FREQ + mIdx] ?? 220;
          const ph = ((stateF64[F64_EV_PARTIAL_PHASE + base] ?? 0) + f * dt) % 1;
          stateF64[F64_EV_PARTIAL_PHASE + base] = ph;
          evSample = 0.16 * Math.sin(TWO_PI * ph) * env * ampScale;
        }

        outL += evSample * evL;
        outR += evSample * evR;
      }
    }

    if (collapseMono) {
      const monoSample = flushDenormal(
        clampFinite(Math.tanh(0.5 * (outL + outR) * sMst), -0.95, 0.95, 0),
      );
      left[i] = monoSample;
      if (right) right[i] = monoSample;
    } else {
      left[i] = flushDenormal(clampFinite(Math.tanh(outL * sMst), -0.95, 0.95, 0));
      right[i] = flushDenormal(clampFinite(Math.tanh(outR * sMst), -0.95, 0.95, 0));
    }
  }

  stateF64[F64_PHASES_BASE] = phCabA;
  stateF64[F64_PHASES_BASE + 1] = phCabB;
  stateF64[F64_PHASES_BASE + 2] = phLnA;
  stateF64[F64_PHASES_BASE + 3] = phLnB;
  stateF64[F64_PHASES_BASE + 4] = phLnPulse;
  stateF64[F64_SMOOTHS_BASE] = sCab;
  stateF64[F64_SMOOTHS_BASE + 1] = sLn;
  stateF64[F64_SMOOTHS_BASE + 2] = sPl;
  stateF64[F64_SMOOTHS_BASE + 3] = sHz;
  stateF64[F64_SMOOTHS_BASE + 4] = sMst;

  flushSvfStateTs(stateF64, F64_SVF_CABIN);
  flushSvfStateTs(stateF64, F64_SVF_PLASMA_SHOCK);
  flushSvfStateTs(stateF64, F64_SVF_EVENT_PLASMA);
  flushSvfStateTs(stateF64, F64_SVF_PLASMA_RUMBLE);
  return false;
}

/**
 * Renders `n` samples via the synchronous zero-import WASM kernel (or exact TS fallback when
 * unavailable), strictly zero heap allocations. Returns `true` when WASM executed.
 */
export function renderSystemSpaceBlockWasm(
  stateF64: Float64Array,
  stateI32: Int32Array,
  left: Float32Array,
  right: Float32Array | null,
  n: number,
  dt: number,
  perSampleK: number,
  cabinTarget: number,
  launchTarget: number,
  plasmaTarget: number,
  launchHzTarget: number,
  masterTarget: number,
  launchSpeedFactor: number,
  dockL: number,
  dockR: number,
  needCabin: boolean,
  needLaunch: boolean,
  needPlasma: boolean,
  hasEvents: boolean,
  panMono: boolean,
): boolean {
  const rt = getRuntime();
  if (!rt) {
    return renderSystemSpaceBlockTs(
      stateF64,
      stateI32,
      left,
      right,
      n,
      dt,
      perSampleK,
      cabinTarget,
      launchTarget,
      plasmaTarget,
      launchHzTarget,
      masterTarget,
      launchSpeedFactor,
      dockL,
      dockR,
      needCabin,
      needLaunch,
      needPlasma,
      hasEvents,
      panMono,
    );
  }

  const collapseMono = panMono || right === null;
  const flags =
    (needCabin ? FLAG_NEED_CABIN : 0) |
    (needLaunch ? FLAG_NEED_LAUNCH : 0) |
    (needPlasma ? FLAG_NEED_PLASMA : 0) |
    (hasEvents ? FLAG_HAS_EVENTS : 0) |
    (panMono ? FLAG_PAN_MONO : 0) |
    (collapseMono ? FLAG_COLLAPSE_MONO : 0);

  rt.f64.set(stateF64, 0);
  rt.i32.set(stateI32, I32_MEM_BASE);

  if (n === 128) {
    rt.exports.renderBlock(
      128,
      dt,
      perSampleK,
      cabinTarget,
      launchTarget,
      plasmaTarget,
      launchHzTarget,
      masterTarget,
      launchSpeedFactor,
      dockL,
      dockR,
      flags,
    );
    if (collapseMono) {
      left.set(rt.outL128, 0);
      if (right) right.set(rt.outL128, 0);
    } else {
      left.set(rt.outL128, 0);
      right.set(rt.outR128, 0);
    }
  } else {
    const outF32 = rt.f32;
    let offset = 0;
    while (offset < n) {
      const c = Math.min(n - offset, MAX_WASM_FRAMES);
      rt.exports.renderBlock(
        c,
        dt,
        perSampleK,
        cabinTarget,
        launchTarget,
        plasmaTarget,
        launchHzTarget,
        masterTarget,
        launchSpeedFactor,
        dockL,
        dockR,
        flags,
      );
      if (collapseMono) {
        for (let i = 0; i < c; i++) {
          const s = outF32[OUT_L_F32_BASE + i] ?? 0;
          left[offset + i] = s;
          if (right) right[offset + i] = s;
        }
      } else {
        for (let i = 0; i < c; i++) {
          left[offset + i] = outF32[OUT_L_F32_BASE + i] ?? 0;
          right[offset + i] = outF32[OUT_R_F32_BASE + i] ?? 0;
        }
      }
      offset += c;
    }
  }

  stateF64.set(rt.stateF64View);
  stateI32.set(rt.stateI32View);
  return true;
}
