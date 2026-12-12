// Standard .glb -> Arcward Fauna override importer & CLI (`#5230`, `fauna-glb-override-pipeline`).
// Reads arbitrary glTF 2.0 binary `.glb` meshes (Blender, CC0, Meshy, Tripo, multi-node),
// normalizes scale (bodyLength = 1.0), facing (+x forward, +y lateral, +z up), grounding
// (minZ = 0 for grounded body plans), material ids (0..7), per-vertex partId (0..5 packed
// cleanly into existing `_MASKS.a` spare byte), baked AO/edge wear, and 3 shared-vertex LODs,
// emitting validated Arcward runtime `.glb` + `SOURCE.md` + `fauna/manifest.json` entries.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import {
  type DecodedModel,
  MODEL_LIMITS,
  MODEL_LOD_COUNT,
  MODEL_MANIFEST_VERSION,
  MODEL_MASK,
  MODEL_MASK_BYTES,
  type ModelBounds,
  type ModelLodRange,
  type SourceMesh,
} from '@arcward/core';
import { decodeModelGlb, encodeModelGlb, GlbFormatError } from './glb/glb.ts';
import { bakeMasks } from './glb/masks.ts';
import { simplifyMeshDetailed } from './lod/index.ts';
import { packSharedLods } from './manifest.ts';

export const FAUNA_BODY_PLANS = ['grazer', 'glider', 'shoaler', 'burrower', 'construct'] as const;
export type FaunaBodyPlan = (typeof FAUNA_BODY_PLANS)[number];

/** Canonical fauna shader material slots matching `#5228` / `#5229` (`0..7`). */
export const FAUNA_MATERIAL_NAMES = [
  'body',
  'belly',
  'crest',
  'eye',
  'horn',
  'membrane',
  'emissive',
  'trim',
] as const;

export const FAUNA_PART_ID = {
  torso: 0,
  limb1: 1,
  limb2: 2,
  limb3: 3,
  limb4: 4,
  tail: 5,
} as const;

export const DEFAULT_FAUNA_LOD_TRIANGLES: readonly [number, number, number] = [2800, 500, 180];
export const FAUNA_MODELS_MANIFEST_VERSION = MODEL_MANIFEST_VERSION;

export type FaunaSourceFacing = 'gltf' | 'gltf-neg-z' | 'y-up-x-fwd' | 'fauna';

export interface FaunaImportNodeInput {
  readonly name?: string;
  readonly materialName?: string;
  readonly positions: Float32Array;
  readonly normals?: Float32Array;
  readonly uvs?: Float32Array;
  readonly indices: Uint32Array;
  readonly partId?: number;
  readonly materialId?: number;
  readonly vertexPartIds?: Uint8Array;
  readonly vertexMaterialIds?: Uint8Array;
}

export interface BuildFaunaGlbOptions {
  readonly plan: FaunaBodyPlan;
  readonly facing?: FaunaSourceFacing;
  readonly grounded?: boolean;
  readonly lodMaxTriangles?: readonly [number, number, number];
  readonly ensureOutwardWinding?: boolean;
}

export interface BuiltFaunaGlbResult {
  readonly bytes: Uint8Array;
  readonly decoded: DecodedModel;
  readonly boundsM: ModelBounds;
  readonly partIds: Uint8Array;
  readonly materials: readonly string[];
  readonly sha8: string;
}

export interface FaunaModelEntry {
  readonly id: string;
  readonly plan: FaunaBodyPlan;
  readonly speciesId?: number;
  readonly file: string;
  readonly bytes: number;
  readonly vertexCount: number;
  readonly lods: readonly ModelLodRange[];
  readonly boundsM: ModelBounds;
  readonly materials: readonly string[];
}

export interface FaunaModelsManifest {
  readonly version: typeof MODEL_MANIFEST_VERSION;
  readonly models: readonly FaunaModelEntry[];
}

export interface ImportFaunaModelOptions extends BuildFaunaGlbOptions {
  readonly sourcePath: string;
  readonly id: string;
  readonly speciesId?: number;
  readonly licence: string;
  readonly faunaDir: string;
  readonly command: string;
  readonly repoRoot?: string;
}

export interface ImportFaunaModelResult {
  readonly entry: FaunaModelEntry;
  readonly manifest: FaunaModelsManifest;
  readonly glbPath: string;
  readonly sourceMdPath: string;
  readonly manifestPath: string;
}

export interface ParsedFaunaCliArgs {
  readonly subcommand: 'import' | 'help';
  readonly sourcePath?: string;
  readonly id?: string;
  readonly plan?: FaunaBodyPlan;
  readonly speciesId?: number;
  readonly facing?: FaunaSourceFacing;
  readonly grounded?: boolean;
  readonly licence?: string;
  readonly faunaDir?: string;
  readonly lodTriangles?: readonly [number, number, number];
}

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const COMP_UBYTE = 5121;
const COMP_USHORT = 5123;
const COMP_UINT = 5125;
const COMP_FLOAT = 5126;
const FAUNA_ID_RE = /^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)?$/;
const VALID_PLANS = new Set<string>(FAUNA_BODY_PLANS);
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export function isFaunaBodyPlan(value: string): value is FaunaBodyPlan {
  return typeof value === 'string' && VALID_PLANS.has(value);
}

/** Maps a glTF material/node/mesh name to Arcward's canonical `0..7` fauna material slot. */
export function inferFaunaMaterialId(nameHint: string | undefined): number {
  const s = (nameHint ?? '').toLowerCase();
  if (!s) return 0;
  if (/(?:emissive|glow|optic|core|biolum|beacon|lamp)/.test(s)) return 6;
  if (/(?:eye|visor|lens|glass|cornea|pupil)/.test(s)) return 3;
  if (/(?:membrane|patagium|webbing|ear_inner)/.test(s)) return 5;
  if (/(?:horn|antler|beak|claw|hoof|talon|fang|tooth|teeth|mandible|tusk)/.test(s)) return 4;
  if (/(?:crest|plume|stripe|feather|fin|accent|marking|ridge|frill|crown)/.test(s)) return 2;
  if (/(?:belly|underbelly|undercoat|ventral|throat|chest_soft)/.test(s)) return 1;
  if (/(?:trim|joint|collar|metal|alloy|seam|rim|frame|armor|carapace_dark)/.test(s)) return 7;
  return 0;
}

/** Maps a glTF node/mesh name to `partId` (`0..5`), or `null` to fall back to spatial tagging. */
export function inferFaunaPartIdFromName(
  nameHint: string | undefined,
  plan: FaunaBodyPlan,
): number | null {
  const s = (nameHint ?? '').toLowerCase();
  if (!s) return null;
  if (/(?:tail|fluke|caudal|rump_fin)/.test(s)) return 5;
  if (/(?:torso|body|head|neck|chest|chassis|hull|carapace|abdomen|snout)/.test(s)) return 0;

  if (plan === 'construct') {
    if (/(?:crown|halo|ring|crest|rot)/.test(s)) return 1;
    if (/(?:left|port|_l\b|\bl_|pylon_l|emitter_l|arm_l)/.test(s)) return 2;
    if (/(?:right|starboard|_r\b|\br_|pylon_r|emitter_r|arm_r)/.test(s)) return 3;
    return null;
  }

  const isFront = /(?:front|fore|fl\b|fr\b|anterior|wing|fin|pec|arm|flipper)/.test(s);
  const isBack = /(?:back|hind|rear|rl\b|bl\b|rr\b|br\b|posterior|pelvic)/.test(s);
  const isLeft = /(?:left|_l\b|\bl_|fl\b|bl\b|rl\b|port)/.test(s);
  const isRight = /(?:right|_r\b|\br_|fr\b|br\b|rr\b|starboard)/.test(s);

  if (plan === 'glider' || plan === 'shoaler') {
    if (isLeft) return 1;
    if (isRight) return 2;
    return null;
  }

  if (isFront && isLeft) return 1;
  if (isFront && isRight) return 2;
  if (isBack && isLeft) return 3;
  if (isBack && isRight) return 4;
  return null;
}

function mat4Identity(): Float64Array {
  const m = new Float64Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

function mat4Mul(a: ArrayLike<number>, b: ArrayLike<number>): Float64Array {
  const out = new Float64Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4] ?? 0;
    const b1 = b[col * 4 + 1] ?? 0;
    const b2 = b[col * 4 + 2] ?? 0;
    const b3 = b[col * 4 + 3] ?? 0;
    out[col * 4] = (a[0] ?? 0) * b0 + (a[4] ?? 0) * b1 + (a[8] ?? 0) * b2 + (a[12] ?? 0) * b3;
    out[col * 4 + 1] = (a[1] ?? 0) * b0 + (a[5] ?? 0) * b1 + (a[9] ?? 0) * b2 + (a[13] ?? 0) * b3;
    out[col * 4 + 2] = (a[2] ?? 0) * b0 + (a[6] ?? 0) * b1 + (a[10] ?? 0) * b2 + (a[14] ?? 0) * b3;
    out[col * 4 + 3] = (a[3] ?? 0) * b0 + (a[7] ?? 0) * b1 + (a[11] ?? 0) * b2 + (a[15] ?? 0) * b3;
  }
  return out;
}

function mat4FromNode(node: Record<string, unknown>): Float64Array {
  const rawMat = node.matrix;
  if (Array.isArray(rawMat) && rawMat.length === 16) {
    const m = new Float64Array(16);
    for (let i = 0; i < 16; i++) {
      const v = Number(rawMat[i]);
      m[i] = Number.isFinite(v) ? v : i % 5 === 0 ? 1 : 0;
    }
    return m;
  }
  const t = Array.isArray(node.translation) ? node.translation : [0, 0, 0];
  const r = Array.isArray(node.rotation) ? node.rotation : [0, 0, 0, 1];
  const s = Array.isArray(node.scale) ? node.scale : [1, 1, 1];
  const tx = Number(t[0] ?? 0) || 0;
  const ty = Number(t[1] ?? 0) || 0;
  const tz = Number(t[2] ?? 0) || 0;
  const qx = Number(r[0] ?? 0) || 0;
  const qy = Number(r[1] ?? 0) || 0;
  const qz = Number(r[2] ?? 0) || 0;
  const qw = Number(r[3] ?? 1) || 0;
  const qLen = Math.hypot(qx, qy, qz, qw) || 1;
  const x = qx / qLen;
  const y = qy / qLen;
  const z = qz / qLen;
  const w = qw / qLen;
  const sx = Number(s[0] ?? 1);
  const sy = Number(s[1] ?? 1);
  const sz = Number(s[2] ?? 1);

  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  const out = new Float64Array(16);
  out[0] = (1 - (yy + zz)) * sx;
  out[1] = (xy + wz) * sx;
  out[2] = (xz - wy) * sx;
  out[4] = (xy - wz) * sy;
  out[5] = (1 - (xx + zz)) * sy;
  out[6] = (yz + wx) * sy;
  out[8] = (xz + wy) * sz;
  out[9] = (yz - wx) * sz;
  out[10] = (1 - (xx + yy)) * sz;
  out[12] = tx;
  out[13] = ty;
  out[14] = tz;
  out[15] = 1;
  return out;
}

function mat3Determinant(m: ArrayLike<number>): number {
  const a00 = m[0] ?? 0;
  const a01 = m[4] ?? 0;
  const a02 = m[8] ?? 0;
  const a10 = m[1] ?? 0;
  const a11 = m[5] ?? 0;
  const a12 = m[9] ?? 0;
  const a20 = m[2] ?? 0;
  const a21 = m[6] ?? 0;
  const a22 = m[10] ?? 0;
  return (
    a00 * (a11 * a22 - a12 * a21) - a01 * (a10 * a22 - a12 * a20) + a02 * (a10 * a21 - a11 * a20)
  );
}

function invertTransposeUpper3x3(m: ArrayLike<number>): Float64Array | null {
  const a00 = m[0] ?? 0;
  const a01 = m[4] ?? 0;
  const a02 = m[8] ?? 0;
  const a10 = m[1] ?? 0;
  const a11 = m[5] ?? 0;
  const a12 = m[9] ?? 0;
  const a20 = m[2] ?? 0;
  const a21 = m[6] ?? 0;
  const a22 = m[10] ?? 0;
  const det = mat3Determinant(m);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  // Cofactor matrix divided by det gives (M^-1)^T directly in row-major order.
  return new Float64Array([
    (a11 * a22 - a12 * a21) * inv,
    (a12 * a20 - a10 * a22) * inv,
    (a10 * a21 - a11 * a20) * inv,
    (a02 * a21 - a01 * a22) * inv,
    (a00 * a22 - a02 * a20) * inv,
    (a01 * a20 - a00 * a21) * inv,
    (a01 * a12 - a02 * a11) * inv,
    (a02 * a10 - a00 * a12) * inv,
    (a00 * a11 - a01 * a10) * inv,
  ]);
}

function isObjectRec(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function readStandardAccessor(
  json: Record<string, unknown>,
  bin: Uint8Array,
  accIndex: unknown,
  label: string,
): {
  readonly view: DataView;
  readonly byteOffset: number;
  readonly stride: number;
  readonly count: number;
  readonly componentType: number;
  readonly type: string;
} {
  const accessors = Array.isArray(json.accessors) ? json.accessors : [];
  const bufferViews = Array.isArray(json.bufferViews) ? json.bufferViews : [];
  if (typeof accIndex !== 'number' || !Number.isInteger(accIndex) || accIndex < 0) {
    throw new GlbFormatError(`fauna import: missing ${label} accessor`);
  }
  const acc = accessors[accIndex];
  if (!isObjectRec(acc)) {
    throw new GlbFormatError(`fauna import: out-of-range ${label} accessor`);
  }
  if (acc.sparse !== undefined) {
    throw new GlbFormatError(`fauna import: sparse ${label} accessor is not supported`);
  }
  const bvIndex = acc.bufferView;
  if (typeof bvIndex !== 'number' || !Number.isInteger(bvIndex) || bvIndex < 0) {
    throw new GlbFormatError(`fauna import: ${label} accessor missing bufferView`);
  }
  const bv = bufferViews[bvIndex];
  if (!isObjectRec(bv)) {
    throw new GlbFormatError(`fauna import: ${label} bufferView out of range`);
  }
  const componentType = Number(acc.componentType);
  const count = Number(acc.count);
  const accType = String(acc.type ?? '');
  if (!Number.isInteger(count) || count <= 0) {
    throw new GlbFormatError(`fauna import: ${label} accessor must have positive count`);
  }
  const compSize =
    componentType === COMP_FLOAT || componentType === COMP_UINT
      ? 4
      : componentType === COMP_USHORT || componentType === 5122
        ? 2
        : 1;
  const compsPerElem =
    accType === 'SCALAR' ? 1 : accType === 'VEC2' ? 2 : accType === 'VEC3' ? 3 : 4;
  const defaultStride = compSize * compsPerElem;
  const stride =
    typeof bv.byteStride === 'number' && Number.isInteger(bv.byteStride) && bv.byteStride > 0
      ? bv.byteStride
      : defaultStride;
  const bvOff = Number(bv.byteOffset ?? 0);
  const accOff = Number(acc.byteOffset ?? 0);
  const start = bvOff + accOff;
  const end = start + (count - 1) * stride + defaultStride;
  if (start < 0 || end > bin.byteLength) {
    throw new GlbFormatError(`fauna import: ${label} accessor exceeds GLB BIN chunk`);
  }
  return {
    view: new DataView(bin.buffer, bin.byteOffset, bin.byteLength),
    byteOffset: start,
    stride,
    count,
    componentType,
    type: accType,
  };
}

/**
 * Parses any standard glTF 2.0 `.glb` container (including Blender/Meshy/Tripo exports) into
 * world-transformed triangle geometry nodes ready for normalization into Arcward fauna coordinates.
 */
export function parseStandardGlbNodes(
  bytes: Uint8Array,
  plan: FaunaBodyPlan,
): FaunaImportNodeInput[] {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 20) {
    throw new GlbFormatError('fauna import: GLB buffer too short');
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== GLB_MAGIC || dv.getUint32(4, true) !== 2) {
    throw new GlbFormatError('fauna import: invalid glTF 2.0 binary header');
  }
  const totalLen = dv.getUint32(8, true);
  if (totalLen > bytes.byteLength || totalLen < 20) {
    throw new GlbFormatError('fauna import: truncated GLB file length');
  }

  let jsonText = '';
  let bin: Uint8Array = new Uint8Array(0);
  let pos = 12;
  while (pos + 8 <= totalLen) {
    const chunkLen = dv.getUint32(pos, true);
    const chunkType = dv.getUint32(pos + 4, true);
    pos += 8;
    if (pos + chunkLen > totalLen) {
      throw new GlbFormatError('fauna import: GLB chunk exceeds file length');
    }
    if (chunkType === CHUNK_JSON && jsonText.length === 0) {
      jsonText = utf8Decoder.decode(bytes.subarray(pos, pos + chunkLen));
    } else if (chunkType === CHUNK_BIN && bin.byteLength === 0) {
      bin = bytes.subarray(pos, pos + chunkLen);
    }
    pos += chunkLen;
  }
  if (!jsonText) {
    throw new GlbFormatError('fauna import: missing JSON chunk in GLB');
  }
  const json = JSON.parse(jsonText) as Record<string, unknown>;
  if (!isObjectRec(json)) {
    throw new GlbFormatError('fauna import: GLB JSON root must be an object');
  }

  const meshes = Array.isArray(json.meshes) ? json.meshes : [];
  if (meshes.length === 0) {
    throw new GlbFormatError('fauna import: GLB contains no meshes');
  }
  const materials = Array.isArray(json.materials) ? json.materials : [];
  const nodes = Array.isArray(json.nodes) ? json.nodes : [];

  const instances: Array<{
    readonly nodeName: string;
    readonly meshIdx: number;
    readonly worldMat: Float64Array;
  }> = [];

  if (nodes.length > 0) {
    const scenes = Array.isArray(json.scenes) ? json.scenes : [];
    const activeSceneIdx = typeof json.scene === 'number' ? json.scene : 0;
    const activeScene = isObjectRec(scenes[activeSceneIdx]) ? scenes[activeSceneIdx] : undefined;
    const rootNodes = Array.isArray(activeScene?.nodes)
      ? (activeScene.nodes as number[])
      : nodes.map((_, i) => i);
    const visited = new Set<number>();

    const walk = (nodeIdx: number, parentMat: Float64Array): void => {
      if (visited.has(nodeIdx) || nodeIdx < 0 || nodeIdx >= nodes.length) return;
      visited.add(nodeIdx);
      const node = nodes[nodeIdx];
      if (!isObjectRec(node)) return;
      const worldMat = mat4Mul(parentMat, mat4FromNode(node));
      const nodeName = typeof node.name === 'string' ? node.name : '';
      if (typeof node.mesh === 'number' && Number.isInteger(node.mesh)) {
        instances.push({ nodeName, meshIdx: node.mesh, worldMat });
      }
      if (Array.isArray(node.children)) {
        for (const child of node.children) {
          if (typeof child === 'number') walk(child, worldMat);
        }
      }
    };

    for (const rootIdx of rootNodes) {
      if (typeof rootIdx === 'number') walk(rootIdx, mat4Identity());
    }
  } else {
    for (let i = 0; i < meshes.length; i++) {
      instances.push({ nodeName: '', meshIdx: i, worldMat: mat4Identity() });
    }
  }

  const out: FaunaImportNodeInput[] = [];
  for (const inst of instances) {
    const meshRec = meshes[inst.meshIdx];
    if (!isObjectRec(meshRec)) continue;
    const meshName = typeof meshRec.name === 'string' ? meshRec.name : '';
    const prims = Array.isArray(meshRec.primitives) ? meshRec.primitives : [];
    const flipWinding = mat3Determinant(inst.worldMat) < 0;
    const nMat = invertTransposeUpper3x3(inst.worldMat);

    for (const prim of prims) {
      if (!isObjectRec(prim)) continue;
      if (prim.mode !== undefined && prim.mode !== 4) continue;
      const attrs = isObjectRec(prim.attributes) ? prim.attributes : {};
      const posAcc = readStandardAccessor(json, bin, attrs.POSITION, 'POSITION');
      if (posAcc.type !== 'VEC3' || posAcc.componentType !== COMP_FLOAT) {
        throw new GlbFormatError('fauna import: POSITION must be VEC3 FLOAT');
      }
      const vCount = posAcc.count;
      const positions = new Float32Array(vCount * 3);
      for (let i = 0; i < vCount; i++) {
        const off = posAcc.byteOffset + i * posAcc.stride;
        const px = posAcc.view.getFloat32(off, true);
        const py = posAcc.view.getFloat32(off + 4, true);
        const pz = posAcc.view.getFloat32(off + 8, true);
        positions[i * 3] =
          (inst.worldMat[0] ?? 1) * px +
          (inst.worldMat[4] ?? 0) * py +
          (inst.worldMat[8] ?? 0) * pz +
          (inst.worldMat[12] ?? 0);
        positions[i * 3 + 1] =
          (inst.worldMat[1] ?? 0) * px +
          (inst.worldMat[5] ?? 1) * py +
          (inst.worldMat[9] ?? 0) * pz +
          (inst.worldMat[13] ?? 0);
        positions[i * 3 + 2] =
          (inst.worldMat[2] ?? 0) * px +
          (inst.worldMat[6] ?? 0) * py +
          (inst.worldMat[10] ?? 1) * pz +
          (inst.worldMat[14] ?? 0);
      }

      let normals: Float32Array | undefined;
      if (attrs.NORMAL !== undefined) {
        const nAcc = readStandardAccessor(json, bin, attrs.NORMAL, 'NORMAL');
        if (nAcc.type === 'VEC3' && nAcc.componentType === COMP_FLOAT && nAcc.count === vCount) {
          normals = new Float32Array(vCount * 3);
          for (let i = 0; i < vCount; i++) {
            const off = nAcc.byteOffset + i * nAcc.stride;
            const nx = nAcc.view.getFloat32(off, true);
            const ny = nAcc.view.getFloat32(off + 4, true);
            const nz = nAcc.view.getFloat32(off + 8, true);
            let tx = nx;
            let ty = ny;
            let tz = nz;
            if (nMat) {
              tx = (nMat[0] ?? 1) * nx + (nMat[1] ?? 0) * ny + (nMat[2] ?? 0) * nz;
              ty = (nMat[3] ?? 0) * nx + (nMat[4] ?? 1) * ny + (nMat[5] ?? 0) * nz;
              tz = (nMat[6] ?? 0) * nx + (nMat[7] ?? 0) * ny + (nMat[8] ?? 1) * nz;
            }
            const len = Math.hypot(tx, ty, tz) || 1;
            normals[i * 3] = tx / len;
            normals[i * 3 + 1] = ty / len;
            normals[i * 3 + 2] = tz / len;
          }
        }
      }

      let uvs: Float32Array | undefined;
      if (attrs.TEXCOORD_0 !== undefined) {
        const uvAcc = readStandardAccessor(json, bin, attrs.TEXCOORD_0, 'TEXCOORD_0');
        if (uvAcc.type === 'VEC2' && uvAcc.count === vCount) {
          uvs = new Float32Array(vCount * 2);
          for (let i = 0; i < vCount; i++) {
            const off = uvAcc.byteOffset + i * uvAcc.stride;
            let u = 0;
            let v = 0;
            if (uvAcc.componentType === COMP_FLOAT) {
              u = uvAcc.view.getFloat32(off, true);
              v = uvAcc.view.getFloat32(off + 4, true);
            } else if (uvAcc.componentType === COMP_USHORT) {
              u = uvAcc.view.getUint16(off, true) / 65535;
              v = uvAcc.view.getUint16(off + 2, true) / 65535;
            } else if (uvAcc.componentType === COMP_UBYTE) {
              u = uvAcc.view.getUint8(off) / 255;
              v = uvAcc.view.getUint8(off + 1) / 255;
            }
            uvs[i * 2] = Number.isFinite(u) ? Math.min(1, Math.max(0, u)) : 0;
            uvs[i * 2 + 1] = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
          }
        }
      }

      let vertexPartIds: Uint8Array | undefined;
      let vertexMaterialIds: Uint8Array | undefined;
      const masksAttrId = attrs._MASKS ?? attrs.MASKS;
      if (masksAttrId !== undefined) {
        const mAcc = readStandardAccessor(json, bin, masksAttrId, '_MASKS');
        if (mAcc.type === 'VEC4' && mAcc.componentType === COMP_UBYTE && mAcc.count === vCount) {
          vertexMaterialIds = new Uint8Array(vCount);
          vertexPartIds = new Uint8Array(vCount);
          for (let i = 0; i < vCount; i++) {
            const off = mAcc.byteOffset + i * mAcc.stride;
            vertexMaterialIds[i] = Math.min(7, mAcc.view.getUint8(off));
            vertexPartIds[i] = Math.min(5, mAcc.view.getUint8(off + MODEL_MASK.spare));
          }
        }
      }

      let indices: Uint32Array;
      if (prim.indices !== undefined) {
        const iAcc = readStandardAccessor(json, bin, prim.indices, 'indices');
        if (iAcc.type !== 'SCALAR') {
          throw new GlbFormatError('fauna import: indices must be SCALAR');
        }
        indices = new Uint32Array(iAcc.count);
        for (let i = 0; i < iAcc.count; i++) {
          const off = iAcc.byteOffset + i * iAcc.stride;
          if (iAcc.componentType === COMP_UINT) indices[i] = iAcc.view.getUint32(off, true);
          else if (iAcc.componentType === COMP_USHORT) indices[i] = iAcc.view.getUint16(off, true);
          else indices[i] = iAcc.view.getUint8(off);
          if ((indices[i] ?? 0) >= vCount) {
            throw new GlbFormatError(`fauna import: index ${indices[i]} out of bounds (${vCount})`);
          }
        }
      } else {
        indices = new Uint32Array(vCount);
        for (let i = 0; i < vCount; i++) indices[i] = i;
      }

      if (indices.length < 3 || indices.length % 3 !== 0) {
        throw new GlbFormatError(
          `fauna import: primitive index count ${indices.length} not tri list`,
        );
      }
      if (flipWinding) {
        for (let t = 0; t < indices.length; t += 3) {
          const tmp = indices[t + 1] ?? 0;
          indices[t + 1] = indices[t + 2] ?? 0;
          indices[t + 2] = tmp;
        }
      }

      const matObj =
        typeof prim.material === 'number' && isObjectRec(materials[prim.material])
          ? materials[prim.material]
          : undefined;
      const matName = matObj && typeof matObj.name === 'string' ? matObj.name : '';
      const combinedName = `${inst.nodeName} ${meshName} ${matName}`.trim();
      const inferredPart = inferFaunaPartIdFromName(`${inst.nodeName} ${meshName}`, plan);

      out.push({
        name: combinedName || undefined,
        materialName: matName || undefined,
        positions,
        normals,
        uvs,
        indices,
        ...(inferredPart !== null ? { partId: inferredPart } : {}),
        materialId: inferFaunaMaterialId(combinedName),
        vertexPartIds,
        vertexMaterialIds,
      });
    }
  }

  if (out.length === 0) {
    throw new GlbFormatError('fauna import: GLB produced zero triangle primitives');
  }
  return out;
}

function rotatePointToFauna(
  x: number,
  y: number,
  z: number,
  facing: FaunaSourceFacing,
): [number, number, number] {
  if (facing === 'fauna') return [x, y, z];
  if (facing === 'gltf-neg-z') return [-z, -x, y];
  if (facing === 'y-up-x-fwd') return [x, -z, y];
  // Standard glTF (+y up, +z nose forward, proper det = +1 rotation)
  return [z, x, y];
}

function assignSpatialPartId(
  x: number,
  y: number,
  z: number,
  minZ: number,
  spanZ: number,
  plan: FaunaBodyPlan,
): number {
  const zRel = spanZ > 1e-5 ? (z - minZ) / spanZ : 0.5;
  if (plan === 'construct') {
    if (zRel > 0.72) return 1; // rotating crown / halo
    if (Math.abs(y) > 0.19) return y < 0 ? 2 : 3; // lateral pylons
    return 0;
  }
  if (plan === 'glider' || plan === 'shoaler') {
    if (x < -0.34 && Math.abs(y) < 0.24) return 5; // tail / fluke
    if (Math.abs(y) > 0.16) return y < 0 ? 1 : 2; // wings / pectoral fins
    return 0;
  }
  // Grounded quadrupeds / burrowers
  if (x < -0.34 && zRel > 0.25) return 5; // tail
  if (zRel < 0.36 && (Math.abs(y) > 0.06 || x > 0.12 || x < -0.1)) {
    const front = x >= 0;
    const left = y <= 0;
    if (front && left) return 1;
    if (front && !left) return 2;
    if (!front && left) return 3;
    return 4;
  }
  return 0;
}

function computeSmoothNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const vCount = Math.floor(positions.length / 3);
  const acc = new Float64Array(vCount * 3);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] ?? 0;
    const b = indices[t + 1] ?? 0;
    const c = indices[t + 2] ?? 0;
    const ax = positions[a * 3] ?? 0;
    const ay = positions[a * 3 + 1] ?? 0;
    const az = positions[a * 3 + 2] ?? 0;
    const e1x = (positions[b * 3] ?? 0) - ax;
    const e1y = (positions[b * 3 + 1] ?? 0) - ay;
    const e1z = (positions[b * 3 + 2] ?? 0) - az;
    const e2x = (positions[c * 3] ?? 0) - ax;
    const e2y = (positions[c * 3 + 1] ?? 0) - ay;
    const e2z = (positions[c * 3 + 2] ?? 0) - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    for (const idx of [a, b, c]) {
      acc[idx * 3] = (acc[idx * 3] ?? 0) + nx;
      acc[idx * 3 + 1] = (acc[idx * 3 + 1] ?? 0) + ny;
      acc[idx * 3 + 2] = (acc[idx * 3 + 2] ?? 0) + nz;
    }
  }
  const out = new Float32Array(vCount * 3);
  for (let i = 0; i < vCount; i++) {
    const nx = acc[i * 3] ?? 0;
    const ny = acc[i * 3 + 1] ?? 0;
    const nz = acc[i * 3 + 2] ?? 0;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-8) {
      out[i * 3] = nx / len;
      out[i * 3 + 1] = ny / len;
      out[i * 3 + 2] = nz / len;
    } else {
      out[i * 3 + 2] = 1;
    }
  }
  return out;
}

/**
 * Normalizes multi-node fauna geometry into canonical fauna frame (`+x` fwd, `+z` up,
 * `bodyLength = 1.0`, grounded `minZ = 0` when grounded), packs per-vertex `partId` (`0..5`)
 * into `_MASKS.a`, simplifies 3 LODs, bakes vertex AO, and writes a validated Arcward `.glb`.
 */
export function buildFaunaGlb(
  inputNodes: readonly FaunaImportNodeInput[],
  opts: BuildFaunaGlbOptions,
): BuiltFaunaGlbResult {
  if (!Array.isArray(inputNodes) || inputNodes.length === 0) {
    throw new GlbFormatError('fauna import: inputNodes must be non-empty');
  }
  if (!opts || !isFaunaBodyPlan(opts.plan)) {
    throw new RangeError(`fauna import: invalid plan '${String(opts?.plan)}'`);
  }
  const facing: FaunaSourceFacing = opts.facing ?? 'gltf';
  const grounded = opts.grounded ?? (opts.plan === 'grazer' || opts.plan === 'burrower');
  const ensureOutward = opts.ensureOutwardWinding !== false;
  const lodCaps = opts.lodMaxTriangles ?? DEFAULT_FAUNA_LOD_TRIANGLES;

  let totalVerts = 0;
  let totalIndices = 0;
  for (const node of inputNodes) {
    totalVerts += Math.floor(node.positions.length / 3);
    totalIndices += node.indices.length;
  }
  if (totalVerts === 0 || totalIndices === 0) {
    throw new GlbFormatError('fauna import: empty vertex or index buffer');
  }

  const rawPos = new Float32Array(totalVerts * 3);
  const rawNorm = new Float32Array(totalVerts * 3);
  const rawUvs = new Float32Array(totalVerts * 2);
  const matIds = new Uint8Array(totalVerts);
  const nodePartOverride = new Int8Array(totalVerts);
  nodePartOverride.fill(-1);
  const hasUvNode = new Uint8Array(inputNodes.length);
  const indices = new Uint32Array(totalIndices);

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  let vBase = 0;
  let iBase = 0;
  for (let nIdx = 0; nIdx < inputNodes.length; nIdx++) {
    const node = inputNodes[nIdx] as FaunaImportNodeInput;
    const nVerts = Math.floor(node.positions.length / 3);
    const localNormals =
      node.normals && node.normals.length === nVerts * 3
        ? node.normals
        : computeSmoothNormals(node.positions, node.indices);
    const hasUv = Boolean(node.uvs && node.uvs.length === nVerts * 2);
    hasUvNode[nIdx] = hasUv ? 1 : 0;

    for (let i = 0; i < nVerts; i++) {
      const [rx, ry, rz] = rotatePointToFauna(
        node.positions[i * 3] ?? 0,
        node.positions[i * 3 + 1] ?? 0,
        node.positions[i * 3 + 2] ?? 0,
        facing,
      );
      const [nx, ny, nz] = rotatePointToFauna(
        localNormals[i * 3] ?? 0,
        localNormals[i * 3 + 1] ?? 0,
        localNormals[i * 3 + 2] ?? 1,
        facing,
      );
      const nLen = Math.hypot(nx, ny, nz) || 1;
      const g = vBase + i;
      rawPos[g * 3] = rx;
      rawPos[g * 3 + 1] = ry;
      rawPos[g * 3 + 2] = rz;
      rawNorm[g * 3] = nx / nLen;
      rawNorm[g * 3 + 1] = ny / nLen;
      rawNorm[g * 3 + 2] = nz / nLen;
      if (hasUv && node.uvs) {
        rawUvs[g * 2] = Math.min(1, Math.max(0, node.uvs[i * 2] ?? 0));
        rawUvs[g * 2 + 1] = Math.min(1, Math.max(0, node.uvs[i * 2 + 1] ?? 0));
      }
      const mId = node.vertexMaterialIds?.[i] ?? node.materialId ?? 0;
      matIds[g] = Math.min(MODEL_LIMITS.prop.maxMaterials - 1, Math.max(0, mId));
      const pId = node.vertexPartIds?.[i] ?? node.partId;
      if (pId !== undefined && Number.isInteger(pId) && pId >= 0) {
        nodePartOverride[g] = Math.min(5, pId);
      }

      if (rx < minX) minX = rx;
      if (rx > maxX) maxX = rx;
      if (ry < minY) minY = ry;
      if (ry > maxY) maxY = ry;
      if (rz < minZ) minZ = rz;
      if (rz > maxZ) maxZ = rz;
    }

    for (let j = 0; j < node.indices.length; j++) {
      indices[iBase + j] = (node.indices[j] ?? 0) + vBase;
    }
    vBase += nVerts;
    iBase += node.indices.length;
  }

  const spanX = Math.max(1e-4, maxX - minX);
  const scale = 1.0 / spanX;
  const cx = 0.5 * (minX + maxX);
  const cy = 0.5 * (minY + maxY);
  const cz = grounded ? minZ : 0.5 * (minZ + maxZ);

  const positions = new Float32Array(totalVerts * 3);
  let normMinZ = Number.POSITIVE_INFINITY;
  let normMaxZ = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < totalVerts; i++) {
    const x = ((rawPos[i * 3] ?? 0) - cx) * scale;
    const y = ((rawPos[i * 3 + 1] ?? 0) - cy) * scale;
    const z = ((rawPos[i * 3 + 2] ?? 0) - cz) * scale;
    positions[i * 3] = Math.fround(x);
    positions[i * 3 + 1] = Math.fround(y);
    positions[i * 3 + 2] = Math.fround(z);
    if (z < normMinZ) normMinZ = z;
    if (z > normMaxZ) normMaxZ = z;
  }

  // Fill body-space cylindrical UVs for nodes lacking TEXCOORD_0.
  const normCenterZ = 0.5 * (normMinZ + normMaxZ);
  let uvCursor = 0;
  for (let nIdx = 0; nIdx < inputNodes.length; nIdx++) {
    const node = inputNodes[nIdx] as FaunaImportNodeInput;
    const nVerts = Math.floor(node.positions.length / 3);
    if (!hasUvNode[nIdx]) {
      for (let i = 0; i < nVerts; i++) {
        const g = uvCursor + i;
        const x = positions[g * 3] ?? 0;
        const y = positions[g * 3 + 1] ?? 0;
        const z = positions[g * 3 + 2] ?? 0;
        const angle = Math.atan2(y, z - normCenterZ);
        rawUvs[g * 2] = Math.min(1, Math.max(0, x + 0.5));
        rawUvs[g * 2 + 1] = Math.min(1, Math.max(0, (angle + Math.PI) / (Math.PI * 2)));
      }
    }
    uvCursor += nVerts;
  }

  // Enforce right-handed outward CCW winding against vertex normals so bakeMasks AO/wear work cleanly.
  if (ensureOutward) {
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t] ?? 0;
      const b = indices[t + 1] ?? 0;
      const c = indices[t + 2] ?? 0;
      const ax = positions[a * 3] ?? 0;
      const ay = positions[a * 3 + 1] ?? 0;
      const az = positions[a * 3 + 2] ?? 0;
      const e1x = (positions[b * 3] ?? 0) - ax;
      const e1y = (positions[b * 3 + 1] ?? 0) - ay;
      const e1z = (positions[b * 3 + 2] ?? 0) - az;
      const e2x = (positions[c * 3] ?? 0) - ax;
      const e2y = (positions[c * 3 + 1] ?? 0) - ay;
      const e2z = (positions[c * 3 + 2] ?? 0) - az;
      const fx = e1y * e2z - e1z * e2y;
      const fy = e1z * e2x - e1x * e2z;
      const fz = e1x * e2y - e1y * e2x;
      const nx = (rawNorm[a * 3] ?? 0) + (rawNorm[b * 3] ?? 0) + (rawNorm[c * 3] ?? 0);
      const ny = (rawNorm[a * 3 + 1] ?? 0) + (rawNorm[b * 3 + 1] ?? 0) + (rawNorm[c * 3 + 1] ?? 0);
      const nz = (rawNorm[a * 3 + 2] ?? 0) + (rawNorm[b * 3 + 2] ?? 0) + (rawNorm[c * 3 + 2] ?? 0);
      if (fx * nx + fy * ny + fz * nz < 0) {
        indices[t + 1] = c;
        indices[t + 2] = b;
      }
    }
  }

  const partIds = new Uint8Array(totalVerts);
  const normSpanZ = normMaxZ - normMinZ;
  for (let i = 0; i < totalVerts; i++) {
    const preset = nodePartOverride[i] ?? -1;
    partIds[i] =
      preset >= 0
        ? preset
        : assignSpatialPartId(
            positions[i * 3] ?? 0,
            positions[i * 3 + 1] ?? 0,
            positions[i * 3 + 2] ?? 0,
            normMinZ,
            normSpanZ,
            opts.plan,
          );
  }

  const baseMesh: SourceMesh = {
    positions,
    normals: rawNorm,
    uvs: rawUvs,
    materialIds: matIds,
    indices,
  };

  const propCaps = MODEL_LIMITS.prop.maxTrianglesPerLod;
  const lodLevels: SourceMesh[] = [];
  let prevMesh = baseMesh;
  for (let level = 0; level < MODEL_LOD_COUNT; level++) {
    const cap = Math.min(propCaps[level] as number, lodCaps[level] as number);
    const res = simplifyMeshDetailed(prevMesh, cap);
    if (res.triangles > (propCaps[level] as number)) {
      throw new GlbFormatError(
        `fauna import LOD ${level}: ${res.triangles} tris exceeds limit ${propCaps[level]}`,
      );
    }
    lodLevels.push(res.mesh);
    prevMesh = res.mesh;
  }

  const { combined, ranges } = packSharedLods(lodLevels as [SourceMesh, SourceMesh, SourceMesh]);
  const masks = bakeMasks(lodLevels[0] as SourceMesh);
  for (let i = 0; i < totalVerts; i++) {
    // Pack fauna locomotion partId (`0..5`) into existing `_MASKS.a` spare byte cleanly.
    masks[i * MODEL_MASK_BYTES + MODEL_MASK.spare] = partIds[i] ?? 0;
  }

  const bytes = encodeModelGlb(combined, masks, { lods: ranges });
  const decoded = decodeModelGlb(bytes);
  const sha8 = createHash('sha256').update(bytes).digest('hex').slice(0, 8);

  return {
    bytes,
    decoded,
    boundsM: decoded.boundsM,
    partIds,
    materials: [...FAUNA_MATERIAL_NAMES],
    sha8,
  };
}

/** Imports a standard `.glb` file into canonical Arcward fauna `.glb` bytes + manifest entry. */
export function importFaunaGlbBytes(
  glbBytes: Uint8Array,
  opts: BuildFaunaGlbOptions,
): BuiltFaunaGlbResult {
  const nodes = parseStandardGlbNodes(glbBytes, opts.plan);
  return buildFaunaGlb(nodes, opts);
}

/**
 * Imports a standard `.glb` file to `<faunaDir>/<slug>/<slug>.<sha8>.glb`, writes `SOURCE.md`
 * (AGENTS.md Rule 5), and updates `<faunaDir>/manifest.json`.
 */
export function importFaunaModelToDir(opts: ImportFaunaModelOptions): ImportFaunaModelResult {
  if (!opts || typeof opts !== 'object') {
    throw new Error('importFaunaModelToDir: options required');
  }
  if (!opts.id || !FAUNA_ID_RE.test(opts.id)) {
    throw new Error(`fauna import: invalid id '${String(opts.id)}'`);
  }
  if (!isFaunaBodyPlan(opts.plan)) {
    throw new Error(`fauna import: invalid plan '${String(opts.plan)}'`);
  }
  if (!opts.licence?.trim() || /[\r\n\0]/.test(opts.licence)) {
    throw new Error('fauna import: single-line --licence is required');
  }

  const srcBytes = new Uint8Array(readFileSync(resolve(opts.sourcePath)));
  const built = importFaunaGlbBytes(srcBytes, opts);
  const dirAbs = resolve(opts.faunaDir);
  const slug = opts.id.includes('/') ? (opts.id.split('/').pop() ?? opts.id) : opts.id;
  const relDir = opts.id.replace(/[^a-z0-9/-]/g, '-');
  const outFolder = join(dirAbs, relDir);
  mkdirSync(outFolder, { recursive: true });

  const fileName = `${slug}.${built.sha8}.glb`;
  const relFile = `${relDir}/${fileName}`;
  const glbPath = join(outFolder, fileName);
  const sourceMdPath = join(outFolder, 'SOURCE.md');
  const manifestPath = join(dirAbs, 'manifest.json');

  writeFileSync(glbPath, built.bytes);

  const sourceDisplay = opts.repoRoot
    ? relative(resolve(opts.repoRoot), resolve(opts.sourcePath)).split(sep).join('/')
    : basename(opts.sourcePath);
  const sourceMd = [
    `# ${opts.id}`,
    '',
    `- Id: ${opts.id}`,
    `- Plan: ${opts.plan}`,
    ...(opts.speciesId !== undefined ? [`- SpeciesId: ${opts.speciesId}`] : []),
    `- Source: ${sourceDisplay}`,
    `- Licence: ${opts.licence.trim()}`,
    `- Materials: ${built.materials.join(', ')}`,
    `- File: ${relFile}`,
    `- Command: ${opts.command.trim()}`,
    '',
  ].join('\n');
  writeFileSync(sourceMdPath, sourceMd, 'utf8');

  let existingEntries: FaunaModelEntry[] = [];
  if (existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        version?: unknown;
        models?: unknown;
      };
      if (parsed.version === FAUNA_MODELS_MANIFEST_VERSION && Array.isArray(parsed.models)) {
        existingEntries = parsed.models.filter(
          (e): e is FaunaModelEntry =>
            Boolean(e) && typeof e === 'object' && (e as { id?: unknown }).id !== opts.id,
        );
      }
    } catch {
      existingEntries = [];
    }
  }

  const entry: FaunaModelEntry = {
    id: opts.id,
    plan: opts.plan,
    ...(opts.speciesId !== undefined ? { speciesId: opts.speciesId } : {}),
    file: relFile,
    bytes: built.bytes.byteLength,
    vertexCount: Math.floor(built.decoded.positions.length / 3),
    lods: built.decoded.lods,
    boundsM: built.boundsM,
    materials: built.materials,
  };
  const nextModels = [...existingEntries, entry].sort((a, b) => a.id.localeCompare(b.id));
  const manifest: FaunaModelsManifest = {
    version: FAUNA_MODELS_MANIFEST_VERSION,
    models: nextModels,
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  return { entry, manifest, glbPath, sourceMdPath, manifestPath };
}

export function parseFaunaImportCliArgs(argv: readonly string[]): ParsedFaunaCliArgs {
  if (!Array.isArray(argv)) {
    throw new Error('fauna import cli: argv must be an array');
  }
  const first = argv[0];
  if (!first || first === '-h' || first === '--help') {
    return { subcommand: 'help' };
  }
  let sourcePath: string | undefined;
  let id: string | undefined;
  let plan: FaunaBodyPlan | undefined;
  let speciesId: number | undefined;
  let facing: FaunaSourceFacing | undefined;
  let grounded: boolean | undefined;
  let licence: string | undefined;
  let faunaDir: string | undefined;
  let lodTriangles: [number, number, number] | undefined;

  const startIdx = first === 'import' ? 1 : 0;
  for (let i = startIdx; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    const next = (): string => {
      const val = argv[++i];
      if (val === undefined || !val.trim()) throw new Error(`${arg} requires a value`);
      return val.trim();
    };
    if (arg === '--id') id = next();
    else if (arg === '--plan') {
      const raw = next();
      if (!isFaunaBodyPlan(raw)) throw new Error(`invalid --plan '${raw}'`);
      plan = raw;
    } else if (arg === '--species') {
      const n = Number(next());
      if (!Number.isInteger(n) || n < 0)
        throw new Error('--species must be a non-negative integer');
      speciesId = n;
    } else if (arg === '--facing') {
      const f = next();
      if (f !== 'gltf' && f !== 'gltf-neg-z' && f !== 'y-up-x-fwd' && f !== 'fauna') {
        throw new Error(`invalid --facing '${f}'`);
      }
      facing = f;
    } else if (arg === '--grounded') grounded = true;
    else if (arg === '--floating') grounded = false;
    else if (arg === '--licence' || arg === '--license') licence = next();
    else if (arg === '--out' || arg === '--dir') faunaDir = next();
    else if (arg === '--lods') {
      const parts = next()
        .split(',')
        .map((s) => Number(s.trim()));
      if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n <= 0)) {
        throw new Error('--lods must be three positive triangle counts (e.g. 2800,500,180)');
      }
      lodTriangles = [parts[0] as number, parts[1] as number, parts[2] as number];
    } else if (arg.startsWith('-')) {
      throw new Error(`unknown option '${arg}'`);
    } else if (!sourcePath) {
      sourcePath = arg;
    } else {
      throw new Error(`unexpected positional argument '${arg}'`);
    }
  }

  return {
    subcommand: 'import',
    sourcePath,
    id,
    plan,
    speciesId,
    facing,
    grounded,
    licence,
    faunaDir,
    lodTriangles,
  };
}

export function runFaunaImportCli(
  argv: readonly string[],
  repoRoot: string,
): { readonly code: number; readonly stdout: string[]; readonly stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let parsed: ParsedFaunaCliArgs;
  try {
    parsed = parseFaunaImportCliArgs(argv);
  } catch (err) {
    stderr.push(err instanceof Error ? err.message : String(err));
    return { code: 1, stdout, stderr };
  }
  if (parsed.subcommand === 'help') {
    stdout.push(
      'Usage: fauna-import <source.glb> --id <fauna/name> --plan <grazer|glider|shoaler|burrower|construct> --licence <licence> [--species <n>] [--facing <gltf|gltf-neg-z|y-up-x-fwd|fauna>] [--grounded|--floating] [--lods 2800,500,180] [--out assets/models/fauna]',
    );
    return { code: 0, stdout, stderr };
  }
  if (!parsed.sourcePath || !parsed.id || !parsed.plan || !parsed.licence) {
    stderr.push('fauna import requires <source.glb>, --id, --plan, and --licence');
    return { code: 1, stdout, stderr };
  }
  try {
    const res = importFaunaModelToDir({
      sourcePath: parsed.sourcePath,
      id: parsed.id,
      plan: parsed.plan,
      speciesId: parsed.speciesId,
      facing: parsed.facing,
      grounded: parsed.grounded,
      lodMaxTriangles: parsed.lodTriangles,
      licence: parsed.licence,
      faunaDir: parsed.faunaDir ?? join(resolve(repoRoot), 'assets/models/fauna'),
      command: `fauna-import ${argv.join(' ')}`,
      repoRoot,
    });
    stdout.push(
      `Imported ${res.entry.id} (${res.entry.plan}): ${res.entry.vertexCount} verts, LOD tris=[${res.entry.lods.map((l) => l.indexCount / 3).join(',')}], ${res.entry.bytes} B -> ${res.glbPath}`,
    );
    return { code: 0, stdout, stderr };
  } catch (err) {
    stderr.push(err instanceof Error ? err.message : String(err));
    return { code: 1, stdout, stderr };
  }
}

const isCliEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  typeof process.argv[1] === 'string' &&
  process.argv[1].endsWith('fauna-import.ts');
if (isCliEntry) {
  const res = runFaunaImportCli(process.argv.slice(2), process.cwd());
  for (const line of res.stdout) console.log(line);
  for (const line of res.stderr) console.error(line);
  process.exitCode = res.code;
}
