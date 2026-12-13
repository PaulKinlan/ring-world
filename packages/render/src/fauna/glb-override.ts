// Runtime `.glb` override decoder & slot store for Arcward's procedural fauna (`#5230`, `#5648`).
// Decodes standard and `EXT_meshopt_compression` Arcward runtime `.glb` files (`decodeRuntimeGlb`)
// into `FaunaPass`-ready vertex/index buffers with CW winding (`frontFace: 'cw'`), canonical
// `0..7` material IDs, `0..5` part IDs, baked vertex AO, UVs, and 3 LOD index ranges.
import { type DecodedModel, MODEL_MASK, MODEL_MASK_BYTES } from '@arcward/core';
import { decodeRuntimeGlb } from '../models/glb-decoder.ts';
import { octDecode } from '../wgsl/octahedral.ts';
import {
  FAUNA_BODY_PLANS,
  FAUNA_PLAN_COUNT,
  FAUNA_PLAN_ID,
  type FaunaBodyPlan,
  type FaunaMeshRange,
} from './types.ts';

/** Extended per-vertex stride (`#5228` / `#5229`): `posTone(4), normPart(4), uvAoMat(4)`. */
export const FAUNA_OVERRIDE_VERTEX_FLOATS = 12 as const;
/** Legacy M2 per-vertex stride (`posTone(4), normPart(4)`). */
export const FAUNA_OVERRIDE_LEGACY_VERTEX_FLOATS = 8 as const;
export const FAUNA_OVERRIDE_MAX_PART_ID = 5;

/** Canonical fauna shader material slots matching `#5228` / `#5229` (`0..7`). */
export const FAUNA_OVERRIDE_MATERIAL_ID = {
  body: 0,
  belly: 1,
  crest: 2,
  eye: 3,
  horn: 4,
  membrane: 5,
  emissive: 6,
  trim: 7,
} as const;

export interface FaunaGlbOverrideMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
  readonly lodRanges: readonly [FaunaMeshRange, FaunaMeshRange, FaunaMeshRange];
  readonly vertexFloats: 8 | 12;
  readonly boundsM: DecodedModel['boundsM'];
  readonly vertexCount: number;
}

export interface DecodeFaunaGlbOverrideOptions {
  readonly plan?: FaunaBodyPlan;
  readonly planId?: number;
  readonly vertexFloats?: 8 | 12;
  /** Flip majority-CCW outward meshes into `FaunaPass` clockwise (`frontFace: 'cw'`) winding. */
  readonly ensureCw?: boolean;
}

/** Structural target matching `#5229`'s `FaunaPass.setPlanOverride(planId, mesh | null)`. */
export interface FaunaOverridePassTarget {
  setPlanOverride?: (planId: number, mesh: FaunaGlbOverrideMesh | null) => void;
}

export interface FaunaOverrideStore {
  setOverride: (planOrId: FaunaBodyPlan | number, mesh: FaunaGlbOverrideMesh | null) => void;
  getOverride: (planOrId: FaunaBodyPlan | number) => FaunaGlbOverrideMesh | null;
  clear: () => void;
  applyToPass: (target: FaunaOverridePassTarget | null | undefined) => void;
  readonly activeCount: number;
}

function toArrayBuffer(bytes: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) return bytes;
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('fauna glb override: expected ArrayBuffer or Uint8Array');
  }
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  return bytes.slice().buffer;
}

function resolvePlanId(planOrId: FaunaBodyPlan | number): number {
  if (typeof planOrId === 'string') {
    const id = FAUNA_PLAN_ID[planOrId];
    if (id === undefined) {
      throw new RangeError(
        `fauna glb override: unknown plan '${planOrId}' (expected ${FAUNA_BODY_PLANS.join(', ')})`,
      );
    }
    return id;
  }
  if (!Number.isInteger(planOrId) || planOrId < 0 || planOrId >= FAUNA_PLAN_COUNT) {
    throw new RangeError(
      `fauna glb override: planId ${String(planOrId)} out of range 0..${FAUNA_PLAN_COUNT - 1}`,
    );
  }
  return planOrId;
}

function normalizeLodRanges(
  decoded: DecodedModel,
  totalIndices: number,
  planId: number,
  vertexCount: number,
): readonly [FaunaMeshRange, FaunaMeshRange, FaunaMeshRange] {
  const valid: FaunaMeshRange[] = [];
  for (const lod of decoded.lods) {
    if (
      !Number.isInteger(lod.firstIndex) ||
      !Number.isInteger(lod.indexCount) ||
      lod.firstIndex < 0 ||
      lod.indexCount < 0 ||
      lod.indexCount % 3 !== 0 ||
      lod.firstIndex + lod.indexCount > totalIndices
    ) {
      throw new Error(
        `fauna glb override: invalid LOD range [${lod.firstIndex}, +${lod.indexCount}] for ${totalIndices} indices`,
      );
    }
    if (lod.indexCount > 0) {
      valid.push({
        planId,
        firstIndex: lod.firstIndex,
        indexCount: lod.indexCount,
        baseVertex: 0,
        vertexCount,
      });
    }
  }
  if (valid.length === 0) {
    const fallback: FaunaMeshRange = {
      planId,
      firstIndex: 0,
      indexCount: totalIndices,
      baseVertex: 0,
      vertexCount,
    };
    return [fallback, fallback, fallback];
  }
  const r0 = valid[0] as FaunaMeshRange;
  const r1 = valid[1] ?? r0;
  const r2 = valid[2] ?? r1;
  return [r0, r1, r2];
}

function signedNormalVolumeDot(
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
  range: FaunaMeshRange,
): number {
  const end = range.firstIndex + range.indexCount;
  let sum = 0;
  for (let t = range.firstIndex; t + 2 < end; t += 3) {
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
    const nx = (normals[a * 3] ?? 0) + (normals[b * 3] ?? 0) + (normals[c * 3] ?? 0);
    const ny = (normals[a * 3 + 1] ?? 0) + (normals[b * 3 + 1] ?? 0) + (normals[c * 3 + 1] ?? 0);
    const nz = (normals[a * 3 + 2] ?? 0) + (normals[b * 3 + 2] ?? 0) + (normals[c * 3 + 2] ?? 0);
    sum += fx * nx + fy * ny + fz * nz;
  }
  return sum;
}

function flipTriangleWinding(indices: Uint32Array): void {
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const tmp = indices[t + 1] ?? 0;
    indices[t + 1] = indices[t + 2] ?? 0;
    indices[t + 2] = tmp;
  }
}

/**
 * Decodes an Arcward runtime `.glb` buffer into `FaunaPass`-ready buffers.
 * Output vertices default to 12 floats (`posTone, normPart, uvAoMat`) and outward clockwise
 * triangle winding matching `FaunaPass`'s `frontFace: 'cw'` raster state.
 */
export function decodeFaunaGlbOverride(
  bytes: ArrayBuffer | Uint8Array,
  opts?: DecodeFaunaGlbOverrideOptions,
): FaunaGlbOverrideMesh {
  const planId =
    opts?.plan !== undefined
      ? resolvePlanId(opts.plan)
      : opts?.planId !== undefined
        ? resolvePlanId(opts.planId)
        : 0;
  const vertexFloats: 8 | 12 = opts?.vertexFloats ?? FAUNA_OVERRIDE_VERTEX_FLOATS;
  if (
    vertexFloats !== FAUNA_OVERRIDE_VERTEX_FLOATS &&
    vertexFloats !== FAUNA_OVERRIDE_LEGACY_VERTEX_FLOATS
  ) {
    throw new RangeError(`fauna glb override: unsupported vertexFloats ${String(vertexFloats)}`);
  }

  const { model: decoded } = decodeRuntimeGlb(toArrayBuffer(bytes));
  const vertexCount = Math.floor(decoded.positions.length / 3);
  if (vertexCount === 0 || decoded.indices.length < 3 || decoded.indices.length % 3 !== 0) {
    throw new Error('fauna glb override: decoded model contains empty geometry');
  }

  const indices = new Uint32Array(decoded.indices);
  const lodRanges = normalizeLodRanges(decoded, indices.length, planId, vertexCount);
  const normals = new Float32Array(vertexCount * 3);
  const vertices = new Float32Array(vertexCount * vertexFloats);

  for (let i = 0; i < vertexCount; i++) {
    const sx = decoded.normalsOct[i * 2] ?? 0;
    const sy = decoded.normalsOct[i * 2 + 1] ?? 0;
    const fx = Math.max(-1, sx / 32767);
    const fy = Math.max(-1, sy / 32767);
    const [nx, ny, nz] = octDecode(fx * 0.5 + 0.5, fy * 0.5 + 0.5);
    normals[i * 3] = nx;
    normals[i * 3 + 1] = ny;
    normals[i * 3 + 2] = nz;

    const mBase = i * MODEL_MASK_BYTES;
    const matId = (decoded.masks[mBase + MODEL_MASK.materialId] ?? 0) & 7;
    const ao = (decoded.masks[mBase + MODEL_MASK.ambientOcclusion] ?? 255) / 255;
    const edgeWear = (decoded.masks[mBase + MODEL_MASK.edgeWear] ?? 0) / 255;
    const partId = Math.min(
      FAUNA_OVERRIDE_MAX_PART_ID,
      decoded.masks[mBase + MODEL_MASK.spare] ?? 0,
    );

    const dorsalTone = Math.min(1.15, Math.max(0.55, 0.85 + 0.12 * edgeWear + 0.08 * nz));
    const tone = vertexFloats === 12 ? dorsalTone : dorsalTone * (0.55 + 0.45 * ao);

    const vBase = i * vertexFloats;
    vertices[vBase] = decoded.positions[i * 3] ?? 0;
    vertices[vBase + 1] = decoded.positions[i * 3 + 1] ?? 0;
    vertices[vBase + 2] = decoded.positions[i * 3 + 2] ?? 0;
    vertices[vBase + 3] = tone;
    vertices[vBase + 4] = nx;
    vertices[vBase + 5] = ny;
    vertices[vBase + 6] = nz;
    vertices[vBase + 7] = partId;
    if (vertexFloats === 12) {
      vertices[vBase + 8] = (decoded.uvs[i * 2] ?? 0) / 65535;
      vertices[vBase + 9] = (decoded.uvs[i * 2 + 1] ?? 0) / 65535;
      vertices[vBase + 10] = ao;
      vertices[vBase + 11] = matId;
    }
  }

  if (opts?.ensureCw !== false) {
    const windingDot = signedNormalVolumeDot(decoded.positions, normals, indices, lodRanges[0]);
    if (windingDot > 0) {
      flipTriangleWinding(indices);
    }
  }

  return {
    vertices,
    indices,
    lodRanges,
    vertexFloats,
    boundsM: decoded.boundsM,
    vertexCount,
  };
}

/** Keeps override meshes by body plan slot (`0..4`) so recreated `FaunaPass` instances stay synced. */
export function createFaunaOverrideStore(): FaunaOverrideStore {
  const slots = new Array<FaunaGlbOverrideMesh | null>(FAUNA_PLAN_COUNT).fill(null);

  return {
    setOverride(planOrId, mesh) {
      const id = resolvePlanId(planOrId);
      slots[id] = mesh;
    },
    getOverride(planOrId) {
      return slots[resolvePlanId(planOrId)] ?? null;
    },
    clear() {
      slots.fill(null);
    },
    applyToPass(target) {
      if (!target || typeof target.setPlanOverride !== 'function') return;
      for (let id = 0; id < FAUNA_PLAN_COUNT; id++) {
        target.setPlanOverride(id, slots[id] ?? null);
      }
    },
    get activeCount() {
      let count = 0;
      for (let i = 0; i < slots.length; i++) {
        if (slots[i] !== null) count++;
      }
      return count;
    },
  };
}
