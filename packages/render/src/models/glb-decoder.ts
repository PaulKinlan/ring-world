// Runtime EXT_meshopt_compression GLB decoder wrapper (#5450, Wave C).
// Passes uncompressed Arcward runtime GLBs straight through readModelGlbWithLayout with zero
// extra allocations, and deterministically inflates EXT_meshopt_compression bufferViews into
// a valid runtime GLB buffer without external dependencies or Math.* calls.
import { type DecodedModelWithLayout, readModelGlbWithLayout } from './glb.ts';

export const EXT_MESHOPT_COMPRESSION = 'EXT_meshopt_compression';
export const MAX_GLB_BYTES = 64 * 1024 * 1024;

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const VERTEX_HEADER_V0 = 0xa0;
const INDEX_HEADER_V0 = 0xe0;

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const utf8Encoder = new TextEncoder();

interface ExtMeshoptSpec {
  buffer?: unknown;
  byteOffset?: unknown;
  byteLength?: unknown;
  byteStride?: unknown;
  count?: unknown;
  mode?: unknown;
  filter?: unknown;
}

interface GlbBufferViewMut {
  buffer?: unknown;
  byteOffset?: unknown;
  byteLength?: unknown;
  byteStride?: unknown;
  target?: unknown;
  extensions?: Record<string, unknown>;
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function fail(message: string): never {
  throw new Error(`meshopt glb: ${message}`);
}

/**
 * Fast header/JSON check for `EXT_meshopt_compression` in `extensionsUsed` or
 * `extensionsRequired`. Returns `false` for malformed or uncompressed buffers without throwing.
 */
export function isMeshoptCompressedGlb(bytes: ArrayBuffer): boolean {
  if (
    !(bytes instanceof ArrayBuffer) ||
    bytes.byteLength < 20 ||
    bytes.byteLength > MAX_GLB_BYTES
  ) {
    return false;
  }
  const dv = new DataView(bytes);
  if (dv.getUint32(0, true) !== GLB_MAGIC || dv.getUint32(4, true) !== GLB_VERSION) {
    return false;
  }
  const total = dv.getUint32(8, true);
  if (total !== bytes.byteLength) return false;
  const jsonLen = dv.getUint32(12, true);
  if (dv.getUint32(16, true) !== CHUNK_JSON || (jsonLen & 3) !== 0 || 20 + jsonLen > total) {
    return false;
  }
  let jsonText: string;
  try {
    jsonText = utf8Decoder.decode(new Uint8Array(bytes, 20, jsonLen));
  } catch {
    return false;
  }
  if (!jsonText.includes(EXT_MESHOPT_COMPRESSION)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return false;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false;
  const doc = parsed as { extensionsUsed?: unknown; extensionsRequired?: unknown };
  const used = Array.isArray(doc.extensionsUsed)
    ? doc.extensionsUsed.includes(EXT_MESHOPT_COMPRESSION)
    : false;
  const req = Array.isArray(doc.extensionsRequired)
    ? doc.extensionsRequired.includes(EXT_MESHOPT_COMPRESSION)
    : false;
  return used || req;
}

function decodeLzBlock(src: Uint8Array, expectedBytes: number): Uint8Array {
  const dst = new Uint8Array(expectedBytes);
  let pos = 0;
  let dstPos = 0;

  while (pos < src.byteLength) {
    const token = src[pos++] as number;
    let litLen = token >>> 4;
    if (litLen === 15) {
      let ext = 255;
      while (ext === 255) {
        if (pos >= src.byteLength) fail('truncated LZ literal length');
        ext = src[pos++] as number;
        litLen += ext;
      }
    }
    if (pos + litLen > src.byteLength) fail('truncated LZ literals');
    if (dstPos + litLen > expectedBytes) fail('LZ literal output exceeds expected size');
    for (let k = 0; k < litLen; k++) {
      dst[dstPos++] = src[pos++] as number;
    }

    if (pos === src.byteLength) break;
    if (pos + 2 > src.byteLength) fail('truncated LZ match offset');
    const offset = (src[pos] as number) | ((src[pos + 1] as number) << 8);
    pos += 2;
    if (offset === 0 || offset > dstPos) fail(`invalid LZ match offset ${offset}`);

    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      let ext = 255;
      while (ext === 255) {
        if (pos >= src.byteLength) fail('truncated LZ match length');
        ext = src[pos++] as number;
        matchLen += ext;
      }
    }
    if (dstPos + matchLen > expectedBytes) fail('LZ match output exceeds expected size');
    for (let k = 0; k < matchLen; k++) {
      dst[dstPos] = dst[dstPos - offset] as number;
      dstPos++;
    }
  }

  if (dstPos !== expectedBytes) {
    fail(`LZ output size ${dstPos} does not match expected ${expectedBytes}`);
  }
  return dst;
}

/**
 * Pure, deterministic Meshopt v0 vertex block decoder (`ATTRIBUTES` mode).
 * Rejects malformed headers, unsupported modes, truncated payloads, and OOM amplification.
 */
export function decodeVertexBufferMeshopt(
  encoded: Uint8Array,
  count: number,
  stride: number,
): Uint8Array {
  if (!(encoded instanceof Uint8Array)) fail('encoded vertex payload must be Uint8Array');
  if (!isNonNegInt(count)) fail('vertex count must be a non-negative integer');
  if (!Number.isInteger(stride) || stride < 1 || stride > 256) {
    fail(`vertex stride ${stride} out of [1, 256]`);
  }
  const rawBytes = count * stride;
  if (!Number.isSafeInteger(rawBytes) || rawBytes > MAX_GLB_BYTES) {
    fail(`decoded vertex byteLength ${rawBytes} exceeds MAX_GLB_BYTES`);
  }
  if (encoded.byteLength < 2) fail('vertex payload too short');
  const header = encoded[0] as number;
  if ((header & 0xf0) !== VERTEX_HEADER_V0 || (header & 0x0f) !== 0) {
    fail(`unsupported vertex header 0x${header.toString(16)}`);
  }
  const mode = encoded[1] as number;
  if (count === 0) {
    if (mode !== 0 || encoded.byteLength !== 2) fail('invalid empty vertex payload');
    return new Uint8Array(0);
  }
  const payload = encoded.subarray(2);

  if (mode === 0x00) {
    if (payload.byteLength !== rawBytes) {
      fail(`raw vertex payload length ${payload.byteLength} !== expected ${rawBytes}`);
    }
    return new Uint8Array(payload);
  }

  if (mode === 0x01 || mode === 0x02) {
    const transposed = decodeLzBlock(payload, rawBytes);
    const out = new Uint8Array(rawBytes);
    if (mode === 0x01) {
      for (let c = 0; c < stride; c++) {
        const colBase = c * count;
        for (let i = 0; i < count; i++) {
          out[i * stride + c] = transposed[colBase + i] as number;
        }
      }
    } else {
      for (let c = 0; c < stride; c++) {
        const colBase = c * count;
        let acc = 0;
        for (let i = 0; i < count; i++) {
          acc = (acc + (transposed[colBase + i] as number)) & 0xff;
          out[i * stride + c] = acc;
        }
      }
    }
    return out;
  }

  fail(`unsupported vertex block mode 0x${mode.toString(16)}`);
}

/**
 * Pure, deterministic Meshopt v0 index buffer decoder (`TRIANGLES` and `INDICES` modes).
 * Guarded against malformed varints, truncation, uint16 overflow, and OOM amplification.
 */
export function decodeIndexBufferMeshopt(
  encoded: Uint8Array,
  indexCount: number,
  indexSize: 2 | 4,
): Uint8Array {
  if (!(encoded instanceof Uint8Array)) fail('encoded index payload must be Uint8Array');
  if (!isNonNegInt(indexCount)) fail('indexCount must be a non-negative integer');
  if (indexSize !== 2 && indexSize !== 4) fail(`invalid indexSize ${indexSize}`);
  const rawBytes = indexCount * indexSize;
  if (!Number.isSafeInteger(rawBytes) || rawBytes > MAX_GLB_BYTES) {
    fail(`decoded index byteLength ${rawBytes} exceeds MAX_GLB_BYTES`);
  }
  if (encoded.byteLength < 2) fail('index payload too short');
  const header = encoded[0] as number;
  if ((header & 0xf0) !== INDEX_HEADER_V0 || (header & 0x0f) !== 0) {
    fail(`unsupported index header 0x${header.toString(16)}`);
  }
  const mode = encoded[1] as number;
  if (indexCount === 0) {
    if (mode !== 0 || encoded.byteLength !== 2) fail('invalid empty index payload');
    return new Uint8Array(0);
  }
  if (mode === 0x00) {
    if (encoded.byteLength !== 2 + rawBytes) {
      fail(`raw index payload length ${encoded.byteLength - 2} !== expected ${rawBytes}`);
    }
    return new Uint8Array(encoded.subarray(2));
  }

  const out = new Uint8Array(rawBytes);
  const outU16 = indexSize === 2 ? new Uint16Array(out.buffer) : null;
  const outU32 = indexSize === 4 ? new Uint32Array(out.buffer) : null;
  let pos = 2;
  let outIdx = 0;

  const readByte = (): number => {
    if (pos >= encoded.byteLength) fail('unexpected end of index stream');
    return encoded[pos++] as number;
  };
  const readUVarint = (): number => {
    let val = 0;
    let shift = 0;
    for (let k = 0; k < 5; k++) {
      const b = readByte();
      val |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return val >>> 0;
      shift += 7;
    }
    fail('malformed varint exceeds 5 bytes');
  };
  const unzigzag = (z: number): number => ((z >>> 1) ^ -(z & 1)) | 0;

  let next = 0;
  let last = 0;
  const emit = (v: number): void => {
    const u = v >>> 0;
    if (outU16) {
      if (u > 0xffff) fail(`uint16 index overflow ${u}`);
      outU16[outIdx++] = u;
    } else if (outU32) {
      outU32[outIdx++] = u;
    }
    last = u;
    if (u >= next) next = (u + 1) >>> 0;
  };

  if (mode === 0x02) {
    while (outIdx < indexCount) {
      const delta = unzigzag(readUVarint());
      emit((last + delta) >>> 0);
    }
    if (pos !== encoded.byteLength) fail('trailing bytes in INDICES stream');
    return out;
  }

  if (mode !== 0x01) fail(`unsupported index stream mode 0x${mode.toString(16)}`);

  const edgeA = new Uint32Array(15);
  const edgeB = new Uint32Array(15);
  let edgeCount = 0;
  let edgePtr = 0;
  const vertFifo = new Uint32Array(14);
  let vertCount = 0;
  let vertPtr = 0;

  const pushVert = (v: number): void => {
    vertFifo[vertPtr] = v >>> 0;
    vertPtr = (vertPtr + 1) % 14;
    if (vertCount < 14) vertCount++;
  };
  const pushEdge = (a: number, b: number): void => {
    edgeA[edgePtr] = a >>> 0;
    edgeB[edgePtr] = b >>> 0;
    edgePtr = (edgePtr + 1) % 15;
    if (edgeCount < 15) edgeCount++;
  };
  const decodeVert = (code: number): number => {
    let u: number;
    if (code < 14) {
      if (code >= vertCount) fail(`vertex cache slot ${code} out of range`);
      u = vertFifo[code] as number;
    } else if (code === 14) {
      u = next;
    } else if (code === 15) {
      u = (last + unzigzag(readUVarint())) >>> 0;
    } else {
      fail(`invalid vertex code ${code}`);
    }
    last = u;
    if (u >= next) next = (u + 1) >>> 0;
    return u;
  };

  while (outIdx < indexCount) {
    const tag = readByte();
    if (tag === 0xff) {
      const runTris = readByte();
      if (runTris === 0 || outIdx + runTris * 3 > indexCount) {
        fail('invalid sequential triangle run');
      }
      for (let t = 0; t < runTris * 3; t++) emit(next);
      continue;
    }
    if (tag === 0xfe) {
      if (outIdx + 1 > indexCount) fail('scalar index exceeds indexCount');
      const v = decodeVert(readByte());
      emit(v);
      pushVert(v);
      continue;
    }
    if (tag === 0xf0) {
      if (outIdx + 3 > indexCount) fail('triangle exceeds indexCount');
      const ab = readByte();
      const cCode = readByte();
      const a = decodeVert(ab >>> 4);
      const b = decodeVert(ab & 0x0f);
      const c = decodeVert(cCode);
      emit(a);
      emit(b);
      emit(c);
      pushEdge(b, a);
      pushEdge(c, b);
      pushEdge(a, c);
      pushVert(a);
      pushVert(b);
      pushVert(c);
      continue;
    }
    if (tag < 0xf0) {
      if (outIdx + 3 > indexCount) fail('cached triangle exceeds indexCount');
      const eSlot = tag >>> 4;
      if (eSlot >= edgeCount) fail(`edge cache slot ${eSlot} out of range`);
      const a = edgeA[eSlot] as number;
      const b = edgeB[eSlot] as number;
      const c = decodeVert(tag & 0x0f);
      emit(a);
      emit(b);
      emit(c);
      pushEdge(b, a);
      pushEdge(c, b);
      pushEdge(a, c);
      pushVert(a);
      pushVert(b);
      pushVert(c);
      continue;
    }
    fail(`invalid triangle opcode 0x${tag.toString(16)}`);
  }

  if (pos !== encoded.byteLength) fail('trailing bytes in TRIANGLES stream');
  return out;
}

function unapplyFilter(bytes: Uint8Array, count: number, stride: number, filter: unknown): void {
  if (filter === undefined || filter === 'NONE') return;
  if (filter === 'OCTAHEDRAL') {
    if (stride !== 4 && stride !== 8) {
      fail(`OCTAHEDRAL filter requires stride 4 or 8, got ${stride}`);
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const step = stride === 4 ? 1 : 2;
    const lim = step === 1 ? 127 : 32767;
    for (let i = 0; i < count; i++) {
      const off = i * stride;
      const x = step === 1 ? dv.getInt8(off) : dv.getInt16(off, true);
      const y = step === 1 ? dv.getInt8(off + 1) : dv.getInt16(off + 2, true);
      const w = step === 1 ? dv.getInt8(off + 2) : dv.getInt16(off + 4, true);
      const one = w < 0 ? -w : w;
      const ax = x < 0 ? -x : x;
      const ay = y < 0 ? -y : y;
      const z = one - ax - ay;
      const nx = z < 0 ? (x >= 0 ? one - ay : -(one - ay)) : x;
      const ny = z < 0 ? (y >= 0 ? one - ax : -(one - ax)) : y;
      const cz = z > lim ? lim : Math.max(z, -lim);
      if (step === 1) {
        dv.setInt8(off, nx);
        dv.setInt8(off + 1, ny);
        dv.setInt8(off + 2, cz);
      } else {
        dv.setInt16(off, nx, true);
        dv.setInt16(off + 2, ny, true);
        dv.setInt16(off + 4, cz, true);
      }
    }
    return;
  }
  if (filter === 'EXPONENTIAL') {
    if (stride % 4 !== 0) fail(`EXPONENTIAL filter requires stride multiple of 4, got ${stride}`);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let o = 0; o < bytes.byteLength; o += 4) {
      const v = dv.getUint32(o, true);
      const exp = (v << 24) >> 24;
      const mant = v >> 8;
      if (mant === 0) {
        dv.setFloat32(o, 0, true);
      } else {
        const scaled = mant * 2 ** exp;
        dv.setFloat32(o, scaled, true);
      }
    }
    return;
  }
  fail(`unsupported EXT_meshopt_compression filter '${String(filter)}'`);
}

function inflateMeshoptGlb(bytes: ArrayBuffer): ArrayBuffer {
  if (!isMeshoptCompressedGlb(bytes)) return bytes;
  const dv = new DataView(bytes);
  const total = dv.getUint32(8, true);
  const jsonLen = dv.getUint32(12, true);
  const binHdr = 20 + jsonLen;
  if (binHdr + 8 > total) fail('missing BIN chunk header');
  const binLen = dv.getUint32(binHdr, true);
  if (dv.getUint32(binHdr + 4, true) !== CHUNK_BIN || binHdr + 8 + binLen > total) {
    fail('invalid BIN chunk');
  }
  const doc = JSON.parse(utf8Decoder.decode(new Uint8Array(bytes, 20, jsonLen))) as Record<
    string,
    unknown
  >;

  if (Array.isArray(doc.extensionsRequired)) {
    for (const ext of doc.extensionsRequired) {
      if (ext !== EXT_MESHOPT_COMPRESSION) {
        fail(`unsupported required extension '${String(ext)}'`);
      }
    }
    const rem = doc.extensionsRequired.filter((e) => e !== EXT_MESHOPT_COMPRESSION);
    if (rem.length === 0) delete doc.extensionsRequired;
    else doc.extensionsRequired = rem;
  }
  if (Array.isArray(doc.extensionsUsed)) {
    const rem = doc.extensionsUsed.filter((e) => e !== EXT_MESHOPT_COMPRESSION);
    if (rem.length === 0) delete doc.extensionsUsed;
    else doc.extensionsUsed = rem;
  }

  if (!Array.isArray(doc.buffers) || doc.buffers.length !== 1) {
    fail('expected exactly one GLB buffer');
  }
  const rawBin = new Uint8Array(bytes, binHdr + 8, binLen);
  if (!Array.isArray(doc.bufferViews)) fail('expected bufferViews array');

  const decodedSlices: Uint8Array[] = [];
  let totalInflatedBytes = 0;

  for (let i = 0; i < doc.bufferViews.length; i++) {
    const bvRaw = doc.bufferViews[i];
    if (typeof bvRaw !== 'object' || bvRaw === null || Array.isArray(bvRaw)) {
      fail(`bufferView[${i}] must be an object`);
    }
    const bv = bvRaw as GlbBufferViewMut;
    const extObj = bv.extensions?.[EXT_MESHOPT_COMPRESSION] as ExtMeshoptSpec | undefined;

    let slice: Uint8Array;
    if (extObj !== undefined) {
      if (typeof extObj !== 'object' || extObj === null || Array.isArray(extObj)) {
        fail(`bufferView[${i}] EXT_meshopt_compression must be an object`);
      }
      if (extObj.buffer !== 0) fail(`bufferView[${i}] compressed buffer index must be 0`);
      if (!isNonNegInt(extObj.byteOffset) || !isNonNegInt(extObj.byteLength)) {
        fail(`bufferView[${i}] invalid compressed span`);
      }
      if (extObj.byteOffset + extObj.byteLength > rawBin.byteLength) {
        fail(`bufferView[${i}] compressed span out of BIN bounds`);
      }
      if (!isNonNegInt(extObj.count) || !isNonNegInt(extObj.byteStride) || extObj.byteStride < 1) {
        fail(`bufferView[${i}] invalid count or byteStride`);
      }
      const expectedBytes = extObj.count * extObj.byteStride;
      if (
        !Number.isSafeInteger(expectedBytes) ||
        totalInflatedBytes + align4(expectedBytes) > MAX_GLB_BYTES
      ) {
        fail(`inflated GLB size exceeds MAX_GLB_BYTES`);
      }
      const encSlice = rawBin.subarray(extObj.byteOffset, extObj.byteOffset + extObj.byteLength);

      if (extObj.mode === 'ATTRIBUTES') {
        slice = decodeVertexBufferMeshopt(encSlice, extObj.count, extObj.byteStride);
        unapplyFilter(slice, extObj.count, extObj.byteStride, extObj.filter);
      } else if (extObj.mode === 'TRIANGLES' || extObj.mode === 'INDICES') {
        if (extObj.filter !== undefined && extObj.filter !== 'NONE') {
          fail(`bufferView[${i}] filter not supported for mode ${String(extObj.mode)}`);
        }
        if (extObj.byteStride !== 2 && extObj.byteStride !== 4) {
          fail(`bufferView[${i}] index byteStride must be 2 or 4, got ${extObj.byteStride}`);
        }
        if (extObj.mode === 'TRIANGLES' && extObj.count % 3 !== 0) {
          fail(`bufferView[${i}] TRIANGLES count ${extObj.count} not divisible by 3`);
        }
        slice = decodeIndexBufferMeshopt(encSlice, extObj.count, extObj.byteStride);
      } else {
        fail(`bufferView[${i}] unsupported EXT_meshopt_compression mode '${String(extObj.mode)}'`);
      }

      if (bv.byteLength !== undefined && bv.byteLength !== slice.byteLength) {
        fail(
          `bufferView[${i}] byteLength ${String(bv.byteLength)} !== decoded ${slice.byteLength}`,
        );
      }
      bv.byteLength = slice.byteLength;
      if (bv.extensions) {
        delete bv.extensions[EXT_MESHOPT_COMPRESSION];
        if (Object.keys(bv.extensions).length === 0) delete bv.extensions;
      }
    } else {
      const off = bv.byteOffset === undefined ? 0 : bv.byteOffset;
      if (
        !isNonNegInt(off) ||
        !isNonNegInt(bv.byteLength) ||
        off + bv.byteLength > rawBin.byteLength
      ) {
        fail(`bufferView[${i}] uncompressed span out of BIN bounds`);
      }
      if (totalInflatedBytes + align4(bv.byteLength) > MAX_GLB_BYTES) {
        fail('inflated GLB size exceeds MAX_GLB_BYTES');
      }
      slice = rawBin.subarray(off, off + bv.byteLength);
    }

    bv.buffer = 0;
    bv.byteOffset = totalInflatedBytes;
    decodedSlices.push(slice);
    totalInflatedBytes += align4(slice.byteLength);
  }

  (doc.buffers as Record<string, unknown>[])[0] = { byteLength: totalInflatedBytes };
  const jsonRaw = utf8Encoder.encode(JSON.stringify(doc));
  const newJsonLen = align4(jsonRaw.byteLength);
  const newTotal = 12 + 8 + newJsonLen + 8 + totalInflatedBytes;
  if (newTotal > MAX_GLB_BYTES) fail('reconstructed GLB exceeds MAX_GLB_BYTES');

  const out = new ArrayBuffer(newTotal);
  const outDv = new DataView(out);
  const outU8 = new Uint8Array(out);
  outDv.setUint32(0, GLB_MAGIC, true);
  outDv.setUint32(4, GLB_VERSION, true);
  outDv.setUint32(8, newTotal, true);
  outDv.setUint32(12, newJsonLen, true);
  outDv.setUint32(16, CHUNK_JSON, true);
  outU8.set(jsonRaw, 20);
  for (let i = jsonRaw.byteLength; i < newJsonLen; i++) outU8[20 + i] = 0x20;

  const newBinHdr = 20 + newJsonLen;
  outDv.setUint32(newBinHdr, totalInflatedBytes, true);
  outDv.setUint32(newBinHdr + 4, CHUNK_BIN, true);
  let cursor = newBinHdr + 8;
  for (const slice of decodedSlices) {
    outU8.set(slice, cursor);
    cursor += align4(slice.byteLength);
  }
  return out;
}

/**
 * Decodes an Arcward runtime `.glb` buffer. Delegates uncompressed GLBs zero-copy directly
 * through `readModelGlbWithLayout`; inflates `EXT_meshopt_compression` payloads cleanly first.
 */
export function decodeRuntimeGlb(bytes: ArrayBuffer): DecodedModelWithLayout {
  if (!isMeshoptCompressedGlb(bytes)) {
    return readModelGlbWithLayout(bytes);
  }
  return readModelGlbWithLayout(inflateMeshoptGlb(bytes));
}
