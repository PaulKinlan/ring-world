// Deterministic EXT_meshopt_compression decoder & GLB inflator for @arcward/tool-models.
// Mirrors the runtime decoder subset so `decodeModelGlb` and `pnpm models check` validate
// compressed runtime `.glb` payloads losslessly without pulling render-layer dependencies.

const EXT_MESHOPT_COMPRESSION = 'EXT_meshopt_compression';
const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const VERTEX_HEADER_V0 = 0xa0;
const INDEX_HEADER_V0 = 0xe0;
const MAX_GLB_BYTES = 16 * 1024 * 1024;

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const utf8Encoder = new TextEncoder();

function align4(n: number): number {
  return (n + 3) & ~3;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function failDecode(msg: string, onError?: (m: string) => never): never {
  if (onError) onError(msg);
  throw new Error(msg);
}

function decodeLzBlock(src: Uint8Array, expectedBytes: number): Uint8Array {
  const dst = new Uint8Array(expectedBytes);
  let pos = 0;
  let dstPos = 0;
  while (pos < src.byteLength) {
    const token = src[pos++] as number;
    let lit = token >>> 4;
    if (lit === 15) {
      let ext = 255;
      while (ext === 255) {
        if (pos >= src.byteLength) throw new Error('meshopt lz: truncated literal length');
        ext = src[pos++] as number;
        lit += ext;
      }
    }
    if (pos + lit > src.byteLength || dstPos + lit > expectedBytes) {
      throw new Error('meshopt lz: literal run out of bounds');
    }
    for (let k = 0; k < lit; k++) dst[dstPos++] = src[pos++] as number;
    if (pos === src.byteLength) break;
    if (pos + 2 > src.byteLength) throw new Error('meshopt lz: truncated match offset');
    const off = (src[pos] as number) | ((src[pos + 1] as number) << 8);
    pos += 2;
    if (off === 0 || off > dstPos) throw new Error('meshopt lz: invalid match offset');
    let ml = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      let ext = 255;
      while (ext === 255) {
        if (pos >= src.byteLength) throw new Error('meshopt lz: truncated match length');
        ext = src[pos++] as number;
        ml += ext;
      }
    }
    if (dstPos + ml > expectedBytes) throw new Error('meshopt lz: match exceeds expectedBytes');
    for (let k = 0; k < ml; k++) {
      dst[dstPos] = dst[dstPos - off] as number;
      dstPos++;
    }
  }
  if (dstPos !== expectedBytes) {
    throw new Error(`meshopt lz: decoded ${dstPos} !== ${expectedBytes}`);
  }
  return dst;
}

/** Decodes a Meshopt v0 vertex buffer stream (`0xa0` header). */
export function decodeVertexBufferMeshopt(
  encoded: Uint8Array,
  count: number,
  stride: number,
): Uint8Array {
  if (!(encoded instanceof Uint8Array)) throw new Error('meshopt vertex: expected Uint8Array');
  if (!isNonNegInt(count)) throw new Error(`meshopt vertex: invalid count ${String(count)}`);
  if (!Number.isInteger(stride) || stride < 1 || stride > 256) {
    throw new Error(`meshopt vertex: invalid stride ${String(stride)}`);
  }
  const rawBytes = count * stride;
  if (!Number.isSafeInteger(rawBytes) || rawBytes > MAX_GLB_BYTES) {
    throw new Error(`meshopt vertex: byteLength ${rawBytes} exceeds limit`);
  }
  if (encoded.byteLength < 2) throw new Error('meshopt vertex: payload too short');
  const header = encoded[0] as number;
  if ((header & 0xf0) !== VERTEX_HEADER_V0 || (header & 0x0f) !== 0) {
    throw new Error(`meshopt vertex: unsupported header 0x${header.toString(16)}`);
  }
  const mode = encoded[1] as number;
  if (count === 0) {
    if (mode !== 0 || encoded.byteLength !== 2)
      throw new Error('meshopt vertex: invalid empty payload');
    return new Uint8Array(0);
  }
  const payload = encoded.subarray(2);
  if (mode === 0x00) {
    if (payload.byteLength !== rawBytes) {
      throw new Error(`meshopt vertex: raw length ${payload.byteLength} !== ${rawBytes}`);
    }
    return new Uint8Array(payload);
  }
  if (mode !== 0x01 && mode !== 0x02) {
    throw new Error(`meshopt vertex: unsupported block mode 0x${mode.toString(16)}`);
  }
  const transposed = decodeLzBlock(payload, rawBytes);
  const out = new Uint8Array(rawBytes);
  for (let c = 0; c < stride; c++) {
    const colBase = c * count;
    let acc = 0;
    for (let i = 0; i < count; i++) {
      const b = transposed[colBase + i] as number;
      if (mode === 0x02) {
        acc = (acc + b) & 0xff;
        out[i * stride + c] = acc;
      } else {
        out[i * stride + c] = b;
      }
    }
  }
  return out;
}

/** Decodes a Meshopt v0 index buffer stream (`0xe0` header, `TRIANGLES` and `INDICES`). */
export function decodeIndexBufferMeshopt(
  encoded: Uint8Array,
  indexCount: number,
  indexSize: 2 | 4,
): Uint8Array {
  if (!(encoded instanceof Uint8Array)) throw new Error('meshopt index: expected Uint8Array');
  if (!isNonNegInt(indexCount)) throw new Error('meshopt index: invalid indexCount');
  if (indexSize !== 2 && indexSize !== 4) {
    throw new Error(`meshopt index: invalid indexSize ${String(indexSize)}`);
  }
  const rawBytes = indexCount * indexSize;
  if (!Number.isSafeInteger(rawBytes) || rawBytes > MAX_GLB_BYTES) {
    throw new Error(`meshopt index: byteLength ${rawBytes} exceeds limit`);
  }
  if (encoded.byteLength < 2) throw new Error('meshopt index: payload too short');
  const header = encoded[0] as number;
  if ((header & 0xf0) !== INDEX_HEADER_V0 || (header & 0x0f) !== 0) {
    throw new Error(`meshopt index: unsupported header 0x${header.toString(16)}`);
  }
  const mode = encoded[1] as number;
  if (indexCount === 0) {
    if (mode !== 0 || encoded.byteLength !== 2)
      throw new Error('meshopt index: invalid empty payload');
    return new Uint8Array(0);
  }
  if (mode === 0x00) {
    if (encoded.byteLength !== 2 + rawBytes) {
      throw new Error(`meshopt index: raw length ${encoded.byteLength - 2} !== ${rawBytes}`);
    }
    return new Uint8Array(encoded.subarray(2));
  }

  const out = new Uint8Array(rawBytes);
  const outU16 = indexSize === 2 ? new Uint16Array(out.buffer) : null;
  const outU32 = indexSize === 4 ? new Uint32Array(out.buffer) : null;
  let pos = 2;
  let outIdx = 0;

  const readByte = (): number => {
    if (pos >= encoded.byteLength) throw new Error('meshopt index: unexpected EOF');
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
    throw new Error('meshopt index: malformed varint');
  };
  const unzigzag = (z: number): number => ((z >>> 1) ^ -(z & 1)) | 0;

  let next = 0;
  let last = 0;
  const emit = (v: number): void => {
    const u = v >>> 0;
    if (outU16) {
      if (u > 0xffff) throw new Error(`meshopt index: uint16 overflow ${u}`);
      outU16[outIdx++] = u;
    } else if (outU32) {
      outU32[outIdx++] = u;
    }
    last = u;
    if (u >= next) next = (u + 1) >>> 0;
  };

  if (mode === 0x02) {
    while (outIdx < indexCount) emit((last + unzigzag(readUVarint())) >>> 0);
    if (pos !== encoded.byteLength) throw new Error('meshopt index: trailing bytes');
    return out;
  }
  if (mode !== 0x01) {
    throw new Error(`meshopt index: unsupported mode 0x${mode.toString(16)}`);
  }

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
      if (code >= vertCount) throw new Error(`meshopt index: bad vertex slot ${code}`);
      u = vertFifo[code] as number;
    } else if (code === 14) {
      u = next;
    } else if (code === 15) {
      u = (last + unzigzag(readUVarint())) >>> 0;
    } else {
      throw new Error(`meshopt index: invalid vertex code ${code}`);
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
        throw new Error('meshopt index: invalid triangle run');
      }
      for (let t = 0; t < runTris * 3; t++) emit(next);
      continue;
    }
    if (tag === 0xfe) {
      const v = decodeVert(readByte());
      emit(v);
      pushVert(v);
      continue;
    }
    if (tag === 0xf0) {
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
      const eSlot = tag >>> 4;
      if (eSlot >= edgeCount) throw new Error(`meshopt index: bad edge slot ${eSlot}`);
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
    throw new Error(`meshopt index: invalid opcode 0x${tag.toString(16)}`);
  }
  if (pos !== encoded.byteLength) throw new Error('meshopt index: trailing bytes');
  return out;
}

/**
 * Inflates an `EXT_meshopt_compression` `.glb` buffer into an uncompressed Arcward runtime `.glb`.
 * Returns `glbBytes` unchanged if the payload does not use `EXT_meshopt_compression`.
 */
export function inflateMeshoptGlb(
  glbBytes: Uint8Array,
  onError?: (msg: string) => never,
): Uint8Array {
  if (!(glbBytes instanceof Uint8Array) || glbBytes.byteLength < 28) return glbBytes;
  const dv = new DataView(glbBytes.buffer, glbBytes.byteOffset, glbBytes.byteLength);
  if (dv.getUint32(0, true) !== GLB_MAGIC || dv.getUint32(4, true) !== GLB_VERSION) return glbBytes;
  const total = dv.getUint32(8, true);
  const jsonLen = dv.getUint32(12, true);
  if (total !== glbBytes.byteLength || dv.getUint32(16, true) !== CHUNK_JSON) return glbBytes;
  if (jsonLen % 4 !== 0 || 20 + jsonLen + 8 > total) return glbBytes;

  let jsonText: string;
  try {
    jsonText = utf8Decoder.decode(glbBytes.subarray(20, 20 + jsonLen));
  } catch {
    return glbBytes;
  }
  if (!jsonText.includes(EXT_MESHOPT_COMPRESSION)) return glbBytes;

  const binHdr = 20 + jsonLen;
  const binLen = dv.getUint32(binHdr, true);
  if (dv.getUint32(binHdr + 4, true) !== CHUNK_BIN || binHdr + 8 + binLen !== total) {
    failDecode('invalid BIN chunk', onError);
  }
  let doc: Record<string, unknown>;
  try {
    const parsed = JSON.parse(jsonText);
    if (!isRecord(parsed)) failDecode('JSON chunk is not an object', onError);
    doc = parsed;
  } catch (err) {
    failDecode(err instanceof Error ? err.message : String(err), onError);
  }

  const req = Array.isArray(doc.extensionsRequired) ? doc.extensionsRequired : [];
  for (const ext of req) {
    if (ext !== EXT_MESHOPT_COMPRESSION) {
      failDecode(`required extension ${String(ext)} is not supported`, onError);
    }
  }
  const hasMeshoptReq = req.includes(EXT_MESHOPT_COMPRESSION);
  const used = Array.isArray(doc.extensionsUsed) ? doc.extensionsUsed : [];
  const bvs = Array.isArray(doc.bufferViews) ? doc.bufferViews : [];
  const hasMeshoptBv = bvs.some(
    (bv) =>
      isRecord(bv) &&
      isRecord(bv.extensions) &&
      Object.hasOwn(bv.extensions, EXT_MESHOPT_COMPRESSION),
  );
  if (!hasMeshoptReq && !used.includes(EXT_MESHOPT_COMPRESSION) && !hasMeshoptBv) {
    return glbBytes;
  }

  if (req.length > 0) {
    const remReq = req.filter((e) => e !== EXT_MESHOPT_COMPRESSION);
    if (remReq.length === 0) delete doc.extensionsRequired;
    else doc.extensionsRequired = remReq;
  }
  if (used.length > 0) {
    const remUsed = used.filter((e) => e !== EXT_MESHOPT_COMPRESSION);
    if (remUsed.length === 0) delete doc.extensionsUsed;
    else doc.extensionsUsed = remUsed;
  }

  if (!Array.isArray(doc.buffers) || doc.buffers.length !== 1) {
    failDecode('expected exactly one buffer', onError);
  }
  const rawBin = glbBytes.subarray(binHdr + 8, total);
  const slices: Uint8Array[] = [];
  let totalInflated = 0;

  for (let i = 0; i < bvs.length; i++) {
    const bv = bvs[i];
    if (!isRecord(bv)) failDecode(`bufferView[${i}] is not an object`, onError);
    const exts = isRecord(bv.extensions) ? bv.extensions : null;
    const extRaw =
      exts && Object.hasOwn(exts, EXT_MESHOPT_COMPRESSION) ? exts[EXT_MESHOPT_COMPRESSION] : null;
    let slice: Uint8Array;
    if (extRaw !== null && extRaw !== undefined) {
      if (!isRecord(extRaw)) failDecode(`bufferView[${i}] invalid meshopt extension`, onError);
      const off = extRaw.byteOffset === undefined ? 0 : extRaw.byteOffset;
      const len = extRaw.byteLength;
      const stride = extRaw.byteStride;
      const count = extRaw.count;
      if (
        (extRaw.buffer !== undefined && extRaw.buffer !== 0) ||
        !isNonNegInt(off) ||
        !isNonNegInt(len) ||
        off + len > rawBin.byteLength ||
        !isNonNegInt(stride) ||
        !isNonNegInt(count)
      ) {
        failDecode(`bufferView[${i}] invalid meshopt span`, onError);
      }
      const encSlice = rawBin.subarray(off, off + len);
      try {
        if (extRaw.mode === 'ATTRIBUTES') {
          if (extRaw.filter !== undefined && extRaw.filter !== 'NONE') {
            failDecode(
              `bufferView[${i}] unsupported meshopt filter ${String(extRaw.filter)}`,
              onError,
            );
          }
          slice = decodeVertexBufferMeshopt(encSlice, count, stride);
        } else if (extRaw.mode === 'TRIANGLES' || extRaw.mode === 'INDICES') {
          if (extRaw.filter !== undefined && extRaw.filter !== 'NONE') {
            failDecode(
              `bufferView[${i}] unsupported meshopt filter ${String(extRaw.filter)}`,
              onError,
            );
          }
          if (stride !== 2 && stride !== 4) {
            failDecode(`bufferView[${i}] invalid index byteStride ${String(stride)}`, onError);
          }
          slice = decodeIndexBufferMeshopt(encSlice, count, stride);
        } else {
          failDecode(`bufferView[${i}] unsupported meshopt mode ${String(extRaw.mode)}`, onError);
        }
      } catch (err) {
        failDecode(err instanceof Error ? err.message : String(err), onError);
      }
      if (bv.byteLength !== undefined && bv.byteLength !== slice.byteLength) {
        failDecode(`bufferView[${i}] decoded byteLength mismatch`, onError);
      }
      bv.byteLength = slice.byteLength;
      if (exts) {
        delete exts[EXT_MESHOPT_COMPRESSION];
        if (Object.keys(exts).length === 0) delete bv.extensions;
      }
    } else {
      const off = bv.byteOffset === undefined ? 0 : bv.byteOffset;
      const len = bv.byteLength;
      if (!isNonNegInt(off) || !isNonNegInt(len) || off + len > rawBin.byteLength) {
        failDecode(`bufferView[${i}] uncompressed span out of bounds`, onError);
      }
      slice = rawBin.subarray(off, off + len);
    }
    if (totalInflated + align4(slice.byteLength) > MAX_GLB_BYTES) {
      failDecode('inflated GLB exceeds MAX_GLB_BYTES', onError);
    }
    bv.buffer = 0;
    bv.byteOffset = totalInflated;
    slices.push(slice);
    totalInflated += align4(slice.byteLength);
  }

  (doc.buffers as Record<string, unknown>[])[0] = { byteLength: totalInflated };
  const jsonRaw = utf8Encoder.encode(JSON.stringify(doc));
  const newJsonLen = align4(jsonRaw.byteLength);
  const newTotal = 12 + 8 + newJsonLen + 8 + totalInflated;
  const out = new Uint8Array(newTotal);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, GLB_MAGIC, true);
  outDv.setUint32(4, GLB_VERSION, true);
  outDv.setUint32(8, newTotal, true);
  outDv.setUint32(12, newJsonLen, true);
  outDv.setUint32(16, CHUNK_JSON, true);
  out.set(jsonRaw, 20);
  for (let i = jsonRaw.byteLength; i < newJsonLen; i++) out[20 + i] = 0x20;
  const newBinHdr = 20 + newJsonLen;
  outDv.setUint32(newBinHdr, totalInflated, true);
  outDv.setUint32(newBinHdr + 4, CHUNK_BIN, true);
  let cursor = newBinHdr + 8;
  for (const s of slices) {
    out.set(s, cursor);
    cursor += align4(s.byteLength);
  }
  return out;
}
