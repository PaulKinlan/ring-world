// Runtime glTF 2.0 binary (.glb) reader for the Arcward model subset (#1100,
// docs/tasks/render-model-reader.md, decision 2026-12-09-own-renderer-for-models).
// Returns zero-copy TypedArray views directly into `bytes` for tightly packed attribute
// bufferViews (and direct zero-copy interleaved vertex bytes for `tools/models` stride-24
// files), rejecting everything outside the colour-free runtime subset with clear errors.
import {
  type DecodedModel,
  MODEL_MASK_BYTES,
  MODEL_VERTEX_LAYOUT,
  type ModelLodRange,
} from '@arcward/core';

const GLB_MAGIC = 0x46546c67; // 'glTF'
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a; // 'JSON'
const CHUNK_BIN = 0x004e4942; // 'BIN\0'
const MAX_GLB_BYTES = 64 * 1024 * 1024;

const COMP_UNSIGNED_BYTE = 5121;
const COMP_SHORT = 5122;
const COMP_UNSIGNED_SHORT = 5123;
const COMP_UNSIGNED_INT = 5125;
const COMP_FLOAT = 5126;
const MODE_TRIANGLES = 4;

interface GlbBufferView {
  buffer?: unknown;
  byteOffset?: unknown;
  byteLength?: unknown;
  byteStride?: unknown;
}
interface GlbAccessor {
  bufferView?: unknown;
  byteOffset?: unknown;
  componentType?: unknown;
  count?: unknown;
  type?: unknown;
  normalized?: unknown;
  sparse?: unknown;
}
interface GlbPrimitive {
  attributes?: unknown;
  indices?: unknown;
  mode?: unknown;
  material?: unknown;
  extras?: unknown;
}
interface GlbDocument {
  asset?: { version?: unknown };
  extensionsRequired?: unknown;
  materials?: unknown;
  textures?: unknown;
  images?: unknown;
  samplers?: unknown;
  skins?: unknown;
  animations?: unknown;
  cameras?: unknown;
  buffers?: unknown;
  bufferViews?: unknown;
  accessors?: unknown;
  meshes?: unknown;
}

export interface DecodedModelWithLayout {
  readonly model: DecodedModel;
  /** Zero-copy view of `bufferView 0` when already interleaved to `MODEL_VERTEX_LAYOUT` (24 B/v). */
  readonly interleavedVertexBytes: Uint8Array<ArrayBuffer> | null;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function isNonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function resolveAccessorSpan(
  doc: { bufferViews: GlbBufferView[]; accessors: GlbAccessor[] },
  accIndex: unknown,
  label: string,
  expectedComp: readonly number[],
  expectedType: string,
  elemBytes: number,
  alignBytes: number,
  binOffset: number,
  binLength: number,
  bufByteLength: number,
): {
  absOffset: number;
  count: number;
  componentType: number;
  byteStride: number | null;
  bufferViewIndex: number;
  accByteOffset: number;
  bvByteOffset: number;
  bvByteLength: number;
} {
  if (!isNonNegInt(accIndex) || accIndex >= doc.accessors.length) {
    throw new Error(`model glb: missing or out-of-range ${label} accessor`);
  }
  const acc = doc.accessors[accIndex];
  if (!acc || typeof acc !== 'object') {
    throw new Error(`model glb: invalid ${label} accessor`);
  }
  if (acc.sparse !== undefined) {
    throw new Error(`model glb: sparse accessors are not in the runtime subset (${label})`);
  }
  if (typeof acc.componentType !== 'number' || !expectedComp.includes(acc.componentType)) {
    throw new Error(`model glb: unsupported ${label} componentType (${String(acc.componentType)})`);
  }
  if (acc.type !== expectedType) {
    throw new Error(`model glb: ${label} must be ${expectedType}, got ${String(acc.type)}`);
  }
  if (!isNonNegInt(acc.count) || acc.count === 0) {
    throw new Error(`model glb: ${label} accessor must have positive count`);
  }
  if (!isNonNegInt(acc.bufferView) || acc.bufferView >= doc.bufferViews.length) {
    throw new Error(`model glb: ${label} references invalid bufferView`);
  }
  const bv = doc.bufferViews[acc.bufferView];
  if (!bv || typeof bv !== 'object') {
    throw new Error(`model glb: invalid bufferView for ${label}`);
  }
  if (bv.buffer !== 0) {
    throw new Error(`model glb: ${label} bufferView must reference buffer 0`);
  }
  const bvOff = bv.byteOffset === undefined ? 0 : bv.byteOffset;
  const bvLen = bv.byteLength;
  if (!isNonNegInt(bvOff) || !isNonNegInt(bvLen)) {
    throw new Error(`model glb: invalid bufferView byteOffset/byteLength for ${label}`);
  }
  if (bvOff + bvLen > bufByteLength || bvOff + bvLen > binLength) {
    throw new Error(`model glb: ${label} bufferView exceeds BIN chunk bounds`);
  }
  const accOff = acc.byteOffset === undefined ? 0 : acc.byteOffset;
  if (!isNonNegInt(accOff)) {
    throw new Error(`model glb: invalid ${label} accessor byteOffset`);
  }

  let stride: number | null = null;
  if (bv.byteStride !== undefined) {
    if (!isNonNegInt(bv.byteStride) || bv.byteStride < elemBytes) {
      throw new Error(`model glb: invalid byteStride for ${label}`);
    }
    stride = bv.byteStride;
  }

  const effectiveStride = stride ?? elemBytes;
  const spanBytes = acc.count > 0 ? (acc.count - 1) * effectiveStride + elemBytes : 0;
  if (accOff + spanBytes > bvLen) {
    throw new Error(`model glb: ${label} accessor exceeds bufferView bounds`);
  }
  const absOffset = binOffset + bvOff + accOff;
  if (absOffset % alignBytes !== 0) {
    throw new Error(`model glb: ${label} offset ${absOffset} is not ${alignBytes}-byte aligned`);
  }
  return {
    absOffset,
    count: acc.count,
    componentType: acc.componentType,
    byteStride: stride,
    bufferViewIndex: acc.bufferView,
    accByteOffset: accOff,
    bvByteOffset: bvOff,
    bvByteLength: bvLen,
  };
}

function rejectNonEmptyArray(field: unknown, label: string): void {
  if (field === undefined) return;
  if (!Array.isArray(field) || field.length > 0) {
    throw new Error(`model glb: ${label} are not supported in the runtime subset`);
  }
}

function extractExtrasLods(firstPrim: GlbPrimitive, mesh0: { extras?: unknown }): unknown {
  const meshExtras = mesh0.extras as { arcward?: { lods?: unknown }; lods?: unknown } | undefined;
  const primExtras = firstPrim.extras as
    | { arcward?: { lods?: unknown }; lods?: unknown }
    | undefined;
  return (
    meshExtras?.arcward?.lods ?? primExtras?.arcward?.lods ?? primExtras?.lods ?? meshExtras?.lods
  );
}

/**
 * Decodes a runtime Arcward `.glb` file and also returns a zero-copy `interleavedVertexBytes`
 * slice when `bufferView 0` is already packed to `MODEL_VERTEX_LAYOUT` (used by `createModelStore`
 * to upload directly to the GPU without re-interleaving).
 */
export function readModelGlbWithLayout(bytes: ArrayBuffer): DecodedModelWithLayout {
  if (!(bytes instanceof ArrayBuffer)) {
    throw new Error('model glb: input must be an ArrayBuffer');
  }
  const totalLen = bytes.byteLength;
  if (totalLen < 28) {
    throw new Error(`model glb: truncated header (${totalLen} bytes)`);
  }
  if (totalLen > MAX_GLB_BYTES) {
    throw new Error(`model glb: file exceeds safety cap (${totalLen} bytes)`);
  }

  const dv = new DataView(bytes);
  const magic = dv.getUint32(0, true);
  if (magic !== GLB_MAGIC) {
    throw new Error(`model glb: bad magic 0x${magic.toString(16)} (expected glTF)`);
  }
  const version = dv.getUint32(4, true);
  if (version !== GLB_VERSION) {
    throw new Error(`model glb: unsupported GLB version ${version} (expected 2)`);
  }
  const declaredLen = dv.getUint32(8, true);
  if (declaredLen !== totalLen) {
    throw new Error(`model glb: declared length ${declaredLen} != buffer length ${totalLen}`);
  }

  const jsonLen = dv.getUint32(12, true);
  const jsonType = dv.getUint32(16, true);
  if (jsonType !== CHUNK_JSON) {
    throw new Error(`model glb: first chunk must be JSON (got 0x${jsonType.toString(16)})`);
  }
  if (jsonLen === 0 || jsonLen % 4 !== 0 || 20 + jsonLen + 8 > totalLen) {
    throw new Error('model glb: invalid or truncated JSON chunk');
  }

  const binHdr = 20 + jsonLen;
  const binLen = dv.getUint32(binHdr, true);
  const binType = dv.getUint32(binHdr + 4, true);
  if (binType !== CHUNK_BIN) {
    throw new Error(`model glb: second chunk must be BIN (got 0x${binType.toString(16)})`);
  }
  const binOffset = binHdr + 8;
  if (binLen === 0 || binLen % 4 !== 0 || binOffset + binLen > totalLen) {
    throw new Error('model glb: invalid or truncated BIN chunk');
  }
  if (binOffset + binLen !== totalLen) {
    throw new Error('model glb: unexpected trailing chunks after BIN');
  }

  let doc: GlbDocument;
  try {
    doc = JSON.parse(utf8Decoder.decode(new Uint8Array(bytes, 20, jsonLen))) as GlbDocument;
  } catch (err) {
    throw new Error(`model glb: invalid JSON chunk (${String(err)})`);
  }
  if (!doc || typeof doc !== 'object') {
    throw new Error('model glb: JSON root must be an object');
  }
  if (doc.asset?.version !== '2.0') {
    throw new Error(`model glb: unsupported glTF asset version ${String(doc.asset?.version)}`);
  }

  rejectNonEmptyArray(doc.extensionsRequired, 'extensionsRequired');
  rejectNonEmptyArray(doc.materials, 'materials');
  rejectNonEmptyArray(doc.textures, 'textures');
  rejectNonEmptyArray(doc.images, 'images');
  rejectNonEmptyArray(doc.samplers, 'samplers');
  rejectNonEmptyArray(doc.skins, 'skins');
  rejectNonEmptyArray(doc.animations, 'animations');
  rejectNonEmptyArray(doc.cameras, 'cameras');

  if (!Array.isArray(doc.buffers) || doc.buffers.length !== 1) {
    throw new Error('model glb: runtime subset requires exactly one BIN buffer');
  }
  const buf0 = doc.buffers[0] as { byteLength?: unknown; uri?: unknown } | undefined;
  if (!buf0 || typeof buf0 !== 'object' || buf0.uri !== undefined) {
    throw new Error('model glb: external buffer URIs are not allowed in runtime subset');
  }
  if (!isNonNegInt(buf0.byteLength) || buf0.byteLength === 0 || buf0.byteLength > binLen) {
    throw new Error('model glb: buffer[0].byteLength exceeds BIN chunk');
  }

  if (!Array.isArray(doc.bufferViews) || !Array.isArray(doc.accessors)) {
    throw new Error('model glb: missing bufferViews or accessors');
  }
  if (!Array.isArray(doc.meshes) || doc.meshes.length !== 1) {
    throw new Error('model glb: runtime subset requires exactly one mesh');
  }
  const mesh0 = doc.meshes[0] as { primitives?: unknown; extras?: unknown } | undefined;
  if (!mesh0 || !Array.isArray(mesh0.primitives) || mesh0.primitives.length === 0) {
    throw new Error('model glb: mesh[0] must contain at least one primitive');
  }

  const primitives = mesh0.primitives as GlbPrimitive[];
  const firstPrim = primitives[0];
  if (!firstPrim || typeof firstPrim !== 'object') {
    throw new Error('model glb: invalid primitive[0]');
  }
  if (firstPrim.material !== undefined) {
    throw new Error('model glb: primitive materials are not supported in the runtime subset');
  }
  if (firstPrim.mode !== undefined && firstPrim.mode !== MODE_TRIANGLES) {
    throw new Error(
      `model glb: only triangle list primitives (mode 4) are supported, got ${String(firstPrim.mode)}`,
    );
  }
  if (
    !firstPrim.attributes ||
    typeof firstPrim.attributes !== 'object' ||
    Array.isArray(firstPrim.attributes)
  ) {
    throw new Error('model glb: primitive[0] missing attributes');
  }
  const attrs = firstPrim.attributes as Record<string, unknown>;
  for (const attrName of Object.keys(attrs)) {
    if (attrName === 'COLOR' || attrName.startsWith('COLOR_')) {
      throw new Error(
        `model glb: baked vertex colour (${attrName}) is forbidden in runtime models`,
      );
    }
  }

  const posAccId = attrs.POSITION;
  const nrmAccId = attrs._NORMAL_OCT ?? attrs.NORMAL_OCT ?? attrs.NORMAL;
  const uvAccId = attrs.TEXCOORD_0;
  const maskAccId = attrs._MASKS ?? attrs.MASKS;
  if (
    posAccId === undefined ||
    nrmAccId === undefined ||
    uvAccId === undefined ||
    maskAccId === undefined
  ) {
    throw new Error(
      'model glb: primitive must provide POSITION, _NORMAL_OCT, TEXCOORD_0, and _MASKS',
    );
  }

  const tables = {
    bufferViews: doc.bufferViews as GlbBufferView[],
    accessors: doc.accessors as GlbAccessor[],
  };
  const posSpan = resolveAccessorSpan(
    tables,
    posAccId,
    'POSITION',
    [COMP_FLOAT],
    'VEC3',
    12,
    4,
    binOffset,
    binLen,
    buf0.byteLength,
  );
  const nrmSpan = resolveAccessorSpan(
    tables,
    nrmAccId,
    '_NORMAL_OCT',
    [COMP_SHORT],
    'VEC2',
    4,
    2,
    binOffset,
    binLen,
    buf0.byteLength,
  );
  const uvSpan = resolveAccessorSpan(
    tables,
    uvAccId,
    'TEXCOORD_0',
    [COMP_UNSIGNED_SHORT],
    'VEC2',
    4,
    2,
    binOffset,
    binLen,
    buf0.byteLength,
  );
  const maskSpan = resolveAccessorSpan(
    tables,
    maskAccId,
    '_MASKS',
    [COMP_UNSIGNED_BYTE],
    'VEC4',
    MODEL_MASK_BYTES,
    1,
    binOffset,
    binLen,
    buf0.byteLength,
  );

  const vertexCount = posSpan.count;
  if (
    nrmSpan.count !== vertexCount ||
    uvSpan.count !== vertexCount ||
    maskSpan.count !== vertexCount
  ) {
    throw new Error('model glb: vertex attribute accessor counts do not match');
  }

  const isTight =
    (posSpan.byteStride === null || posSpan.byteStride === 12) &&
    (nrmSpan.byteStride === null || nrmSpan.byteStride === 4) &&
    (uvSpan.byteStride === null || uvSpan.byteStride === 4) &&
    (maskSpan.byteStride === null || maskSpan.byteStride === 4);

  let positions: Float32Array;
  let normalsOct: Int16Array;
  let uvs: Uint16Array;
  let masks: Uint8Array;
  let interleavedVertexBytes: Uint8Array<ArrayBuffer> | null = null;

  if (isTight) {
    // Zero-copy views directly into the input ArrayBuffer.
    positions = new Float32Array(bytes, posSpan.absOffset, vertexCount * 3);
    normalsOct = new Int16Array(bytes, nrmSpan.absOffset, vertexCount * 2);
    uvs = new Uint16Array(bytes, uvSpan.absOffset, vertexCount * 2);
    masks = new Uint8Array(bytes, maskSpan.absOffset, vertexCount * 4);
  } else {
    const stride = MODEL_VERTEX_LAYOUT.strideBytes;
    const sameInterleavedBv =
      posSpan.bufferViewIndex === nrmSpan.bufferViewIndex &&
      posSpan.bufferViewIndex === uvSpan.bufferViewIndex &&
      posSpan.bufferViewIndex === maskSpan.bufferViewIndex &&
      posSpan.byteStride === stride &&
      posSpan.accByteOffset === 0 &&
      nrmSpan.accByteOffset === 12 &&
      uvSpan.accByteOffset === 16 &&
      maskSpan.accByteOffset === 20;
    if (!sameInterleavedBv) {
      throw new Error(
        `model glb: vertex attributes must be tightly packed or interleaved with MODEL_VERTEX_LAYOUT stride ${stride}`,
      );
    }
    interleavedVertexBytes = new Uint8Array(bytes, posSpan.absOffset, vertexCount * stride);
    positions = new Float32Array(vertexCount * 3);
    normalsOct = new Int16Array(vertexCount * 2);
    uvs = new Uint16Array(vertexCount * 2);
    masks = new Uint8Array(vertexCount * 4);
    const srcU8 = new Uint8Array(bytes);
    for (let i = 0; i < vertexCount; i++) {
      const base = posSpan.absOffset + i * stride;
      positions[i * 3] = dv.getFloat32(base, true);
      positions[i * 3 + 1] = dv.getFloat32(base + 4, true);
      positions[i * 3 + 2] = dv.getFloat32(base + 8, true);
      normalsOct[i * 2] = dv.getInt16(base + 12, true);
      normalsOct[i * 2 + 1] = dv.getInt16(base + 14, true);
      uvs[i * 2] = dv.getUint16(base + 16, true);
      uvs[i * 2 + 1] = dv.getUint16(base + 18, true);
      masks[i * 4] = srcU8[base + 20] as number;
      masks[i * 4 + 1] = srcU8[base + 21] as number;
      masks[i * 4 + 2] = srcU8[base + 22] as number;
      masks[i * 4 + 3] = srcU8[base + 23] as number;
    }
  }

  // Validate finite vertex coordinates and compute tight bounds + origin-centred bounding radius.
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  let maxR2 = 0;
  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3] as number;
    const y = positions[i * 3 + 1] as number;
    const z = positions[i * 3 + 2] as number;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error(`model glb: non-finite vertex position at vertex ${i}`);
    }
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
    const r2 = x * x + y * y + z * z;
    if (r2 > maxR2) maxR2 = r2;
  }

  // Decode index buffer + LOD ranges (zero-copy view into `bytes`).
  let indices: Uint16Array | Uint32Array;
  let lods: ModelLodRange[];

  if (primitives.length === 1) {
    const idxSpan = resolveAccessorSpan(
      tables,
      firstPrim.indices,
      'indices',
      [COMP_UNSIGNED_SHORT, COMP_UNSIGNED_INT],
      'SCALAR',
      2,
      2,
      binOffset,
      binLen,
      buf0.byteLength,
    );
    if (idxSpan.byteStride !== null) {
      throw new Error('model glb: index bufferView must not define byteStride');
    }
    const isU32 = idxSpan.componentType === COMP_UNSIGNED_INT;
    const elemBytes = isU32 ? 4 : 2;
    if (isU32) {
      if (idxSpan.absOffset % 4 !== 0) {
        throw new Error('model glb: uint32 index accessor must be 4-byte aligned');
      }
      if (idxSpan.accByteOffset + idxSpan.count * 4 > idxSpan.bvByteLength) {
        throw new Error('model glb: uint32 index accessor exceeds bufferView bounds');
      }
    }
    if (idxSpan.count % 3 !== 0) {
      throw new Error(`model glb: index count ${idxSpan.count} is not a multiple of 3`);
    }

    const rawExtras = extractExtrasLods(firstPrim, mesh0);
    if (rawExtras !== undefined) {
      if (!Array.isArray(rawExtras) || rawExtras.length === 0) {
        throw new Error('model glb: extras.lods must be a non-empty array');
      }
      // `tools/models` packs all LODs contiguously into the index bufferView while primitive[0]
      // points at LOD 0 so standard glTF viewers render the finest mesh. Expose the full index
      // bufferView zero-copy so every LOD range indexes directly into `indices`.
      const bvAbsOffset = binOffset + idxSpan.bvByteOffset;
      if (bvAbsOffset % elemBytes !== 0 || idxSpan.bvByteLength % elemBytes !== 0) {
        throw new Error('model glb: index bufferView is misaligned for index component type');
      }
      const totalIndices = idxSpan.bvByteLength / elemBytes;
      indices = isU32
        ? new Uint32Array(bytes, bvAbsOffset, totalIndices)
        : new Uint16Array(bytes, bvAbsOffset, totalIndices);
      lods = rawExtras.map((entry, idx) => {
        const e = entry as { firstIndex?: unknown; indexCount?: unknown } | undefined;
        if (!e || !isNonNegInt(e.firstIndex) || !isNonNegInt(e.indexCount)) {
          throw new Error(`model glb: invalid LOD range at index ${idx}`);
        }
        if (
          e.indexCount === 0 ||
          e.indexCount % 3 !== 0 ||
          e.firstIndex + e.indexCount > indices.length
        ) {
          throw new Error(`model glb: out-of-range LOD slice at index ${idx}`);
        }
        return { firstIndex: e.firstIndex, indexCount: e.indexCount };
      });
    } else {
      indices = isU32
        ? new Uint32Array(bytes, idxSpan.absOffset, idxSpan.count)
        : new Uint16Array(bytes, idxSpan.absOffset, idxSpan.count);
      lods = [{ firstIndex: 0, indexCount: indices.length }];
    }
  } else {
    // Multi-primitive LODs sharing the same vertex accessors & one contiguous index bufferView.
    let sharedIdxBv = -1;
    let sharedComp = -1;
    let minAbs = Number.POSITIVE_INFINITY;
    let maxEndAbs = 0;
    const spans: Array<{ absOffset: number; count: number }> = [];
    for (let p = 0; p < primitives.length; p++) {
      const prim = primitives[p];
      if (!prim || typeof prim !== 'object') {
        throw new Error(`model glb: invalid primitive[${p}]`);
      }
      if (prim.material !== undefined) {
        throw new Error(`model glb: primitive[${p}] material is not supported in runtime subset`);
      }
      if (prim.mode !== undefined && prim.mode !== MODE_TRIANGLES) {
        throw new Error(`model glb: primitive[${p}] must use triangle list mode (4)`);
      }
      const pAttrs = prim.attributes as Record<string, unknown> | undefined;
      if (
        !pAttrs ||
        pAttrs.POSITION !== posAccId ||
        (pAttrs._NORMAL_OCT ?? pAttrs.NORMAL_OCT ?? pAttrs.NORMAL) !== nrmAccId ||
        pAttrs.TEXCOORD_0 !== uvAccId ||
        (pAttrs._MASKS ?? pAttrs.MASKS) !== maskAccId
      ) {
        throw new Error(`model glb: primitive[${p}] must share vertex accessors with primitive[0]`);
      }
      const span = resolveAccessorSpan(
        tables,
        prim.indices,
        `primitive[${p}].indices`,
        [COMP_UNSIGNED_SHORT, COMP_UNSIGNED_INT],
        'SCALAR',
        2,
        2,
        binOffset,
        binLen,
        buf0.byteLength,
      );
      if (span.byteStride !== null) {
        throw new Error(`model glb: primitive[${p}] index bufferView must not define byteStride`);
      }
      if (span.count % 3 !== 0) {
        throw new Error(`model glb: primitive[${p}] index count is not a multiple of 3`);
      }
      const elemBytes = span.componentType === COMP_UNSIGNED_INT ? 4 : 2;
      if (elemBytes === 4) {
        if (span.absOffset % 4 !== 0) {
          throw new Error(`model glb: primitive[${p}] uint32 indices must be 4-byte aligned`);
        }
        if (span.accByteOffset + span.count * 4 > span.bvByteLength) {
          throw new Error(`model glb: primitive[${p}] uint32 indices exceed bufferView bounds`);
        }
      }
      if (sharedIdxBv < 0) {
        sharedIdxBv = span.bufferViewIndex;
        sharedComp = span.componentType;
      } else if (span.bufferViewIndex !== sharedIdxBv || span.componentType !== sharedComp) {
        throw new Error(`model glb: all LOD primitives must share one index bufferView and type`);
      }
      if (span.absOffset < minAbs) minAbs = span.absOffset;
      const endAbs = span.absOffset + span.count * elemBytes;
      if (endAbs > maxEndAbs) maxEndAbs = endAbs;
      spans.push({ absOffset: span.absOffset, count: span.count });
    }
    const isU32 = sharedComp === COMP_UNSIGNED_INT;
    const elemBytes = isU32 ? 4 : 2;
    const totalIndices = (maxEndAbs - minAbs) / elemBytes;
    indices = isU32
      ? new Uint32Array(bytes, minAbs, totalIndices)
      : new Uint16Array(bytes, minAbs, totalIndices);
    lods = spans.map((s) => ({
      firstIndex: (s.absOffset - minAbs) / elemBytes,
      indexCount: s.count,
    }));
  }

  for (let i = 0; i < indices.length; i++) {
    if ((indices[i] as number) >= vertexCount) {
      throw new Error(
        `model glb: vertex index ${indices[i]} out of range (vertexCount=${vertexCount})`,
      );
    }
  }

  return {
    model: {
      positions,
      normalsOct,
      uvs,
      masks,
      indices,
      lods,
      boundsM: {
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
        radius: Math.sqrt(maxR2),
      },
    },
    interleavedVertexBytes,
  };
}

/**
 * Decodes a runtime Arcward `.glb` file into TypedArray views into `bytes` (zero-copy when
 * attributes are tightly packed). Throws a descriptive `Error` for any container error or
 * glTF feature outside the colour-free runtime subset.
 */
export function readModelGlb(bytes: ArrayBuffer): DecodedModel {
  return readModelGlbWithLayout(bytes).model;
}
