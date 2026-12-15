// The runtime .glb subset: write a SourceMesh as the bytes the game loads, and read them back.
//
// One file is a valid glTF 2.0 binary holding exactly:
// - one buffer (the GLB BIN chunk), one scene, one node, one mesh, one triangle-list primitive;
// - bufferView 0: the interleaved vertex buffer, `MODEL_VERTEX_LAYOUT` byte for byte
//   (stride 24): POSITION float32x3, _NORMAL_OCT snorm16x2 (octahedral), TEXCOORD_0
//   unorm16x2, _MASKS unorm8x4 (material id, ambient occlusion, edge wear, spare);
// - bufferView 1: the index buffer, uint16 if every index fits, else uint32, with every level
//   of detail one after another; one index accessor per level, finest first; the primitive
//   draws level 0;
// - `meshes[0].extras.arcward`: `{ lods: [{ firstIndex, indexCount }], radius }`.
// No materials, textures, images, samplers or colour: looks come from the material id in the
// masks and the province palette (decision 2026-12-08-hybrid-surface-textures).
import {
  type DecodedModel,
  MODEL_LIMITS,
  MODEL_LOD_COUNT,
  MODEL_MASK,
  MODEL_MASK_BYTES,
  MODEL_VERTEX_LAYOUT,
  type ModelBounds,
  type ModelLodRange,
  type SourceMesh,
} from '@arcward/core';
import { inflateMeshoptGlb } from '../meshopt-decode.ts';
import { octEncode } from './octahedral.ts';

/** Thrown for any input outside the runtime subset, with what was wrong in the message. */
export class GlbFormatError extends Error {
  override name = 'GlbFormatError';
}

export interface EncodeModelOptions {
  /**
   * Levels of detail as ranges of `mesh.indices`, finest first, at most `MODEL_LOD_COUNT`.
   * Default: one level drawing every index.
   */
  lods?: readonly ModelLodRange[];
}

/**
 * Material ids are the fixed slots 0..7 of decision `2026-12-09-model-material-slots`
 * (primary, secondary, accent, metal, trim, stone, marking, glass); no kind allows more.
 */
const MAX_MATERIALS = Math.max(...Object.values(MODEL_LIMITS).map((l) => l.maxMaterials));

const GLB_MAGIC = 0x46546c67; // 'glTF'
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
const TRIANGLES = 4;

const COMPONENT = { byte: 5120, ubyte: 5121, short: 5122, ushort: 5123, uint: 5125, float: 5126 };

type LayoutName = (typeof MODEL_VERTEX_LAYOUT.attributes)[number]['name'];

/** glTF attribute name and accessor shape for each vertex layout attribute. */
const ATTRIBUTE: Record<
  LayoutName,
  { gltf: string; componentType: number; type: string; normalized: boolean }
> = {
  position: { gltf: 'POSITION', componentType: COMPONENT.float, type: 'VEC3', normalized: false },
  normalOct: {
    gltf: '_NORMAL_OCT',
    componentType: COMPONENT.short,
    type: 'VEC2',
    normalized: true,
  },
  uv: { gltf: 'TEXCOORD_0', componentType: COMPONENT.ushort, type: 'VEC2', normalized: true },
  masks: { gltf: '_MASKS', componentType: COMPONENT.ubyte, type: 'VEC4', normalized: true },
};

const FORBIDDEN_TOP_LEVEL = [
  'materials',
  'textures',
  'images',
  'samplers',
  'skins',
  'animations',
  'cameras',
] as const;

function attributeOffset(name: LayoutName): number {
  for (const a of MODEL_VERTEX_LAYOUT.attributes) if (a.name === name) return a.offset;
  throw new Error(`no ${name} in MODEL_VERTEX_LAYOUT`);
}

function pad4(n: number): number {
  return (n + 3) & ~3;
}

function computeBounds(positions: Float32Array): ModelBounds {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let maxR = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i] ?? 0;
    const y = positions[i + 1] ?? 0;
    const z = positions[i + 2] ?? 0;
    min[0] = Math.min(min[0] ?? 0, x);
    min[1] = Math.min(min[1] ?? 0, y);
    min[2] = Math.min(min[2] ?? 0, z);
    max[0] = Math.max(max[0] ?? 0, x);
    max[1] = Math.max(max[1] ?? 0, y);
    max[2] = Math.max(max[2] ?? 0, z);
    const r = Math.hypot(x, y, z);
    if (r > maxR) maxR = r;
  }
  if (positions.length === 0) return { min: [0, 0, 0], max: [0, 0, 0], radius: 0 };
  return {
    min: [(min[0] ?? 0) + 0, (min[1] ?? 0) + 0, (min[2] ?? 0) + 0],
    max: [(max[0] ?? 0) + 0, (max[1] ?? 0) + 0, (max[2] ?? 0) + 0],
    // Rounded up to float32 so the sphere surely holds every vertex.
    radius: Math.fround(maxR * (1 + 1e-6)),
  };
}

function checkLods(lods: readonly ModelLodRange[], indexCount: number, fail: (m: string) => never) {
  if (!Array.isArray(lods)) fail('lods must be an array');
  if (lods.length < 1 || lods.length > MODEL_LOD_COUNT) {
    fail(`lods: expected 1 to ${MODEL_LOD_COUNT} levels, got ${lods.length}`);
  }
  lods.forEach((lod, i) => {
    if (!isObject(lod)) fail(`lod ${i}: must be an object`);
    const rec = lod as Record<string, unknown>;
    const f = rec.firstIndex;
    const c = rec.indexCount;
    if (
      typeof f !== 'number' ||
      typeof c !== 'number' ||
      !Number.isInteger(f) ||
      !Number.isInteger(c) ||
      f < 0 ||
      c <= 0 ||
      f + c > indexCount
    ) {
      fail(`lod ${i}: range ${String(f)}+${String(c)} is outside the ${indexCount} indices`);
    }
    if (f % 3 !== 0 || c % 3 !== 0) fail(`lod ${i}: range ${f}+${c} does not hold whole triangles`);
  });
}

/**
 * Writes `mesh` as a runtime .glb: quantised exactly as `MODEL_VERTEX_LAYOUT` says, with
 * `masks` (`MODEL_MASK_BYTES` a vertex, from `bakeMasks`) as the masks attribute. The same
 * input always gives the same bytes.
 */
export function encodeModelGlb(
  mesh: SourceMesh,
  masks: Uint8Array,
  options: EncodeModelOptions = {},
): Uint8Array {
  const fail = (message: string): never => {
    throw new RangeError(`encodeModelGlb: ${message}`);
  };
  if (!isObject(mesh)) fail('mesh must be an object');
  if (!(masks instanceof Uint8Array)) fail('masks must be a Uint8Array');
  if (options !== undefined && !isObject(options)) fail('options must be an object');
  const safeOpts = options ?? {};
  const { positions, normals, uvs, indices } = mesh;
  if (
    !(positions instanceof Float32Array) ||
    !(normals instanceof Float32Array) ||
    !(uvs instanceof Float32Array) ||
    !(indices instanceof Uint32Array)
  ) {
    fail('mesh arrays must be typed arrays');
  }
  if (positions.length % 3 !== 0) fail('positions length is not a multiple of 3');
  const n = positions.length / 3;
  if (n === 0) fail('the mesh has no vertices');
  if (normals.length !== n * 3) fail(`normals: expected ${n * 3} floats, got ${normals.length}`);
  if (uvs.length !== n * 2) fail(`uvs: expected ${n * 2} floats, got ${uvs.length}`);
  if (masks.length !== n * MODEL_MASK_BYTES) {
    fail(`masks: expected ${n * MODEL_MASK_BYTES} bytes, got ${masks.length}`);
  }
  for (let i = 0; i < n; i++) {
    const id = masks[i * MODEL_MASK_BYTES + MODEL_MASK.materialId] ?? 0;
    if (id >= MAX_MATERIALS)
      fail(`masks: material id ${id} at vertex ${i} is not a slot 0..${MAX_MATERIALS - 1}`);
  }
  if (indices.length === 0 || indices.length % 3 !== 0) {
    fail(`indices: length ${indices.length} is not a non-zero multiple of 3`);
  }
  for (let i = 0; i < indices.length; i++) {
    if ((indices[i] ?? 0) >= n) fail(`indices: index ${indices[i]} at ${i} >= ${n} vertices`);
  }
  for (const [name, arr] of [
    ['positions', positions],
    ['normals', normals],
    ['uvs', uvs],
  ] as const) {
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isFinite(arr[i])) fail(`${name}: value at ${i} is not finite`);
    }
  }
  const lods =
    Object.hasOwn(safeOpts, 'lods') && safeOpts.lods !== undefined
      ? safeOpts.lods
      : [{ firstIndex: 0, indexCount: indices.length }];
  checkLods(lods, indices.length, fail);

  const stride = MODEL_VERTEX_LAYOUT.strideBytes;
  const wide = n > 0xffff;
  const indexSize = wide ? 4 : 2;
  const vertexBytes = n * stride;
  const indexOffset = pad4(vertexBytes);
  const binLength = pad4(indexOffset + indices.length * indexSize);
  const bin = new Uint8Array(binLength);
  const view = new DataView(bin.buffer);

  const oPos = attributeOffset('position');
  const oNrm = attributeOffset('normalOct');
  const oUv = attributeOffset('uv');
  const oMask = attributeOffset('masks');
  const oct = new Int16Array(2);
  for (let i = 0; i < n; i++) {
    const base = i * stride;
    for (let k = 0; k < 3; k++)
      view.setFloat32(base + oPos + k * 4, positions[i * 3 + k] ?? 0, true);
    octEncode(normals[i * 3] ?? 0, normals[i * 3 + 1] ?? 0, normals[i * 3 + 2] ?? 1, oct, 0);
    view.setInt16(base + oNrm, oct[0] ?? 0, true);
    view.setInt16(base + oNrm + 2, oct[1] ?? 0, true);
    for (let k = 0; k < 2; k++) {
      const u = Math.max(0, Math.min(1, uvs[i * 2 + k] ?? 0));
      view.setUint16(base + oUv + k * 2, Math.round(u * 65535), true);
    }
    for (let k = 0; k < MODEL_MASK_BYTES; k++)
      bin[base + oMask + k] = masks[i * MODEL_MASK_BYTES + k] ?? 0;
  }
  for (let i = 0; i < indices.length; i++) {
    const at = indexOffset + i * indexSize;
    if (wide) view.setUint32(at, indices[i] ?? 0, true);
    else view.setUint16(at, indices[i] ?? 0, true);
  }

  const bounds = computeBounds(positions);
  if (!Number.isFinite(bounds.radius)) fail('positions bounds radius overflows float32');
  const attributes: Record<string, number> = {};
  const accessors: Record<string, unknown>[] = MODEL_VERTEX_LAYOUT.attributes.map((a, i) => {
    const shape = ATTRIBUTE[a.name];
    attributes[shape.gltf] = i;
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
  const firstIndexAccessor = accessors.length;
  for (const lod of lods) {
    accessors.push({
      bufferView: 1,
      byteOffset: lod.firstIndex * indexSize,
      componentType: wide ? COMPONENT.uint : COMPONENT.ushort,
      count: lod.indexCount,
      type: 'SCALAR',
    });
  }

  const gltf = {
    asset: { version: '2.0', generator: 'arcward tools/models' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [
      {
        primitives: [{ attributes, indices: firstIndexAccessor, mode: TRIANGLES }],
        extras: {
          arcward: {
            lods: lods.map((l) => ({ firstIndex: l.firstIndex, indexCount: l.indexCount })),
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
        byteLength: indices.length * indexSize,
        target: ELEMENT_ARRAY_BUFFER,
      },
    ],
    buffers: [{ byteLength: binLength }],
  };

  let jsonText = JSON.stringify(gltf);
  while (jsonText.length % 4 !== 0) jsonText += ' ';
  const json = new TextEncoder().encode(jsonText); // ASCII only, so length === text length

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

// ---------------------------------------------------------------------------------------------
// Reading

interface Accessor {
  bufferView?: number;
  byteOffset?: number;
  componentType?: number;
  normalized?: boolean;
  count?: number;
  type?: string;
  sparse?: unknown;
}
interface BufferView {
  buffer?: number;
  byteOffset?: number;
  byteLength?: number;
  byteStride?: number;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Reads a runtime .glb written by `encodeModelGlb` into its arrays (copies, de-interleaved).
 * Throws `GlbFormatError` for anything outside the subset, saying what.
 */
export function decodeModelGlb(input: Uint8Array | ArrayBuffer): DecodedModel {
  const fail = (message: string): never => {
    throw new GlbFormatError(`not a runtime model .glb: ${message}`);
  };
  if (!(input instanceof Uint8Array) && !(input instanceof ArrayBuffer)) {
    fail('input must be a Uint8Array or ArrayBuffer');
  }
  const raw = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (raw.byteLength < 28) fail(`too short (${raw.byteLength} bytes)`);
  const bytes = inflateMeshoptGlb(raw, fail);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== GLB_MAGIC) fail('bad magic, expected "glTF"');
  if (dv.getUint32(4, true) !== 2) fail(`container version ${dv.getUint32(4, true)}, expected 2`);
  const total = dv.getUint32(8, true);
  if (total !== bytes.byteLength)
    fail(`header length ${total} but ${bytes.byteLength} bytes given`);

  const jsonLength = dv.getUint32(12, true);
  if (dv.getUint32(16, true) !== CHUNK_JSON) fail('first chunk is not JSON');
  if (jsonLength % 4 !== 0) fail(`JSON chunk length ${jsonLength} is not 4-byte aligned`);
  if (20 + jsonLength + 8 > total) fail('JSON chunk length runs past the end');
  const binHeader = 20 + jsonLength;
  const binLength = dv.getUint32(binHeader, true);
  if (dv.getUint32(binHeader + 4, true) !== CHUNK_BIN) fail('second chunk is not BIN');
  if (binHeader + 8 + binLength !== total) fail('BIN chunk length does not match the file length');
  const bin = new DataView(bytes.buffer, bytes.byteOffset + binHeader + 8, binLength);

  let json: unknown;
  try {
    json = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, binHeader)),
    );
  } catch (e) {
    fail(`JSON chunk does not parse (${(e as Error).message})`);
  }
  if (!isObject(json)) fail('JSON chunk is not an object');
  const gltf = json as Record<string, unknown>;

  const asset = Object.hasOwn(gltf, 'asset') ? gltf.asset : undefined;
  if (!isObject(asset) || !Object.hasOwn(asset, 'version') || asset.version !== '2.0') {
    fail('asset.version is not "2.0"');
  }
  const extReq = Object.hasOwn(gltf, 'extensionsRequired') ? gltf.extensionsRequired : undefined;
  if (Array.isArray(extReq) && extReq.length > 0) {
    fail(`required extension ${String(extReq[0])} is not supported`);
  }
  for (const key of FORBIDDEN_TOP_LEVEL) {
    const val = Object.hasOwn(gltf, key) ? gltf[key] : undefined;
    if (Array.isArray(val) && val.length > 0) {
      fail(`has ${key}; the runtime subset has none (looks come from material ids and palettes)`);
    }
  }
  const buffers = Object.hasOwn(gltf, 'buffers') ? gltf.buffers : undefined;
  if (!Array.isArray(buffers) || buffers.length !== 1) fail('expected exactly one buffer');
  const buffer0Raw = (buffers as unknown[])[0];
  if (!isObject(buffer0Raw)) fail('buffer 0 is not an object');
  const buffer0 = buffer0Raw as Record<string, unknown>;
  if (Object.hasOwn(buffer0, 'uri') && buffer0.uri !== undefined) {
    fail('buffer 0 is external (has a uri)');
  }
  const buffer0ByteLengthRaw = Object.hasOwn(buffer0, 'byteLength')
    ? buffer0.byteLength
    : undefined;
  if (
    typeof buffer0ByteLengthRaw !== 'number' ||
    !Number.isInteger(buffer0ByteLengthRaw) ||
    buffer0ByteLengthRaw < 0 ||
    buffer0ByteLengthRaw > binLength
  ) {
    fail('buffer 0 byteLength is invalid or longer than the BIN chunk');
  }
  const buffer0ByteLength = buffer0ByteLengthRaw as number;

  const meshes = Object.hasOwn(gltf, 'meshes') ? gltf.meshes : undefined;
  if (!Array.isArray(meshes) || meshes.length !== 1) fail('expected exactly one mesh');
  const meshRaw = (meshes as unknown[])[0];
  if (!isObject(meshRaw)) fail('mesh 0 is not an object');
  const mesh = meshRaw as Record<string, unknown>;
  const primitives = Object.hasOwn(mesh, 'primitives') ? mesh.primitives : undefined;
  if (!Array.isArray(primitives) || primitives.length !== 1) fail('expected exactly one primitive');
  const primRaw = (primitives as unknown[])[0];
  if (!isObject(primRaw)) fail('primitive 0 is not an object');
  const prim = primRaw as Record<string, unknown>;
  if (Object.hasOwn(prim, 'mode') && prim.mode !== undefined && prim.mode !== TRIANGLES)
    fail(`primitive mode ${String(prim.mode)}, expected triangles (4)`);
  if (Object.hasOwn(prim, 'targets') && prim.targets !== undefined)
    fail('morph targets are not supported');
  if (Object.hasOwn(prim, 'material') && prim.material !== undefined)
    fail('primitive has a material');
  const attributesRaw = Object.hasOwn(prim, 'attributes') ? prim.attributes : undefined;
  if (!isObject(attributesRaw)) fail('primitive has no attributes');
  const attributes = attributesRaw as Record<string, unknown>;

  const rawAccessors = Object.hasOwn(gltf, 'accessors') ? gltf.accessors : undefined;
  const rawViews = Object.hasOwn(gltf, 'bufferViews') ? gltf.bufferViews : undefined;
  const accessors = (Array.isArray(rawAccessors) ? rawAccessors : []) as Accessor[];
  const views = (Array.isArray(rawViews) ? rawViews : []) as BufferView[];
  const getView = (index: unknown, what: string): BufferView => {
    const v =
      typeof index === 'number' && Number.isInteger(index) && index >= 0 ? views[index] : undefined;
    if (!isObject(v)) fail(`${what}: no such bufferView ${String(index)}`);
    const bv = v as BufferView;
    if ((bv.buffer ?? -1) !== 0) fail(`${what}: bufferView is not in buffer 0`);
    const off = bv.byteOffset ?? 0;
    const len = bv.byteLength;
    if (
      typeof off !== 'number' ||
      !Number.isInteger(off) ||
      off < 0 ||
      typeof len !== 'number' ||
      !Number.isInteger(len) ||
      len < 0 ||
      off + len > buffer0ByteLength ||
      off + len > binLength
    ) {
      fail(`${what}: bufferView runs outside the BIN chunk`);
    }
    return bv;
  };

  const expected = new Set(MODEL_VERTEX_LAYOUT.attributes.map((a) => ATTRIBUTE[a.name].gltf));
  for (const name of Object.keys(attributes)) {
    if (!expected.has(name)) fail(`unexpected attribute ${name}`);
  }
  const stride = MODEL_VERTEX_LAYOUT.strideBytes;
  let vertexView: BufferView | undefined;
  let vertexViewIndex = -1;
  let count = -1;
  for (const a of MODEL_VERTEX_LAYOUT.attributes) {
    const shape = ATTRIBUTE[a.name];
    const idx = Object.hasOwn(attributes, shape.gltf) ? attributes[shape.gltf] : undefined;
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0) {
      fail(`missing attribute ${shape.gltf}`);
    }
    const acc = accessors[idx as number];
    if (!isObject(acc)) fail(`${shape.gltf}: no such accessor ${String(idx)}`);
    const ac = acc as Accessor;
    if (ac.sparse !== undefined) fail(`${shape.gltf}: sparse accessors are not supported`);
    if (
      ac.componentType !== shape.componentType ||
      ac.type !== shape.type ||
      (ac.normalized ?? false) !== shape.normalized
    ) {
      fail(`${shape.gltf}: format is not ${a.format}`);
    }
    if (vertexViewIndex < 0) {
      vertexViewIndex = ac.bufferView ?? -1;
      vertexView = getView(ac.bufferView, shape.gltf);
      if (vertexView.byteStride !== stride) {
        fail(`vertex bufferView stride ${vertexView.byteStride}, expected ${stride}`);
      }
      count = ac.count ?? -1;
    }
    if (ac.bufferView !== vertexViewIndex)
      fail(`${shape.gltf}: not in the interleaved vertex bufferView`);
    if ((ac.byteOffset ?? 0) !== a.offset)
      fail(`${shape.gltf}: offset ${ac.byteOffset ?? 0}, expected ${a.offset}`);
    if (ac.count !== count) fail(`${shape.gltf}: count ${ac.count} differs from ${count}`);
  }
  const vv = vertexView as BufferView;
  if (!Number.isInteger(count) || count <= 0) fail(`vertex count ${count} is not positive`);
  if ((vv.byteLength ?? 0) < count * stride) fail('vertex bufferView is shorter than its vertices');
  const vBase = vv.byteOffset ?? 0;
  if (vBase % 4 !== 0) fail('vertex bufferView is not 4-byte aligned');

  // Levels of detail: from extras when present, else the primitive's own index accessor.
  const meshExtras = Object.hasOwn(mesh, 'extras') ? mesh.extras : undefined;
  const extras =
    isObject(meshExtras) && Object.hasOwn(meshExtras, 'arcward') && isObject(meshExtras.arcward)
      ? meshExtras.arcward
      : undefined;
  const firstIdx = Object.hasOwn(prim, 'indices') ? prim.indices : undefined;
  if (typeof firstIdx !== 'number' || !Number.isInteger(firstIdx) || firstIdx < 0) {
    fail('primitive has no indices');
  }
  const indexAcc = accessors[firstIdx as number];
  if (!isObject(indexAcc)) fail(`indices: no such accessor ${String(firstIdx)}`);
  const ia = indexAcc as Accessor;
  if (ia.sparse !== undefined) fail('indices: sparse accessors are not supported');
  if (ia.normalized) fail('indices accessor must not be normalized');
  const wide = ia.componentType === COMPONENT.uint;
  if (!wide && ia.componentType !== COMPONENT.ushort) fail('indices are not uint16 or uint32');
  if (ia.type !== 'SCALAR') fail('indices accessor is not SCALAR');
  const indexSize = wide ? 4 : 2;
  const iv = getView(ia.bufferView, 'indices');
  if (iv.byteStride !== undefined) fail('index bufferView has a stride');
  const indexCount = Math.floor((iv.byteLength ?? 0) / indexSize);
  const iBase = iv.byteOffset ?? 0;
  if (iBase % indexSize !== 0) fail('index bufferView is not aligned');

  const iaByteOffset = ia.byteOffset ?? 0;
  if (
    typeof iaByteOffset !== 'number' ||
    !Number.isInteger(iaByteOffset) ||
    iaByteOffset < 0 ||
    iaByteOffset % indexSize !== 0
  ) {
    fail('indices accessor byteOffset is invalid or unaligned');
  }
  let lods: ModelLodRange[];
  const rawExtrasLods = extras && Object.hasOwn(extras, 'lods') ? extras.lods : undefined;
  if (Array.isArray(rawExtrasLods)) {
    lods = (rawExtrasLods as unknown[]).map((l, i) => {
      if (!isObject(l)) fail(`lod ${i} is not an object`);
      const lr = l as Record<string, unknown>;
      const f = Object.hasOwn(lr, 'firstIndex') ? lr.firstIndex : undefined;
      const c = Object.hasOwn(lr, 'indexCount') ? lr.indexCount : undefined;
      if (typeof f !== 'number' || typeof c !== 'number') {
        fail(`lod ${i}: firstIndex and indexCount must be numbers`);
      }
      return { firstIndex: f as number, indexCount: c as number };
    });
  } else {
    lods = [{ firstIndex: iaByteOffset / indexSize, indexCount: ia.count ?? 0 }];
  }
  checkLods(lods, indexCount, fail);
  const lod0 = lods[0] as ModelLodRange;
  if (iaByteOffset !== lod0.firstIndex * indexSize || ia.count !== lod0.indexCount) {
    fail('primitive indices do not match level of detail 0');
  }

  // De-interleave.
  const positions = new Float32Array(count * 3);
  const normalsOct = new Int16Array(count * 2);
  const uvs = new Uint16Array(count * 2);
  const masks = new Uint8Array(count * MODEL_MASK_BYTES);
  const oPos = attributeOffset('position');
  const oNrm = attributeOffset('normalOct');
  const oUv = attributeOffset('uv');
  const oMask = attributeOffset('masks');
  for (let i = 0; i < count; i++) {
    const b = vBase + i * stride;
    positions[i * 3] = bin.getFloat32(b + oPos, true);
    positions[i * 3 + 1] = bin.getFloat32(b + oPos + 4, true);
    positions[i * 3 + 2] = bin.getFloat32(b + oPos + 8, true);
    normalsOct[i * 2] = bin.getInt16(b + oNrm, true);
    normalsOct[i * 2 + 1] = bin.getInt16(b + oNrm + 2, true);
    uvs[i * 2] = bin.getUint16(b + oUv, true);
    uvs[i * 2 + 1] = bin.getUint16(b + oUv + 2, true);
    for (let k = 0; k < MODEL_MASK_BYTES; k++)
      masks[i * MODEL_MASK_BYTES + k] = bin.getUint8(b + oMask + k);
  }
  for (let i = 0; i < positions.length; i++)
    if (!Number.isFinite(positions[i])) fail(`position ${Math.floor(i / 3)} is not finite`);
  const indices = wide ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
  for (let i = 0; i < indexCount; i++) {
    const v = wide ? bin.getUint32(iBase + i * 4, true) : bin.getUint16(iBase + i * 2, true);
    if (v >= count) fail(`index ${v} at ${i} >= ${count} vertices`);
    indices[i] = v;
  }

  const boundsM = computeBounds(positions);
  if (!Number.isFinite(boundsM.radius)) fail('positions bounds radius overflows float32');
  return { positions, normalsOct, uvs, masks, indices, lods, boundsM };
}
