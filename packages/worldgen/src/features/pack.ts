// Zero-copy binary packing for `SectorFeatures` so `genSectorFeatures` worker jobs and
// persistent caches can transfer `ArrayBuffer` payloads without structured-cloning feature graphs.
import {
  FEATURE_KIND_IDS,
  type Feature,
  type FeatureKind,
  type RingKey,
  type SectorFeatures,
} from '@arcward/core';

/** Little-endian magic tag `'ARSF'` (Arcward Sector Features). */
export const SECTOR_FEATURES_PACK_MAGIC = 0x46535241;
export const SECTOR_FEATURES_PACK_VERSION = 1;
/** 24-byte 8-byte-aligned header: magic, version, i, j, count, reserved. */
export const SECTOR_FEATURES_HEADER_BYTES = 24;
/** 64 bytes per feature: 6 float64s (ts0, s, u, h, score, sizeM) + 4 uint32s (id, kindId, nameSeed, pad). */
export const SECTOR_FEATURES_RECORD_BYTES = 64;
const MAX_PACKED_FEATURES = 1024;

const KIND_BY_ID: readonly FeatureKind[] = (() => {
  const entries = Object.entries(FEATURE_KIND_IDS) as Array<[FeatureKind, number]>;
  const table: FeatureKind[] = new Array(entries.length);
  for (const [kind, id] of entries) {
    table[id] = kind;
  }
  return table;
})();

/**
 * Packs a `SectorFeatures` object into a compact, 8-byte-aligned transferable `ArrayBuffer`.
 * Losslessly preserves `Float64` ring coordinates, score, sizeM, and `Uint32` id/kind/nameSeed.
 */
export function packSectorFeatures(data: SectorFeatures): ArrayBuffer {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.features)) {
    throw new RangeError('packSectorFeatures: expected SectorFeatures object');
  }
  const count = Math.min(data.features.length, MAX_PACKED_FEATURES);
  const byteLength = SECTOR_FEATURES_HEADER_BYTES + count * SECTOR_FEATURES_RECORD_BYTES;
  const buf = new ArrayBuffer(byteLength);
  const view = new DataView(buf);

  view.setUint32(0, SECTOR_FEATURES_PACK_MAGIC, true);
  view.setUint32(4, SECTOR_FEATURES_PACK_VERSION, true);
  view.setInt32(8, Number.isFinite(data.i) ? Math.trunc(data.i) : 0, true);
  view.setInt32(12, Number.isFinite(data.j) ? Math.trunc(data.j) : 0, true);
  view.setUint32(16, count, true);
  view.setUint32(20, 0, true);

  let off = SECTOR_FEATURES_HEADER_BYTES;
  for (let idx = 0; idx < count; idx++) {
    const f = data.features[idx] as Feature;
    const kindId = Object.hasOwn(FEATURE_KIND_IDS, f.kind) ? FEATURE_KIND_IDS[f.kind] : 0;
    view.setFloat64(off + 0, f.pos.ts0, true);
    view.setFloat64(off + 8, f.pos.s, true);
    view.setFloat64(off + 16, f.pos.u, true);
    view.setFloat64(off + 24, f.pos.h, true);
    view.setFloat64(off + 32, f.score, true);
    view.setFloat64(off + 40, f.sizeM, true);
    view.setUint32(off + 48, f.id >>> 0, true);
    view.setUint32(off + 52, kindId >>> 0, true);
    view.setUint32(off + 56, f.nameSeed >>> 0, true);
    view.setUint32(off + 60, 0, true);
    off += SECTOR_FEATURES_RECORD_BYTES;
  }
  return buf;
}

/**
 * Unpacks a binary `ArrayBuffer` produced by `packSectorFeatures` back into `SectorFeatures`.
 * Throws `RangeError` on invalid magic, unsupported version, or truncated/corrupt payloads.
 */
export function unpackSectorFeatures(ringKey: RingKey, buf: ArrayBuffer): SectorFeatures {
  if (!(buf instanceof ArrayBuffer) || buf.byteLength < SECTOR_FEATURES_HEADER_BYTES) {
    throw new RangeError('unpackSectorFeatures: buffer too small for header');
  }
  const view = new DataView(buf);
  const magic = view.getUint32(0, true);
  if (magic !== SECTOR_FEATURES_PACK_MAGIC) {
    throw new RangeError(`unpackSectorFeatures: bad magic 0x${magic.toString(16)}`);
  }
  const version = view.getUint32(4, true);
  if (version !== SECTOR_FEATURES_PACK_VERSION) {
    throw new RangeError(`unpackSectorFeatures: unsupported version ${version}`);
  }
  const i = view.getInt32(8, true);
  const j = view.getInt32(12, true);
  const count = view.getUint32(16, true);
  if (count > MAX_PACKED_FEATURES) {
    throw new RangeError(`unpackSectorFeatures: count ${count} exceeds limit`);
  }
  const expectedBytes = SECTOR_FEATURES_HEADER_BYTES + count * SECTOR_FEATURES_RECORD_BYTES;
  if (buf.byteLength !== expectedBytes) {
    throw new RangeError(
      `unpackSectorFeatures: byteLength ${buf.byteLength} !== expected ${expectedBytes}`,
    );
  }

  const features: Feature[] = new Array(count);
  let off = SECTOR_FEATURES_HEADER_BYTES;
  for (let idx = 0; idx < count; idx++) {
    const ts0 = view.getFloat64(off + 0, true);
    const s = view.getFloat64(off + 8, true);
    const u = view.getFloat64(off + 16, true);
    const h = view.getFloat64(off + 24, true);
    const score = view.getFloat64(off + 32, true);
    const sizeM = view.getFloat64(off + 40, true);
    const id = view.getUint32(off + 48, true);
    const kindId = view.getUint32(off + 52, true);
    const nameSeed = view.getUint32(off + 56, true);
    const kind = KIND_BY_ID[kindId];
    if (!kind) {
      throw new RangeError(`unpackSectorFeatures: invalid feature kindId ${kindId}`);
    }
    features[idx] = {
      id,
      kind,
      pos: { ts0, s, u, h },
      score,
      sizeM,
      nameSeed,
    };
    off += SECTOR_FEATURES_RECORD_BYTES;
  }

  return { ringKey, i, j, features };
}
