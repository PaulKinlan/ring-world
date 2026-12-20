// Zero-allocation Float64 floating-origin culling and 64 B GPU instance packing for `?flags=building`.
import {
  absS,
  deltaPosS,
  floorMod,
  type Rgb,
  type RingKey,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import {
  BUILDING_DRAW_DISTANCE_M,
  BUILDING_INSTANCE_FLOATS,
  BUILDING_PART_COUNT,
  BUILDING_PART_ID,
  BUILDING_PART_KINDS,
  BUILDING_PREVIEW_BLOCKED,
  BUILDING_PREVIEW_NONE,
  BUILDING_PREVIEW_PLACED,
  BUILDING_PREVIEW_VALID,
  type BuildingRenderBatch,
  type BuildingRenderItem,
  MAX_VISIBLE_BUILDINGS,
} from './types.ts';
import { packBuildingBatchWithWasm } from './wasm.ts';

const LOCAL_PART_COUNT = BUILDING_PART_COUNT;
const LOCAL_INSTANCE_FLOATS = BUILDING_INSTANCE_FLOATS;
const LOCAL_PREVIEW_VALID = BUILDING_PREVIEW_VALID;
const LOCAL_PREVIEW_BLOCKED = BUILDING_PREVIEW_BLOCKED;
const LOCAL_PREVIEW_PLACED = BUILDING_PREVIEW_PLACED;
const LOCAL_PREVIEW_NONE = BUILDING_PREVIEW_NONE;
const LOCAL_TILE_BASE_M = TILE_BASE_M;

export interface BuildingPackScratch {
  readonly maxVisible: number;
  readonly instanceData: Float32Array;
  readonly partCounts: Int32Array;
  readonly partOffsets: Int32Array;
  readonly partCursors: Int32Array;
  readonly ghostCounts: Int32Array;
  readonly ghostOffsets: Int32Array;
  readonly ghostCursors: Int32Array;
  readonly bucketIndices: Int32Array;
  readonly bucketDs: Float32Array;
  readonly bucketDu: Float32Array;
}

export function createBuildingPackScratch(maxVisible = MAX_VISIBLE_BUILDINGS): BuildingPackScratch {
  return {
    maxVisible,
    instanceData: new Float32Array(maxVisible * LOCAL_INSTANCE_FLOATS),
    partCounts: new Int32Array(LOCAL_PART_COUNT),
    partOffsets: new Int32Array(LOCAL_PART_COUNT),
    partCursors: new Int32Array(LOCAL_PART_COUNT),
    ghostCounts: new Int32Array(LOCAL_PART_COUNT),
    ghostOffsets: new Int32Array(LOCAL_PART_COUNT),
    ghostCursors: new Int32Array(LOCAL_PART_COUNT),
    bucketIndices: new Int32Array(maxVisible),
    bucketDs: new Float32Array(maxVisible),
    bucketDu: new Float32Array(maxVisible),
  };
}

function normalizePreviewMode(raw: number | undefined): number {
  if (raw === LOCAL_PREVIEW_VALID) return LOCAL_PREVIEW_VALID;
  if (raw === LOCAL_PREVIEW_BLOCKED) return LOCAL_PREVIEW_BLOCKED;
  if (raw === LOCAL_PREVIEW_PLACED) return LOCAL_PREVIEW_PLACED;
  return LOCAL_PREVIEW_NONE;
}

function clampFinite(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo;
  return x < lo ? lo : Math.min(x, hi);
}

const FALLBACK_TINT: Rgb = [0.34, 0.32, 0.29];

export type BuildingHabitatRing = Pick<RingSpec, 'circumferenceM'> & {
  readonly ends?: RingSpec['ends'];
  readonly bands?: RingSpec['bands'];
  readonly generator?: RingSpec['generator'];
};

function resolveOptionBPairs(ring: BuildingHabitatRing | null | undefined): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  const rawGen = ring.generator;
  if (
    ring.bands === undefined &&
    typeof rawGen === 'string' &&
    rawGen.trim().toLowerCase() === 'oneill-banded-v1'
  ) {
    return 3;
  }
  return 0;
}

/**
 * Wraps `RingPos` onto `[0, circumferenceM)` without float64 `ts0 * TILE_BASE_M` overflow
 * (e.g. `ts0 = 5 * 2 ** 1018`).
 */
export function wrapBuildingAbsS(
  pos: Readonly<Pick<RingPos, 'ts0' | 's'>> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return Number.NaN;
  }
  _optBPos.ts0 = pos.ts0;
  _optBPos.s = pos.s;
  const raw = absS(_optBPos);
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
export function safeBuildingDeltaS(
  from: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  to: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || !(circumferenceM > 0)) return Number.NaN;
  const direct = deltaPosS(from as RingPos, to as RingPos, circumferenceM);
  if (Number.isFinite(direct)) return direct;
  const a = wrapBuildingAbsS(from, circumferenceM);
  const b = wrapBuildingAbsS(to, circumferenceM);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  const half = circumferenceM * 0.5;
  let d = floorMod(b - a + half, circumferenceM) - half;
  if (d === 0) d = 0;
  return d;
}

const _optBPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const _deltaPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
const _optBRing: { ends: 'caps'; bands: number } = { ends: 'caps', bands: 6 };

/**
 * Multi-tile overflow-safe `absS(pos)` O'Neill Option B `3L+3W` glass-window strip guard
 * (normalizing even `6`, odd `3`, and defaulted trimmed lowercase `oneill-banded-v1` -> `3` pairs;
 * returns `false` on Open Rings & Option A).
 */
export function isBuildingPosInOneillWindow(
  ring: BuildingHabitatRing | null | undefined,
  pos: Readonly<Pick<RingPos, 'ts0' | 's'>>,
): boolean {
  const pairs = resolveOptionBPairs(ring);
  if (pairs <= 0 || !ring) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const rawS = wrapBuildingAbsS(pos, circ);
  if (!Number.isFinite(rawS)) return false;
  const uNorm = floorMod(rawS, circ) / circ;
  if (ring.bands === undefined) {
    _optBRing.bands = pairs * 2;
    return isOneillWindowStrip(_optBRing, uNorm);
  }
  return isOneillWindowStrip(ring, uNorm);
}

const DEFAULT_PART_TINTS: readonly Rgb[] = [
  [0.24, 0.16, 0.09], // timber-beam: weathered cedar
  [0.34, 0.32, 0.29], // stone-wall: dressed limestone
  [0.18, 0.21, 0.25], // roof-slate: dark blue-grey slate
  [0.36, 0.38, 0.42], // alloy-strut: brushed builder titanium
  [0.26, 0.24, 0.22], // shelter-beacon: dark hearth basalt
];
const DEFAULT_TINTS_FLAT = new Float32Array([
  0.24, 0.16, 0.09, 0.34, 0.32, 0.29, 0.18, 0.21, 0.25, 0.36, 0.38, 0.42, 0.26, 0.24, 0.22,
]);

/**
 * Packs visible modular building structures around `camPos` with Float64 ring-seam wrapping
 * into sorted `64 B` GPU instances grouped by `kindId` (`0..4`), zero heap allocations.
 */
export function packBuildingBatchInto(
  batch: BuildingRenderBatch,
  camPos: Readonly<RingPos>,
  circumferenceM: number,
  scratch: BuildingPackScratch,
  drawDistanceM = BUILDING_DRAW_DISTANCE_M,
  ring?: BuildingHabitatRing | null,
  onlyLocal = false,
): number {
  const counts = scratch.partCounts;
  const offsets = scratch.partOffsets;
  const cursors = scratch.partCursors;
  const ghostCounts = scratch.ghostCounts;
  const ghostOffsets = scratch.ghostOffsets;
  const ghostCursors = scratch.ghostCursors;
  counts.fill(0);
  offsets.fill(0);
  cursors.fill(0);
  ghostCounts.fill(0);
  ghostOffsets.fill(0);
  ghostCursors.fill(0);

  if (batch.count <= 0 || !(drawDistanceM > 0) || !(circumferenceM > 0)) return 0;
  const camTs0 = camPos.ts0;
  const camS = camPos.s;
  const camU = camPos.u;
  const camH = camPos.h;
  if (
    !Number.isFinite(camTs0) ||
    !Number.isFinite(camS) ||
    !Number.isFinite(camU) ||
    !Number.isFinite(camH)
  ) {
    return 0;
  }

  const maxCap = scratch.maxVisible;
  const maxDistSq = drawDistanceM * drawDistanceM;
  const kindsArr = batch.partKindId ?? batch.kindId;
  if (!kindsArr) return 0;
  const sArr = batch.s;
  const uArr = batch.u;
  const hArr = batch.h;
  const limit = Math.min(batch.count, sArr.length, uArr.length, hArr.length, kindsArr.length);
  if (limit <= 0) return 0;

  const filterOptionB = resolveOptionBPairs(ring) > 0;
  // The WASM packer has no ownership lane.
  if (!filterOptionB && !onlyLocal) {
    const wasmVisible = packBuildingBatchWithWasm(
      batch,
      camTs0,
      camS,
      camU,
      camH,
      circumferenceM,
      maxDistSq,
      scratch,
      limit,
    );
    if (wasmVisible >= 0) return wasmVisible;
  }

  let visible = 0;
  const bIdx = scratch.bucketIndices;
  const bDs = scratch.bucketDs;
  const bDu = scratch.bucketDu;
  const ts0Arr = batch.ts0;
  const ownedArr = batch.ownedByLocal;
  const previewArr = batch.preview;
  const previewLen = previewArr ? previewArr.length : 0;
  const circTiles = circumferenceM / LOCAL_TILE_BASE_M;
  const halfTiles = circTiles * 0.5;
  const halfC = circumferenceM * 0.5;
  const maxKind = LOCAL_PART_COUNT - 1;

  for (let i = 0; i < limit && visible < maxCap; i++) {
    if (onlyLocal && ownedArr?.[i] !== 1) continue;
    const bTs0 = ts0Arr ? (ts0Arr[i] ?? 0) : 0;
    const bs = sArr[i] ?? 0;
    const bu = uArr[i] ?? 0;
    const bh = hArr[i] ?? 0;
    if (
      !Number.isFinite(bTs0) ||
      !Number.isFinite(bs) ||
      !Number.isFinite(bu) ||
      !Number.isFinite(bh)
    ) {
      continue;
    }
    const rawPv = i < previewLen ? (previewArr as Uint8Array)[i] : 0;
    const pMode =
      rawPv === LOCAL_PREVIEW_VALID ||
      rawPv === LOCAL_PREVIEW_BLOCKED ||
      rawPv === LOCAL_PREVIEW_PLACED
        ? rawPv
        : LOCAL_PREVIEW_NONE;
    const isGhost = pMode === LOCAL_PREVIEW_VALID || pMode === LOCAL_PREVIEW_BLOCKED;
    if (filterOptionB && !isGhost) {
      _optBPos.ts0 = bTs0;
      _optBPos.s = bs;
      if (isBuildingPosInOneillWindow(ring, _optBPos)) continue;
    }

    let dt = (bTs0 - camTs0) % circTiles;
    if (dt > halfTiles) dt -= circTiles;
    else if (dt < -halfTiles) dt += circTiles;
    let ds = (dt * LOCAL_TILE_BASE_M + (bs - camS)) % circumferenceM;
    if (ds > halfC) ds -= circumferenceM;
    else if (ds <= -halfC) ds += circumferenceM;
    if (!Number.isFinite(ds)) {
      _deltaPos.ts0 = bTs0;
      _deltaPos.s = bs;
      ds = safeBuildingDeltaS(camPos, _deltaPos, circumferenceM);
    }

    const du = bu - camU;
    const dh = bh - camH;
    if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) continue;

    if (ds * ds + du * du + dh * dh > maxDistSq) continue;

    const rawK = kindsArr[i] ?? 0;
    const kId = rawK < 0 ? 0 : Math.min(rawK, maxKind);
    if (isGhost) {
      ghostCounts[kId] = (ghostCounts[kId] ?? 0) + 1;
    } else {
      counts[kId] = (counts[kId] ?? 0) + 1;
    }
    bIdx[visible] = i;
    bDs[visible] = ds;
    bDu[visible] = du;
    visible++;
  }

  if (visible === 0) return 0;

  let running = 0;
  for (let p = 0; p < LOCAL_PART_COUNT; p++) {
    offsets[p] = running;
    cursors[p] = running;
    running += counts[p] ?? 0;
  }
  for (let p = 0; p < LOCAL_PART_COUNT; p++) {
    ghostOffsets[p] = running;
    ghostCursors[p] = running;
    running += ghostCounts[p] ?? 0;
  }

  const out = scratch.instanceData;
  const fallbackProvince = batch.provinceTint;
  const hasProv = fallbackProvince !== undefined;
  const provR = hasProv ? fallbackProvince[0] : 0;
  const provG = hasProv ? fallbackProvince[1] : 0;
  const provB = hasProv ? fallbackProvince[2] : 0;
  const shelteredArr = batch.enclosed ?? batch.sheltered;
  const weatherArr = batch.patina ?? batch.weathering;
  const scaleArr = batch.scale;
  const sxArr = batch.scaleX;
  const syArr = batch.scaleY;
  const szArr = batch.scaleZ;
  const yawArr = batch.yawRad;
  const pitchArr = batch.pitchRad;
  const seedArr = batch.seed;
  const tintRArr = batch.tintR;
  const tintGArr = batch.tintG;
  const tintBArr = batch.tintB;

  for (let k = 0; k < visible; k++) {
    const srcIdx = bIdx[k] as number;
    const rawK = kindsArr[srcIdx] ?? 0;
    const kId = rawK < 0 ? 0 : Math.min(rawK, maxKind);
    const rawPv = srcIdx < previewLen ? (previewArr as Uint8Array)[srcIdx] : 0;
    const pMode =
      rawPv === LOCAL_PREVIEW_VALID ||
      rawPv === LOCAL_PREVIEW_BLOCKED ||
      rawPv === LOCAL_PREVIEW_PLACED
        ? rawPv
        : LOCAL_PREVIEW_NONE;
    const isGhost = pMode === LOCAL_PREVIEW_VALID || pMode === LOCAL_PREVIEW_BLOCKED;
    const slot = isGhost ? (ghostCursors[kId] as number) : (cursors[kId] as number);
    if (isGhost) {
      ghostCursors[kId] = slot + 1;
    } else {
      cursors[kId] = slot + 1;
    }

    const ds = bDs[k] as number;
    const du = bDu[k] as number;
    const hAbs = hArr[srcIdx] ?? 0;
    const uScale = scaleArr ? clampFinite(scaleArr[srcIdx] ?? 1, 0.25, 4.0) : 1;
    const sx = sxArr ? clampFinite(sxArr[srcIdx] ?? uScale, 0.2, 6.0) : uScale;
    const sy = syArr ? clampFinite(syArr[srcIdx] ?? uScale, 0.2, 6.0) : uScale;
    const sz = szArr ? clampFinite(szArr[srcIdx] ?? uScale, 0.2, 6.0) : uScale;
    const rawYaw = yawArr[srcIdx];
    const yaw = Number.isFinite(rawYaw) ? (rawYaw as number) : 0;
    const rawPitch = pitchArr ? pitchArr[srcIdx] : 0;
    const pitch = pitchArr && Number.isFinite(rawPitch) ? (rawPitch as number) : 0;
    const sheltered = shelteredArr ? ((shelteredArr[srcIdx] ?? 0) > 0 ? 1 : 0) : 0;
    const weather = weatherArr ? clampFinite(weatherArr[srcIdx] ?? 0.2, 0, 1) : 0.2;
    const seedNorm = seedArr ? (((seedArr[srcIdx] ?? 0) & 255) / 255) * 2 - 1 : 0;
    const toneJitter = 1 + seedNorm * 0.08;

    const tintBase = kId * 3;
    const defR = hasProv ? provR : (DEFAULT_TINTS_FLAT[tintBase] ?? 0.34);
    const defG = hasProv ? provG : (DEFAULT_TINTS_FLAT[tintBase + 1] ?? 0.32);
    const defB = hasProv ? provB : (DEFAULT_TINTS_FLAT[tintBase + 2] ?? 0.29);
    const r = (tintRArr ? (tintRArr[srcIdx] ?? defR) : defR) * toneJitter;
    const g = (tintGArr ? (tintGArr[srcIdx] ?? defG) : defG) * toneJitter;
    const b = (tintBArr ? (tintBArr[srcIdx] ?? defB) : defB) * toneJitter;

    const base = slot * LOCAL_INSTANCE_FLOATS;
    // vec4 posBase: ds, du, absH, yawRad
    out[base + 0] = ds;
    out[base + 1] = du;
    out[base + 2] = hAbs;
    out[base + 3] = yaw;

    // vec4 scaleMeta: scaleX, scaleY, scaleZ, pitchRad
    out[base + 4] = sx;
    out[base + 5] = sy;
    out[base + 6] = sz;
    out[base + 7] = pitch;

    // vec4 tintSheltered: linear PBR tint [0.02, 0.65], w = sheltered/enclosed glow (0/1)
    out[base + 8] = clampFinite(r, 0.02, 0.65);
    out[base + 9] = clampFinite(g, 0.02, 0.65);
    out[base + 10] = clampFinite(b, 0.02, 0.65);
    out[base + 11] = sheltered;

    // vec4 stateMeta: kindId, weathering/patina [0..1], seedNorm [-1..1], previewMode (0..3)
    out[base + 12] = kId;
    out[base + 13] = weather;
    out[base + 14] = seedNorm;
    out[base + 15] = pMode;
  }

  return visible;
}

export function buildBuildingBatchFromItems(
  ringKey: RingKey,
  items: readonly BuildingRenderItem[],
): BuildingRenderBatch {
  const n = items.length;
  const ownedByLocal = new Uint8Array(n);
  const ts0 = new Float64Array(n);
  const s = new Float64Array(n);
  const u = new Float64Array(n);
  const h = new Float32Array(n);
  const yawRad = new Float32Array(n);
  const pitchRad = new Float32Array(n);
  const scale = new Float32Array(n);
  const kindId = new Uint8Array(n);
  const sheltered = new Uint8Array(n);
  const weathering = new Float32Array(n);
  const tintR = new Float32Array(n);
  const tintG = new Float32Array(n);
  const tintB = new Float32Array(n);
  let preview: Uint8Array | undefined;

  for (let i = 0; i < n; i++) {
    const it = items[i] as BuildingRenderItem;
    if (it.ownedByLocal === true) ownedByLocal[i] = 1;
    const kId = BUILDING_PART_ID[it.kind] ?? 1;
    const def = DEFAULT_PART_TINTS[kId] ?? FALLBACK_TINT;
    ts0[i] = it.ts0 ?? 0;
    s[i] = it.s;
    u[i] = it.u;
    h[i] = it.h;
    yawRad[i] = it.yawRad;
    pitchRad[i] = it.pitchRad ?? 0;
    scale[i] = it.scale ?? 1;
    kindId[i] = kId;
    sheltered[i] = it.sheltered ? 1 : 0;
    weathering[i] = it.weathering ?? 0.2;
    tintR[i] = clampFinite(it.tintRgb?.[0] ?? def[0], 0.02, 0.65);
    tintG[i] = clampFinite(it.tintRgb?.[1] ?? def[1], 0.02, 0.65);
    tintB[i] = clampFinite(it.tintRgb?.[2] ?? def[2], 0.02, 0.65);
    if (it.preview !== undefined) {
      if (!preview) preview = new Uint8Array(n);
      preview[i] = normalizePreviewMode(it.preview);
    }
  }

  return {
    ringKey,
    count: n,
    ownedByLocal,
    ts0,
    s,
    u,
    h,
    yawRad,
    pitchRad,
    scale,
    kindId,
    sheltered,
    weathering,
    ...(preview ? { preview } : {}),
    tintR,
    tintG,
    tintB,
  };
}

/** Deterministic modular shelter settlement preview around `center` for benches and tests. */
export function generateProceduralSettlementBatch(
  ring: RingSpec,
  ringKey: RingKey,
  center: Readonly<RingPos>,
  count: number,
  radiusM = 280,
): BuildingRenderBatch {
  const s32 = Number(BigInt.asUintN(32, ring.seed)) >>> 0;
  let state = (s32 ^ 0x9e3779b9) >>> 0;
  const next = () => {
    state = (Math.imul(state ^ (state >>> 15), 0x45d9f3b) + 0x27d4eb2d) >>> 0;
    return state / 4294967296;
  };

  const items: BuildingRenderItem[] = [];
  for (let i = 0; i < count; i++) {
    const kind = BUILDING_PART_KINDS[i % BUILDING_PART_COUNT] ?? 'stone-wall';
    const ang = (i / Math.max(1, count)) * Math.PI * 2 + next() * 0.2;
    const dist = 6 + next() * (radiusM - 6);
    items.push({
      kind,
      ts0: center.ts0,
      s: center.s + Math.cos(ang) * dist,
      u: center.u + Math.sin(ang) * dist,
      h: center.h,
      yawRad: Math.floor(next() * 4) * (Math.PI * 0.5),
      scale: 0.9 + next() * 0.35,
      sheltered: i % 3 === 0,
      weathering: 0.1 + next() * 0.45,
    });
  }
  return buildBuildingBatchFromItems(ringKey, items);
}
