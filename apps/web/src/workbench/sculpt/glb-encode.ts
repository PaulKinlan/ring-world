// Deterministic Arcward runtime `MODEL_VERTEX_LAYOUT` .glb encoder & budget estimator (#5860).
import {
  type DecodedModel,
  MODEL_LOD_COUNT,
  MODEL_MASK,
  MODEL_MASK_BYTES,
  MODEL_VERTEX_LAYOUT,
  type ModelBounds,
  type ModelLodRange,
  type SourceMesh,
} from '@arcward/core';
import { attrOffset, computeMeshBounds, octEncodeSnorm16 } from './glb-codec.ts';

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
const MODE_TRIANGLES = 4;

const COMP = {
  short: 5122,
  ushort: 5123,
  uint: 5125,
  float: 5126,
  ubyte: 5121,
} as const;

const utf8Encoder = new TextEncoder();

export interface SculptModelBudgetStats {
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly lodCount: number;
  readonly activeLod: number;
  readonly lodTriangles: readonly number[];
  readonly rawGlbBytes: number;
  readonly radiusM: number;
  readonly boundsM: ModelBounds;
  readonly materialSlotsUsed: readonly number[];
}

function pad4(n: number): number {
  return (n + 3) & ~3;
}

function buildDefaultMasks(materialIds: Uint8Array): Uint8Array {
  const masks = new Uint8Array(materialIds.length * MODEL_MASK_BYTES);
  for (let i = 0; i < materialIds.length; i++) {
    masks[i * MODEL_MASK_BYTES + MODEL_MASK.materialId] = Math.min(7, materialIds[i] ?? 0);
    masks[i * MODEL_MASK_BYTES + MODEL_MASK.ambientOcclusion] = 255;
    masks[i * MODEL_MASK_BYTES + MODEL_MASK.edgeWear] = 0;
    masks[i * MODEL_MASK_BYTES + MODEL_MASK.spare] = 0;
  }
  return masks;
}

/**
 * Encodes a `SourceMesh` + `masks` as a deterministic Arcward runtime `.glb` binary conforming
 * byte-for-byte to `MODEL_VERTEX_LAYOUT` (`strideBytes: 24`, no textures/materials/images).
 */
export function encodeSculptGlb(
  mesh: SourceMesh,
  masks?: Uint8Array,
  lods?: readonly ModelLodRange[],
): Uint8Array {
  const n = mesh.positions.length / 3;
  if (n === 0 || mesh.indices.length === 0 || mesh.indices.length % 3 !== 0) {
    throw new RangeError('encodeSculptGlb: mesh must have non-zero vertices and triangle indices');
  }
  const safeMasks =
    masks && masks.length === n * MODEL_MASK_BYTES ? masks : buildDefaultMasks(mesh.materialIds);
  const resolvedLods =
    lods && lods.length > 0 && lods.length <= MODEL_LOD_COUNT
      ? lods
      : [{ firstIndex: 0, indexCount: mesh.indices.length }];

  const stride = MODEL_VERTEX_LAYOUT.strideBytes;
  const wide = n > 0xffff;
  const indexSize = wide ? 4 : 2;
  const vertexBytes = n * stride;
  const indexOffset = pad4(vertexBytes);
  const binLength = pad4(indexOffset + mesh.indices.length * indexSize);
  const bin = new Uint8Array(binLength);
  const view = new DataView(bin.buffer);

  const oPos = attrOffset('position');
  const oNrm = attrOffset('normalOct');
  const oUv = attrOffset('uv');
  const oMask = attrOffset('masks');

  for (let i = 0; i < n; i++) {
    const base = i * stride;
    view.setFloat32(base + oPos, mesh.positions[i * 3] ?? 0, true);
    view.setFloat32(base + oPos + 4, mesh.positions[i * 3 + 1] ?? 0, true);
    view.setFloat32(base + oPos + 8, mesh.positions[i * 3 + 2] ?? 0, true);

    const [ox, oy] = octEncodeSnorm16(
      mesh.normals[i * 3] ?? 0,
      mesh.normals[i * 3 + 1] ?? 0,
      mesh.normals[i * 3 + 2] ?? 1,
    );
    view.setInt16(base + oNrm, ox, true);
    view.setInt16(base + oNrm + 2, oy, true);

    const u = Math.max(0, Math.min(1, mesh.uvs[i * 2] ?? 0));
    const v = Math.max(0, Math.min(1, mesh.uvs[i * 2 + 1] ?? 0));
    view.setUint16(base + oUv, Math.round(u * 65535), true);
    view.setUint16(base + oUv + 2, Math.round(v * 65535), true);

    const mat = Math.min(7, safeMasks[i * MODEL_MASK_BYTES + MODEL_MASK.materialId] ?? 0);
    bin[base + oMask] = mat;
    bin[base + oMask + 1] = safeMasks[i * MODEL_MASK_BYTES + MODEL_MASK.ambientOcclusion] ?? 255;
    bin[base + oMask + 2] = safeMasks[i * MODEL_MASK_BYTES + MODEL_MASK.edgeWear] ?? 0;
    bin[base + oMask + 3] = safeMasks[i * MODEL_MASK_BYTES + MODEL_MASK.spare] ?? 0;
  }

  for (let i = 0; i < mesh.indices.length; i++) {
    const at = indexOffset + i * indexSize;
    const idx = mesh.indices[i] ?? 0;
    if (wide) view.setUint32(at, idx, true);
    else view.setUint16(at, idx, true);
  }

  const bounds = computeMeshBounds(mesh.positions);
  const attrMap: Record<string, number> = {};
  const gltfNames = {
    position: 'POSITION',
    normalOct: '_NORMAL_OCT',
    uv: 'TEXCOORD_0',
    masks: '_MASKS',
  } as const;
  const attrTypes = {
    position: { componentType: COMP.float, type: 'VEC3', normalized: false },
    normalOct: { componentType: COMP.short, type: 'VEC2', normalized: true },
    uv: { componentType: COMP.ushort, type: 'VEC2', normalized: true },
    masks: { componentType: COMP.ubyte, type: 'VEC4', normalized: true },
  } as const;

  const accessors: Record<string, unknown>[] = MODEL_VERTEX_LAYOUT.attributes.map((a, idx) => {
    attrMap[gltfNames[a.name]] = idx;
    const shape = attrTypes[a.name];
    return {
      bufferView: 0,
      byteOffset: a.offset,
      componentType: shape.componentType,
      ...(shape.normalized ? { normalized: true } : {}),
      count: n,
      type: shape.type,
      ...(a.name === 'position' ? { min: [...bounds.min], max: [...bounds.max] } : {}),
    };
  });

  const firstIdxAccessor = accessors.length;
  for (const lod of resolvedLods) {
    accessors.push({
      bufferView: 1,
      byteOffset: lod.firstIndex * indexSize,
      componentType: wide ? COMP.uint : COMP.ushort,
      count: lod.indexCount,
      type: 'SCALAR',
    });
  }

  const gltf = {
    asset: { version: '2.0', generator: 'arcward /wb/sculpt/' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [
      {
        primitives: [{ attributes: attrMap, indices: firstIdxAccessor, mode: MODE_TRIANGLES }],
        extras: {
          arcward: {
            lods: resolvedLods.map((l) => ({ firstIndex: l.firstIndex, indexCount: l.indexCount })),
            radius: bounds.radius,
          },
        },
      },
    ],
    accessors,
    bufferViews: [
      {
        buffer: 0,
        byteOffset: 0,
        byteLength: vertexBytes,
        byteStride: stride,
        target: ARRAY_BUFFER,
      },
      {
        buffer: 0,
        byteOffset: indexOffset,
        byteLength: mesh.indices.length * indexSize,
        target: ELEMENT_ARRAY_BUFFER,
      },
    ],
    buffers: [{ byteLength: binLength }],
  };

  let jsonText = JSON.stringify(gltf);
  while (jsonText.length % 4 !== 0) jsonText += ' ';
  const json = utf8Encoder.encode(jsonText);
  const total = 12 + 8 + json.length + 8 + bin.length;
  const out = new Uint8Array(total);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, GLB_MAGIC, true);
  ov.setUint32(4, 2, true);
  ov.setUint32(8, total, true);
  ov.setUint32(12, json.length, true);
  ov.setUint32(16, CHUNK_JSON, true);
  out.set(json, 20);
  ov.setUint32(20 + json.length, bin.length, true);
  ov.setUint32(24 + json.length, CHUNK_BIN, true);
  out.set(bin, 28 + json.length);
  return out;
}

/** Computes live vertex, triangle, LOD, byte size, and material slot budget stats for `/wb/sculpt/`. */
export function computeModelBudgetStats(
  decoded: DecodedModel,
  rawGlbBytes = 0,
  activeLod = 0,
): SculptModelBudgetStats {
  const vertexCount = decoded.positions.length / 3;
  const clampedLod = Math.max(0, Math.min(decoded.lods.length - 1, activeLod));
  const lodTriangles = decoded.lods.map((l) => Math.floor(l.indexCount / 3));
  const used = new Set<number>();
  for (let i = 0; i < vertexCount; i++) {
    used.add(decoded.masks[i * MODEL_MASK_BYTES + MODEL_MASK.materialId] ?? 0);
  }
  const computedGlbBytes =
    rawGlbBytes > 0
      ? rawGlbBytes
      : vertexCount * MODEL_VERTEX_LAYOUT.strideBytes + decoded.indices.length * 2 + 640;

  return {
    vertexCount,
    triangleCount: lodTriangles[clampedLod] ?? 0,
    lodCount: decoded.lods.length,
    activeLod: clampedLod,
    lodTriangles,
    rawGlbBytes: computedGlbBytes,
    radiusM: decoded.boundsM.radius,
    boundsM: decoded.boundsM,
    materialSlotsUsed: [...used].sort((a, b) => a - b),
  };
}

/** Estimates real gzip size in bytes via browser/Node `CompressionStream('gzip')` (fallback heuristic if absent). */
export async function estimateGzipBytes(bytes: Uint8Array): Promise<number> {
  if (typeof CompressionStream !== 'function') {
    return Math.round(bytes.byteLength * 0.58);
  }
  try {
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    void writer.write(copy).then(() => writer.close());
    const resp = new Response(cs.readable);
    const buf = await resp.arrayBuffer();
    return buf.byteLength;
  } catch {
    return Math.round(bytes.byteLength * 0.58);
  }
}
