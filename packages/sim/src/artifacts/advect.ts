// Pure deterministic RK2 river bottle advection across `@arcward/core` `Water` flow fields
// (`docs/tasks/physical-artifacts.md`, `35-water.md`).
// Zero wall-clock calls and zero heap allocations per steady-state drifting step.
import {
  deltaPosS,
  normalisePos,
  type RingPos,
  type RingSpec,
  type Water,
  type WaterSample,
} from '@arcward/core';
import { isSurfaceWater } from '../water/state.ts';
import {
  BOTTLE_BEACH_DEPTH_M,
  BOTTLE_CATCHUP_MAX_S,
  BOTTLE_DRIFT_FACTOR,
  BOTTLE_MAX_STEP_SPEED_MPS,
  BOTTLE_MAX_SUBSTEP_S,
  BOTTLE_MIN_FLOW_SPEED_MPS,
  type BottleRecord,
} from './types.ts';

// Per-bottle consecutive stagnant-water step counter without polluting serialized records.
const stallCounts = new WeakMap<BottleRecord, number>();

function isFinitePos(pos: RingPos): boolean {
  return (
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function clampU(u: number, halfW: number): number {
  if (u < -halfW) return -halfW;
  if (u > halfW) return halfW;
  return u;
}

function writeClampedPos(
  ts0: number,
  s: number,
  u: number,
  h: number,
  circumferenceM: number,
  halfW: number,
  target: RingPos,
): void {
  target.ts0 = ts0;
  target.s = s;
  target.u = clampU(u, halfW);
  target.h = h;
  const norm = normalisePos(target, circumferenceM);
  target.ts0 = norm.ts0;
  target.s = norm.s;
  target.u = norm.u;
  target.h = norm.h;
}

function scaledVelocity(
  sample: WaterSample,
  out: Float64Array,
): { readonly flowSpeed: number; readonly valid: boolean } {
  if (!Number.isFinite(sample.flowS) || !Number.isFinite(sample.flowU)) {
    out[0] = 0;
    out[1] = 0;
    return { flowSpeed: 0, valid: false };
  }
  const flowSpeed = Math.hypot(sample.flowS, sample.flowU);
  if (!Number.isFinite(flowSpeed)) {
    out[0] = 0;
    out[1] = 0;
    return { flowSpeed: 0, valid: false };
  }
  let vx = sample.flowS * BOTTLE_DRIFT_FACTOR;
  let vy = sample.flowU * BOTTLE_DRIFT_FACTOR;
  const vMag = Math.hypot(vx, vy);
  if (vMag > BOTTLE_MAX_STEP_SPEED_MPS && vMag > 0) {
    const scale = BOTTLE_MAX_STEP_SPEED_MPS / vMag;
    vx *= scale;
    vy *= scale;
  }
  out[0] = vx;
  out[1] = vy;
  return { flowSpeed, valid: true };
}

function isDryOrShallow(sample: WaterSample | undefined): boolean {
  if (!sample) return true;
  if (!isSurfaceWater(sample.kind)) return true;
  if (!Number.isFinite(sample.depthM) || sample.depthM < BOTTLE_BEACH_DEPTH_M) return true;
  return false;
}

// Reused pre-allocated scratch buffers keeping steady-state substeps allocation-free.
const midScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const nextScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const v1Scratch = new Float64Array(2);
const v2Scratch = new Float64Array(2);

/**
 * Advances a `'drifting'` river bottle deterministically along `water.waterAt` using sub-stepped
 * RK2 midpoint integration wrapped across `s = 0` via `normalisePos`.
 *
 * @returns `true` if the bottle was `'drifting'` and stepped (moved or settled to `'beached'`),
 * `false` if already `'beached'` or skipped due to invalid inputs.
 */
export function stepRiverBottle(
  bottle: BottleRecord,
  spec: Pick<RingSpec, 'circumferenceM' | 'widthM'>,
  water: Water,
  dtS: number,
): boolean {
  if (bottle.state !== 'drifting') {
    stallCounts.delete(bottle);
    return false;
  }
  const C = spec.circumferenceM;
  const W = spec.widthM;
  if (
    !Number.isFinite(dtS) ||
    dtS <= 0 ||
    !Number.isFinite(C) ||
    C <= 0 ||
    !Number.isFinite(W) ||
    W <= 0 ||
    !isFinitePos(bottle.pos)
  ) {
    return false;
  }

  const halfW = W * 0.5;
  writeClampedPos(bottle.pos.ts0, bottle.pos.s, bottle.pos.u, bottle.pos.h, C, halfW, bottle.pos);

  const totalDt = Math.min(dtS, BOTTLE_CATCHUP_MAX_S);
  const substeps = Math.max(1, Math.ceil(totalDt / BOTTLE_MAX_SUBSTEP_S));
  const hDt = totalDt / substeps;

  for (let i = 0; i < substeps; i++) {
    const p0 = bottle.pos;
    const s0 = water.waterAt(p0.ts0, p0.s, p0.u);

    if (isDryOrShallow(s0) || s0.kind === 'sea') {
      if (isSurfaceWater(s0.kind) && Number.isFinite(s0.surfaceM)) {
        p0.h = s0.surfaceM;
      }
      bottle.state = 'beached';
      bottle.lastSimS += hDt;
      stallCounts.delete(bottle);
      return true;
    }

    const vel0 = scaledVelocity(s0, v1Scratch);
    if (!vel0.valid || vel0.flowSpeed < BOTTLE_MIN_FLOW_SPEED_MPS) {
      if (Number.isFinite(s0.surfaceM)) p0.h = s0.surfaceM;
      bottle.lastSimS += hDt;
      const count = (stallCounts.get(bottle) ?? 0) + 1;
      if (count >= 2) {
        bottle.state = 'beached';
        stallCounts.delete(bottle);
        return true;
      }
      stallCounts.set(bottle, count);
      continue;
    }

    stallCounts.delete(bottle);

    const v1S = v1Scratch[0] ?? 0;
    const v1U = v1Scratch[1] ?? 0;
    writeClampedPos(
      p0.ts0,
      p0.s + v1S * (0.5 * hDt),
      p0.u + v1U * (0.5 * hDt),
      p0.h,
      C,
      halfW,
      midScratch,
    );

    const sMid = water.waterAt(midScratch.ts0, midScratch.s, midScratch.u);
    let v2S = v1S;
    let v2U = v1U;
    if (!isDryOrShallow(sMid) && sMid.kind !== 'sea') {
      const velMid = scaledVelocity(sMid, v2Scratch);
      if (velMid.valid && velMid.flowSpeed >= BOTTLE_MIN_FLOW_SPEED_MPS) {
        v2S = v2Scratch[0] ?? v1S;
        v2U = v2Scratch[1] ?? v1U;
      }
    }

    writeClampedPos(p0.ts0, p0.s + v2S * hDt, p0.u + v2U * hDt, p0.h, C, halfW, nextScratch);
    const ds = deltaPosS(p0, nextScratch, C);
    const du = nextScratch.u - p0.u;
    const dist = Math.hypot(ds, du);
    if (Number.isFinite(dist) && dist > 0) {
      bottle.traveledM += dist;
    }

    const s1 = water.waterAt(nextScratch.ts0, nextScratch.s, nextScratch.u);
    p0.ts0 = nextScratch.ts0;
    p0.s = nextScratch.s;
    p0.u = nextScratch.u;
    if (isSurfaceWater(s1.kind) && Number.isFinite(s1.surfaceM)) {
      p0.h = s1.surfaceM;
    } else if (Number.isFinite(s0.surfaceM)) {
      p0.h = s0.surfaceM;
    }
    bottle.lastSimS += hDt;

    if (isDryOrShallow(s1) || s1.kind === 'sea') {
      bottle.state = 'beached';
      stallCounts.delete(bottle);
      return true;
    }

    const flow1 =
      Number.isFinite(s1.flowS) && Number.isFinite(s1.flowU) ? Math.hypot(s1.flowS, s1.flowU) : 0;
    if (flow1 < BOTTLE_MIN_FLOW_SPEED_MPS) {
      stallCounts.set(bottle, 1);
    }
  }

  return true;
}
