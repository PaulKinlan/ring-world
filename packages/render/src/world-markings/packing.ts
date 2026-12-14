// Pure CPU ring-wrapping, O'Neill Option B window-exclusion, and OBB instance packing helpers
// for WorldMarkingsPass (`#172`, `#6150`). Zero WebGPU / heap allocations on the hot path.
import { absS, deltaPosS, floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import {
  DECAL_INSTANCE_FLOATS,
  MARKING_DRAW_DISTANCE_M,
  MARKING_PIGMENT_RENDER_SPECS,
  MARKING_STAMP_INDEX,
  MAX_VISIBLE_DECALS,
  type WorldMarkingRenderItem,
} from './types.ts';

const MIN_RADIUS_M = 0.05;
const MAX_RADIUS_M = 4.0;
const ONEILL_WINDOW_EDGE_PAD_M = 2;

function isFiniteVec3(v: readonly [number, number, number]): boolean {
  return Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

function clamp01(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  return Math.min(x, 1);
}

/**
 * Wraps `RingPos` onto `[0, circumferenceM)` without float64 `ts0 * TILE_BASE_M` overflow
 * (e.g. `ts0 = 1e305`) or non-tile-quantized circumference loss.
 */
export function wrapWorldMarkingAbsS(pos: Readonly<RingPos>, circumferenceM: number): number {
  if (
    !pos ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return Number.NaN;
  }
  const raw = absS(pos);
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circumferenceM);
    return wrapped === 0 ? 0 : wrapped;
  }
  const tilesPerCirc = circumferenceM / TILE_BASE_M;
  let tsPart: number;
  if (Number.isFinite(tilesPerCirc) && tilesPerCirc > 0) {
    tsPart = floorMod(pos.ts0, tilesPerCirc) * TILE_BASE_M;
  } else {
    tsPart = floorMod(pos.ts0, circumferenceM) * floorMod(TILE_BASE_M, circumferenceM);
  }
  const wrapped = floorMod(tsPart + floorMod(pos.s, circumferenceM), circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Signed shortest distance along the ring circumference from `from` to `to`, falling back to
 * overflow-safe modular `TILE_BASE_M` arithmetic when `deltaPosS` overflows at extreme `ts0`.
 */
export function safeWorldMarkingDeltaS(
  from: Readonly<RingPos>,
  to: Readonly<RingPos>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || !(circumferenceM > 0)) return Number.NaN;
  const direct = deltaPosS(from, to, circumferenceM);
  if (Number.isFinite(direct)) return direct;
  const a = wrapWorldMarkingAbsS(from, circumferenceM);
  const b = wrapWorldMarkingAbsS(to, circumferenceM);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  const half = circumferenceM * 0.5;
  let d = floorMod(b - a + half, circumferenceM) - half;
  if (d === 0) d = 0;
  return d;
}

/**
 * Returns true when a world marking falls inside (or overlaps the edge pad of) an O'Neill
 * Option B glass window strip, normalizing both even (`bands: 6`) and odd (`bands: 3`) band
 * counts via `windowBandPairCount(ring)`. Always returns false on open rings and Option A cylinders.
 */
export function isWorldMarkingInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: Readonly<RingPos>,
  radiusM = 0,
): boolean {
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) return false;
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  const sM = wrapWorldMarkingAbsS(pos, circ);
  if (!Number.isFinite(sM)) return false;
  const sCenter = floorMod(sM / circ, 1);
  const safeRadius = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 0;
  const margin = Math.min(0.25 / pairs, (safeRadius + ONEILL_WINDOW_EDGE_PAD_M) / circ);
  return (
    isOneillWindowStrip(ring, sCenter) ||
    isOneillWindowStrip(ring, floorMod(sCenter - margin, 1)) ||
    isOneillWindowStrip(ring, floorMod(sCenter + margin, 1))
  );
}

/**
 * Selects up to `MAX_VISIBLE_DECALS` markings nearest the camera within `maxDistM`, wrapping
 * along the ring circumference in float64 via `deltaPosS`, excluding O'Neill Option B glass
 * window strips when `ring` is supplied, and packs camera-relative OBB data into `outFloats`
 * with zero heap allocations.
 */
export function packVisibleMarkingsInto(
  items: readonly WorldMarkingRenderItem[],
  camPos: Readonly<RingPos>,
  circumferenceM: number,
  outFloats: Float32Array,
  selIdx: Int32Array,
  selDistSq: Float64Array,
  maxDistM = MARKING_DRAW_DISTANCE_M,
  maxVisible = MAX_VISIBLE_DECALS,
  ring?: RingSpec | null,
): number {
  if (
    items.length === 0 ||
    !Number.isFinite(maxVisible) ||
    maxVisible <= 0 ||
    !Number.isFinite(maxDistM) ||
    !(maxDistM > 0)
  ) {
    return 0;
  }
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  if (
    !Number.isFinite(camPos.ts0) ||
    !Number.isFinite(camPos.s) ||
    !Number.isFinite(camPos.u) ||
    !Number.isFinite(camPos.h)
  ) {
    return 0;
  }

  const cap = Math.min(maxVisible, selIdx.length, selDistSq.length);
  const maxDistSq = maxDistM * maxDistM;
  const checkOneillWindows = ring !== null && ring !== undefined && windowBandPairCount(ring) > 0;
  let count = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item?.pos || !item.normal || !item.tangent) continue;
    const pos = item.pos;
    if (
      !Number.isFinite(pos.ts0) ||
      !Number.isFinite(pos.s) ||
      !Number.isFinite(pos.u) ||
      !Number.isFinite(pos.h) ||
      !Number.isFinite(item.radiusM) ||
      item.radiusM <= 0 ||
      !isFiniteVec3(item.normal) ||
      !isFiniteVec3(item.tangent)
    ) {
      continue;
    }
    if (checkOneillWindows && isWorldMarkingInOneillWindow(ring, pos, item.radiusM)) {
      continue;
    }

    const ds = safeWorldMarkingDeltaS(camPos, pos, circumferenceM);
    const du = pos.u - camPos.u;
    const dh = pos.h - camPos.h;
    const distSq = ds * ds + du * du + dh * dh;
    if (!Number.isFinite(distSq) || distSq > maxDistSq) continue;

    // Insertion-sort into fixed top-K nearest buffer (K <= 64, zero allocation).
    if (count < cap) {
      let k = count++;
      while (k > 0 && (selDistSq[k - 1] ?? 0) > distSq) {
        selDistSq[k] = selDistSq[k - 1] ?? 0;
        selIdx[k] = selIdx[k - 1] ?? 0;
        k--;
      }
      selDistSq[k] = distSq;
      selIdx[k] = i;
    } else if (distSq < (selDistSq[cap - 1] ?? 0)) {
      let k = cap - 1;
      while (k > 0 && (selDistSq[k - 1] ?? 0) > distSq) {
        selDistSq[k] = selDistSq[k - 1] ?? 0;
        selIdx[k] = selIdx[k - 1] ?? 0;
        k--;
      }
      selDistSq[k] = distSq;
      selIdx[k] = i;
    }
  }

  let packed = 0;
  for (let k = 0; k < count; k++) {
    const item = items[selIdx[k] ?? 0];
    if (!item) continue;

    const nLen = Math.hypot(item.normal[0], item.normal[1], item.normal[2]);
    if (!(nLen > 1e-6)) continue;
    const nx = item.normal[0] / nLen;
    const ny = item.normal[1] / nLen;
    const nz = item.normal[2] / nLen;

    // Gram-Schmidt orthonormalize tangent against normal; fall back if parallel.
    const tDotN = item.tangent[0] * nx + item.tangent[1] * ny + item.tangent[2] * nz;
    let tx = item.tangent[0] - nx * tDotN;
    let ty = item.tangent[1] - ny * tDotN;
    let tz = item.tangent[2] - nz * tDotN;
    let tLen = Math.hypot(tx, ty, tz);
    if (!(tLen > 1e-6)) {
      // Deterministic orthogonal fallback axis.
      if (Math.abs(nz) < 0.9) {
        tx = -ny;
        ty = nx;
        tz = 0;
      } else {
        tx = 1;
        ty = 0;
        tz = -nx / (nz || 1);
      }
      tLen = Math.hypot(tx, ty, tz);
      if (!(tLen > 1e-6)) continue;
    }
    tx /= tLen;
    ty /= tLen;
    tz /= tLen;

    // Orientation-preserving bitangent = cross(tangent, normal) so box->view has det = +1.
    const bx = ty * nz - tz * ny;
    const by = tz * nx - tx * nz;
    const bz = tx * ny - ty * nx;

    const ds = safeWorldMarkingDeltaS(camPos, item.pos, circumferenceM);
    const du = item.pos.u - camPos.u;
    const dh = item.pos.h - camPos.h;
    const radiusM = Math.max(MIN_RADIUS_M, Math.min(MAX_RADIUS_M, item.radiusM));
    const depthHalfM = Math.max(0.25, radiusM * 0.75);
    const tileIndex = Object.hasOwn(MARKING_STAMP_INDEX, item.stampId)
      ? MARKING_STAMP_INDEX[item.stampId]
      : 0;
    const pigmentSpec = Object.hasOwn(MARKING_PIGMENT_RENDER_SPECS, item.pigment)
      ? MARKING_PIGMENT_RENDER_SPECS[item.pigment]
      : MARKING_PIGMENT_RENDER_SPECS.ochre;

    const base = packed * DECAL_INSTANCE_FLOATS;
    // centerRadius
    outFloats[base + 0] = ds;
    outFloats[base + 1] = du;
    outFloats[base + 2] = dh;
    outFloats[base + 3] = radiusM;
    // tangentDepth
    outFloats[base + 4] = tx;
    outFloats[base + 5] = ty;
    outFloats[base + 6] = tz;
    outFloats[base + 7] = depthHalfM;
    // bitangentTile
    outFloats[base + 8] = bx;
    outFloats[base + 9] = by;
    outFloats[base + 10] = bz;
    outFloats[base + 11] = tileIndex;
    // normalWeather
    outFloats[base + 12] = nx;
    outFloats[base + 13] = ny;
    outFloats[base + 14] = nz;
    outFloats[base + 15] = clamp01(item.weathering);
    // albedoRough
    outFloats[base + 16] = pigmentSpec.albedo[0];
    outFloats[base + 17] = pigmentSpec.albedo[1];
    outFloats[base + 18] = pigmentSpec.albedo[2];
    outFloats[base + 19] = pigmentSpec.roughness;
    // emissiveShelter
    outFloats[base + 20] = pigmentSpec.emissive[0];
    outFloats[base + 21] = pigmentSpec.emissive[1];
    outFloats[base + 22] = pigmentSpec.emissive[2];
    outFloats[base + 23] = item.sheltered ? 1 : 0;

    packed++;
  }

  return packed;
}
