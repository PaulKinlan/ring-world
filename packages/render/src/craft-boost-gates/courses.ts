// Deterministic valley slalom boost-gate course layout and zero-allocation GPU packing
// for CraftBoostGatesPass (`?flags=craft-boost-gates`, docs/tasks/feat-craft-boost-gates.md).
import {
  absS,
  deltaPosS,
  floorMod,
  fromAbsS,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { cylinderCamRelPos } from '../wgsl/index.ts';
import {
  GATES_WASM_MAX_PACK_CHUNK,
  GATES_WASM_MAX_TRIG_ARG,
  type GatesWasmRuntime,
  getGatesWasmRuntime,
} from './wasm/runtime.ts';

/** Canonical URL flag gating airborne boost gates (`?flags=craft-boost-gates`). */
export const CRAFT_BOOST_GATES_FLAG = 'craft-boost-gates';

/** Runs after clouds (`310`) and signal cairns (`328`), strictly before resolve (`800`). */
export const CRAFT_BOOST_GATES_PASS_ORDER = PASS_ORDER.clouds + 22;

/** Maximum boost gates packed into the uniform array per draw. */
export const MAX_VISIBLE_GATES = 24;

/** Minimum / maximum gates in a generated valley slalom course. */
export const GATE_COURSE_MIN_GATES = 8;
export const GATE_COURSE_MAX_GATES = 12;

/** Visibility horizon (metres) for airborne boost gates. */
export const BOOST_GATE_MAX_DISTANCE_M = 45_000;

/** WCAG 2.2 SC 2.3.1 pulse ceiling (`<= 0.4 Hz << 3 Hz`). */
export const BOOST_GATE_WCAG_PULSE_HZ = 0.4;

export const BOOST_GATES_HEADER_VEC4S = 4;
export const BOOST_GATES_ITEM_VEC4S = 2;
export const BOOST_GATES_UNIFORM_VEC4S =
  BOOST_GATES_HEADER_VEC4S + MAX_VISIBLE_GATES * BOOST_GATES_ITEM_VEC4S; // 52
export const BOOST_GATES_UNIFORM_FLOATS = BOOST_GATES_UNIFORM_VEC4S * 4; // 208
export const BOOST_GATES_UNIFORM_BYTES = BOOST_GATES_UNIFORM_FLOATS * 4; // 832 B

export type BoostGateState = 'upcoming' | 'next' | 'cleared';

export interface BoostGateSpec {
  readonly id: number;
  readonly pos: RingPos;
  readonly radiusM: number;
  /** Unit tangent direction `(fwdS, fwdU)` along the course in local cylinder space. */
  readonly fwdS: number;
  readonly fwdU: number;
  readonly state: BoostGateState;
}

export interface BoostGateRenderInput {
  readonly id?: number;
  readonly pos: RingPos;
  readonly radiusM?: number;
  readonly fwdS?: number;
  readonly fwdU?: number;
  readonly state?: BoostGateState;
}

export interface BoostGatePackScratch {
  readonly relX: Float32Array;
  readonly relY: Float32Array;
  readonly relZ: Float32Array;
  readonly dist: Float32Array;
  readonly stateCode: Uint8Array;
  readonly fwdS: Float32Array;
  readonly fwdU: Float32Array;
  readonly radiusM: Float32Array;
  readonly order: Uint16Array;
}

export interface PackedBoostGatesResult {
  instanceCount: number;
}

function clampFinite(value: number | undefined, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(lo, Math.min(hi, value));
}

function safeUnit2(x: number, y: number): [number, number] {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return [1, 0];
  const lenSq = x * x + y * y;
  if (!(lenSq > 1e-10) || !Number.isFinite(lenSq)) return [1, 0];
  const inv = 1 / Math.sqrt(lenSq);
  return [x * inv, y * inv];
}

function stateToCode(state: BoostGateState | undefined): number {
  if (state === 'next') return 1;
  if (state === 'cleared') return 2;
  return 0;
}

/** Deterministic SplitMix32-style uint32 mixer used for pure-TS valley course placement. */
function nextCourseRand01(state: { value: number }): number {
  let z = (state.value + 0x9e37_79b9) | 0;
  state.value = z;
  z = Math.imul(z ^ (z >>> 16), 0x85eb_ca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2_ae35);
  const u32 = (z ^ (z >>> 16)) >>> 0;
  return u32 / 4_294_967_296;
}

function mixCourseSeed(seed: bigint | undefined, originS: number, seedOffset: number): number {
  const lo = typeof seed === 'bigint' ? Number(BigInt.asUintN(32, seed)) : 0x517c_c1b7;
  const hi = typeof seed === 'bigint' ? Number(BigInt.asUintN(32, seed >> 32n)) : 0x9e37_79b9;
  const sectorBucket = Math.floor(floorMod(originS, 1e9) / 250) | 0;
  return (lo ^ Math.imul(hi | 1, 0x27d4_eb2d) ^ sectorBucket ^ (seedOffset | 0)) >>> 0;
}

/**
 * Deterministically generates 8–12 slalom airborne boost gates starting ahead of `(originS, originU)`
 * with terrain + water altitude clearance and smooth course-aligned forward tangents.
 */
export function generateValleyBoostCourse(
  spec: Readonly<RingSpec> | null | undefined,
  originS: number,
  originU: number,
  elevationAt?: (absSM: number, uM: number) => number,
  seedOffset = 0,
): readonly BoostGateSpec[] {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return [];
  const circM =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM >= 100 ? spec.circumferenceM : 1e6;
  const widthM = Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM : 4000;
  const rt = getGatesWasmRuntime();
  if (rt) {
    const seedLo =
      (typeof spec.seed === 'bigint' ? Number(BigInt.asUintN(32, spec.seed)) : 0x517c_c1b7) | 0;
    const seedHi =
      (typeof spec.seed === 'bigint' ? Number(BigInt.asUintN(32, spec.seed >> 32n)) : 0x9e37_79b9) |
      0;
    const safeOffset = (Number.isFinite(seedOffset) ? seedOffset : 0) | 0;
    const count = rt.exports.planCourseLayout(
      seedLo,
      seedHi,
      circM,
      widthM,
      originS,
      originU,
      safeOffset,
    );
    if (typeof elevationAt === 'function') {
      for (let i = 0; i < count; i++) {
        try {
          const sampled = elevationAt(rt.cRawS[i] ?? 0, rt.cRawU[i] ?? 0);
          if (Number.isFinite(sampled)) rt.cGroundH[i] = sampled;
        } catch {
          rt.cGroundH[i] = 0;
        }
      }
    }
    rt.exports.finalizeCourseGates(count, circM);
    const gates: BoostGateSpec[] = new Array(count);
    for (let i = 0; i < count; i++) {
      gates[i] = {
        id: i,
        pos: {
          ts0: rt.cOutTs0[i] ?? 0,
          s: rt.cOutS[i] ?? 0,
          u: rt.cRawU[i] ?? 0,
          h: rt.cOutH[i] ?? 0,
        },
        radiusM: rt.cRadius[i] ?? 18,
        fwdS: rt.cOutFwdS[i] ?? 1,
        fwdU: rt.cOutFwdU[i] ?? 0,
        state: i === 0 ? 'next' : 'upcoming',
      };
    }
    return gates;
  }
  const waterM = 0;
  const halfRimSafe = Math.max(0, widthM * 0.42);
  const safeOriginS = Number.isFinite(originS) ? floorMod(originS, circM) : 0;
  const safeOriginU = clampFinite(originU, -halfRimSafe, halfRimSafe, 0);

  const prng = {
    value: mixCourseSeed(spec.seed, safeOriginS, Number.isFinite(seedOffset) ? seedOffset : 0),
  };
  const span = GATE_COURSE_MAX_GATES - GATE_COURSE_MIN_GATES + 1;
  const count =
    GATE_COURSE_MIN_GATES + Math.min(span - 1, Math.floor(nextCourseRand01(prng) * span));

  const slalomAmp = Math.min(halfRimSafe * 0.65, 520 + nextCourseRand01(prng) * 420);
  const slalomDir = nextCourseRand01(prng) < 0.5 ? -1 : 1;
  const rawS: number[] = [];
  const rawU: number[] = [];
  const rawH: number[] = [];
  const rawR: number[] = [];

  let cursorS = safeOriginS + 140;
  for (let i = 0; i < count; i++) {
    const stepS = 165 + nextCourseRand01(prng) * 115;
    if (i > 0) cursorS += stepS;
    const sWrapped = floorMod(cursorS, circM);
    const wavePhase = ((i + 0.5) / count) * Math.PI * 2.5;
    const uOffset =
      slalomDir * Math.sin(wavePhase) * slalomAmp + (nextCourseRand01(prng) - 0.5) * 90;
    const uClamped = Math.max(-halfRimSafe, Math.min(halfRimSafe, safeOriginU * 0.35 + uOffset));

    let groundH = waterM;
    if (typeof elevationAt === 'function') {
      try {
        const sampled = elevationAt(sWrapped, uClamped);
        if (Number.isFinite(sampled)) groundH = sampled;
      } catch {
        groundH = waterM;
      }
    }
    const baseSurfaceH = Math.max(groundH, waterM);
    const clearanceM = 34 + nextCourseRand01(prng) * 42 + (i % 2 === 1 ? 14 : 0);
    const gateH = baseSurfaceH + clearanceM;
    const radiusM = 16 + nextCourseRand01(prng) * 6;

    rawS.push(sWrapped);
    rawU.push(uClamped);
    rawH.push(gateH);
    rawR.push(radiusM);
  }

  const originPos: RingPos = fromAbsS(0, circM, 0, 0);
  const gates: BoostGateSpec[] = [];
  for (let i = 0; i < count; i++) {
    const sCur = rawS[i] as number;
    const uCur = rawU[i] as number;
    const hCur = rawH[i] as number;
    const pos = fromAbsS(sCur, circM, uCur, hCur);
    let dsTan = 1;
    let duTan = 0;
    if (i + 1 < count) {
      const nextPos = fromAbsS(
        rawS[i + 1] as number,
        circM,
        rawU[i + 1] as number,
        rawH[i + 1] as number,
      );
      dsTan = deltaPosS(pos, nextPos, circM);
      duTan = (rawU[i + 1] as number) - uCur;
    } else if (i > 0) {
      const prevPos = fromAbsS(
        rawS[i - 1] as number,
        circM,
        rawU[i - 1] as number,
        rawH[i - 1] as number,
      );
      dsTan = deltaPosS(prevPos, pos, circM);
      duTan = uCur - (rawU[i - 1] as number);
    } else {
      const curAbs = absS(pos) - absS(originPos);
      dsTan = Number.isFinite(curAbs) ? 1 : 1;
    }
    const [fwdS, fwdU] = safeUnit2(dsTan, duTan);
    gates.push({
      id: i,
      pos,
      radiusM: rawR[i] as number,
      fwdS,
      fwdU,
      state: i === 0 ? 'next' : 'upcoming',
    });
  }
  return gates;
}

export function createBoostGatePackScratch(): BoostGatePackScratch {
  const n = MAX_VISIBLE_GATES;
  return {
    relX: new Float32Array(n),
    relY: new Float32Array(n),
    relZ: new Float32Array(n),
    dist: new Float32Array(n),
    stateCode: new Uint8Array(n),
    fwdS: new Float32Array(n),
    fwdU: new Float32Array(n),
    radiusM: new Float32Array(n),
    order: new Uint16Array(n),
  };
}

function writeNormBasis(
  x: number,
  y: number,
  z: number,
  fx: number,
  fy: number,
  fz: number,
  out: Float32Array,
  offset: number,
  wVal: number,
): void {
  const len = Math.hypot(x, y, z);
  const ok = Number.isFinite(len) && len > 1e-6;
  const inv = ok ? 1 / len : 0;
  out[offset] = ok ? x * inv : fx;
  out[offset + 1] = ok ? y * inv : fy;
  out[offset + 2] = ok ? z * inv : fz;
  out[offset + 3] = Number.isFinite(wVal) ? wVal : 0;
}

function loadPackChunkIntoWasm(
  rt: GatesWasmRuntime,
  gates: readonly BoostGateRenderInput[],
  start: number,
  chunkLen: number,
): number {
  const { inTs0, inS, inU, inH, inFwdS, inFwdU, inRad, inState } = rt;
  let n = 0;
  for (let i = 0; i < chunkLen; i++) {
    const g = gates[start + i];
    if (!g?.pos) continue;
    inTs0[n] = g.pos.ts0;
    inS[n] = g.pos.s;
    inU[n] = g.pos.u;
    inH[n] = g.pos.h;
    inFwdS[n] = g.fwdS ?? 1;
    inFwdU[n] = g.fwdU ?? 0;
    inRad[n] = g.radiusM ?? Number.NaN;
    inState[n] = stateToCode(g.state);
    n++;
  }
  return n;
}

function packBoostGatesWasm(
  rt: GatesWasmRuntime,
  outUniforms: Float32Array,
  camPos: Readonly<RingPos>,
  circM: number,
  radiusM: number,
  camU: number,
  camH: number,
  safeYaw: number,
  safePitch: number,
  safeTime: number,
  sunDirLocal: readonly [number, number, number],
  safeSky: number,
  reducedMotion: boolean,
  gates: readonly BoostGateRenderInput[],
  outResult: PackedBoostGatesResult,
): PackedBoostGatesResult {
  const total = gates.length;
  if (total === 0) {
    outResult.instanceCount = 0;
    return outResult;
  }
  const sunX = sunDirLocal?.[0] ?? 0;
  const sunY = sunDirLocal?.[1] ?? 0;
  const sunZ = sunDirLocal?.[2] ?? 1;
  const redFlag = reducedMotion ? 1 : 0;
  let count: number;
  if (total <= MAX_VISIBLE_GATES) {
    const validLen = loadPackChunkIntoWasm(rt, gates, 0, total);
    count =
      validLen > 0
        ? rt.exports.packVisibleGates(
            validLen,
            camPos.ts0,
            camPos.s,
            camU,
            camH,
            circM,
            radiusM,
            safeYaw,
            safePitch,
            safeTime,
            sunX,
            sunY,
            sunZ,
            safeSky,
            redFlag,
          )
        : 0;
  } else {
    let curCount = 0;
    let offset = 0;
    let step = MAX_VISIBLE_GATES;
    while (offset < total && curCount < MAX_VISIBLE_GATES) {
      const len = Math.min(step, total - offset);
      const validLen = loadPackChunkIntoWasm(rt, gates, offset, len);
      if (validLen > 0) {
        curCount = rt.exports.filterPackChunk(
          validLen,
          curCount,
          camPos.ts0,
          camPos.s,
          camU,
          camH,
          circM,
          radiusM,
        );
      }
      offset += len;
      step = GATES_WASM_MAX_PACK_CHUNK;
    }
    count =
      curCount > 0
        ? rt.exports.finalizePackUniforms(
            curCount,
            safeYaw,
            safePitch,
            safeTime,
            sunX,
            sunY,
            sunZ,
            safeSky,
            redFlag,
          )
        : 0;
  }
  if (count <= 0) {
    outResult.instanceCount = 0;
    return outResult;
  }
  const src = rt.outUniforms;
  const copyLen = Math.min(
    BOOST_GATES_HEADER_VEC4S * 4 + count * BOOST_GATES_ITEM_VEC4S * 4,
    outUniforms.length,
  );
  if (copyLen === BOOST_GATES_UNIFORM_FLOATS && outUniforms.length >= BOOST_GATES_UNIFORM_FLOATS) {
    outUniforms.set(src);
  } else {
    for (let i = 0; i < copyLen; i++) {
      outUniforms[i] = src[i] as number;
    }
  }
  outResult.instanceCount = count;
  return outResult;
}

/**
 * Filters, wraps across the `s = 0` seam via `deltaPosS` + `cylinderCamRelPos`, sorts back-to-front,
 * and packs up to `MAX_VISIBLE_GATES` boost gates into `outUniforms` with zero heap allocations.
 */
export function packBoostGatesInto(
  outUniforms: Float32Array,
  scratch: BoostGatePackScratch,
  ring: Readonly<RingSpec>,
  camPos: Readonly<RingPos>,
  yaw: number,
  pitch: number,
  timeS: number,
  sunDirLocal: readonly [number, number, number],
  skyLight: number,
  reducedMotion: boolean,
  gates: readonly BoostGateRenderInput[],
  outResult: PackedBoostGatesResult,
): PackedBoostGatesResult {
  if (!outUniforms || !scratch || !ring || !camPos || !Array.isArray(gates)) {
    outResult.instanceCount = 0;
    return outResult;
  }

  const safeYaw = Number.isFinite(yaw) ? yaw : 0;
  const safePitch = Number.isFinite(pitch) ? pitch : 0;
  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const safeSky = clampFinite(skyLight, 0, 1, 0.5);
  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1e6;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 1e5;
  const camH = Number.isFinite(camPos.h) ? camPos.h : 0;
  const camU = Number.isFinite(camPos.u) ? camPos.u : 0;

  const rt = getGatesWasmRuntime();
  if (
    rt &&
    Math.abs(safeYaw) < GATES_WASM_MAX_TRIG_ARG &&
    Math.abs(safePitch) < GATES_WASM_MAX_TRIG_ARG
  ) {
    return packBoostGatesWasm(
      rt,
      outUniforms,
      camPos,
      circM,
      radiusM,
      camU,
      camH,
      safeYaw,
      safePitch,
      safeTime,
      sunDirLocal,
      safeSky,
      reducedMotion,
      gates,
      outResult,
    );
  }

  let count = 0;
  for (let i = 0; i < gates.length && count < MAX_VISIBLE_GATES; i++) {
    const g = gates[i];
    if (!g?.pos) continue;
    const ds = deltaPosS(camPos, g.pos, circM);
    const gateU = Number.isFinite(g.pos.u) ? g.pos.u : 0;
    const du = gateU - camU;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;

    const gateH = Number.isFinite(g.pos.h) ? g.pos.h : camH;
    const dh = gateH - camH;
    const distSq = ds * ds + du * du + dh * dh;
    if (
      !Number.isFinite(distSq) ||
      distSq > BOOST_GATE_MAX_DISTANCE_M * BOOST_GATE_MAX_DISTANCE_M
    ) {
      continue;
    }

    const [rx, ry, rz] = cylinderCamRelPos(ds, du, gateH, camH, radiusM);
    if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rz)) continue;
    const dist = Math.sqrt(distSq);
    const [fs, fu] = safeUnit2(g.fwdS ?? 1, g.fwdU ?? 0);
    const gateRad = clampFinite(g.radiusM, 4, 80, 18);

    scratch.relX[count] = rx;
    scratch.relY[count] = ry;
    scratch.relZ[count] = rz;
    scratch.dist[count] = dist;
    scratch.stateCode[count] = stateToCode(g.state);
    scratch.fwdS[count] = fs;
    scratch.fwdU[count] = fu;
    scratch.radiusM[count] = gateRad;
    scratch.order[count] = count;
    count++;
  }

  if (count === 0) {
    outResult.instanceCount = 0;
    return outResult;
  }

  // Back-to-front insertion sort on pre-allocated index array (<= 24 items, zero alloc).
  for (let i = 1; i < count; i++) {
    const cur = scratch.order[i] as number;
    const curDist = scratch.dist[cur] as number;
    let j = i - 1;
    while (j >= 0 && (scratch.dist[scratch.order[j] as number] as number) < curDist) {
      scratch.order[j + 1] = scratch.order[j] as number;
      j--;
    }
    scratch.order[j + 1] = cur;
  }

  const cosY = Math.cos(safeYaw);
  const sinY = Math.sin(safeYaw);
  const cosP = Math.cos(safePitch);
  const sinP = Math.sin(safePitch);
  writeNormBasis(-sinY, cosY, 0, 0, 1, 0, outUniforms, 0, safeTime);
  writeNormBasis(-sinP * cosY, -sinP * sinY, cosP, 0, 0, 1, outUniforms, 4, reducedMotion ? 1 : 0);
  writeNormBasis(
    sunDirLocal?.[0] ?? 0,
    sunDirLocal?.[1] ?? 0,
    sunDirLocal?.[2] ?? 1,
    0,
    0,
    1,
    outUniforms,
    8,
    safeSky,
  );
  outUniforms[12] = BOOST_GATE_WCAG_PULSE_HZ;
  outUniforms[13] = BOOST_GATE_MAX_DISTANCE_M;
  outUniforms[14] = count;
  outUniforms[15] = 0;

  let base = BOOST_GATES_HEADER_VEC4S * 4;
  for (let i = 0; i < count; i++) {
    const idx = scratch.order[i] as number;
    outUniforms[base] = scratch.relX[idx] as number;
    outUniforms[base + 1] = scratch.relY[idx] as number;
    outUniforms[base + 2] = scratch.relZ[idx] as number;
    outUniforms[base + 3] = scratch.stateCode[idx] as number;
    outUniforms[base + 4] = scratch.fwdS[idx] as number;
    outUniforms[base + 5] = scratch.fwdU[idx] as number;
    outUniforms[base + 6] = scratch.radiusM[idx] as number;
    outUniforms[base + 7] = scratch.dist[idx] as number;
    base += BOOST_GATES_ITEM_VEC4S * 4;
  }

  outResult.instanceCount = count;
  return outResult;
}
