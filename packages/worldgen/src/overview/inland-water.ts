// Lakes and great rivers on the overview map (the arch in the sky), from every province's
// river network (decision 2026-12-08-overview-inland-water: build every network).
//
// The overview itself is made from sampleCoarse, which knows only the seas. Inland water
// needs the networks, which take 2 to 8 ms each in Chromium and number 300 to 47,000 a ring,
// so they come later: the render worker asks for every province's network at a priority below
// every tile, a few at a time, streams each packed buffer straight into cover/level grids via
// `addPackedNetworkToOverview` (avoiding `unpackNetwork` allocations), and uploads only bands
// intersecting dirty rows at most every 2 s.
//
// A texel turns to water when lakes and river channels cover at least half of it. Rivers are
// counted by their channel area (width x cell length), so only the widest show, and only on
// rings whose texels are small; lakes by their cells.
import { materials } from '@arcward/content';
import { floorMod, type OverviewData, type RingSpec } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { ringKey } from '@arcward/ringspec';
import { provincePeriodSOf, type RingContext } from '../context/ring-context.ts';
import { LAKE_EPHEMERAL } from '../water/network/lakes.ts';
import {
  PACKED_CROSSING_BYTES,
  PACKED_FEATURE_BYTES,
  PACKED_LAKE_BYTES,
  PACKED_LAKE_FLAGS_OFFSET,
  PACKED_NETWORK_HEADER_BYTES,
  packedNetworkLayout,
  WATER_NETWORK_VERSION,
} from '../water/network/pack.ts';
import { PROVINCE_ROW_MAX, PROVINCE_ROW_MIN, provinceIdOf } from '../water/network/province.ts';
import {
  CELL_EPHEMERAL,
  CELL_IN,
  CELL_LAKE,
  CELL_RIVER,
  CELL_SEA,
  type WaterNetwork,
} from '../water/network/tree.ts';
import {
  accumulatePackedNetworkWasm,
  applyInlandWaterBandWasm,
  markInlandWaterDirtyFromJs,
} from './preview/wasm/index.ts';
import { resolveOverviewOptionBBandPairs } from './profiles.ts';

/** Share of a texel that lakes and rivers must cover for it to show as water. */
export const OVERVIEW_WATER_COVER = 0.5;

const PROVINCE_ROW_COUNT = PROVINCE_ROW_MAX - PROVINCE_ROW_MIN + 1;
const DEFAULT_WATER_RGB: readonly [number, number, number] = [0.1, 0.2, 0.3];

let cachedWaterRgbBytes: readonly [number, number, number] | null = null;

function waterRgbBytesFromContent(): readonly [number, number, number] {
  if (cachedWaterRgbBytes) return cachedWaterRgbBytes;
  const mat = materials.find((m) => m.key === 'water');
  const c = mat ? mat.baseColorRGB : DEFAULT_WATER_RGB;
  cachedWaterRgbBytes = [
    Math.round(clamp(c[0], 0, 1) * 255),
    Math.round(clamp(c[1], 0, 1) * 255),
    Math.round(clamp(c[2], 0, 1) * 255),
  ];
  return cachedWaterRgbBytes;
}

/** Inland water gathered for one ring's overview map. */
export interface OverviewInlandWater {
  readonly ringKey: string;
  readonly width: number;
  readonly height: number;
  /** Square metres of lake and channel in each texel. */
  readonly coverM2: Float32Array;
  /** Lowest water surface in each texel, metres (+Infinity where none). */
  readonly levelM: Float32Array;
  /** Provinces already added. */
  readonly added: Set<number>;
  /** 1 where inland water has been stamped (so a later, lower lake can still lower it). */
  readonly stamped: Uint8Array;
  /** Water colour, RGBA8. */
  readonly rgb: readonly [number, number, number];
  readonly texelS: number;
  readonly texelU: number;
  /** Option B alternating land/window pair count (`> 0` keeps glass window bays dry). */
  readonly optionBBandPairs?: number;
}

function provinceIdAtIndex(periodS: number, startCol: number, index: number): number {
  const colRank = Math.floor(index / PROVINCE_ROW_COUNT);
  const rowIdx = index - colRank * PROVINCE_ROW_COUNT;
  const offset = colRank === 0 ? 0 : (colRank & 1) === 1 ? (colRank + 1) >> 1 : -(colRank >> 1);
  const cs = floorMod(startCol + offset, periodS);
  return provinceIdOf(cs, PROVINCE_ROW_MIN + rowIdx);
}

function assertPositiveFinite(caller: string, label: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${caller}: ${label} (${value}) must be finite and > 0`);
  }
}

function assertValidInlandWater(caller: string, w: OverviewInlandWater): void {
  if (!w || typeof w !== 'object') {
    throw new RangeError(`${caller}: inland-water accumulator must be an object`);
  }
  assertPositiveFinite(caller, 'texelS', w.texelS);
  assertPositiveFinite(caller, 'texelU', w.texelU);
  if (
    !Number.isSafeInteger(w.width) ||
    w.width < 1 ||
    !Number.isSafeInteger(w.height) ||
    w.height < 1
  ) {
    throw new RangeError(`${caller}: invalid overview dimensions (${w.width}x${w.height})`);
  }
  const n = w.width * w.height;
  if (
    !Number.isSafeInteger(n) ||
    !(w.coverM2 instanceof Float32Array) ||
    !(w.levelM instanceof Float32Array) ||
    !(w.stamped instanceof Uint8Array) ||
    w.coverM2.length < n ||
    w.levelM.length < n ||
    w.stamped.length < n ||
    !(w.added instanceof Set)
  ) {
    throw new RangeError(`${caller}: inland-water buffers do not match ${w.width}x${w.height}`);
  }
}

function startColumnForSM(sM: number, circumferenceM: number, periodS: number): number {
  const frac = floorMod(sM / circumferenceM, 1);
  const col = Math.floor(frac * periodS);
  if (!Number.isFinite(col) || col < 0) return 0;
  return col >= periodS ? periodS - 1 : col;
}

/** Total province count around `spec` without building a `RingContext` or ID array. */
export function overviewProvinceCount(spec: Pick<RingSpec, 'circumferenceM' | 'widthM'>): number {
  if (!spec || typeof spec !== 'object') {
    throw new RangeError('overviewProvinceCount: spec must be an object');
  }
  assertPositiveFinite('overviewProvinceCount', 'circumferenceM', spec.circumferenceM);
  assertPositiveFinite('overviewProvinceCount', 'widthM', spec.widthM);
  return provincePeriodSOf(spec) * PROVINCE_ROW_COUNT;
}

/** Starting province column nearest to `sM` (metres along the ring). */
export function overviewStartColumn(
  spec: Pick<RingSpec, 'circumferenceM' | 'widthM'>,
  sM: number,
): number {
  if (!spec || typeof spec !== 'object') {
    throw new RangeError('overviewStartColumn: spec must be an object');
  }
  assertPositiveFinite('overviewStartColumn', 'circumferenceM', spec.circumferenceM);
  assertPositiveFinite('overviewStartColumn', 'widthM', spec.widthM);
  if (!Number.isFinite(sM)) {
    throw new RangeError(`overviewStartColumn: sM (${sM}) must be finite`);
  }
  const periodS = provincePeriodSOf(spec);
  return startColumnForSM(sM, spec.circumferenceM, periodS);
}

/**
 * Returns the `index`-th province ID (`0 <= index < overviewProvinceCount(spec)`) in nearest-first
 * order around `startCol` in O(1) time with zero heap allocations.
 */
export function overviewProvinceAt(
  spec: Pick<RingSpec, 'circumferenceM' | 'widthM'>,
  startCol: number,
  index: number,
): number {
  if (!spec || typeof spec !== 'object') {
    throw new RangeError('overviewProvinceAt: spec must be an object');
  }
  assertPositiveFinite('overviewProvinceAt', 'circumferenceM', spec.circumferenceM);
  assertPositiveFinite('overviewProvinceAt', 'widthM', spec.widthM);
  const periodS = provincePeriodSOf(spec);
  const total = periodS * PROVINCE_ROW_COUNT;
  if (!Number.isSafeInteger(startCol)) {
    throw new RangeError(`overviewProvinceAt: startCol (${startCol}) must be a safe integer`);
  }
  if (!Number.isSafeInteger(index) || index < 0 || index >= total) {
    throw new RangeError(`overviewProvinceAt: index (${index}) out of range [0, ${total})`);
  }
  return provinceIdAtIndex(periodS, startCol, index);
}

/**
 * Every province of the ring, nearest first to the place `sM` (metres along the ring), so the
 * arch fills in from where the player stands.
 */
export function overviewProvinceOrder(ctx: RingContext, sM: number): number[] {
  if (!ctx?.spec || typeof ctx.spec !== 'object') {
    throw new RangeError('overviewProvinceOrder: ctx must be a valid RingContext');
  }
  assertPositiveFinite('overviewProvinceOrder', 'circumferenceM', ctx.spec.circumferenceM);
  if (!Number.isSafeInteger(ctx.provincePeriodS) || ctx.provincePeriodS < 1) {
    throw new RangeError(
      `overviewProvinceOrder: provincePeriodS (${ctx.provincePeriodS}) must be a positive safe integer`,
    );
  }
  if (!Number.isFinite(sM)) {
    throw new RangeError(`overviewProvinceOrder: sM (${sM}) must be finite`);
  }
  const periodS = ctx.provincePeriodS;
  const startCol = startColumnForSM(sM, ctx.spec.circumferenceM, periodS);
  const total = periodS * PROVINCE_ROW_COUNT;
  const out = new Array<number>(total);
  for (let i = 0; i < total; i++) {
    out[i] = provinceIdAtIndex(periodS, startCol, i);
  }
  return out;
}

function makeOverviewInlandWater(
  key: string,
  circumferenceM: number,
  widthM: number,
  width: number,
  height: number,
  rgb: readonly [number, number, number],
  optionBBandPairs = 0,
): OverviewInlandWater {
  assertPositiveFinite('overviewInlandWater', 'circumferenceM', circumferenceM);
  assertPositiveFinite('overviewInlandWater', 'widthM', widthM);
  if (!Number.isSafeInteger(width) || width < 1) {
    throw new RangeError(`overviewInlandWater: width (${width}) must be a positive safe integer`);
  }
  if (!Number.isSafeInteger(height) || height < 1) {
    throw new RangeError(`overviewInlandWater: height (${height}) must be a positive safe integer`);
  }
  const n = width * height;
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(
      `overviewInlandWater: texel buffer size (${width}x${height}) exceeds safe integer range`,
    );
  }
  return {
    ringKey: key,
    width,
    height,
    coverM2: new Float32Array(n),
    levelM: new Float32Array(n).fill(Number.POSITIVE_INFINITY),
    added: new Set(),
    stamped: new Uint8Array(n),
    rgb,
    texelS: circumferenceM / width,
    texelU: widthM / height,
    optionBBandPairs,
  };
}

/** An empty inland-water map for a `width` x `height` overview of this ring. */
export function createOverviewInlandWater(
  ctx: RingContext,
  width: number,
  height: number,
): OverviewInlandWater {
  const mat = ctx.materialsById[ctx.materialIds.water];
  const c = mat ? mat.baseColorRGB : DEFAULT_WATER_RGB;
  return makeOverviewInlandWater(
    ctx.ringKey,
    ctx.spec.circumferenceM,
    ctx.spec.widthM,
    width,
    height,
    [
      Math.round(clamp(c[0], 0, 1) * 255),
      Math.round(clamp(c[1], 0, 1) * 255),
      Math.round(clamp(c[2], 0, 1) * 255),
    ],
    resolveOverviewOptionBBandPairs(ctx.spec),
  );
}

/**
 * Lightweight equivalent of `createOverviewInlandWater` taking a `RingSpec` directly so callers
 * (such as the render worker's `worldgen-link`) skip full `ringContext()` sea-level calibration
 * and province-style table allocation.
 */
export function createOverviewInlandWaterForSpec(
  spec: RingSpec,
  width: number,
  height: number,
): OverviewInlandWater {
  return makeOverviewInlandWater(
    ringKey(spec),
    spec.circumferenceM,
    spec.widthM,
    width,
    height,
    waterRgbBytesFromContent(),
    resolveOverviewOptionBBandPairs(spec),
  );
}

const cellRowBounds: [number, number] = [0, -1];

function accumulateCellOverlap(
  w: OverviewInlandWater,
  half: number,
  invTexelS: number,
  cellA: number,
  ua: number,
  ub: number,
  ya: number,
  yb: number,
  sa: number,
  sb: number,
  areaM2: number,
  level: number,
): boolean {
  if (sb <= sa) return false;
  const xa = Math.floor(sa * invTexelS);
  // Subtract epsilon in texel space (not metre space) so large great-ring coordinates
  // (sb ~ 1e12 m, ulp ~ 1e-4 m) do not swallow 1e-9 and miss the single-texel fast path.
  const xb = Math.max(xa, Math.floor(sb * invTexelS - 1e-9));
  if (!Number.isSafeInteger(xa) || !Number.isSafeInteger(xb) || xb < xa || xb - xa > w.width) {
    return false;
  }
  const texelS = w.texelS;
  const texelU = w.texelU;
  const width = w.width;
  const coverM2 = w.coverM2;
  const levelM = w.levelM;
  if (ya === yb && xa === xb) {
    const ty0 = ya * texelU - half;
    const du = Math.min(ub, ty0 + texelU) - Math.max(ua, ty0);
    if (du <= 0) return false;
    const tx0 = xa * texelS;
    const ds = Math.min(sb, tx0 + texelS) - Math.max(sa, tx0);
    if (ds <= 0) return false;
    const x = xa >= 0 && xa < width ? xa : floorMod(xa, width);
    const t = ya * width + x;
    coverM2[t] = (coverM2[t] as number) + (areaM2 * ds * du) / cellA;
    if (Number.isFinite(level) && level < (levelM[t] as number)) levelM[t] = level;
    cellRowBounds[0] = ya;
    cellRowBounds[1] = ya + 1;
    return true;
  }
  let r0 = w.height;
  let r1 = -1;
  for (let y = ya; y <= yb; y++) {
    const ty0 = y * texelU - half;
    const du = Math.min(ub, ty0 + texelU) - Math.max(ua, ty0);
    if (du <= 0) continue;
    const rowBase = y * width;
    for (let xu = xa; xu <= xb; xu++) {
      const tx0 = xu * texelS;
      const ds = Math.min(sb, tx0 + texelS) - Math.max(sa, tx0);
      if (ds <= 0) continue;
      const x = xu >= 0 && xu < width ? xu : floorMod(xu, width);
      const t = rowBase + x;
      coverM2[t] = (coverM2[t] as number) + (areaM2 * ds * du) / cellA;
      if (Number.isFinite(level) && level < (levelM[t] as number)) levelM[t] = level;
      if (y < r0) r0 = y;
      if (y + 1 > r1) r1 = y + 1;
    }
  }
  if (r1 <= r0) return false;
  cellRowBounds[0] = r0;
  cellRowBounds[1] = r1;
  return true;
}

/**
 * Add one province's lakes and rivers. Returns the `[start, end)` rows it touched, or null
 * when it adds nothing (dry, no lakes, or already added).
 */
export function addNetworkToOverview(
  ctx: RingContext,
  w: OverviewInlandWater,
  net: WaterNetwork,
): [number, number] | null {
  if (!ctx?.spec || typeof ctx.spec !== 'object') {
    throw new RangeError('addNetworkToOverview: ctx must be a valid RingContext');
  }
  if (!net || typeof net !== 'object') {
    throw new RangeError('addNetworkToOverview: net must be an object');
  }
  assertPositiveFinite('addNetworkToOverview', 'widthM', ctx.spec.widthM);
  assertValidInlandWater('addNetworkToOverview', w);
  const maxCellM = w.texelS * w.width;
  const cellM = net.cellM;
  const cellA = cellM * cellM;
  if (
    !Number.isFinite(net.originS) ||
    !Number.isFinite(net.originU) ||
    !Number.isFinite(cellM) ||
    cellM <= 0 ||
    !Number.isFinite(cellA) ||
    cellM > maxCellM
  ) {
    throw new RangeError(
      `addNetworkToOverview: invalid network geometry (originS=${net.originS}, originU=${net.originU}, cellM=${cellM})`,
    );
  }
  if (!Number.isSafeInteger(net.nx) || net.nx < 0 || !Number.isSafeInteger(net.ny) || net.ny < 0) {
    throw new RangeError(`addNetworkToOverview: invalid grid dimensions (${net.nx}x${net.ny})`);
  }
  const cellCount = net.nx * net.ny;
  if (
    !Number.isSafeInteger(cellCount) ||
    !net.flags ||
    !net.levelM ||
    !net.widthM ||
    !net.lakeIndex ||
    net.flags.length < cellCount ||
    net.levelM.length < cellCount ||
    net.widthM.length < cellCount ||
    net.lakeIndex.length < cellCount
  ) {
    throw new RangeError(
      `addNetworkToOverview: network buffers shorter than ${net.nx}x${net.ny} (${cellCount})`,
    );
  }
  if (w.added.has(net.provinceId)) return null;
  w.added.add(net.provinceId);
  const W = ctx.spec.widthM;
  const half = W * 0.5;
  const invTexelS = 1 / w.texelS;
  let r0 = w.height;
  let r1 = -1;
  for (let j = 0; j < net.ny; j++) {
    // The cell's extent across u, clipped to the floor.
    const ua = Math.max(net.originU + j * cellM, -half);
    const ub = Math.min(net.originU + (j + 1) * cellM, half);
    if (ub <= ua) continue;
    const ya = Math.max(0, Math.min(w.height - 1, Math.floor(((ua + half) / W) * w.height)));
    const yb = Math.min(w.height - 1, Math.floor(((ub + half) / W) * w.height - 1e-9));
    if (yb < ya) continue;
    const rowOff = j * net.nx;
    for (let i = 0; i < net.nx; i++) {
      const idx = rowOff + i;
      const f = net.flags[idx] as number;
      if ((f & CELL_IN) === 0 || (f & CELL_SEA) !== 0) continue;
      let areaM2 = 0;
      if ((f & CELL_LAKE) !== 0) {
        const lake = net.lakes?.[net.lakeIndex[idx] as number];
        if (!lake || (lake.flags & LAKE_EPHEMERAL) !== 0) continue;
        areaM2 = cellA;
      } else if ((f & CELL_RIVER) !== 0 && (f & CELL_EPHEMERAL) === 0) {
        const riverW = net.widthM[idx] as number;
        if (!Number.isFinite(riverW) || riverW <= 0) continue;
        areaM2 = Math.min(riverW, cellM) * cellM;
      } else {
        continue;
      }
      const sa = net.originS + i * cellM;
      if (
        accumulateCellOverlap(
          w,
          half,
          invTexelS,
          cellA,
          ua,
          ub,
          ya,
          yb,
          sa,
          sa + cellM,
          areaM2,
          net.levelM[idx] as number,
        )
      ) {
        if (cellRowBounds[0] < r0) r0 = cellRowBounds[0];
        if (cellRowBounds[1] > r1) r1 = cellRowBounds[1];
      }
    }
  }
  if (r1 > r0) {
    markInlandWaterDirtyFromJs(w);
    return [r0, r1];
  }
  return null;
}

/**
 * Adds one province directly from a `packNetwork` / `genWaterNetwork` `ArrayBuffer` without
 * allocating intermediate typed arrays, crossings, lake polygons, or feature objects. Output
 * matches `addNetworkToOverview(ctx, w, unpackNetwork(buf))` identically.
 */
export function addPackedNetworkToOverview(
  spec: Pick<RingSpec, 'widthM'>,
  w: OverviewInlandWater,
  buf: ArrayBuffer,
): [number, number] | null {
  if (!spec || typeof spec !== 'object') {
    throw new RangeError('addPackedNetworkToOverview: spec must be an object');
  }
  assertPositiveFinite('addPackedNetworkToOverview', 'widthM', spec.widthM);
  assertValidInlandWater('addPackedNetworkToOverview', w);
  if (!(buf instanceof ArrayBuffer) || buf.byteLength < PACKED_NETWORK_HEADER_BYTES) {
    throw new RangeError('water network: buffer too short');
  }
  const v = new DataView(buf);
  const version = v.getUint8(0);
  if (version !== WATER_NETWORK_VERSION) {
    throw new RangeError(`water network: version ${version}, expected ${WATER_NETWORK_VERSION}`);
  }
  const provinceId = v.getUint32(4, true);
  const nx = v.getUint16(28, true);
  const ny = v.getUint16(30, true);
  const n = nx * ny;
  const nc = v.getUint32(36, true);
  const nl = v.getUint32(40, true);
  const nf = v.getUint32(44, true);
  const polyFloats = v.getUint32(48, true);
  if (polyFloats % 2 !== 0) {
    throw new RangeError('water network: odd lake polygon float count');
  }
  const L = packedNetworkLayout(n);
  const lakeAt = L.end + nc * PACKED_CROSSING_BYTES;
  const featAt = lakeAt + nl * PACKED_LAKE_BYTES + polyFloats * 4;
  const expectedBytes = featAt + nf * PACKED_FEATURE_BYTES;
  if (!Number.isSafeInteger(expectedBytes) || buf.byteLength !== expectedBytes) {
    throw new RangeError('water network: byte length does not match its header');
  }
  const originS = v.getFloat64(8, true);
  const originU = v.getFloat64(16, true);
  const cellM = v.getFloat32(24, true);
  const cellA = cellM * cellM;
  const maxCellM = w.texelS * w.width;
  if (
    !Number.isFinite(originS) ||
    !Number.isFinite(originU) ||
    !Number.isFinite(cellM) ||
    cellM <= 0 ||
    !Number.isFinite(cellA) ||
    cellM > maxCellM
  ) {
    throw new RangeError(
      `water network: invalid geometry (originS=${originS}, originU=${originU}, cellM=${cellM})`,
    );
  }
  if (w.added.has(provinceId)) return null;
  w.added.add(provinceId);

  const wasmTouched = accumulatePackedNetworkWasm(
    w,
    spec.widthM,
    buf,
    nx,
    ny,
    nl,
    lakeAt,
    originS,
    originU,
    cellM,
  );
  if (wasmTouched !== undefined) {
    return wasmTouched;
  }

  const W = spec.widthM;
  const half = W * 0.5;
  const invTexelS = 1 / w.texelS;
  const flags = new Uint8Array(buf, L.flags, n);
  const levelOff = L.level;
  const widthOff = L.width;
  const lakeIndexOff = L.lakeIndex;

  let r0 = w.height;
  let r1 = -1;
  for (let j = 0; j < ny; j++) {
    const ua = Math.max(originU + j * cellM, -half);
    const ub = Math.min(originU + (j + 1) * cellM, half);
    if (ub <= ua) continue;
    const ya = Math.max(0, Math.min(w.height - 1, Math.floor(((ua + half) / W) * w.height)));
    const yb = Math.min(w.height - 1, Math.floor(((ub + half) / W) * w.height - 1e-9));
    if (yb < ya) continue;
    const rowOff = j * nx;
    for (let i = 0; i < nx; i++) {
      const idx = rowOff + i;
      const f = flags[idx] as number;
      if ((f & CELL_IN) === 0 || (f & CELL_SEA) !== 0) continue;
      let areaM2 = 0;
      if ((f & CELL_LAKE) !== 0) {
        const lakeIdx = v.getUint16(lakeIndexOff + 2 * idx, true);
        if (lakeIdx >= nl) continue;
        const lakeFlags = v.getUint8(
          lakeAt + lakeIdx * PACKED_LAKE_BYTES + PACKED_LAKE_FLAGS_OFFSET,
        );
        if ((lakeFlags & LAKE_EPHEMERAL) !== 0) continue;
        areaM2 = cellA;
      } else if ((f & CELL_RIVER) !== 0 && (f & CELL_EPHEMERAL) === 0) {
        const riverW = v.getFloat32(widthOff + 4 * idx, true);
        if (!Number.isFinite(riverW) || riverW <= 0) continue;
        areaM2 = Math.min(riverW, cellM) * cellM;
      } else {
        continue;
      }
      const sa = originS + i * cellM;
      if (
        accumulateCellOverlap(
          w,
          half,
          invTexelS,
          cellA,
          ua,
          ub,
          ya,
          yb,
          sa,
          sa + cellM,
          areaM2,
          v.getFloat32(levelOff + 4 * idx, true),
        )
      ) {
        if (cellRowBounds[0] < r0) r0 = cellRowBounds[0];
        if (cellRowBounds[1] > r1) r1 = cellRowBounds[1];
      }
    }
  }
  if (r1 > r0) {
    markInlandWaterDirtyFromJs(w);
    return [r0, r1];
  }
  return null;
}

/**
 * Mark the texels of an overview band that inland water covers: A = 255, the water colour,
 * and the height lowered to the water surface. Pass optional `dirtyRows` (`[start, end)`) to
 * restrict scanning to rows touched since the previous flush. Returns whether anything changed.
 */
export function applyInlandWater(
  w: OverviewInlandWater,
  band: OverviewData,
  dirtyRows?: readonly [number, number],
): boolean {
  if (
    !w ||
    !band ||
    typeof w !== 'object' ||
    typeof band !== 'object' ||
    !Array.isArray(band.rows) ||
    band.rows.length < 2 ||
    !(band.albedo instanceof Uint8Array) ||
    !(band.heights instanceof Float32Array) ||
    !(w.coverM2 instanceof Float32Array) ||
    !(w.levelM instanceof Float32Array) ||
    !(w.stamped instanceof Uint8Array) ||
    !Array.isArray(w.rgb) ||
    w.rgb.length < 3 ||
    !Number.isSafeInteger(w.width) ||
    w.width < 1 ||
    !Number.isSafeInteger(w.height) ||
    w.height < 1
  ) {
    return false;
  }
  const totalTexels = w.width * w.height;
  if (
    !Number.isSafeInteger(totalTexels) ||
    w.coverM2.length < totalTexels ||
    w.levelM.length < totalTexels ||
    w.stamped.length < totalTexels
  ) {
    return false;
  }
  if (band.ringKey !== w.ringKey || band.width !== w.width || band.height !== w.height) {
    return false;
  }
  const [r0, r1] = band.rows;
  if (
    !Number.isSafeInteger(r0) ||
    !Number.isSafeInteger(r1) ||
    r0 < 0 ||
    r1 <= r0 ||
    r1 > w.height
  ) {
    return false;
  }
  const bandTexels = (r1 - r0) * w.width;
  if (
    !Number.isSafeInteger(bandTexels * 4) ||
    band.albedo.length < bandTexels * 4 ||
    band.heights.length < bandTexels
  ) {
    return false;
  }
  let yStart = r0;
  let yEnd = r1;
  if (dirtyRows !== undefined) {
    if (!Array.isArray(dirtyRows) || dirtyRows.length < 2) return false;
    const [d0, d1] = dirtyRows;
    if (!Number.isFinite(d0) || !Number.isFinite(d1)) return false;
    yStart = Math.max(r0, Math.floor(d0));
    yEnd = Math.min(r1, Math.ceil(d1));
  }
  if (yEnd <= yStart) return false;
  const need = OVERVIEW_WATER_COVER * w.texelS * w.texelU;
  if (!Number.isFinite(need) || need <= 0) return false;
  const optionBBandPairs =
    typeof w.optionBBandPairs === 'number' &&
    Number.isFinite(w.optionBBandPairs) &&
    w.optionBBandPairs > 0
      ? Math.floor(w.optionBBandPairs)
      : 0;
  if (optionBBandPairs === 0) {
    const wasmChanged = applyInlandWaterBandWasm(w, band, r0, yStart, yEnd, need);
    if (wasmChanged !== undefined) {
      return wasmChanged;
    }
  }
  const invWidth = 1 / w.width;
  let changed = false;
  for (let y = yStart; y < yEnd; y++) {
    for (let x = 0; x < w.width; x++) {
      if (optionBBandPairs > 0 && floorMod((x + 0.5) * invWidth * optionBBandPairs, 1) >= 0.5) {
        continue;
      }
      const t = y * w.width + x;
      const cover = w.coverM2[t] as number;
      if (!(cover >= need)) continue;
      const o = ((y - r0) * w.width + x) * 4;
      // Sea from the coarse map stays as it is; texels stamped before may still be lowered.
      if (band.albedo[o + 3] === 255 && w.stamped[t] === 0) continue;
      if (band.albedo[o + 3] !== 255) {
        band.albedo[o] = w.rgb[0] as number;
        band.albedo[o + 1] = w.rgb[1] as number;
        band.albedo[o + 2] = w.rgb[2] as number;
        band.albedo[o + 3] = 255;
        w.stamped[t] = 1;
        changed = true;
      }
      const h = (y - r0) * w.width + x;
      const level = Math.fround(w.levelM[t] as number);
      if (level < (band.heights[h] as number)) {
        band.heights[h] = level;
        changed = true;
      }
    }
  }
  return changed;
}
