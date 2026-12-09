// The network packed into one ArrayBuffer for `genWaterNetwork` (the layout is owned here;
// core sees it as opaque bytes). Little-endian, every section 4-byte aligned, version first.
//
// Header, 64 bytes:
//   0  u8   version (WATER_NETWORK_VERSION)
//   1  u8   flags: 1 dry, 2 terminal (closed basin)
//   2  u16  0
//   4  u32  provinceId
//   8  f64  originS, metres (unwrapped)
//  16  f64  originU, metres
//  24  f32  cellM
//  28  u16  nx
//  30  u16  ny
//  32  f32  rainfall, mm a year
//  36  u32  crossing count
//  40  u32  lake count
//  44  u32  feature count
//  48  u32  lake polygon float count (s, u pairs)
//  52  u32  0 (x3)
// Then, n = nx * ny, each padded to a multiple of 4 bytes:
//   u8[n] flags, u8[n] down, f32[n] groundM, f32[n] levelM, f32[n] dischargeM3s,
//   f32[n] widthM, f32[n] depthM, f32[n] speedMps, u16[n] lakeIndex
// Crossings, 48 bytes each:
//   u8 dir, u8 flags (1 ephemeral), u16 0, u32 other province, i32 cell, u32 0,
//   f64 sM (wrapped), f64 uM, f64 heightM, f64 dischargeM3s
// Lakes, 32 bytes each:
//   f32 levelM, f32 areaM2, f32 maxDepthM, i32 outletCell, u32 polygon start (floats),
//   u32 polygon floats, u32 cellCount, u8 flags, u8 0 x3
// Lake polygons: f32 pairs, metres from the lattice origin.
// Features, 24 bytes each:
//   u8 kind, u8 0 x3, i32 cell, f32 sRelM, f32 uRelM, f32 dropM, f32 dischargeM3s
import type { Lake } from './lakes.ts';
import type { Feature, NetworkCrossing, WaterNetwork } from './tree.ts';

export const WATER_NETWORK_VERSION = 1;
export const PACKED_NETWORK_HEADER_BYTES = 64;
export const PACKED_CROSSING_BYTES = 48;
export const PACKED_LAKE_BYTES = 32;
export const PACKED_LAKE_FLAGS_OFFSET = 28;
export const PACKED_FEATURE_BYTES = 24;

const HEADER_BYTES = PACKED_NETWORK_HEADER_BYTES;
const CROSSING_BYTES = PACKED_CROSSING_BYTES;
const LAKE_BYTES = PACKED_LAKE_BYTES;
const FEATURE_BYTES = PACKED_FEATURE_BYTES;

const pad4 = (x: number) => x + ((4 - (x % 4)) % 4);

/** Byte offsets of the packed per-cell sections inside a `packNetwork` buffer for `n = nx * ny`. */
export function packedNetworkLayout(n: number) {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RangeError('water network: invalid cell count');
  }
  const flags = HEADER_BYTES;
  const down = flags + pad4(n);
  const ground = down + pad4(n);
  const level = ground + 4 * n;
  const discharge = level + 4 * n;
  const width = discharge + 4 * n;
  const depth = width + 4 * n;
  const speed = depth + 4 * n;
  const lakeIndex = speed + 4 * n;
  const end = lakeIndex + pad4(2 * n);
  return { flags, down, ground, level, discharge, width, depth, speed, lakeIndex, end };
}

const layout = packedNetworkLayout;

export function packNetwork(net: WaterNetwork): ArrayBuffer {
  if (!net || typeof net !== 'object') {
    throw new RangeError('water network: invalid network object');
  }
  if (!Number.isInteger(net.provinceId) || net.provinceId < 0 || net.provinceId > 0xffff_ffff) {
    throw new RangeError(`water network: invalid provinceId (${net.provinceId})`);
  }
  if (
    !Number.isInteger(net.nx) ||
    net.nx < 0 ||
    net.nx > 0xffff ||
    !Number.isInteger(net.ny) ||
    net.ny < 0 ||
    net.ny > 0xffff
  ) {
    throw new RangeError(`water network: invalid dimensions (${net.nx}x${net.ny})`);
  }
  const n = net.nx * net.ny;
  const cellMf32 = Math.fround(net.cellM);
  if (
    !Number.isFinite(net.originS) ||
    !Number.isFinite(net.originU) ||
    !Number.isFinite(net.cellM) ||
    !Number.isFinite(cellMf32) ||
    (n > 0 ? cellMf32 <= 0 : cellMf32 < 0)
  ) {
    throw new RangeError(
      `water network: invalid geometry (originS=${net.originS}, originU=${net.originU}, cellM=${net.cellM})`,
    );
  }
  if (
    !net.flags ||
    !net.down ||
    !net.groundM ||
    !net.levelM ||
    !net.dischargeM3s ||
    !net.widthM ||
    !net.depthM ||
    !net.speedMps ||
    !net.lakeIndex ||
    !Array.isArray(net.crossings) ||
    !Array.isArray(net.lakes) ||
    !Array.isArray(net.features) ||
    net.flags.length < n ||
    net.down.length < n ||
    net.groundM.length < n ||
    net.levelM.length < n ||
    net.dischargeM3s.length < n ||
    net.widthM.length < n ||
    net.depthM.length < n ||
    net.speedMps.length < n ||
    net.lakeIndex.length < n
  ) {
    throw new RangeError(`water network: typed arrays shorter than ${net.nx}x${net.ny} (${n})`);
  }
  const L = layout(n);
  let polyFloats = 0;
  for (const l of net.lakes) {
    if (!l?.polygon || l.polygon.length % 2 !== 0) {
      throw new RangeError('water network: odd lake polygon float count');
    }
    polyFloats += l.polygon.length;
  }
  if (
    net.crossings.length > 0xffff_ffff ||
    net.lakes.length > 0xffff_ffff ||
    net.features.length > 0xffff_ffff ||
    polyFloats > 0xffff_ffff
  ) {
    throw new RangeError('water network: section count exceeds uint32 limit');
  }
  const crossAt = L.end;
  const lakeAt = crossAt + net.crossings.length * CROSSING_BYTES;
  const polyAt = lakeAt + net.lakes.length * LAKE_BYTES;
  const featAt = polyAt + polyFloats * 4;
  const total = featAt + net.features.length * FEATURE_BYTES;
  if (!Number.isSafeInteger(total)) {
    throw new RangeError('water network: packed byte length overflow');
  }

  const buf = new ArrayBuffer(total);
  const v = new DataView(buf);
  v.setUint8(0, WATER_NETWORK_VERSION);
  v.setUint8(1, (net.dry ? 1 : 0) | (net.terminal ? 2 : 0));
  v.setUint32(4, net.provinceId, true);
  v.setFloat64(8, net.originS, true);
  v.setFloat64(16, net.originU, true);
  v.setFloat32(24, net.cellM, true);
  v.setUint16(28, net.nx, true);
  v.setUint16(30, net.ny, true);
  v.setFloat32(32, net.rainMm, true);
  v.setUint32(36, net.crossings.length, true);
  v.setUint32(40, net.lakes.length, true);
  v.setUint32(44, net.features.length, true);
  v.setUint32(48, polyFloats, true);

  const u8 = new Uint8Array(buf);
  u8.set(net.flags.subarray(0, n), L.flags);
  u8.set(net.down.subarray(0, n), L.down);
  const f32s: [number, Float32Array][] = [
    [L.ground, net.groundM],
    [L.level, net.levelM],
    [L.discharge, net.dischargeM3s],
    [L.width, net.widthM],
    [L.depth, net.depthM],
    [L.speed, net.speedMps],
  ];
  for (const [at, arr] of f32s) {
    for (let i = 0; i < n; i++) v.setFloat32(at + 4 * i, arr[i] as number, true);
  }
  for (let i = 0; i < n; i++) v.setUint16(L.lakeIndex + 2 * i, net.lakeIndex[i] as number, true);

  let o = crossAt;
  for (const c of net.crossings) {
    v.setUint8(o, c.dir);
    v.setUint8(o + 1, c.ephemeral ? 1 : 0);
    v.setUint32(o + 4, c.dir === 0 ? c.from : c.to, true);
    v.setInt32(o + 8, c.cell, true);
    v.setFloat64(o + 16, c.sM, true);
    v.setFloat64(o + 24, c.uM, true);
    v.setFloat64(o + 32, c.heightM, true);
    v.setFloat64(o + 40, c.dischargeM3s, true);
    o += CROSSING_BYTES;
  }
  let pf = 0;
  o = lakeAt;
  for (const l of net.lakes) {
    v.setFloat32(o, l.levelM, true);
    v.setFloat32(o + 4, l.areaM2, true);
    v.setFloat32(o + 8, l.maxDepthM, true);
    v.setInt32(o + 12, l.outletCell, true);
    v.setUint32(o + 16, pf, true);
    v.setUint32(o + 20, l.polygon.length, true);
    v.setUint32(o + 24, l.cellCount, true);
    v.setUint8(o + 28, l.flags);
    for (let i = 0; i < l.polygon.length; i++) {
      v.setFloat32(polyAt + 4 * (pf + i), l.polygon[i] as number, true);
    }
    pf += l.polygon.length;
    o += LAKE_BYTES;
  }
  o = featAt;
  for (const f of net.features) {
    v.setUint8(o, f.kind);
    v.setInt32(o + 4, f.cell, true);
    v.setFloat32(o + 8, f.sRelM, true);
    v.setFloat32(o + 12, f.uRelM, true);
    v.setFloat32(o + 16, f.dropM, true);
    v.setFloat32(o + 20, f.dischargeM3s, true);
    o += FEATURE_BYTES;
  }
  return buf;
}

/** Read a packed network. Throws on an unknown version, invalid geometry, or a truncated buffer. */
export function unpackNetwork(buf: ArrayBuffer): WaterNetwork {
  if (!(buf instanceof ArrayBuffer) || buf.byteLength < HEADER_BYTES) {
    throw new RangeError('water network: buffer too short');
  }
  let v: DataView;
  try {
    v = new DataView(buf);
  } catch {
    throw new RangeError('water network: detached or invalid buffer');
  }
  const version = v.getUint8(0);
  if (version !== WATER_NETWORK_VERSION) {
    throw new RangeError(`water network: version ${version}, expected ${WATER_NETWORK_VERSION}`);
  }
  const hf = v.getUint8(1);
  const provinceId = v.getUint32(4, true);
  const originS = v.getFloat64(8, true);
  const originU = v.getFloat64(16, true);
  const cellM = v.getFloat32(24, true);
  const nx = v.getUint16(28, true);
  const ny = v.getUint16(30, true);
  const n = nx * ny;
  if (
    !Number.isFinite(originS) ||
    !Number.isFinite(originU) ||
    !Number.isFinite(cellM) ||
    (n > 0 ? cellM <= 0 : cellM < 0)
  ) {
    throw new RangeError(
      `water network: invalid geometry (originS=${originS}, originU=${originU}, cellM=${cellM})`,
    );
  }
  const nc = v.getUint32(36, true);
  const nl = v.getUint32(40, true);
  const nf = v.getUint32(44, true);
  const polyFloats = v.getUint32(48, true);
  if (polyFloats % 2 !== 0) {
    throw new RangeError('water network: odd lake polygon float count');
  }
  const L = layout(n);
  const crossAt = L.end;
  const lakeAt = crossAt + nc * CROSSING_BYTES;
  const polyAt = lakeAt + nl * LAKE_BYTES;
  const featAt = polyAt + polyFloats * 4;
  if (buf.byteLength !== featAt + nf * FEATURE_BYTES) {
    throw new RangeError('water network: byte length does not match its header');
  }
  const f32 = (at: number) => {
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = v.getFloat32(at + 4 * i, true);
    return a;
  };
  const lakeIndex = new Uint16Array(n);
  for (let i = 0; i < n; i++) lakeIndex[i] = v.getUint16(L.lakeIndex + 2 * i, true);

  const crossings: NetworkCrossing[] = [];
  for (let k = 0; k < nc; k++) {
    const o = crossAt + k * CROSSING_BYTES;
    const dir = v.getUint8(o) === 0 ? 0 : 1;
    const ephemeral = (v.getUint8(o + 1) & 1) !== 0;
    const other = v.getUint32(o + 4, true);
    crossings.push({
      dir,
      from: dir === 0 ? other : provinceId,
      to: dir === 0 ? provinceId : other,
      cell: v.getInt32(o + 8, true),
      sM: v.getFloat64(o + 16, true),
      uM: v.getFloat64(o + 24, true),
      heightM: v.getFloat64(o + 32, true),
      dischargeM3s: v.getFloat64(o + 40, true),
      ephemeral,
    });
  }
  const lakes: Lake[] = [];
  for (let k = 0; k < nl; k++) {
    const o = lakeAt + k * LAKE_BYTES;
    const start = v.getUint32(o + 16, true);
    const count = v.getUint32(o + 20, true);
    if (count % 2 !== 0 || start > polyFloats || count > polyFloats - start) {
      throw new RangeError('water network: lake polygon out of bounds');
    }
    const polygon = new Float32Array(count);
    for (let i = 0; i < count; i++) polygon[i] = v.getFloat32(polyAt + 4 * (start + i), true);
    lakes.push({
      levelM: v.getFloat32(o, true),
      areaM2: v.getFloat32(o + 4, true),
      maxDepthM: v.getFloat32(o + 8, true),
      outletCell: v.getInt32(o + 12, true),
      cellCount: v.getUint32(o + 24, true),
      flags: v.getUint8(o + 28),
      polygon,
    });
  }
  const features: Feature[] = [];
  for (let k = 0; k < nf; k++) {
    const o = featAt + k * FEATURE_BYTES;
    features.push({
      kind: v.getUint8(o),
      cell: v.getInt32(o + 4, true),
      sRelM: v.getFloat32(o + 8, true),
      uRelM: v.getFloat32(o + 12, true),
      dropM: v.getFloat32(o + 16, true),
      dischargeM3s: v.getFloat32(o + 20, true),
    });
  }
  return {
    provinceId,
    originS,
    originU,
    cellM,
    nx,
    ny,
    rainMm: v.getFloat32(32, true),
    dry: (hf & 1) !== 0,
    terminal: (hf & 2) !== 0,
    flags: new Uint8Array(buf, L.flags, n).slice(),
    down: new Uint8Array(buf, L.down, n).slice(),
    groundM: f32(L.ground),
    levelM: f32(L.level),
    dischargeM3s: f32(L.discharge),
    widthM: f32(L.width),
    depthM: f32(L.depth),
    speedMps: f32(L.speed),
    lakeIndex,
    crossings,
    lakes,
    features,
  };
}
