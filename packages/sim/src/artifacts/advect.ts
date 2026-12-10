// Pure deterministic RK2 river bottle advection across `@arcward/core` `Water` flow fields
// (`docs/tasks/physical-artifacts.md`, `35-water.md`).
// Zero wall-clock calls and zero heap allocations per steady-state drifting step.
import {
  deltaPosS,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type Water,
  type WaterSample,
} from '@arcward/core';
import { isSurfaceWater } from '../water/state.ts';
import { isArtifactPosOnOptionBWindow } from './option-b.ts';
import {
  BOTTLE_BEACH_DEPTH_M,
  BOTTLE_CATCHUP_MAX_S,
  BOTTLE_DRIFT_FACTOR,
  BOTTLE_MAX_STEP_SPEED_MPS,
  BOTTLE_MAX_SUBSTEP_S,
  BOTTLE_MIN_FLOW_SPEED_MPS,
  type BottleRecord,
} from './types.ts';
import { hypot2 } from './wasm/runtime.ts';

// Per-bottle consecutive stagnant-water step counter without polluting serialized records.
const stallCounts = new WeakMap<BottleRecord, number>();

const MAX_SAFE_RING_COORD = 1e15;

function isFinitePos(pos: RingPos): boolean {
  return (
    Number.isFinite(pos.ts0) &&
    Math.abs(pos.ts0) <= MAX_SAFE_RING_COORD &&
    Number.isFinite(pos.s) &&
    Math.abs(pos.s) <= MAX_SAFE_RING_COORD &&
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
): boolean {
  const safeU = clampU(u, halfW);
  const tiles = circumferenceM / TILE_BASE_M;
  let nts0: number;
  let ns: number;
  if (s >= 0 && s < TILE_BASE_M && Number.isInteger(ts0) && ts0 >= 0 && ts0 < tiles) {
    nts0 = ts0;
    ns = s;
  } else {
    const ts0Floor = Math.floor(ts0);
    const sTotal = s + (ts0 - ts0Floor) * TILE_BASE_M;
    let carry = Math.floor(sTotal / TILE_BASE_M);
    ns = sTotal - carry * TILE_BASE_M;
    if (ns >= TILE_BASE_M) {
      ns = 0;
      carry += 1;
    } else if (ns < 0) {
      ns = 0;
    }
    nts0 = floorMod(ts0Floor + carry, tiles);
    if (ns === 0) ns = 0;
  }
  if (
    !Number.isFinite(nts0) ||
    Math.abs(nts0) > MAX_SAFE_RING_COORD ||
    !Number.isFinite(ns) ||
    Math.abs(ns) > MAX_SAFE_RING_COORD ||
    !Number.isFinite(safeU) ||
    !Number.isFinite(h)
  ) {
    return false;
  }
  target.ts0 = nts0;
  target.s = ns;
  target.u = safeU;
  target.h = h;
  return true;
}

/**
 * Computes clamped drift velocity into `out[0..1]` without heap allocations.
 * Returns non-negative flow speed on success, or `-1` when the sample velocity is non-finite.
 */
function scaledVelocity(sample: WaterSample, out: Float64Array): number {
  if (!Number.isFinite(sample.flowS) || !Number.isFinite(sample.flowU)) {
    out[0] = 0;
    out[1] = 0;
    return -1;
  }
  const flowSpeed = hypot2(sample.flowS, sample.flowU);
  if (!Number.isFinite(flowSpeed)) {
    out[0] = 0;
    out[1] = 0;
    return -1;
  }
  let vx = sample.flowS * BOTTLE_DRIFT_FACTOR;
  let vy = sample.flowU * BOTTLE_DRIFT_FACTOR;
  const vMag = hypot2(vx, vy);
  if (vMag > BOTTLE_MAX_STEP_SPEED_MPS && vMag > 0) {
    const scale = BOTTLE_MAX_STEP_SPEED_MPS / vMag;
    vx *= scale;
    vy *= scale;
  }
  out[0] = vx;
  out[1] = vy;
  return flowSpeed;
}

function advanceLastSimS(bottle: BottleRecord, dt: number): void {
  bottle.lastSimS = Number.isFinite(bottle.lastSimS) ? bottle.lastSimS + dt : dt;
}

function addTraveledM(bottle: BottleRecord, dist: number): void {
  if (!Number.isFinite(dist) || dist <= 0) return;
  bottle.traveledM =
    Number.isFinite(bottle.traveledM) && bottle.traveledM >= 0 ? bottle.traveledM + dist : dist;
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
function safeWaterAt(water: Water, ts0: number, s: number, u: number): WaterSample | undefined {
  try {
    return water.waterAt(ts0, s, u) as WaterSample | undefined;
  } catch {
    return undefined;
  }
}

export function stepRiverBottle(
  bottle: BottleRecord,
  spec: Pick<RingSpec, 'circumferenceM' | 'widthM'> &
    Partial<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>,
  water: Water,
  dtS: number,
): boolean {
  if (!bottle || !spec || !water) return false;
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

  if (!Number.isFinite(bottle.traveledM) || bottle.traveledM < 0) {
    bottle.traveledM = 0;
  }
  const halfW = W * 0.5;
  if (
    !writeClampedPos(bottle.pos.ts0, bottle.pos.s, bottle.pos.u, bottle.pos.h, C, halfW, bottle.pos)
  ) {
    return false;
  }

  const totalDt = Math.min(dtS, BOTTLE_CATCHUP_MAX_S);
  const substeps = Math.max(1, Math.ceil(totalDt / BOTTLE_MAX_SUBSTEP_S));
  const hDt = totalDt / substeps;

  for (let i = 0; i < substeps; i++) {
    const p0 = bottle.pos;
    if (isArtifactPosOnOptionBWindow(spec, p0)) {
      bottle.state = 'beached';
      advanceLastSimS(bottle, hDt);
      stallCounts.delete(bottle);
      return true;
    }
    const s0 = safeWaterAt(water, p0.ts0, p0.s, p0.u);

    if (isDryOrShallow(s0) || s0?.kind === 'sea') {
      if (s0 && isSurfaceWater(s0.kind) && Number.isFinite(s0.surfaceM)) {
        p0.h = s0.surfaceM;
      }
      bottle.state = 'beached';
      advanceLastSimS(bottle, hDt);
      stallCounts.delete(bottle);
      return true;
    }

    const activeS0 = s0 as WaterSample;
    const flowSpeed0 = scaledVelocity(activeS0, v1Scratch);
    if (flowSpeed0 < BOTTLE_MIN_FLOW_SPEED_MPS) {
      if (Number.isFinite(activeS0.surfaceM)) p0.h = activeS0.surfaceM;
      advanceLastSimS(bottle, hDt);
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
    if (
      !writeClampedPos(
        p0.ts0,
        p0.s + v1S * (0.5 * hDt),
        p0.u + v1U * (0.5 * hDt),
        p0.h,
        C,
        halfW,
        midScratch,
      )
    ) {
      return false;
    }

    const sMid = isArtifactPosOnOptionBWindow(spec, midScratch)
      ? undefined
      : safeWaterAt(water, midScratch.ts0, midScratch.s, midScratch.u);
    let v2S = v1S;
    let v2U = v1U;
    if (sMid && !isDryOrShallow(sMid) && sMid.kind !== 'sea') {
      const flowSpeedMid = scaledVelocity(sMid, v2Scratch);
      if (flowSpeedMid >= BOTTLE_MIN_FLOW_SPEED_MPS) {
        v2S = v2Scratch[0] ?? v1S;
        v2U = v2Scratch[1] ?? v1U;
      }
    }

    if (!writeClampedPos(p0.ts0, p0.s + v2S * hDt, p0.u + v2U * hDt, p0.h, C, halfW, nextScratch)) {
      return false;
    }
    if (isArtifactPosOnOptionBWindow(spec, nextScratch)) {
      bottle.state = 'beached';
      advanceLastSimS(bottle, hDt);
      stallCounts.delete(bottle);
      return true;
    }
    const ds = deltaPosS(p0, nextScratch, C);
    const du = nextScratch.u - p0.u;
    const dist = hypot2(ds, du);
    addTraveledM(bottle, dist);

    const s1 = safeWaterAt(water, nextScratch.ts0, nextScratch.s, nextScratch.u);
    p0.ts0 = nextScratch.ts0;
    p0.s = nextScratch.s;
    p0.u = nextScratch.u;
    if (s1 && isSurfaceWater(s1.kind) && Number.isFinite(s1.surfaceM)) {
      p0.h = s1.surfaceM;
    } else if (Number.isFinite(activeS0.surfaceM)) {
      p0.h = activeS0.surfaceM;
    }
    advanceLastSimS(bottle, hDt);

    if (isDryOrShallow(s1) || s1?.kind === 'sea') {
      bottle.state = 'beached';
      stallCounts.delete(bottle);
      return true;
    }

    const activeS1 = s1 as WaterSample;
    const flow1 =
      Number.isFinite(activeS1.flowS) && Number.isFinite(activeS1.flowU)
        ? hypot2(activeS1.flowS, activeS1.flowU)
        : 0;
    if (flow1 < BOTTLE_MIN_FLOW_SPEED_MPS) {
      stallCounts.set(bottle, 1);
    }
  }

  return true;
}
