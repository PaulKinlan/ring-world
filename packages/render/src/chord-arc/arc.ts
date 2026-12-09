// Pure CPU math & zero-allocation packing for the 3D Ringworld Chord-Drive Ballistic Arc Pass
// (`?flags=chord-arc`, order 348, Lens 2 #4a). Zero GPU API dependencies.
import { deltaPosS, PASS_ORDER, type RingPos, type RingSpec } from '@arcward/core';
import { cylinderCamRelPos, cylinderRotateNormal } from '../wgsl/cylinder.ts';
import { CHORD_ARC_WASM_MAX_BATCH, getChordArcWasmRuntime } from './wasm/runtime.ts';

export const CHORD_ARC_FLAG = 'chord-arc';
export const CHORD_ARC_PASS_ORDER = PASS_ORDER.clouds + 38; // 348, < PASS_ORDER.resolve (800)

export const CHORD_ARC_MAX_POINTS = 64;
export const CHORD_ARC_MAX_SEGMENTS = CHORD_ARC_MAX_POINTS - 1;
export const CHORD_ARC_MAX_INSTANCES = CHORD_ARC_MAX_SEGMENTS + 2; // 63 ribbon segments + 1 apex + 1 target ring

export const CHORD_ARC_UNIFORM_FLOATS = 16; // 4 x vec4<f32> = 64 bytes
export const CHORD_ARC_UNIFORM_BYTES = CHORD_ARC_UNIFORM_FLOATS * 4;
export const CHORD_ARC_INSTANCE_FLOATS = 12; // 3 x vec4<f32> = 48 bytes
export const CHORD_ARC_STORAGE_FLOATS = CHORD_ARC_MAX_INSTANCES * CHORD_ARC_INSTANCE_FLOATS;
export const CHORD_ARC_STORAGE_BYTES = CHORD_ARC_STORAGE_FLOATS * 4;

/** Calm pulse frequency for directional arc dashes (WCAG 2.2 SC 2.3.1: <= 0.35 Hz). */
export const CHORD_ARC_PULSE_HZ = 0.28;

const WASM_MIN_CIRCUMFERENCE_M = 1e-290;
const WASM_MAX_TRIG_ANGLE = 1e9;

export type ChordArcPhase = 'preview' | 'pulse-climb' | 'ballistic-coast' | 'reentry-flare';

export interface ChordArcPointInput {
  readonly pos: RingPos;
  readonly tNorm: number;
  readonly effectiveG?: number;
}

export interface ChordArcStateInput {
  readonly points: readonly ChordArcPointInput[];
  readonly apexPos?: RingPos | null;
  readonly targetPos?: RingPos | null;
  readonly airTopM?: number;
  readonly apexAltM?: number;
  readonly progressNorm?: number;
  readonly phase?: ChordArcPhase;
  readonly intensity?: number;
}

/** SoA typed-array trajectory input for zero-object batch chord-arc packing. */
export interface ChordArcSoAInput {
  readonly count?: number;
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly tNorm: Float64Array;
  readonly effectiveG: Float64Array;
  readonly apexPos?: RingPos | null;
  readonly targetPos?: RingPos | null;
  readonly airTopM?: number;
  readonly apexAltM?: number;
  readonly progressNorm?: number;
  readonly phase?: ChordArcPhase;
  readonly intensity?: number;
}

export type ChordArcSkipReason = 'ok' | 'empty' | 'invalid';

export interface ChordArcPackResult {
  readonly instances: number;
  readonly segments: number;
  readonly hasApex: boolean;
  readonly hasTarget: boolean;
  readonly apexAboveAir: boolean;
  readonly reason: ChordArcSkipReason;
}

/** SoA input buffers for batch cancellation-free cylinder-space frame evaluation. */
export interface ChordArcCylinderFrameInput {
  readonly ds: Float64Array;
  readonly du: Float64Array;
  readonly h: Float64Array;
  readonly nx: Float64Array;
  readonly ny: Float64Array;
  readonly nz: Float64Array;
}

/** SoA output buffers for batch cancellation-free cylinder-space frame evaluation. */
export interface ChordArcCylinderFrameOutput {
  readonly camRelX: Float64Array;
  readonly camRelY: Float64Array;
  readonly camRelZ: Float64Array;
  readonly rotNx: Float64Array;
  readonly rotNy: Float64Array;
  readonly rotNz: Float64Array;
}

const PHASE_IDS: Readonly<Record<ChordArcPhase, number>> = {
  preview: 0,
  'pulse-climb': 1,
  'ballistic-coast': 2,
  'reentry-flare': 3,
};

function isValidPos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(Math.max(v, lo), hi);
}

function safePhaseId(phase: ChordArcPhase | undefined): number {
  if (!phase) return 0;
  return Object.hasOwn(PHASE_IDS, phase) ? PHASE_IDS[phase] : 0;
}

function emptyResult(reason: ChordArcSkipReason): ChordArcPackResult {
  return {
    instances: 0,
    segments: 0,
    hasApex: false,
    hasTarget: false,
    apexAboveAir: false,
    reason,
  };
}

// Reusable scratch buffers so `packChordArcIntoTs` allocates zero objects per frame.
const scratchDs = new Float64Array(CHORD_ARC_MAX_POINTS);
const scratchDu = new Float64Array(CHORD_ARC_MAX_POINTS);
const scratchH = new Float64Array(CHORD_ARC_MAX_POINTS);
const scratchT = new Float64Array(CHORD_ARC_MAX_POINTS);
const scratchG = new Float64Array(CHORD_ARC_MAX_POINTS);

/** Pure-TS reference implementation of `packChordArcInto` (retained for fallback and parity). */
export function packChordArcIntoTs(
  uniforms: Float32Array,
  storage: Float32Array,
  arc: ChordArcStateInput | null | undefined,
  ring: RingSpec | null | undefined,
  view: RingPos | null | undefined,
  timeS: number,
  reducedMotion: boolean,
): ChordArcPackResult {
  if (
    !ring ||
    !Number.isFinite(ring.radiusM) ||
    ring.radiusM <= 0 ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !isValidPos(view) ||
    uniforms.length < CHORD_ARC_UNIFORM_FLOATS ||
    storage.length < CHORD_ARC_STORAGE_FLOATS
  ) {
    return emptyResult('invalid');
  }

  if (!arc || !Array.isArray(arc.points) || arc.points.length < 2) {
    return emptyResult('empty');
  }

  const intensity = clamp(arc.intensity ?? 1, 0, 2);
  if (intensity <= 0.01) {
    return emptyResult('empty');
  }

  const srcLen = arc.points.length;
  let validCount = 0;
  let maxSampleH = -Infinity;
  let apexIdx = -1;

  // Downsample uniformly if caller supplies more than CHORD_ARC_MAX_POINTS while keeping both ends.
  const limit = Math.min(srcLen, CHORD_ARC_MAX_POINTS);
  for (let k = 0; k < limit; k++) {
    const srcIdx =
      srcLen <= CHORD_ARC_MAX_POINTS
        ? k
        : Math.min(srcLen - 1, Math.round((k / (limit - 1)) * (srcLen - 1)));
    const pt = arc.points[srcIdx];
    if (!pt || !isValidPos(pt.pos)) continue;

    const ds = deltaPosS(view, pt.pos, ring.circumferenceM);
    const du = pt.pos.u - view.u;
    const h = pt.pos.h;
    if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(h)) continue;

    scratchDs[validCount] = ds;
    scratchDu[validCount] = du;
    scratchH[validCount] = h;
    scratchT[validCount] = clamp(
      Number.isFinite(pt.tNorm) ? pt.tNorm : k / Math.max(limit - 1, 1),
      0,
      1,
    );
    scratchG[validCount] = clamp(pt.effectiveG ?? 0.5, 0, 4);
    if (h > maxSampleH) {
      maxSampleH = h;
      apexIdx = validCount;
    }
    validCount++;
  }

  return finishPackTs(
    uniforms,
    storage,
    validCount,
    maxSampleH,
    apexIdx,
    arc,
    intensity,
    ring,
    view,
    timeS,
    reducedMotion,
  );
}

function finishPackTs(
  uniforms: Float32Array,
  storage: Float32Array,
  validCount: number,
  maxSampleH: number,
  apexIdx: number,
  arc: Pick<
    ChordArcStateInput,
    'apexPos' | 'targetPos' | 'airTopM' | 'apexAltM' | 'progressNorm' | 'phase'
  >,
  intensity: number,
  ring: RingSpec,
  view: RingPos,
  timeS: number,
  reducedMotion: boolean,
): ChordArcPackResult {
  if (validCount < 2) {
    return emptyResult('empty');
  }

  const airTopM =
    Number.isFinite(arc.airTopM) && (arc.airTopM ?? 0) > 0 ? (arc.airTopM ?? 0) : 120_000;
  const progressNorm = clamp(arc.progressNorm ?? 0, 0, 1);
  const phaseId = safePhaseId(arc.phase);

  // Measure approximate arc span to pick readable ribbon thickness and pulse density.
  let approxSpanM = 0;
  for (let i = 0; i < validCount - 1; i++) {
    const dds = (scratchDs[i + 1] ?? 0) - (scratchDs[i] ?? 0);
    const ddu = (scratchDu[i + 1] ?? 0) - (scratchDu[i] ?? 0);
    const dh = (scratchH[i + 1] ?? 0) - (scratchH[i] ?? 0);
    approxSpanM += Math.hypot(dds, ddu, dh);
  }
  const baseRibbonWidthM = clamp(approxSpanM * 0.0028, 3.5, 1800);
  const dashCount = clamp(Math.round(12 + Math.log10(Math.max(approxSpanM, 1000)) * 2.4), 12, 28);

  let instCount = 0;
  let segCount = 0;

  // Mode 0: contiguous 3D ribbon segments connecting sample[i] -> sample[i+1].
  for (let i = 0; i < validCount - 1 && instCount < CHORD_ARC_MAX_SEGMENTS; i++) {
    const ds0 = scratchDs[i] ?? 0;
    const du0 = scratchDu[i] ?? 0;
    const h0 = scratchH[i] ?? 0;
    const t0 = scratchT[i] ?? 0;
    const ds1 = scratchDs[i + 1] ?? 0;
    const du1 = scratchDu[i + 1] ?? 0;
    const h1 = scratchH[i + 1] ?? 0;
    const t1 = scratchT[i + 1] ?? 1;
    const segLen = Math.hypot(ds1 - ds0, du1 - du0, h1 - h0);
    if (!Number.isFinite(segLen) || segLen < 1e-3) continue;

    const avgG = 0.5 * ((scratchG[i] ?? 0.5) + (scratchG[i + 1] ?? 0.5));
    const off = instCount * CHORD_ARC_INSTANCE_FLOATS;
    storage[off + 0] = ds0;
    storage[off + 1] = du0;
    storage[off + 2] = h0;
    storage[off + 3] = t0;
    storage[off + 4] = ds1;
    storage[off + 5] = du1;
    storage[off + 6] = h1;
    storage[off + 7] = t1;
    storage[off + 8] = 0; // mode = 0 (ribbon segment)
    storage[off + 9] = baseRibbonWidthM;
    storage[off + 10] = avgG;
    storage[off + 11] = 1.0;
    instCount++;
    segCount++;
  }

  if (segCount === 0) {
    return emptyResult('empty');
  }

  // Mode 1: altitude apex beacon (explicit apexPos or highest valid sample along the arc).
  let hasApex = false;
  let apexDs = 0;
  let apexDu = 0;
  let apexH = maxSampleH;
  if (isValidPos(arc.apexPos)) {
    const ds = deltaPosS(view, arc.apexPos, ring.circumferenceM);
    const du = arc.apexPos.u - view.u;
    if (Number.isFinite(ds) && Number.isFinite(du)) {
      apexDs = ds;
      apexDu = du;
      apexH = arc.apexPos.h;
      hasApex = true;
    }
  } else if (apexIdx >= 0) {
    apexDs = scratchDs[apexIdx] ?? 0;
    apexDu = scratchDu[apexIdx] ?? 0;
    apexH = scratchH[apexIdx] ?? 0;
    hasApex = true;
  }

  const apexAltM = Number.isFinite(arc.apexAltM) ? (arc.apexAltM ?? apexH) : apexH;
  const apexAboveAir = apexAltM > airTopM;

  if (hasApex && instCount < CHORD_ARC_MAX_INSTANCES) {
    const beaconRadiusM = clamp(baseRibbonWidthM * 3.2, 12, 4500);
    const off = instCount * CHORD_ARC_INSTANCE_FLOATS;
    storage[off + 0] = apexDs;
    storage[off + 1] = apexDu;
    storage[off + 2] = apexH;
    storage[off + 3] = 0.5;
    storage[off + 4] = beaconRadiusM;
    storage[off + 5] = apexAboveAir ? 1.0 : 0.0;
    storage[off + 6] = 0;
    storage[off + 7] = 0;
    storage[off + 8] = 1; // mode = 1 (apex marker)
    storage[off + 9] = beaconRadiusM;
    storage[off + 10] = 0;
    storage[off + 11] = 1.0;
    instCount++;
  }

  // Mode 2: landing target ring anchored on targetPos (or final valid sample).
  let hasTarget = false;
  let targetDs = scratchDs[validCount - 1] ?? 0;
  let targetDu = scratchDu[validCount - 1] ?? 0;
  let targetH = scratchH[validCount - 1] ?? 0;
  if (isValidPos(arc.targetPos)) {
    const ds = deltaPosS(view, arc.targetPos, ring.circumferenceM);
    const du = arc.targetPos.u - view.u;
    if (Number.isFinite(ds) && Number.isFinite(du)) {
      targetDs = ds;
      targetDu = du;
      targetH = arc.targetPos.h;
      hasTarget = true;
    }
  } else {
    hasTarget = true;
  }

  if (hasTarget && instCount < CHORD_ARC_MAX_INSTANCES) {
    const ringRadiusM = clamp(baseRibbonWidthM * 5.0, 20, 6000);
    const off = instCount * CHORD_ARC_INSTANCE_FLOATS;
    storage[off + 0] = targetDs;
    storage[off + 1] = targetDu;
    storage[off + 2] = targetH;
    storage[off + 3] = 1.0;
    storage[off + 4] = ringRadiusM;
    storage[off + 5] = 0;
    storage[off + 6] = 0;
    storage[off + 7] = 0;
    storage[off + 8] = 2; // mode = 2 (landing target ring)
    storage[off + 9] = ringRadiusM;
    storage[off + 10] = 1.0;
    storage[off + 11] = 1.0;
    instCount++;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  uniforms[0] = instCount;
  uniforms[1] = safeTime;
  uniforms[2] = reducedMotion ? 1 : 0;
  uniforms[3] = reducedMotion ? 0 : CHORD_ARC_PULSE_HZ;

  uniforms[4] = airTopM;
  uniforms[5] = progressNorm;
  uniforms[6] = phaseId;
  uniforms[7] = intensity;

  uniforms[8] = ring.radiusM;
  uniforms[9] = view.h;
  uniforms[10] = apexAltM;
  uniforms[11] = dashCount;

  uniforms[12] = apexAboveAir ? 1 : 0;
  uniforms[13] = hasApex ? 1 : 0;
  uniforms[14] = hasTarget ? 1 : 0;
  uniforms[15] = 0;

  return {
    instances: instCount,
    segments: segCount,
    hasApex,
    hasTarget,
    apexAboveAir,
    reason: 'ok',
  };
}

function finalizeWasmPack(
  rt: NonNullable<ReturnType<typeof getChordArcWasmRuntime>>,
  uniforms: Float32Array,
  storage: Float32Array,
  stagedCount: number,
  arc: Pick<
    ChordArcStateInput,
    'apexPos' | 'targetPos' | 'airTopM' | 'apexAltM' | 'progressNorm' | 'phase' | 'intensity'
  >,
  ring: RingSpec,
  view: RingPos,
  timeS: number,
  reducedMotion: boolean,
): ChordArcPackResult {
  let hasExplicitApex = 0;
  if (isValidPos(arc.apexPos)) {
    hasExplicitApex = 1;
    rt.markerIn[0] = arc.apexPos.ts0;
    rt.markerIn[1] = arc.apexPos.s;
    rt.markerIn[2] = arc.apexPos.u;
    rt.markerIn[3] = arc.apexPos.h;
  }
  let hasExplicitTarget = 0;
  if (isValidPos(arc.targetPos)) {
    hasExplicitTarget = 1;
    rt.markerIn[4] = arc.targetPos.ts0;
    rt.markerIn[5] = arc.targetPos.s;
    rt.markerIn[6] = arc.targetPos.u;
    rt.markerIn[7] = arc.targetPos.h;
  }

  rt.exports.packChordArc(
    stagedCount,
    ring.radiusM,
    ring.circumferenceM,
    view.ts0,
    view.s,
    view.u,
    view.h,
    arc.airTopM ?? Number.NaN,
    arc.apexAltM ?? Number.NaN,
    arc.progressNorm ?? 0,
    safePhaseId(arc.phase),
    arc.intensity ?? 1,
    timeS,
    reducedMotion ? 1 : 0,
    hasExplicitApex,
    hasExplicitTarget,
  );

  const meta = rt.outMeta;
  const reasonCode = meta[5] as number;
  if (reasonCode === 2) return emptyResult('invalid');
  if (reasonCode !== 0) return emptyResult('empty');

  const instances = meta[0] as number;
  uniforms.set(rt.outUniforms);
  storage.set(rt.outStorage.subarray(0, instances * CHORD_ARC_INSTANCE_FLOATS));

  return {
    instances,
    segments: meta[1] as number,
    hasApex: (meta[2] as number) !== 0,
    hasTarget: (meta[3] as number) !== 0,
    apexAboveAir: (meta[4] as number) !== 0,
    reason: 'ok',
  };
}

/**
 * Packs a ballistic chord trajectory (ribbon segments, altitude apex marker, and landing target
 * ring) into uniform + storage Float32Arrays in camera-relative cylindrical coordinates with zero
 * heap allocations. Uses synchronous zero-import WASM with transparent pure-TS fallback.
 */
export function packChordArcInto(
  uniforms: Float32Array,
  storage: Float32Array,
  arc: ChordArcStateInput | null | undefined,
  ring: RingSpec | null | undefined,
  view: RingPos | null | undefined,
  timeS: number,
  reducedMotion: boolean,
): ChordArcPackResult {
  if (
    !ring ||
    !Number.isFinite(ring.radiusM) ||
    ring.radiusM <= 0 ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !isValidPos(view) ||
    uniforms.length < CHORD_ARC_UNIFORM_FLOATS ||
    storage.length < CHORD_ARC_STORAGE_FLOATS
  ) {
    return emptyResult('invalid');
  }
  if (!arc || !Array.isArray(arc.points) || arc.points.length < 2) {
    return emptyResult('empty');
  }
  const intensity = clamp(arc.intensity ?? 1, 0, 2);
  if (intensity <= 0.01) {
    return emptyResult('empty');
  }

  const rt = getChordArcWasmRuntime();
  if (rt === null || !(ring.circumferenceM >= WASM_MIN_CIRCUMFERENCE_M)) {
    return packChordArcIntoTs(uniforms, storage, arc, ring, view, timeS, reducedMotion);
  }

  const srcLen = arc.points.length;
  const limit = Math.min(srcLen, CHORD_ARC_MAX_POINTS);
  const in0 = rt.in0;
  const in1 = rt.in1;
  const in2 = rt.in2;
  const in3 = rt.in3;
  const in4 = rt.in4;
  const in5 = rt.in5;
  for (let k = 0; k < limit; k++) {
    const srcIdx =
      srcLen <= CHORD_ARC_MAX_POINTS
        ? k
        : Math.min(srcLen - 1, Math.round((k / (limit - 1)) * (srcLen - 1)));
    const pt = arc.points[srcIdx];
    if (!pt?.pos) {
      in0[k] = Number.NaN;
      continue;
    }
    in0[k] = pt.pos.ts0;
    in1[k] = pt.pos.s;
    in2[k] = pt.pos.u;
    in3[k] = pt.pos.h;
    in4[k] = pt.tNorm;
    in5[k] = pt.effectiveG ?? 0.5;
  }

  return finalizeWasmPack(rt, uniforms, storage, limit, arc, ring, view, timeS, reducedMotion);
}

function resolveSoACount(arc: ChordArcSoAInput): number {
  const base = Math.min(
    arc.ts0.length,
    arc.s.length,
    arc.u.length,
    arc.h.length,
    arc.tNorm.length,
    arc.effectiveG.length,
  );
  if (arc.count === undefined) return base;
  if (!Number.isFinite(arc.count) || arc.count <= 0) return 0;
  return Math.min(Math.trunc(arc.count), base);
}

/** Pure-TS reference SoA batch trajectory packer. */
export function packChordArcSoAIntoTs(
  uniforms: Float32Array,
  storage: Float32Array,
  arc: ChordArcSoAInput | null | undefined,
  ring: RingSpec | null | undefined,
  view: RingPos | null | undefined,
  timeS: number,
  reducedMotion: boolean,
): ChordArcPackResult {
  if (
    !ring ||
    !Number.isFinite(ring.radiusM) ||
    ring.radiusM <= 0 ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !isValidPos(view) ||
    uniforms.length < CHORD_ARC_UNIFORM_FLOATS ||
    storage.length < CHORD_ARC_STORAGE_FLOATS
  ) {
    return emptyResult('invalid');
  }
  if (!arc) return emptyResult('empty');
  const srcLen = resolveSoACount(arc);
  if (srcLen < 2) return emptyResult('empty');
  const intensity = clamp(arc.intensity ?? 1, 0, 2);
  if (intensity <= 0.01) return emptyResult('empty');

  let validCount = 0;
  let maxSampleH = -Infinity;
  let apexIdx = -1;
  const limit = Math.min(srcLen, CHORD_ARC_MAX_POINTS);
  const scratchPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

  for (let k = 0; k < limit; k++) {
    const srcIdx =
      srcLen <= CHORD_ARC_MAX_POINTS
        ? k
        : Math.min(srcLen - 1, Math.round((k / (limit - 1)) * (srcLen - 1)));
    const ts0 = arc.ts0[srcIdx] as number;
    const s = arc.s[srcIdx] as number;
    const u = arc.u[srcIdx] as number;
    const h = arc.h[srcIdx] as number;
    if (
      !Number.isFinite(ts0) ||
      !Number.isFinite(s) ||
      !Number.isFinite(u) ||
      !Number.isFinite(h)
    ) {
      continue;
    }
    scratchPos.ts0 = ts0;
    scratchPos.s = s;
    scratchPos.u = u;
    scratchPos.h = h;
    const ds = deltaPosS(view, scratchPos, ring.circumferenceM);
    const du = u - view.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;

    scratchDs[validCount] = ds;
    scratchDu[validCount] = du;
    scratchH[validCount] = h;
    const rawT = arc.tNorm[srcIdx] as number;
    scratchT[validCount] = clamp(Number.isFinite(rawT) ? rawT : k / Math.max(limit - 1, 1), 0, 1);
    scratchG[validCount] = clamp(arc.effectiveG[srcIdx] as number, 0, 4);
    if (h > maxSampleH) {
      maxSampleH = h;
      apexIdx = validCount;
    }
    validCount++;
  }

  return finishPackTs(
    uniforms,
    storage,
    validCount,
    maxSampleH,
    apexIdx,
    arc,
    intensity,
    ring,
    view,
    timeS,
    reducedMotion,
  );
}

/**
 * Zero-object SoA typed-array trajectory packer backed by `arc-kernel.wasm`.
 * Streams up to 512 raw trajectory samples directly via typed-array memcpy and downsamples
 * + packs uniform/storage Float32Arrays in a single WASM invocation.
 */
export function packChordArcSoAInto(
  uniforms: Float32Array,
  storage: Float32Array,
  arc: ChordArcSoAInput | null | undefined,
  ring: RingSpec | null | undefined,
  view: RingPos | null | undefined,
  timeS: number,
  reducedMotion: boolean,
): ChordArcPackResult {
  if (
    !ring ||
    !Number.isFinite(ring.radiusM) ||
    ring.radiusM <= 0 ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !isValidPos(view) ||
    uniforms.length < CHORD_ARC_UNIFORM_FLOATS ||
    storage.length < CHORD_ARC_STORAGE_FLOATS
  ) {
    return emptyResult('invalid');
  }
  if (!arc) return emptyResult('empty');
  const srcLen = resolveSoACount(arc);
  if (srcLen < 2) return emptyResult('empty');
  const intensity = clamp(arc.intensity ?? 1, 0, 2);
  if (intensity <= 0.01) return emptyResult('empty');

  const rt = getChordArcWasmRuntime();
  if (rt === null || !(ring.circumferenceM >= WASM_MIN_CIRCUMFERENCE_M)) {
    return packChordArcSoAIntoTs(uniforms, storage, arc, ring, view, timeS, reducedMotion);
  }

  let stagedCount: number;
  if (srcLen <= CHORD_ARC_WASM_MAX_BATCH) {
    rt.in0.set(arc.ts0.subarray(0, srcLen));
    rt.in1.set(arc.s.subarray(0, srcLen));
    rt.in2.set(arc.u.subarray(0, srcLen));
    rt.in3.set(arc.h.subarray(0, srcLen));
    rt.in4.set(arc.tNorm.subarray(0, srcLen));
    rt.in5.set(arc.effectiveG.subarray(0, srcLen));
    stagedCount = srcLen;
  } else {
    stagedCount = CHORD_ARC_MAX_POINTS;
    for (let k = 0; k < CHORD_ARC_MAX_POINTS; k++) {
      const srcIdx = Math.min(
        srcLen - 1,
        Math.round((k / (CHORD_ARC_MAX_POINTS - 1)) * (srcLen - 1)),
      );
      rt.in0[k] = arc.ts0[srcIdx] as number;
      rt.in1[k] = arc.s[srcIdx] as number;
      rt.in2[k] = arc.u[srcIdx] as number;
      rt.in3[k] = arc.h[srcIdx] as number;
      rt.in4[k] = arc.tNorm[srcIdx] as number;
      rt.in5[k] = arc.effectiveG[srcIdx] as number;
    }
  }

  return finalizeWasmPack(
    rt,
    uniforms,
    storage,
    stagedCount,
    arc,
    ring,
    view,
    timeS,
    reducedMotion,
  );
}

function clampFrameCount(
  count: number,
  input: ChordArcCylinderFrameInput,
  output: ChordArcCylinderFrameOutput,
): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.min(
    Math.trunc(count),
    input.ds.length,
    input.du.length,
    input.h.length,
    input.nx.length,
    input.ny.length,
    input.nz.length,
    output.camRelX.length,
    output.camRelY.length,
    output.camRelZ.length,
    output.rotNx.length,
    output.rotNy.length,
    output.rotNz.length,
  );
}

function evalCylinderChunkTs(
  input: ChordArcCylinderFrameInput,
  output: ChordArcCylinderFrameOutput,
  start: number,
  end: number,
  camH: number,
  radiusM: number,
): void {
  for (let i = start; i < end; i++) {
    const ds = input.ds[i] as number;
    const du = input.du[i] as number;
    const h = input.h[i] as number;
    const pos = cylinderCamRelPos(ds, du, h, camH, radiusM);
    const norm = cylinderRotateNormal(
      input.nx[i] as number,
      input.ny[i] as number,
      input.nz[i] as number,
      ds,
      radiusM,
    );
    output.camRelX[i] = pos[0];
    output.camRelY[i] = pos[1];
    output.camRelZ[i] = pos[2];
    output.rotNx[i] = norm[0];
    output.rotNy[i] = norm[1];
    output.rotNz[i] = norm[2];
  }
}

/** Pure-TS reference batch evaluator matching `CYLINDER_MATH_WGSL` (`cylinderCamRelPos` + `cylinderRotateNormal`). */
export function evalChordArcCylinderFramesBatchTs(
  input: ChordArcCylinderFrameInput,
  output: ChordArcCylinderFrameOutput,
  count: number,
  camH: number,
  radiusM: number,
): number {
  const n = clampFrameCount(count, input, output);
  if (n <= 0) return 0;
  evalCylinderChunkTs(input, output, 0, n, camH, radiusM);
  return n;
}

/**
 * Evaluates cancellation-free camera-relative inner-cylinder positions and rotated tangent-frame
 * normals for `count` arc samples in 512-element synchronous WASM chunks (falling back to pure TS
 * when WASM is unavailable or `|ds / R| >= 1e9`).
 */
export function evalChordArcCylinderFramesBatch(
  input: ChordArcCylinderFrameInput,
  output: ChordArcCylinderFrameOutput,
  count: number,
  camH: number,
  radiusM: number,
): number {
  const n = clampFrameCount(count, input, output);
  if (n <= 0) return 0;
  const rt = getChordArcWasmRuntime();
  if (rt === null || !Number.isFinite(radiusM) || !Number.isFinite(camH)) {
    evalCylinderChunkTs(input, output, 0, n, camH, radiusM);
    return n;
  }

  const safeR = Math.max(1000, radiusM);
  const maxDs = WASM_MAX_TRIG_ANGLE * safeR;
  for (let offset = 0; offset < n; offset += CHORD_ARC_WASM_MAX_BATCH) {
    const end = Math.min(offset + CHORD_ARC_WASM_MAX_BATCH, n);
    let outOfRange = false;
    for (let i = offset; i < end; i++) {
      if (Math.abs(input.ds[i] as number) >= maxDs) {
        outOfRange = true;
        break;
      }
    }
    if (outOfRange) {
      evalCylinderChunkTs(input, output, offset, end, camH, radiusM);
      continue;
    }
    const len = end - offset;
    rt.in0.set(input.ds.subarray(offset, end));
    rt.in1.set(input.du.subarray(offset, end));
    rt.in2.set(input.h.subarray(offset, end));
    rt.in3.set(input.nx.subarray(offset, end));
    rt.in4.set(input.ny.subarray(offset, end));
    rt.in5.set(input.nz.subarray(offset, end));
    rt.exports.evalCylinderFramesBatch(len, camH, radiusM);
    output.camRelX.set(rt.out0.subarray(0, len), offset);
    output.camRelY.set(rt.out1.subarray(0, len), offset);
    output.camRelZ.set(rt.out2.subarray(0, len), offset);
    output.rotNx.set(rt.out3.subarray(0, len), offset);
    output.rotNy.set(rt.out4.subarray(0, len), offset);
    output.rotNz.set(rt.out5.subarray(0, len), offset);
  }
  return n;
}
