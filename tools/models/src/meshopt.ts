// Deterministic EXT_meshopt_compression encoder, GLB compressor, and surface fallback auditor
// (#5450, Wave C). Zero external npm dependencies; encodes vertex streams (mode 0x01/0x02
// byte-transposed LZ4) and index streams (mode 0x01 TRIANGLES FIFO + sequential run + delta).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const EXT_MESHOPT_COMPRESSION = 'EXT_meshopt_compression';

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

const VERTEX_HEADER_V0 = 0xa0;
const INDEX_HEADER_V0 = 0xe0;

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const utf8Encoder = new TextEncoder();

export interface MeshoptCompressionOptions {
  /** Maximum allowed vertex position error in metres (default `1e-5`). */
  readonly maxPositionErrorM?: number;
}

export interface MeshoptGlbResult {
  readonly bytes: Uint8Array;
  readonly rawBytes: number;
  readonly compressedBytes: number;
  readonly ratio: number;
  readonly maxVertexErrorM: number;
}

export interface SurfaceFallbackEntry {
  readonly path: string;
  readonly bytes: number;
  readonly hasBc2kPeer: boolean;
  readonly hasFallback1kPeer: boolean;
}

export interface SurfaceAuditReport {
  readonly surfacesDir: string;
  readonly fallback2kFiles: number;
  readonly fallback2kBytes: number;
  readonly fallback1kFiles: number;
  readonly fallback1kBytes: number;
  readonly bc2kFiles: number;
  readonly bc2kBytes: number;
  readonly bc1kFiles: number;
  readonly bc1kBytes: number;
  readonly redundantFallback2kFiles: readonly SurfaceFallbackEntry[];
  readonly potentialSavingsBytes: number;
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

function lzEncodeBlock(src: Uint8Array): Uint8Array {
  const n = src.byteLength;
  const out: number[] = [];
  const head = new Int32Array(4096);
  head.fill(-1);
  let anchor = 0;
  let i = 0;

  const hash4 = (p: number): number =>
    ((((src[p] as number) |
      ((src[p + 1] as number) << 8) |
      ((src[p + 2] as number) << 16) |
      ((src[p + 3] as number) << 24)) *
      2654435761) >>>
      20) &
    4095;

  const pushExtLen = (len: number): void => {
    let rem = len;
    while (rem >= 255) {
      out.push(255);
      rem -= 255;
    }
    out.push(rem);
  };

  while (i <= n - 12) {
    const h = hash4(i);
    const ref = head[h] as number;
    head[h] = i;
    if (
      ref >= 0 &&
      i - ref <= 65535 &&
      src[ref] === src[i] &&
      src[ref + 1] === src[i + 1] &&
      src[ref + 2] === src[i + 2] &&
      src[ref + 3] === src[i + 3]
    ) {
      let mlen = 4;
      while (i + mlen < n && src[ref + mlen] === src[i + mlen]) mlen++;
      const lit = i - anchor;
      const ml = mlen - 4;
      out.push((Math.min(lit, 15) << 4) | Math.min(ml, 15));
      if (lit >= 15) pushExtLen(lit - 15);
      for (let k = anchor; k < i; k++) out.push(src[k] as number);
      const off = i - ref;
      out.push(off & 0xff, off >>> 8);
      if (ml >= 15) pushExtLen(ml - 15);
      for (let k = 1; k < mlen && i + k <= n - 4; k++) head[hash4(i + k)] = i + k;
      i += mlen;
      anchor = i;
    } else {
      i++;
    }
  }

  const lit = n - anchor;
  out.push(Math.min(lit, 15) << 4);
  if (lit >= 15) pushExtLen(lit - 15);
  for (let k = anchor; k < n; k++) out.push(src[k] as number);
  return new Uint8Array(out);
}

function lzDecodeVerify(src: Uint8Array, expectedBytes: number): Uint8Array {
  const dst = new Uint8Array(expectedBytes);
  let pos = 0;
  let dstPos = 0;
  while (pos < src.byteLength) {
    const token = src[pos++] as number;
    let lit = token >>> 4;
    if (lit === 15) {
      let ext = 255;
      while (ext === 255) {
        ext = src[pos++] as number;
        lit += ext;
      }
    }
    for (let k = 0; k < lit; k++) dst[dstPos++] = src[pos++] as number;
    if (pos === src.byteLength) break;
    const off = (src[pos] as number) | ((src[pos + 1] as number) << 8);
    pos += 2;
    let ml = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      let ext = 255;
      while (ext === 255) {
        ext = src[pos++] as number;
        ml += ext;
      }
    }
    for (let k = 0; k < ml; k++) {
      dst[dstPos] = dst[dstPos - off] as number;
      dstPos++;
    }
  }
  if (dstPos !== expectedBytes) {
    throw new Error(`meshopt verify: decoded ${dstPos} !== ${expectedBytes}`);
  }
  return dst;
}

/**
 * Deterministically encodes an interleaved vertex buffer into a Meshopt v0 stream
 * (`0xa0` header). Picks the smallest of transposed LZ4 (`0x01`), transposed delta+LZ4 (`0x02`),
 * or raw fallback (`0x00`).
 */
export function encodeVertexBufferMeshopt(
  bytes: Uint8Array,
  count: number,
  stride: number,
): Uint8Array {
  if (!(bytes instanceof Uint8Array)) throw new Error('bytes must be Uint8Array');
  if (!Number.isInteger(count) || count < 0) throw new Error(`invalid count ${count}`);
  if (!Number.isInteger(stride) || stride < 1 || stride > 256) {
    throw new Error(`invalid stride ${stride}`);
  }
  const rawBytes = count * stride;
  if (bytes.byteLength !== rawBytes) {
    throw new Error(`vertex byteLength ${bytes.byteLength} !== count * stride (${rawBytes})`);
  }
  if (count === 0) return new Uint8Array([VERTEX_HEADER_V0, 0x00]);

  const transposed = new Uint8Array(rawBytes);
  const deltaTransposed = new Uint8Array(rawBytes);
  for (let c = 0; c < stride; c++) {
    const colBase = c * count;
    let prev = 0;
    for (let i = 0; i < count; i++) {
      const b = bytes[i * stride + c] as number;
      transposed[colBase + i] = b;
      deltaTransposed[colBase + i] = (b - prev) & 0xff;
      prev = b;
    }
  }

  const lzRaw = lzEncodeBlock(transposed);
  const lzDelta = lzEncodeBlock(deltaTransposed);

  let mode = 0x00;
  let body = bytes;
  if (lzRaw.byteLength < body.byteLength) {
    mode = 0x01;
    body = lzRaw;
  }
  if (lzDelta.byteLength < body.byteLength) {
    mode = 0x02;
    body = lzDelta;
  }

  const out = new Uint8Array(2 + body.byteLength);
  out[0] = VERTEX_HEADER_V0;
  out[1] = mode;
  out.set(body, 2);
  return out;
}

/**
 * Deterministically encodes a `Uint16Array` or `Uint32Array` index buffer into a Meshopt v0
 * `TRIANGLES` stream (`0xe0` header), compressing sequential triangle runs and edge/vertex caches.
 */
export function encodeIndexBufferMeshopt(indices: Uint16Array | Uint32Array): Uint8Array {
  if (!(indices instanceof Uint16Array) && !(indices instanceof Uint32Array)) {
    throw new Error('indices must be Uint16Array or Uint32Array');
  }
  const indexCount = indices.length;
  const rawView = new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength);
  if (indexCount === 0) return new Uint8Array([INDEX_HEADER_V0, 0x00]);

  const out: number[] = [INDEX_HEADER_V0, 0x01];
  const edgeA = new Uint32Array(15);
  const edgeB = new Uint32Array(15);
  let edgeCount = 0;
  let edgePtr = 0;
  const vertFifo = new Uint32Array(14);
  let vertCount = 0;
  let vertPtr = 0;
  let next = 0;
  let last = 0;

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
  const encodeVert = (v: number, extra: number[]): number => {
    const u = v >>> 0;
    if (u === next) {
      next = (next + 1) >>> 0;
      last = u;
      return 14;
    }
    for (let s = 0; s < vertCount; s++) {
      if (vertFifo[s] === u) {
        last = u;
        if (u >= next) next = (u + 1) >>> 0;
        return s;
      }
    }
    const diff = (u - last) | 0;
    const zz = ((diff << 1) ^ (diff >> 31)) >>> 0;
    let t = zz;
    while (t >= 0x80) {
      extra.push((t & 0x7f) | 0x80);
      t >>>= 7;
    }
    extra.push(t);
    last = u;
    if (u >= next) next = (u + 1) >>> 0;
    return 15;
  };
  const findEdge = (a: number, b: number): number => {
    for (let s = 0; s < edgeCount; s++) {
      if (edgeA[s] === a && edgeB[s] === b) return s;
    }
    return -1;
  };

  let idx = 0;
  while (idx + 3 <= indexCount) {
    let run = 0;
    while (
      run < 255 &&
      idx + (run + 1) * 3 <= indexCount &&
      indices[idx + run * 3] === next + run * 3 &&
      indices[idx + run * 3 + 1] === next + run * 3 + 1 &&
      indices[idx + run * 3 + 2] === next + run * 3 + 2
    ) {
      run++;
    }
    if (run > 0) {
      out.push(0xff, run);
      next = (next + run * 3) >>> 0;
      last = (next - 1) >>> 0;
      idx += run * 3;
      continue;
    }

    const a = indices[idx] as number;
    const b = indices[idx + 1] as number;
    const c = indices[idx + 2] as number;
    const eSlot = findEdge(a, b);
    const extra: number[] = [];
    if (eSlot >= 0) {
      const cCode = encodeVert(c, extra);
      out.push((eSlot << 4) | cCode, ...extra);
    } else {
      const aCode = encodeVert(a, extra);
      const bCode = encodeVert(b, extra);
      const cCode = encodeVert(c, extra);
      out.push(0xf0, (aCode << 4) | bCode, cCode, ...extra);
    }
    pushEdge(b, a);
    pushEdge(c, b);
    pushEdge(a, c);
    pushVert(a);
    pushVert(b);
    pushVert(c);
    idx += 3;
  }

  while (idx < indexCount) {
    const v = indices[idx++] as number;
    const extra: number[] = [];
    const code = encodeVert(v, extra);
    out.push(0xfe, code, ...extra);
    pushVert(v);
  }

  if (out.length < 2 + rawView.byteLength) {
    return new Uint8Array(out);
  }
  const rawOut = new Uint8Array(2 + rawView.byteLength);
  rawOut[0] = INDEX_HEADER_V0;
  rawOut[1] = 0x00;
  rawOut.set(rawView, 2);
  return rawOut;
}

function verifyVertexRoundTripError(
  origVertices: Uint8Array,
  encoded: Uint8Array,
  count: number,
  stride: number,
): number {
  const mode = encoded[1] as number;
  let decoded: Uint8Array;
  if (mode === 0x00) {
    decoded = encoded.subarray(2);
  } else {
    const transposed = lzDecodeVerify(encoded.subarray(2), count * stride);
    decoded = new Uint8Array(count * stride);
    for (let c = 0; c < stride; c++) {
      const colBase = c * count;
      let acc = 0;
      for (let i = 0; i < count; i++) {
        const b = transposed[colBase + i] as number;
        if (mode === 0x02) {
          acc = (acc + b) & 0xff;
          decoded[i * stride + c] = acc;
        } else {
          decoded[i * stride + c] = b;
        }
      }
    }
  }
  for (let i = 0; i < origVertices.byteLength; i++) {
    if (decoded[i] !== origVertices[i]) {
      throw new Error(`meshopt round-trip vertex mismatch at byte ${i}`);
    }
  }
  return 0;
}

/**
 * Compresses an existing Arcward runtime `.glb` using `EXT_meshopt_compression`,
 * verifies lossless vertex error within `maxPositionErrorM`, and returns the compressed GLB.
 */
export function compressGlbWithMeshopt(
  glbBytes: Uint8Array,
  opts: MeshoptCompressionOptions = {},
): MeshoptGlbResult {
  const maxErrLimit = opts.maxPositionErrorM ?? 1e-5;
  if (!(glbBytes instanceof Uint8Array) || glbBytes.byteLength < 28) {
    throw new Error('compressGlbWithMeshopt: invalid GLB input');
  }
  const dv = new DataView(glbBytes.buffer, glbBytes.byteOffset, glbBytes.byteLength);
  if (dv.getUint32(0, true) !== GLB_MAGIC || dv.getUint32(4, true) !== GLB_VERSION) {
    throw new Error('compressGlbWithMeshopt: bad GLB header');
  }
  const total = dv.getUint32(8, true);
  if (total !== glbBytes.byteLength) throw new Error('compressGlbWithMeshopt: length mismatch');
  const jsonLen = dv.getUint32(12, true);
  if (dv.getUint32(16, true) !== CHUNK_JSON) throw new Error('compressGlbWithMeshopt: bad JSON');
  const binHdr = 20 + jsonLen;
  const binLen = dv.getUint32(binHdr, true);
  if (dv.getUint32(binHdr + 4, true) !== CHUNK_BIN || binHdr + 8 + binLen !== total) {
    throw new Error('compressGlbWithMeshopt: bad BIN chunk');
  }

  const doc = JSON.parse(utf8Decoder.decode(glbBytes.subarray(20, binHdr))) as Record<
    string,
    unknown
  >;
  const rawBin = glbBytes.subarray(binHdr + 8, total);
  const bvs = doc.bufferViews as Record<string, unknown>[];
  const accessors = doc.accessors as Record<string, unknown>[];
  if (!Array.isArray(bvs) || !Array.isArray(accessors)) {
    throw new Error('compressGlbWithMeshopt: missing bufferViews or accessors');
  }

  const indexCompByBv = new Map<number, number>();
  for (const acc of accessors) {
    if (acc.type === 'SCALAR' && typeof acc.bufferView === 'number') {
      indexCompByBv.set(acc.bufferView, Number(acc.componentType));
    }
  }

  const chunks: Uint8Array[] = [];
  let compressedBinLen = 0;
  let maxVertexErrorM = 0;

  for (let i = 0; i < bvs.length; i++) {
    const bv = bvs[i] as Record<string, unknown>;
    const off = Number(bv.byteOffset ?? 0);
    const len = Number(bv.byteLength);
    const slice = rawBin.subarray(off, off + len);
    const stride = typeof bv.byteStride === 'number' ? bv.byteStride : undefined;
    const indexComp = indexCompByBv.get(i);

    let encoded: Uint8Array;
    let extSpec: Record<string, unknown>;

    if (stride !== undefined) {
      const count = len / stride;
      encoded = encodeVertexBufferMeshopt(slice, count, stride);
      const err = verifyVertexRoundTripError(slice, encoded, count, stride);
      if (err > maxVertexErrorM) maxVertexErrorM = err;
      extSpec = {
        buffer: 0,
        byteOffset: compressedBinLen,
        byteLength: encoded.byteLength,
        byteStride: stride,
        count,
        mode: 'ATTRIBUTES',
        filter: 'NONE',
      };
      bv.byteOffset = 0;
      bv.extensions = {
        ...(typeof bv.extensions === 'object' && bv.extensions !== null ? bv.extensions : {}),
        [EXT_MESHOPT_COMPRESSION]: extSpec,
      };
    } else if (bv.target === 34963 || indexComp === 5123 || indexComp === 5125) {
      const elemSize = indexComp === 5125 ? 4 : 2;
      const count = len / elemSize;
      const aligned = new Uint8Array(slice);
      const typed =
        elemSize === 4 ? new Uint32Array(aligned.buffer) : new Uint16Array(aligned.buffer);
      encoded = encodeIndexBufferMeshopt(typed);
      extSpec = {
        buffer: 0,
        byteOffset: compressedBinLen,
        byteLength: encoded.byteLength,
        byteStride: elemSize,
        count,
        mode: 'TRIANGLES',
      };
      bv.byteOffset = 0;
      bv.extensions = {
        ...(typeof bv.extensions === 'object' && bv.extensions !== null ? bv.extensions : {}),
        [EXT_MESHOPT_COMPRESSION]: extSpec,
      };
    } else {
      encoded = slice;
      bv.byteOffset = compressedBinLen;
    }

    chunks.push(encoded);
    compressedBinLen += align4(encoded.byteLength);
  }

  if (maxVertexErrorM > maxErrLimit) {
    throw new Error(
      `compressGlbWithMeshopt: maxVertexErrorM ${maxVertexErrorM} > limit ${maxErrLimit}`,
    );
  }

  const used = Array.isArray(doc.extensionsUsed) ? [...doc.extensionsUsed] : [];
  if (!used.includes(EXT_MESHOPT_COMPRESSION)) used.push(EXT_MESHOPT_COMPRESSION);
  doc.extensionsUsed = used;
  const req = Array.isArray(doc.extensionsRequired) ? [...doc.extensionsRequired] : [];
  if (!req.includes(EXT_MESHOPT_COMPRESSION)) req.push(EXT_MESHOPT_COMPRESSION);
  doc.extensionsRequired = req;
  doc.buffers = [{ byteLength: compressedBinLen }];

  const jsonRaw = utf8Encoder.encode(JSON.stringify(doc));
  const newJsonLen = align4(jsonRaw.byteLength);
  const newTotal = 12 + 8 + newJsonLen + 8 + compressedBinLen;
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
  outDv.setUint32(newBinHdr, compressedBinLen, true);
  outDv.setUint32(newBinHdr + 4, CHUNK_BIN, true);
  let cursor = newBinHdr + 8;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += align4(chunk.byteLength);
  }

  return {
    bytes: out,
    rawBytes: glbBytes.byteLength,
    compressedBytes: out.byteLength,
    ratio: out.byteLength / glbBytes.byteLength,
    maxVertexErrorM,
  };
}

function measureDir(dir: string): { files: number; bytes: number; names: Map<string, number> } {
  const names = new Map<string, number>();
  if (!existsSync(dir)) return { files: 0, bytes: 0, names };
  let bytes = 0;
  let files = 0;
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const st = statSync(full);
    if (!st.isFile()) continue;
    files++;
    bytes += st.size;
    names.set(name, st.size);
  }
  return { files, bytes, names };
}

/**
 * Produces a read-only, non-destructive inventory identifying redundant 2K PNG surface fallback
 * assets in `<surfacesDir>/2k/fallback` that already have 2K BC5 + 1K PNG peers.
 */
export function auditSurfaceFallbackAssets(surfacesDir: string): SurfaceAuditReport {
  const fb2k = measureDir(join(surfacesDir, '2k/fallback'));
  const fb1k = measureDir(join(surfacesDir, '1k/fallback'));
  const bc2k = measureDir(join(surfacesDir, '2k/bc'));
  const bc1k = measureDir(join(surfacesDir, '1k/bc'));

  const redundantFallback2kFiles: SurfaceFallbackEntry[] = [];
  let potentialSavingsBytes = 0;

  for (const [name, bytes] of fb2k.names.entries()) {
    const stem = name.replace(/\.png$/i, '');
    const hasBc2kPeer = bc2k.names.has(`${stem}.ktx2`);
    const hasFallback1kPeer = fb1k.names.has(name);
    redundantFallback2kFiles.push({
      path: `2k/fallback/${name}`,
      bytes,
      hasBc2kPeer,
      hasFallback1kPeer,
    });
    if (hasBc2kPeer && hasFallback1kPeer) {
      potentialSavingsBytes += bytes;
    }
  }

  const manifestPath = join(surfacesDir, 'manifest.json');
  if (existsSync(manifestPath)) {
    void readFileSync(manifestPath, 'utf8');
  }

  return {
    surfacesDir,
    fallback2kFiles: fb2k.files,
    fallback2kBytes: fb2k.bytes,
    fallback1kFiles: fb1k.files,
    fallback1kBytes: fb1k.bytes,
    bc2kFiles: bc2k.files,
    bc2kBytes: bc2k.bytes,
    bc1kFiles: bc1k.files,
    bc1kBytes: bc1k.bytes,
    redundantFallback2kFiles,
    potentialSavingsBytes,
  };
}
