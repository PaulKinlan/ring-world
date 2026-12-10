// Pure CPU math & zero-allocation packing for the 3D Ringworld Chord-Drive Ballistic Arc Pass
// (`?flags=chord-arc`, order 348, Lens 2 #4a). Zero GPU API dependencies.
import { deltaPosS, floorMod, PASS_ORDER, type RingPos, type RingSpec } from '@arcward/core';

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
/** WCAG-calm additive HDR luminance ceiling per channel. */
export const CHORD_ARC_MAX_HDR = 1.65;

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

export type ChordArcSkipReason = 'ok' | 'empty' | 'invalid';

export interface ChordArcPackResult {
  readonly instances: number;
  readonly segments: number;
  readonly hasApex: boolean;
  readonly hasTarget: boolean;
  readonly apexAboveAir: boolean;
  readonly reason: ChordArcSkipReason;
}

export interface MutableChordArcPackResult {
  instances: number;
  segments: number;
  hasApex: boolean;
  hasTarget: boolean;
  apexAboveAir: boolean;
  reason: ChordArcSkipReason;
}

function writeChordArcOut(
  target: MutableChordArcPackResult | undefined,
  instances: number,
  segments: number,
  hasApex: boolean,
  hasTarget: boolean,
  apexAboveAir: boolean,
  reason: ChordArcSkipReason,
): ChordArcPackResult {
  if (!target) {
    return { instances, segments, hasApex, hasTarget, apexAboveAir, reason };
  }
  target.instances = instances;
  target.segments = segments;
  target.hasApex = hasApex;
  target.hasTarget = hasTarget;
  target.apexAboveAir = apexAboveAir;
  target.reason = reason;
  return target;
}

function safeDeltaPosS(from: RingPos, to: RingPos, circumferenceM: number): number {
  try {
    return deltaPosS(from, to, circumferenceM);
  } catch {
    return Number.NaN;
  }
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

// Reusable scratch buffers so `packChordArcInto` allocates zero objects per frame.
const scratchDs = new Float64Array(CHORD_ARC_MAX_POINTS);
const scratchDu = new Float64Array(CHORD_ARC_MAX_POINTS);
const scratchH = new Float64Array(CHORD_ARC_MAX_POINTS);
const scratchT = new Float64Array(CHORD_ARC_MAX_POINTS);
const scratchG = new Float64Array(CHORD_ARC_MAX_POINTS);

/**
 * Packs a ballistic chord trajectory (ribbon segments, altitude apex marker, and landing target
 * ring) into uniform + storage Float32Arrays in camera-relative cylindrical coordinates with zero
 * heap allocations.
 */
export function packChordArcInto(
  uniforms: Float32Array,
  storage: Float32Array,
  arc: ChordArcStateInput | null | undefined,
  ring: RingSpec | null | undefined,
  view: RingPos | null | undefined,
  timeS: number,
  reducedMotion: boolean,
  resultOut?: MutableChordArcPackResult,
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
    return writeChordArcOut(resultOut, 0, 0, false, false, false, 'invalid');
  }

  if (!arc || !Array.isArray(arc.points) || arc.points.length < 2) {
    return writeChordArcOut(resultOut, 0, 0, false, false, false, 'empty');
  }

  const intensity = clamp(arc.intensity ?? 1, 0, 2);
  if (intensity <= 0.01) {
    return writeChordArcOut(resultOut, 0, 0, false, false, false, 'empty');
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

    const ds = safeDeltaPosS(view, pt.pos, ring.circumferenceM);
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

  if (validCount < 2) {
    return writeChordArcOut(resultOut, 0, 0, false, false, false, 'empty');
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
    return writeChordArcOut(resultOut, 0, 0, false, false, false, 'empty');
  }

  // Mode 1: altitude apex beacon (explicit apexPos or highest valid sample along the arc).
  let hasApex = false;
  let apexDs = 0;
  let apexDu = 0;
  let apexH = maxSampleH;
  if (isValidPos(arc.apexPos)) {
    const ds = safeDeltaPosS(view, arc.apexPos, ring.circumferenceM);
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
    const ds = safeDeltaPosS(view, arc.targetPos, ring.circumferenceM);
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
  uniforms[1] = reducedMotion ? 0 : floorMod(safeTime, 3_600);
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

  return writeChordArcOut(resultOut, instCount, segCount, hasApex, hasTarget, apexAboveAir, 'ok');
}
