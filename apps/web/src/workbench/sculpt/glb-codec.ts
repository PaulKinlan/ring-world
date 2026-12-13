// Pure browser/Node decoder for Arcward's runtime `MODEL_VERTEX_LAYOUT` .glb subset (#5860).
import {
  type DecodedModel,
  MODEL_MASK,
  MODEL_MASK_BYTES,
  MODEL_VERTEX_LAYOUT,
  type ModelBounds,
  type ModelLodRange,
  type SourceMesh,
} from '@arcward/core';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const MODE_TRIANGLES = 4;
const SNORM16_MAX = 32767;
const MAX_GLB_BYTES = 64 * 1024 * 1024;
const COMP_UBYTE = 5121;
const COMP_USHORT = 5123;
const COMP_UINT = 5125;

const utf8Decoder = new TextDecoder();

function signNotZero(v: number): number {
  return v >= 0 ? 1 : -1;
}

/** Encodes a unit normal `(x, y, z)` to `snorm16x2` octahedral coordinates in `[-32767, 32767]`. */
export function octEncodeSnorm16(x: number, y: number, z: number): readonly [number, number] {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return [0, 0];
  const l1 = Math.abs(x) + Math.abs(y) + Math.abs(z);
  if (!Number.isFinite(l1) || l1 === 0) return [0, 0];
  let u = x / l1;
  let v = y / l1;
  if (z < 0) {
    const fu = (1 - Math.abs(v)) * signNotZero(u);
    const fv = (1 - Math.abs(u)) * signNotZero(v);
    u = fu;
    v = fv;
  }
  return [
    Math.round(Math.max(-1, Math.min(1, u)) * SNORM16_MAX),
    Math.round(Math.max(-1, Math.min(1, v)) * SNORM16_MAX),
  ];
}

/** Decodes `snorm16x2` octahedral normal components back into a unit `[nx, ny, nz]` normal. */
export function octDecodeSnorm16(ex: number, ey: number): readonly [number, number, number] {
  let x = Number.isFinite(ex) ? Math.max(-1, Math.min(1, ex / SNORM16_MAX)) : 0;
  let y = Number.isFinite(ey) ? Math.max(-1, Math.min(1, ey / SNORM16_MAX)) : 0;
  const z = 1 - Math.abs(x) - Math.abs(y);
  const t = Math.max(-z, 0);
  x += x >= 0 ? -t : t;
  y += y >= 0 ? -t : t;
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

function toArrayBuffer(input: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (input instanceof ArrayBuffer) return input;
  const out = new Uint8Array(input.byteLength);
  out.set(input);
  return out.buffer;
}

export function computeMeshBounds(positions: Float32Array): ModelBounds {
  if (positions.length === 0) return { min: [0, 0, 0], max: [0, 0, 0], radius: 0 };
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let maxR = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i] ?? 0;
    const y = positions[i + 1] ?? 0;
    const z = positions[i + 2] ?? 0;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
    const r = Math.hypot(x, y, z);
    if (r > maxR) maxR = r;
  }
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    radius: Math.fround(maxR * (1 + 1e-6)),
  };
}

export function attrOffset(name: (typeof MODEL_VERTEX_LAYOUT.attributes)[number]['name']): number {
  for (const attr of MODEL_VERTEX_LAYOUT.attributes) {
    if (attr.name === name) return attr.offset;
  }
  throw new Error(`glb-codec: missing layout attribute ${name}`);
}

interface AccessorJson {
  bufferView?: number;
  byteOffset?: number;
  componentType?: number;
  count?: number;
}

interface BufferViewJson {
  byteOffset?: number;
  byteLength?: number;
  byteStride?: number;
}

interface GlbJson {
  asset?: { version?: string };
  extensionsRequired?: unknown[];
  bufferViews?: BufferViewJson[];
  accessors?: AccessorJson[];
  meshes?: {
    primitives?: {
      mode?: number;
      attributes?: Record<string, number>;
      indices?: number;
    }[];
    extras?: {
      arcward?: { lods?: { firstIndex?: number; indexCount?: number }[] };
    };
  }[];
}

/** Decodes an Arcward runtime `.glb` (`MODEL_VERTEX_LAYOUT`) into planar arrays and LOD ranges. */
export function decodeSculptGlb(input: ArrayBuffer | Uint8Array): DecodedModel {
  const bytes = toArrayBuffer(input);
  if (bytes.byteLength < 28) throw new Error('sculpt glb: truncated header');
  if (bytes.byteLength > MAX_GLB_BYTES) throw new Error('sculpt glb: exceeds 64 MiB safety cap');

  const dv = new DataView(bytes);
  if (dv.getUint32(0, true) !== GLB_MAGIC) throw new Error('sculpt glb: bad glTF magic');
  if (dv.getUint32(4, true) !== 2) throw new Error('sculpt glb: unsupported GLB version');
  if (dv.getUint32(8, true) !== bytes.byteLength) throw new Error('sculpt glb: length mismatch');

  const jsonLen = dv.getUint32(12, true);
  if (
    dv.getUint32(16, true) !== CHUNK_JSON ||
    jsonLen === 0 ||
    20 + jsonLen + 8 > bytes.byteLength
  ) {
    throw new Error('sculpt glb: invalid JSON chunk');
  }
  const binHdr = 20 + jsonLen;
  const binLen = dv.getUint32(binHdr, true);
  const binOffset = binHdr + 8;
  if (dv.getUint32(binHdr + 4, true) !== CHUNK_BIN || binOffset + binLen !== bytes.byteLength) {
    throw new Error('sculpt glb: invalid BIN chunk');
  }

  const doc = JSON.parse(utf8Decoder.decode(new Uint8Array(bytes, 20, jsonLen))) as GlbJson;
  if (doc.asset?.version !== '2.0') throw new Error('sculpt glb: expected glTF asset version 2.0');
  if (Array.isArray(doc.extensionsRequired) && doc.extensionsRequired.length > 0) {
    throw new Error(
      `sculpt glb: unsupported required extensions (${doc.extensionsRequired.map(String).join(', ')})`,
    );
  }
  const mesh0 = doc.meshes?.[0];
  const prim0 = mesh0?.primitives?.[0];
  const accessors = doc.accessors ?? [];
  const bufferViews = doc.bufferViews ?? [];
  if (!prim0?.attributes) throw new Error('sculpt glb: missing mesh[0].primitives[0].attributes');
  if (prim0.mode !== undefined && prim0.mode !== MODE_TRIANGLES) {
    throw new Error('sculpt glb: primitive must be triangle list');
  }

  const posId = prim0.attributes.POSITION;
  const nrmId = prim0.attributes._NORMAL_OCT ?? prim0.attributes.NORMAL_OCT;
  const uvId = prim0.attributes.TEXCOORD_0;
  const maskId = prim0.attributes._MASKS ?? prim0.attributes.MASKS;
  if (posId === undefined || nrmId === undefined || uvId === undefined || maskId === undefined) {
    throw new Error('sculpt glb: model must use Arcward MODEL_VERTEX_LAYOUT');
  }

  const resolve = (accId: number, elemBytes: number, minCount = 0) => {
    const acc = accessors[accId];
    if (
      !acc ||
      acc.bufferView === undefined ||
      acc.count === undefined ||
      !Number.isInteger(acc.count) ||
      acc.count < minCount
    ) {
      throw new Error(`sculpt glb: invalid accessor ${accId}`);
    }
    const bv = bufferViews[acc.bufferView];
    if (!bv) throw new Error(`sculpt glb: missing bufferView ${acc.bufferView}`);
    const bvOffset = bv.byteOffset ?? 0;
    const bvByteLength = bv.byteLength ?? 0;
    const accOffset = acc.byteOffset ?? 0;
    const stride = bv.byteStride ?? 0;
    const effectiveStride = stride === 0 ? elemBytes : stride;
    if (
      !Number.isInteger(bvOffset) ||
      bvOffset < 0 ||
      !Number.isInteger(bvByteLength) ||
      bvByteLength < 0 ||
      !Number.isInteger(accOffset) ||
      accOffset < 0 ||
      !Number.isInteger(stride) ||
      stride < 0 ||
      effectiveStride < elemBytes
    ) {
      throw new Error(`sculpt glb: invalid bufferView/accessor layout for accessor ${accId}`);
    }
    if (
      bvOffset + bvByteLength > binLen ||
      binOffset + bvOffset + bvByteLength > bytes.byteLength
    ) {
      throw new Error(`sculpt glb: bufferView ${acc.bufferView} exceeds BIN chunk bounds`);
    }
    const requiredBytes = acc.count === 0 ? 0 : (acc.count - 1) * effectiveStride + elemBytes;
    if (accOffset + requiredBytes > bvByteLength) {
      throw new Error(`sculpt glb: accessor ${accId} span exceeds bufferView bounds`);
    }
    return {
      acc,
      absOffset: binOffset + bvOffset + accOffset,
      bvAbsOffset: binOffset + bvOffset,
      bvByteLength,
      byteStride: stride,
    };
  };

  const posSpan = resolve(posId, 12, 1);
  const vertexCount = posSpan.acc.count ?? 0;
  const nrmSpan = resolve(nrmId, 4, vertexCount);
  const uvSpan = resolve(uvId, 4, vertexCount);
  const maskSpan = resolve(maskId, MODEL_MASK_BYTES, vertexCount);

  const positions = new Float32Array(vertexCount * 3);
  const normalsOct = new Int16Array(vertexCount * 2);
  const uvs = new Uint16Array(vertexCount * 2);
  const masks = new Uint8Array(vertexCount * MODEL_MASK_BYTES);

  const posStride = posSpan.byteStride || 12;
  const nrmStride = nrmSpan.byteStride || 4;
  const uvStride = uvSpan.byteStride || 4;
  const maskStride = maskSpan.byteStride || 4;

  for (let i = 0; i < vertexCount; i++) {
    const pOff = posSpan.absOffset + i * posStride;
    positions[i * 3] = dv.getFloat32(pOff, true);
    positions[i * 3 + 1] = dv.getFloat32(pOff + 4, true);
    positions[i * 3 + 2] = dv.getFloat32(pOff + 8, true);

    const nOff = nrmSpan.absOffset + i * nrmStride;
    normalsOct[i * 2] = dv.getInt16(nOff, true);
    normalsOct[i * 2 + 1] = dv.getInt16(nOff + 2, true);

    const uOff = uvSpan.absOffset + i * uvStride;
    uvs[i * 2] = dv.getUint16(uOff, true);
    uvs[i * 2 + 1] = dv.getUint16(uOff + 2, true);

    const mOff = maskSpan.absOffset + i * maskStride;
    masks[i * 4] = dv.getUint8(mOff);
    masks[i * 4 + 1] = dv.getUint8(mOff + 1);
    masks[i * 4 + 2] = dv.getUint8(mOff + 2);
    masks[i * 4 + 3] = dv.getUint8(mOff + 3);
  }

  if (prim0.indices === undefined) throw new Error('sculpt glb: primitive missing indices');
  const rawIdxAcc = accessors[prim0.indices];
  const idxComp = rawIdxAcc?.componentType;
  if (idxComp !== COMP_UINT && idxComp !== COMP_USHORT && idxComp !== COMP_UBYTE) {
    throw new Error(`sculpt glb: unsupported index componentType ${String(idxComp)}`);
  }
  const isU32 = idxComp === COMP_UINT;
  const elemBytes = isU32 ? 4 : idxComp === COMP_USHORT ? 2 : 1;
  const idxSpan = resolve(prim0.indices, elemBytes, 0);
  const readIndexAt = (at: number): number => {
    const val = isU32
      ? dv.getUint32(at, true)
      : idxComp === COMP_USHORT
        ? dv.getUint16(at, true)
        : dv.getUint8(at);
    if (val >= vertexCount) {
      throw new Error(`sculpt glb: index ${val} out of vertex bounds (${vertexCount})`);
    }
    return val;
  };
  const rawArcwardLods = mesh0?.extras?.arcward?.lods;
  let indices: Uint16Array | Uint32Array;
  let lods: ModelLodRange[];

  if (Array.isArray(rawArcwardLods) && rawArcwardLods.length > 0) {
    const totalCount = Math.floor(idxSpan.bvByteLength / elemBytes);
    indices = isU32 ? new Uint32Array(totalCount) : new Uint16Array(totalCount);
    for (let i = 0; i < totalCount; i++) {
      indices[i] = readIndexAt(idxSpan.bvAbsOffset + i * elemBytes);
    }
    lods = rawArcwardLods.map((entry, idx) => {
      const firstIndex = Number(entry?.firstIndex ?? 0);
      const indexCount = Number(entry?.indexCount ?? 0);
      if (
        !Number.isInteger(firstIndex) ||
        !Number.isInteger(indexCount) ||
        indexCount <= 0 ||
        indexCount % 3 !== 0 ||
        firstIndex < 0 ||
        firstIndex + indexCount > totalCount
      ) {
        throw new Error(`sculpt glb: invalid LOD range at ${idx}`);
      }
      return { firstIndex, indexCount };
    });
  } else {
    const count = idxSpan.acc.count ?? 0;
    indices = isU32 ? new Uint32Array(count) : new Uint16Array(count);
    for (let i = 0; i < count; i++) {
      indices[i] = readIndexAt(idxSpan.absOffset + i * elemBytes);
    }
    lods = [{ firstIndex: 0, indexCount: count }];
  }

  return {
    positions,
    normalsOct,
    uvs,
    masks,
    indices,
    lods,
    boundsM: computeMeshBounds(positions),
  };
}

/** Unpacks a `DecodedModel` (for a chosen LOD slice) into mutable `SourceMesh` + `masks`. */
export function decodedModelToSourceMesh(
  decoded: DecodedModel,
  lodIndex = 0,
): { readonly mesh: SourceMesh; readonly masks: Uint8Array } {
  const n = decoded.positions.length / 3;
  const normals = new Float32Array(n * 3);
  const uvs = new Float32Array(n * 2);
  const materialIds = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const [nx, ny, nz] = octDecodeSnorm16(
      decoded.normalsOct[i * 2] ?? 0,
      decoded.normalsOct[i * 2 + 1] ?? 0,
    );
    normals[i * 3] = nx;
    normals[i * 3 + 1] = ny;
    normals[i * 3 + 2] = nz;
    uvs[i * 2] = (decoded.uvs[i * 2] ?? 0) / 65535;
    uvs[i * 2 + 1] = (decoded.uvs[i * 2 + 1] ?? 0) / 65535;
    materialIds[i] = decoded.masks[i * MODEL_MASK_BYTES + MODEL_MASK.materialId] ?? 0;
  }

  const lod = decoded.lods[Math.max(0, Math.min(decoded.lods.length - 1, lodIndex))];
  const first = lod?.firstIndex ?? 0;
  const count = lod?.indexCount ?? decoded.indices.length;
  const indices = new Uint32Array(count);
  for (let i = 0; i < count; i++) indices[i] = decoded.indices[first + i] ?? 0;

  return {
    mesh: { positions: new Float32Array(decoded.positions), normals, uvs, materialIds, indices },
    masks: new Uint8Array(decoded.masks),
  };
}

/** Converts a `SourceMesh` + 4B/vertex `masks` into GPU-ready `DecodedModel`. */
export function sourceMeshToDecodedModel(
  mesh: SourceMesh,
  masks: Uint8Array,
  lods?: readonly ModelLodRange[],
): DecodedModel {
  const n = mesh.positions.length / 3;
  const normalsOct = new Int16Array(n * 2);
  const uvs = new Uint16Array(n * 2);
  for (let i = 0; i < n; i++) {
    const [ox, oy] = octEncodeSnorm16(
      mesh.normals[i * 3] ?? 0,
      mesh.normals[i * 3 + 1] ?? 0,
      mesh.normals[i * 3 + 2] ?? 1,
    );
    normalsOct[i * 2] = ox;
    normalsOct[i * 2 + 1] = oy;
    uvs[i * 2] = Math.round(Math.max(0, Math.min(1, mesh.uvs[i * 2] ?? 0)) * 65535);
    uvs[i * 2 + 1] = Math.round(Math.max(0, Math.min(1, mesh.uvs[i * 2 + 1] ?? 0)) * 65535);
  }
  const resolvedLods: readonly ModelLodRange[] =
    lods && lods.length > 0 ? lods : [{ firstIndex: 0, indexCount: mesh.indices.length }];
  return {
    positions: mesh.positions,
    normalsOct,
    uvs,
    masks,
    indices: mesh.indices,
    lods: resolvedLods,
    boundsM: computeMeshBounds(mesh.positions),
  };
}
