// Synchronous WebAssembly runtime & TS fallback bridge for `@arcward/sim` player capsule
// (`packages/sim/src/player/wasm.ts`, #1797).
//
// `capsule-kernel.wasm` is <= 4,096 B with zero external imports so
// `new WebAssembly.Module` compiles synchronously on main threads, Web Workers, and Node.
// Environments blocking runtime Wasm compilation (e.g. Cloudflare Workers) fall back transparently.
import { CAPSULE_KERNEL_WASM_B64 } from './wasm/bytes.ts';

export const CAPSULE_WASM_MAX_BATCH = 512;

export interface CapsuleKernelExports {
  mem: WebAssembly.Memory;
  isWalkableNormal(nx: number, ny: number, nz: number): number;
  evalWalkableNormalsBatch(count: number): void;
  evalRimClearance(h0: number, cH: number, radiusM: number, gradSq: number, hasOuter: number): void;
  considerHemisphereBatch(count: number, cH: number, radiusM: number): void;
  stepCapsuleFlatBatch(
    ticks: number,
    hM: number,
    c: number,
    gravityG: number,
    moveS: number,
    moveU: number,
    jumpPeriod: number,
    dtS: number,
  ): number;
  beginCapsuleStep(g: number, wishS: number, wishU: number, jumpPressed: number, dtS: number): void;
  resolveSlideHit(
    hitS: number,
    hitU: number,
    hitH: number,
    rawNs: number,
    rawNu: number,
    rawNh: number,
  ): number;
}

export interface CapsuleWasmRuntime {
  readonly byteLength: number;
  readonly exports: CapsuleKernelExports;
  /** `ST_F64[13]` at byte 0: originTs0/S/U/H, localS/U/H, velS/U/H, gnS/U/H. */
  readonly stF64: Float64Array;
  /** `ST_I32[6]` at byte 104: grounded, onSteepSlope, rebaseCount, startedGrounded, jumped, landedWalkable. */
  readonly stI32: Int32Array;
  /** `CLR_OUT[16]` at byte 128: clearance, ns, nu, nh, bestOx, bestOy, hasUphill, oDirS, oDirU, outerTrig. */
  readonly clrOut: Float64Array;
  /** `SLIDE_F64[16]` at byte 256: remS/U/H, curS/U/H, landNs/u/h, startS/U, hitSteepFlag, normOut0/1/2. */
  readonly slideF64: Float64Array;
  /** `RIM_Z[16]` at byte 512: 0..7 inner rim z, 8..15 outer rim z. */
  readonly rimZ: Float64Array;
  readonly ptDx: Float64Array;
  readonly ptDy: Float64Array;
  readonly ptZ: Float64Array;
  readonly normOut: Uint8Array;
}

let cachedRuntime: CapsuleWasmRuntime | null | undefined;
let forceTsFallback = false;

export function setForceCapsuleTsFallback(fallback: boolean): void {
  forceTsFallback = fallback;
}

export function isCapsuleWasmActive(): boolean {
  return getCapsuleWasmRuntime() !== null;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function getCapsuleWasmRuntime(): CapsuleWasmRuntime | null {
  if (forceTsFallback) return null;
  if (cachedRuntime !== undefined) return cachedRuntime;
  if (typeof WebAssembly !== 'object' || typeof atob !== 'function') {
    cachedRuntime = null;
    return null;
  }
  try {
    const bytes = decodeBase64(CAPSULE_KERNEL_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exports = inst.exports as unknown as CapsuleKernelExports;
    const buf = exports.mem.buffer;
    cachedRuntime = {
      byteLength: bytes.byteLength,
      exports,
      stF64: new Float64Array(buf, 0, 13),
      stI32: new Int32Array(buf, 104, 6),
      clrOut: new Float64Array(buf, 128, 16),
      slideF64: new Float64Array(buf, 256, 16),
      rimZ: new Float64Array(buf, 512, 16),
      ptDx: new Float64Array(buf, 1024, CAPSULE_WASM_MAX_BATCH),
      ptDy: new Float64Array(buf, 5120, CAPSULE_WASM_MAX_BATCH),
      ptZ: new Float64Array(buf, 9216, CAPSULE_WASM_MAX_BATCH),
      normOut: new Uint8Array(buf, 13312, CAPSULE_WASM_MAX_BATCH),
    };
    return cachedRuntime;
  } catch {
    cachedRuntime = null;
    return null;
  }
}

/**
 * Evaluates a batch of `(dx, dy, z)` hemisphere contact samples against a capsule foot-cap
 * (`cH = footH + radiusM`) in WASM (with TS fallback), returning `{ clearance, ns, nu, nh }`.
 */
export function evalHemisphereBatch(
  dx: ArrayLike<number>,
  dy: ArrayLike<number>,
  z: ArrayLike<number>,
  count: number,
  cH: number,
  radiusM: number,
  initialClearance: number,
  initialNs = 0,
  initialNu = 0,
  initialNh = 1,
): { clearance: number; ns: number; nu: number; nh: number } {
  const n = Math.max(0, Math.min(count, dx.length, dy.length, z.length));
  let clearance = initialClearance;
  let ns = initialNs;
  let nu = initialNu;
  let nh = initialNh;
  if (n === 0 || radiusM <= 0 || !Number.isFinite(cH) || !Number.isFinite(radiusM)) {
    return { clearance, ns, nu, nh };
  }
  const rt = getCapsuleWasmRuntime();
  if (rt) {
    const clr = rt.clrOut;
    clr[0] = clearance;
    clr[1] = ns;
    clr[2] = nu;
    clr[3] = nh;
    for (let offset = 0; offset < n; offset += CAPSULE_WASM_MAX_BATCH) {
      const chunk = Math.min(CAPSULE_WASM_MAX_BATCH, n - offset);
      if (dx instanceof Float64Array && dy instanceof Float64Array && z instanceof Float64Array) {
        rt.ptDx.set(dx.subarray(offset, offset + chunk));
        rt.ptDy.set(dy.subarray(offset, offset + chunk));
        rt.ptZ.set(z.subarray(offset, offset + chunk));
      } else {
        for (let i = 0; i < chunk; i++) {
          rt.ptDx[i] = dx[offset + i] ?? 0;
          rt.ptDy[i] = dy[offset + i] ?? 0;
          rt.ptZ[i] = z[offset + i] ?? 0;
        }
      }
      rt.exports.considerHemisphereBatch(chunk, cH, radiusM);
    }
    return {
      clearance: clr[0] ?? clearance,
      ns: clr[1] ?? ns,
      nu: clr[2] ?? nu,
      nh: clr[3] ?? nh,
    };
  }
  const rSq = radiusM * radiusM;
  for (let i = 0; i < n; i++) {
    const x = dx[i] ?? 0;
    const y = dy[i] ?? 0;
    const zi = z[i] ?? 0;
    const d2 = x * x + y * y;
    if (d2 > rSq + 1e-12) continue;
    if (zi >= cH) {
      if (d2 <= 1e-12) continue;
      const d = Math.sqrt(d2);
      const clr = d - radiusM;
      if (clr < clearance) {
        clearance = clr;
        ns = -x / d;
        nu = -y / d;
        nh = 0;
      }
      continue;
    }
    const dz = cH - zi;
    const dist = Math.sqrt(d2 + dz * dz);
    const clr = dist - radiusM;
    if (clr < clearance) {
      clearance = clr;
      const inv = dist > 1e-12 ? 1 / dist : 1;
      ns = -x * inv;
      nu = -y * inv;
      nh = dz * inv;
    }
  }
  return { clearance, ns, nu, nh };
}

/**
 * Classifies a batch of `(nx, ny, nz)` surface normals as walkable (`<= 45 deg`, `out[i] = 1`)
 * or non-walkable (`out[i] = 0`) using WASM `evalWalkableNormalsBatch` with TS fallback.
 */
export function evalWalkableNormalsBatch(
  nx: ArrayLike<number>,
  ny: ArrayLike<number>,
  nz: ArrayLike<number>,
  count: number,
  out: Uint8Array,
): void {
  const n = Math.max(0, Math.min(count, nx.length, ny.length, nz.length, out.length));
  if (n === 0) return;
  const rt = getCapsuleWasmRuntime();
  if (rt) {
    for (let offset = 0; offset < n; offset += CAPSULE_WASM_MAX_BATCH) {
      const chunk = Math.min(CAPSULE_WASM_MAX_BATCH, n - offset);
      if (nx instanceof Float64Array && ny instanceof Float64Array && nz instanceof Float64Array) {
        rt.ptDx.set(nx.subarray(offset, offset + chunk));
        rt.ptDy.set(ny.subarray(offset, offset + chunk));
        rt.ptZ.set(nz.subarray(offset, offset + chunk));
      } else {
        for (let i = 0; i < chunk; i++) {
          rt.ptDx[i] = nx[offset + i] ?? 0;
          rt.ptDy[i] = ny[offset + i] ?? 0;
          rt.ptZ[i] = nz[offset + i] ?? 0;
        }
      }
      rt.exports.evalWalkableNormalsBatch(chunk);
      out.set(rt.normOut.subarray(0, chunk), offset);
    }
    return;
  }
  const minNh = Math.cos(Math.PI / 4) - 1e-6;
  for (let i = 0; i < n; i++) {
    const x = nx[i] ?? 0;
    const y = ny[i] ?? 0;
    const z = nz[i] ?? 0;
    const len = Math.hypot(x, y, z);
    if (!Number.isFinite(len) || len <= 1e-9) {
      out[i] = 0;
      continue;
    }
    const uz = z / len;
    out[i] = Number.isFinite(uz) && uz >= minNh ? 1 : 0;
  }
}

export interface CapsuleFlatBatchState {
  origin: { ts0: number; s: number; u: number; h: number };
  localS: number;
  localU: number;
  localH: number;
  velS: number;
  velU: number;
  velH: number;
  grounded: boolean;
  onSteepSlope: boolean;
  groundNormal: [number, number, number];
  rebaseCount: number;
}

/**
 * Advances `state` for `ticks` fixed steps against a flat plane at `heightM` inside linear WASM
 * memory with zero per-tick allocations (transparently falling back to `tsFallbackStep` on `workerd`).
 */
export function stepFlatCapsuleBatch(
  state: CapsuleFlatBatchState,
  ticks: number,
  heightM: number,
  circumferenceM: number,
  gravityG: number,
  moveS: number,
  moveU: number,
  jumpPeriod: number,
  dtS: number,
  tsFallbackStep?: (jumpPressed: boolean) => void,
): boolean {
  if (
    ticks <= 0 ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(dtS) ||
    dtS <= 0
  ) {
    return false;
  }
  const rt = getCapsuleWasmRuntime();
  if (rt) {
    const f = rt.stF64;
    const i32 = rt.stI32;
    f[0] = state.origin.ts0;
    f[1] = state.origin.s;
    f[2] = state.origin.u;
    f[3] = state.origin.h;
    f[4] = state.localS;
    f[5] = state.localU;
    f[6] = state.localH;
    f[7] = state.velS;
    f[8] = state.velU;
    f[9] = state.velH;
    f[10] = state.groundNormal[0];
    f[11] = state.groundNormal[1];
    f[12] = state.groundNormal[2];
    i32[0] = state.grounded ? 1 : 0;
    i32[1] = state.onSteepSlope ? 1 : 0;
    i32[2] = state.rebaseCount;
    if (
      rt.exports.stepCapsuleFlatBatch(
        ticks,
        heightM,
        circumferenceM,
        gravityG,
        moveS,
        moveU,
        jumpPeriod,
        dtS,
      ) === 0
    ) {
      return false;
    }
    state.origin.ts0 = f[0] ?? state.origin.ts0;
    state.origin.s = f[1] ?? state.origin.s;
    state.origin.u = f[2] ?? state.origin.u;
    state.origin.h = f[3] ?? state.origin.h;
    state.localS = f[4] ?? state.localS;
    state.localU = f[5] ?? state.localU;
    state.localH = f[6] ?? state.localH;
    state.velS = f[7] ?? 0;
    state.velU = f[8] ?? 0;
    state.velH = f[9] ?? 0;
    state.groundNormal[0] = f[10] ?? 0;
    state.groundNormal[1] = f[11] ?? 0;
    state.groundNormal[2] = f[12] ?? 1;
    state.grounded = i32[0] !== 0;
    state.onSteepSlope = i32[1] !== 0;
    state.rebaseCount = i32[2] ?? state.rebaseCount;
    return true;
  }
  if (!tsFallbackStep) return false;
  for (let i = 0; i < ticks; i++) {
    tsFallbackStep(jumpPeriod > 0 && i % jumpPeriod === 0);
  }
  return true;
}

const RIM_DIRS_TS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [Math.SQRT1_2, Math.SQRT1_2],
  [Math.SQRT1_2, -Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, -Math.SQRT1_2],
];

export interface RimClearanceResult {
  clearance: number;
  ns: number;
  nu: number;
  nh: number;
  hasUphillRim: boolean;
  bestUphillOx: number;
  bestUphillOy: number;
  outerTriggered: boolean;
  outerDirS: number;
  outerDirU: number;
}

/**
 * Evaluates the 8 inner (`0.7 * radiusM`) and optional 8 outer (`radiusM - 1e-4`) rim heights
 * for heightfield capsule contact clearance via WASM `evalRimClearance` (with TS fallback).
 */
export function evalRimClearanceSample(
  innerHeights: ArrayLike<number>,
  outerHeights: ArrayLike<number> | null,
  h0: number,
  cH: number,
  radiusM: number,
  gradSq: number,
  initialClearance: number,
  initialNs = 0,
  initialNu = 0,
  initialNh = 1,
): RimClearanceResult {
  const r = radiusM * 0.7;
  const rOuter = Math.max(0, radiusM - 1e-4);
  const hasOuter = outerHeights !== null && rOuter > r;
  const rt = getCapsuleWasmRuntime();
  if (rt) {
    const rimZ = rt.rimZ;
    for (let i = 0; i < 8; i++) {
      rimZ[i] = innerHeights[i] ?? h0;
      if (hasOuter) rimZ[8 + i] = outerHeights[i] ?? h0;
    }
    const clrOut = rt.clrOut;
    clrOut[0] = initialClearance;
    clrOut[1] = initialNs;
    clrOut[2] = initialNu;
    clrOut[3] = initialNh;
    rt.exports.evalRimClearance(h0, cH, radiusM, gradSq, hasOuter ? 1 : 0);
    const hasUphillRim = (clrOut[6] ?? 0) !== 0;
    const outerTriggered = (clrOut[9] ?? 0) !== 0;
    return {
      clearance: clrOut[0] ?? initialClearance,
      ns: clrOut[1] ?? initialNs,
      nu: clrOut[2] ?? initialNu,
      nh: clrOut[3] ?? initialNh,
      hasUphillRim,
      bestUphillOx: hasUphillRim ? (clrOut[4] ?? 0) : 0,
      bestUphillOy: hasUphillRim ? (clrOut[5] ?? 0) : 0,
      outerTriggered,
      outerDirS: outerTriggered ? (clrOut[7] ?? 0) : 0,
      outerDirU: outerTriggered ? (clrOut[8] ?? 0) : 0,
    };
  }

  let clearance = initialClearance;
  let ns = initialNs;
  let nu = initialNu;
  let nh = initialNh;
  const rSq = radiusM * radiusM;
  const consider = (dx: number, dy: number, z: number): void => {
    const d2 = dx * dx + dy * dy;
    if (d2 > rSq + 1e-12) return;
    if (z >= cH) {
      if (d2 <= 1e-12) return;
      const d = Math.sqrt(d2);
      const clr = d - radiusM;
      if (clr < clearance) {
        clearance = clr;
        ns = -dx / d;
        nu = -dy / d;
        nh = 0;
      }
      return;
    }
    const dz = cH - z;
    const dist = Math.sqrt(d2 + dz * dz);
    const clr = dist - radiusM;
    if (clr < clearance) {
      clearance = clr;
      const inv = dist > 1e-12 ? 1 / dist : 1;
      ns = -dx * inv;
      nu = -dy * inv;
      nh = dz * inv;
    }
  };

  let hasUphillRim = false;
  let bestUphillOx = 0;
  let bestUphillOy = 0;
  let outerTriggered = false;
  let outerDirS = 0;
  let outerDirU = 0;
  let outerMaxZ = h0;
  for (let i = 0; i < 8; i++) {
    const dir = RIM_DIRS_TS[i] as readonly [number, number];
    const ox = dir[0] * r;
    const oy = dir[1] * r;
    const hr = innerHeights[i] ?? h0;
    const prevClr = clearance;
    consider(ox, oy, hr);
    if (hr > h0 + 1e-4 && clearance <= prevClr) {
      bestUphillOx = ox;
      bestUphillOy = oy;
      hasUphillRim = true;
    }
    if (hasOuter) {
      const ohr = outerHeights[i] ?? h0;
      const prevOuter = clearance;
      consider(dir[0] * rOuter, dir[1] * rOuter, ohr);
      if ((clearance < prevOuter || (gradSq <= 1e-4 && ohr > h0 + 1e-4)) && ohr > outerMaxZ) {
        outerMaxZ = ohr;
        outerDirS = dir[0];
        outerDirU = dir[1];
        outerTriggered = true;
      }
    }
  }
  return {
    clearance,
    ns,
    nu,
    nh,
    hasUphillRim,
    bestUphillOx,
    bestUphillOy,
    outerTriggered,
    outerDirS,
    outerDirU,
  };
}
