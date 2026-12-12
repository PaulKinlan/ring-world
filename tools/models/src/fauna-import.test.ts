import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MODEL_MASK, MODEL_MASK_BYTES } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { decodeModelGlb, GlbFormatError } from './glb/glb.ts';
import { octDecode } from './glb/octahedral.ts';
import {
  buildFaunaGlb,
  DEFAULT_FAUNA_LOD_TRIANGLES,
  FAUNA_MATERIAL_NAMES,
  FAUNA_PART_ID,
  importFaunaGlbBytes,
  importFaunaModelToDir,
  inferFaunaMaterialId,
  inferFaunaPartIdFromName,
  isFaunaBodyPlan,
  parseFaunaImportCliArgs,
  parseStandardGlbNodes,
  runFaunaImportCli,
} from './index.ts';

interface SyntheticPrimSpec {
  readonly nodeName?: string;
  readonly meshName?: string;
  readonly materialName?: string;
  readonly positions: Float32Array;
  readonly normals?: Float32Array;
  readonly uvs?: Float32Array;
  readonly indices?: Uint16Array | Uint32Array | Uint8Array;
  readonly masks?: Uint8Array;
  readonly translation?: readonly [number, number, number];
  readonly rotation?: readonly [number, number, number, number];
  readonly scale?: readonly [number, number, number];
  readonly matrix?: readonly number[];
  readonly nonIndexed?: boolean;
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

function makeStandardGlb(specs: readonly SyntheticPrimSpec[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  let binLen = 0;
  const bufferViews: Array<{
    buffer: number;
    byteOffset: number;
    byteLength: number;
    target?: number;
  }> = [];
  const accessors: Array<Record<string, unknown>> = [];
  const materials: Array<{ name: string }> = [];
  const matIndex = new Map<string, number>();
  const meshes: Array<Record<string, unknown>> = [];
  const nodes: Array<Record<string, unknown>> = [];

  const pushBytes = (bytes: Uint8Array, target?: number): number => {
    const pad = align4(bytes.byteLength) - bytes.byteLength;
    const viewIdx = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: binLen,
      byteLength: bytes.byteLength,
      ...(target !== undefined ? { target } : {}),
    });
    chunks.push(bytes);
    if (pad > 0) chunks.push(new Uint8Array(pad));
    binLen += bytes.byteLength + pad;
    return viewIdx;
  };

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i] as SyntheticPrimSpec;
    const vCount = Math.floor(spec.positions.length / 3);
    const attributes: Record<string, number> = {};

    const posView = pushBytes(
      new Uint8Array(spec.positions.buffer, spec.positions.byteOffset, spec.positions.byteLength),
      34962,
    );
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (let v = 0; v < vCount; v++) {
      const x = spec.positions[v * 3] ?? 0;
      const y = spec.positions[v * 3 + 1] ?? 0;
      const z = spec.positions[v * 3 + 2] ?? 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    attributes.POSITION = accessors.length;
    accessors.push({
      bufferView: posView,
      componentType: 5126,
      count: vCount,
      type: 'VEC3',
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
    });

    if (spec.normals) {
      const nView = pushBytes(
        new Uint8Array(spec.normals.buffer, spec.normals.byteOffset, spec.normals.byteLength),
        34962,
      );
      attributes.NORMAL = accessors.length;
      accessors.push({
        bufferView: nView,
        componentType: 5126,
        count: vCount,
        type: 'VEC3',
      });
    }

    if (spec.uvs) {
      const uvView = pushBytes(
        new Uint8Array(spec.uvs.buffer, spec.uvs.byteOffset, spec.uvs.byteLength),
        34962,
      );
      attributes.TEXCOORD_0 = accessors.length;
      accessors.push({
        bufferView: uvView,
        componentType: 5126,
        count: vCount,
        type: 'VEC2',
      });
    }

    if (spec.masks) {
      const mView = pushBytes(
        new Uint8Array(spec.masks.buffer, spec.masks.byteOffset, spec.masks.byteLength),
        34962,
      );
      attributes._MASKS = accessors.length;
      accessors.push({
        bufferView: mView,
        componentType: 5121,
        normalized: true,
        count: vCount,
        type: 'VEC4',
      });
    }

    let indicesAcc: number | undefined;
    if (!spec.nonIndexed && spec.indices) {
      const compType =
        spec.indices instanceof Uint32Array
          ? 5125
          : spec.indices instanceof Uint16Array
            ? 5123
            : 5121;
      const iView = pushBytes(
        new Uint8Array(spec.indices.buffer, spec.indices.byteOffset, spec.indices.byteLength),
        34963,
      );
      indicesAcc = accessors.length;
      accessors.push({
        bufferView: iView,
        componentType: compType,
        count: spec.indices.length,
        type: 'SCALAR',
      });
    }

    let matIdx: number | undefined;
    if (spec.materialName) {
      const existing = matIndex.get(spec.materialName);
      if (existing !== undefined) {
        matIdx = existing;
      } else {
        matIdx = materials.length;
        materials.push({ name: spec.materialName });
        matIndex.set(spec.materialName, matIdx);
      }
    }

    const meshIdx = meshes.length;
    meshes.push({
      ...(spec.meshName ? { name: spec.meshName } : {}),
      primitives: [
        {
          attributes,
          ...(indicesAcc !== undefined ? { indices: indicesAcc } : {}),
          ...(matIdx !== undefined ? { material: matIdx } : {}),
        },
      ],
    });

    nodes.push({
      ...(spec.nodeName ? { name: spec.nodeName } : {}),
      mesh: meshIdx,
      ...(spec.translation ? { translation: [...spec.translation] } : {}),
      ...(spec.rotation ? { rotation: [...spec.rotation] } : {}),
      ...(spec.scale ? { scale: [...spec.scale] } : {}),
      ...(spec.matrix ? { matrix: [...spec.matrix] } : {}),
    });
  }

  const jsonObj = {
    asset: { version: '2.0', generator: 'fauna-import-test' },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    ...(materials.length > 0 ? { materials } : {}),
    accessors,
    bufferViews,
    buffers: [{ byteLength: binLen }],
  };

  const rawJson = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonPad = align4(rawJson.byteLength) - rawJson.byteLength;
  const jsonLen = rawJson.byteLength + jsonPad;
  const totalLen = 12 + 8 + jsonLen + 8 + binLen;

  const out = new Uint8Array(totalLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, totalLen, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(rawJson, 20);
  out.fill(0x20, 20 + rawJson.byteLength, 20 + jsonLen);
  const binHdrOff = 20 + jsonLen;
  dv.setUint32(binHdrOff, binLen, true);
  dv.setUint32(binHdrOff + 4, 0x004e4942, true);
  let cursor = binHdrOff + 8;
  for (const c of chunks) {
    out.set(c, cursor);
    cursor += c.byteLength;
  }
  return out;
}

function makeUvSphere(
  rx: number,
  ry: number,
  rz: number,
  rings: number,
  segs: number,
  cx = 0,
  cy = 0,
  cz = 0,
): { positions: Float32Array; indices: Uint32Array } {
  const verts: number[] = [];
  const tris: number[] = [];
  for (let r = 0; r <= rings; r++) {
    const phi = (r / rings) * Math.PI;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    for (let s = 0; s <= segs; s++) {
      const theta = (s / segs) * Math.PI * 2;
      verts.push(
        cx + rx * sinP * Math.cos(theta),
        cy + ry * cosP,
        cz + rz * sinP * Math.sin(theta),
      );
    }
  }
  const stride = segs + 1;
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const a = r * stride + s;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      if (r !== 0) tris.push(a, c, b);
      if (r !== rings - 1) tris.push(b, c, d);
    }
  }
  return { positions: new Float32Array(verts), indices: new Uint32Array(tris) };
}

function makeBox(
  hx: number,
  hy: number,
  hz: number,
  cx = 0,
  cy = 0,
  cz = 0,
): { positions: Float32Array; normals: Float32Array; indices: Uint16Array } {
  const faces: Array<{ n: [number, number, number]; v: Array<[number, number, number]> }> = [
    {
      n: [1, 0, 0],
      v: [
        [hx, -hy, -hz],
        [hx, hy, -hz],
        [hx, hy, hz],
        [hx, -hy, hz],
      ],
    },
    {
      n: [-1, 0, 0],
      v: [
        [-hx, -hy, hz],
        [-hx, hy, hz],
        [-hx, hy, -hz],
        [-hx, -hy, -hz],
      ],
    },
    {
      n: [0, 1, 0],
      v: [
        [-hx, hy, -hz],
        [-hx, hy, hz],
        [hx, hy, hz],
        [hx, hy, -hz],
      ],
    },
    {
      n: [0, -1, 0],
      v: [
        [hx, -hy, -hz],
        [hx, -hy, hz],
        [-hx, -hy, hz],
        [-hx, -hy, -hz],
      ],
    },
    {
      n: [0, 0, 1],
      v: [
        [-hx, -hy, hz],
        [hx, -hy, hz],
        [hx, hy, hz],
        [-hx, hy, hz],
      ],
    },
    {
      n: [0, 0, -1],
      v: [
        [-hx, hy, -hz],
        [hx, hy, -hz],
        [hx, -hy, -hz],
        [-hx, -hy, -hz],
      ],
    },
  ];
  const positions = new Float32Array(24 * 3);
  const normals = new Float32Array(24 * 3);
  const indices = new Uint16Array(36);
  for (let f = 0; f < 6; f++) {
    const face = faces[f];
    if (!face) continue;
    const vOff = f * 4;
    for (let k = 0; k < 4; k++) {
      const p = face.v[k];
      if (!p) continue;
      positions[(vOff + k) * 3] = cx + p[0];
      positions[(vOff + k) * 3 + 1] = cy + p[1];
      positions[(vOff + k) * 3 + 2] = cz + p[2];
      normals[(vOff + k) * 3] = face.n[0];
      normals[(vOff + k) * 3 + 1] = face.n[1];
      normals[(vOff + k) * 3 + 2] = face.n[2];
    }
    const iOff = f * 6;
    indices[iOff] = vOff;
    indices[iOff + 1] = vOff + 1;
    indices[iOff + 2] = vOff + 2;
    indices[iOff + 3] = vOff;
    indices[iOff + 4] = vOff + 2;
    indices[iOff + 5] = vOff + 3;
  }
  return { positions, normals, indices };
}

function triangleSignedAreaDotNormals(decoded: ReturnType<typeof decodeModelGlb>): number {
  const { positions, normalsOct, indices, lods } = decoded;
  const end = lods[0] ? lods[0].firstIndex + lods[0].indexCount : indices.length;
  const nA = new Float32Array(3);
  const nB = new Float32Array(3);
  const nC = new Float32Array(3);
  let signedSum = 0;
  for (let t = 0; t < end; t += 3) {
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
    octDecode(normalsOct[a * 2] ?? 0, normalsOct[a * 2 + 1] ?? 0, nA, 0);
    octDecode(normalsOct[b * 2] ?? 0, normalsOct[b * 2 + 1] ?? 0, nB, 0);
    octDecode(normalsOct[c * 2] ?? 0, normalsOct[c * 2 + 1] ?? 0, nC, 0);
    const nx = (nA[0] ?? 0) + (nB[0] ?? 0) + (nC[0] ?? 0);
    const ny = (nA[1] ?? 0) + (nB[1] ?? 0) + (nC[1] ?? 0);
    const nz = (nA[2] ?? 0) + (nB[2] ?? 0) + (nC[2] ?? 0);
    signedSum += fx * nx + fy * ny + fz * nz;
  }
  return signedSum;
}

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('fauna-import inference helpers', () => {
  it('validates body plans and maps material + part names to canonical IDs', () => {
    expect(isFaunaBodyPlan('grazer')).toBe(true);
    expect(isFaunaBodyPlan('construct')).toBe(true);
    expect(isFaunaBodyPlan('dragon')).toBe(false);

    expect(FAUNA_MATERIAL_NAMES).toEqual([
      'body',
      'belly',
      'crest',
      'eye',
      'horn',
      'membrane',
      'emissive',
      'trim',
    ]);
    expect(inferFaunaMaterialId('coat_body')).toBe(0);
    expect(inferFaunaMaterialId('ventral_belly')).toBe(1);
    expect(inferFaunaMaterialId('dorsal_crest')).toBe(2);
    expect(inferFaunaMaterialId('amber_eye')).toBe(3);
    expect(inferFaunaMaterialId('antler_horn')).toBe(4);
    expect(inferFaunaMaterialId('wing_membrane')).toBe(5);
    expect(inferFaunaMaterialId('biolum_emissive')).toBe(6);
    expect(inferFaunaMaterialId('collar_trim')).toBe(7);

    expect(inferFaunaPartIdFromName('torso_hull', 'grazer')).toBe(FAUNA_PART_ID.torso);
    expect(inferFaunaPartIdFromName('leg_fl', 'grazer')).toBe(FAUNA_PART_ID.limb1);
    expect(inferFaunaPartIdFromName('leg_fr', 'grazer')).toBe(FAUNA_PART_ID.limb2);
    expect(inferFaunaPartIdFromName('hind_left', 'grazer')).toBe(FAUNA_PART_ID.limb3);
    expect(inferFaunaPartIdFromName('leg_br', 'grazer')).toBe(FAUNA_PART_ID.limb4);
    expect(inferFaunaPartIdFromName('tail_tip', 'grazer')).toBe(FAUNA_PART_ID.tail);
    expect(inferFaunaPartIdFromName('wing_left', 'glider')).toBe(FAUNA_PART_ID.limb1);
    expect(inferFaunaPartIdFromName('wing_right', 'glider')).toBe(FAUNA_PART_ID.limb2);
    expect(inferFaunaPartIdFromName('crown_halo', 'construct')).toBe(FAUNA_PART_ID.limb1);
    expect(inferFaunaPartIdFromName('unrelated_mesh', 'grazer')).toBeNull();
  });
});

describe('parseStandardGlbNodes + buildFaunaGlb', () => {
  it('parses multi-node standard glTF (.glb), applies TRS & negative-scale winding flip, and synthesizes normals/UVs', () => {
    const torso = makeBox(1, 0.5, 2);
    const legL = makeBox(0.2, 0.6, 0.2);
    const legR = makeBox(0.2, 0.6, 0.2);

    const triPositions = new Float32Array([-0.2, 1.4, 2.0, 0.2, 1.4, 2.0, 0, 1.8, 2.2]);
    const eyeMasks = new Uint8Array([3, 255, 128, 0, 3, 255, 128, 0, 3, 255, 128, 0]);

    const glb = makeStandardGlb([
      {
        nodeName: 'torso_body',
        materialName: 'fur_body',
        positions: torso.positions,
        normals: torso.normals,
        indices: torso.indices,
        translation: [0, 1.0, 0],
      },
      {
        nodeName: 'leg_fl',
        materialName: 'hoof_horn',
        positions: legL.positions,
        normals: legL.normals,
        indices: legL.indices,
        translation: [-0.8, 0.6, 1.2],
      },
      {
        nodeName: 'leg_fr',
        materialName: 'hoof_horn',
        positions: legR.positions,
        normals: legR.normals,
        indices: legR.indices,
        translation: [0.8, 0.6, 1.2],
        // Negative X scale mirrors winding; parser must invert triangle order cleanly.
        scale: [-1, 1, 1],
      },
      {
        nodeName: 'head_eye',
        materialName: 'optic_eye',
        positions: triPositions,
        masks: eyeMasks,
        nonIndexed: true,
      },
    ]);

    const parsed = parseStandardGlbNodes(glb, 'grazer');
    expect(parsed).toHaveLength(4);
    expect(parsed[0]?.partId).toBe(FAUNA_PART_ID.torso);
    expect(parsed[0]?.materialId).toBe(0);
    expect(parsed[1]?.partId).toBe(FAUNA_PART_ID.limb1);
    expect(parsed[1]?.materialId).toBe(4);
    expect(parsed[2]?.partId).toBe(FAUNA_PART_ID.limb2);
    expect(parsed[3]?.vertexMaterialIds?.[0]).toBe(3);

    const built = buildFaunaGlb(parsed, { plan: 'grazer', facing: 'gltf' });
    const d = built.decoded;
    expect(d.lods).toHaveLength(3);
    expect(built.boundsM.max[0] - built.boundsM.min[0]).toBeCloseTo(1.0, 4);
    expect(built.boundsM.min[2]).toBeCloseTo(0.0, 4);
    expect(triangleSignedAreaDotNormals(d)).toBeGreaterThan(0);

    // Every vertex has valid partId (0..5) packed into `_MASKS.a` spare byte and materialId (0..7).
    const vCount = d.positions.length / 3;
    let sawPart0 = false;
    let sawPart1 = false;
    let sawPart2 = false;
    let sawMat4 = false;
    let sawMat3 = false;
    let minAo = 255;
    for (let i = 0; i < vCount; i++) {
      const mat = d.masks[i * MODEL_MASK_BYTES + MODEL_MASK.materialId] ?? 0;
      const ao = d.masks[i * MODEL_MASK_BYTES + MODEL_MASK.ambientOcclusion] ?? 0;
      const part = d.masks[i * MODEL_MASK_BYTES + MODEL_MASK.spare] ?? 0;
      expect(mat).toBeGreaterThanOrEqual(0);
      expect(mat).toBeLessThanOrEqual(7);
      expect(part).toBeGreaterThanOrEqual(0);
      expect(part).toBeLessThanOrEqual(5);
      if (part === 0) sawPart0 = true;
      if (part === 1) sawPart1 = true;
      if (part === 2) sawPart2 = true;
      if (mat === 4) sawMat4 = true;
      if (mat === 3) sawMat3 = true;
      if (ao < minAo) minAo = ao;
    }
    expect(sawPart0 && sawPart1 && sawPart2).toBe(true);
    expect(sawMat4 && sawMat3).toBe(true);
    expect(minAo).toBeLessThanOrEqual(255);
  });

  it('normalizes floating plans (glider/shoaler) around Z = 0 and keeps grounded plans at minZ = 0', () => {
    const sphere = makeUvSphere(3, 1.5, 6, 10, 14, 0, 5, 0);
    const glb = makeStandardGlb([
      {
        meshName: 'manta_mesh',
        positions: sphere.positions,
        indices: sphere.indices,
      },
    ]);

    const glider = importFaunaGlbBytes(glb, { plan: 'glider', facing: 'gltf' });
    expect(glider.boundsM.max[0] - glider.boundsM.min[0]).toBeCloseTo(1.0, 4);
    expect(glider.boundsM.min[2]).toBeLessThan(0);
    expect(glider.boundsM.max[2]).toBeGreaterThan(0);
    expect(glider.boundsM.min[2] + glider.boundsM.max[2]).toBeCloseTo(0, 4);

    // Glider wingtips (+/-Y) and tail (-X) receive spatial partIds even without node names.
    const seenParts = new Set(glider.partIds);
    expect(seenParts.has(FAUNA_PART_ID.torso)).toBe(true);
    expect(seenParts.has(FAUNA_PART_ID.limb1)).toBe(true);
    expect(seenParts.has(FAUNA_PART_ID.limb2)).toBe(true);
    expect(seenParts.has(FAUNA_PART_ID.tail)).toBe(true);

    const burrower = importFaunaGlbBytes(glb, { plan: 'burrower', facing: 'gltf-neg-z' });
    expect(burrower.boundsM.max[0] - burrower.boundsM.min[0]).toBeCloseTo(1.0, 4);
    expect(burrower.boundsM.min[2]).toBeCloseTo(0, 4);

    const shoaler = importFaunaGlbBytes(glb, { plan: 'shoaler', facing: 'y-up-x-fwd' });
    expect(shoaler.boundsM.max[0] - shoaler.boundsM.min[0]).toBeCloseTo(1.0, 4);
    expect(shoaler.boundsM.min[2] + shoaler.boundsM.max[2]).toBeCloseTo(0, 4);
  });

  it('simplifies high-poly fauna meshes into 3 progressive LODs deterministically', () => {
    // 40 * 44 * 2 = 3,520 tris -> simplifies down to [2800, 500, 180] caps cleanly.
    const hiPoly = makeUvSphere(4, 1.8, 1.8, 40, 44);
    const glb = makeStandardGlb([
      {
        nodeName: 'sentinel_chassis',
        materialName: 'alloy_trim',
        positions: hiPoly.positions,
        indices: hiPoly.indices,
      },
    ]);

    const a = importFaunaGlbBytes(glb, { plan: 'construct', facing: 'fauna' });
    const b = importFaunaGlbBytes(glb, { plan: 'construct', facing: 'fauna' });
    expect(a.sha8).toBe(b.sha8);
    expect(a.bytes).toEqual(b.bytes);

    const triCounts = a.decoded.lods.map((l) => l.indexCount / 3);
    expect(triCounts[0]).toBeLessThanOrEqual(DEFAULT_FAUNA_LOD_TRIANGLES[0]);
    expect(triCounts[1]).toBeLessThanOrEqual(DEFAULT_FAUNA_LOD_TRIANGLES[1]);
    expect(triCounts[2]).toBeLessThanOrEqual(DEFAULT_FAUNA_LOD_TRIANGLES[2]);
    expect(triCounts[0]).toBeGreaterThanOrEqual(triCounts[1] ?? 0);
    expect(triCounts[1]).toBeGreaterThanOrEqual(triCounts[2] ?? 0);
  });

  it('rejects malformed GLB headers cleanly', () => {
    expect(() => parseStandardGlbNodes(new Uint8Array(8), 'grazer')).toThrow(GlbFormatError);
    const badMagic = new Uint8Array(32);
    expect(() => parseStandardGlbNodes(badMagic, 'grazer')).toThrow(GlbFormatError);
  });
});

describe('importFaunaModelToDir & CLI', () => {
  it('writes validated .glb, SOURCE.md provenance, and sorted manifest.json entries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arcward-fauna-import-'));
    tempDirs.push(dir);
    const srcA = join(dir, 'stag-src.glb');
    const srcB = join(dir, 'manta-src.glb');
    const faunaDir = join(dir, 'fauna');

    const box = makeBox(1, 1, 2);
    const glbBytes = makeStandardGlb([
      {
        nodeName: 'torso',
        materialName: 'coat_body',
        positions: box.positions,
        normals: box.normals,
        indices: box.indices,
      },
    ]);
    writeFileSync(srcA, glbBytes);
    writeFileSync(srcB, glbBytes);

    const resA = importFaunaModelToDir({
      sourcePath: srcA,
      id: 'grazer/meadow-stag',
      plan: 'grazer',
      speciesId: 0,
      licence: 'CC0 1.0',
      faunaDir,
      command: 'pnpm fauna:import stag-src.glb --id grazer/meadow-stag --plan grazer',
      repoRoot: dir,
    });
    expect(existsSync(resA.glbPath)).toBe(true);
    expect(existsSync(resA.sourceMdPath)).toBe(true);
    expect(existsSync(resA.manifestPath)).toBe(true);
    expect(readFileSync(resA.sourceMdPath, 'utf8')).toContain('Licence: CC0 1.0');

    const cliParsed = parseFaunaImportCliArgs([
      'import',
      srcB,
      '--id',
      'glider/sky-manta',
      '--plan',
      'glider',
      '--species',
      '2',
      '--facing',
      'gltf',
      '--floating',
      '--lods',
      '1200,300,100',
      '--licence',
      'CC-BY-4.0 (Test Author)',
      '--out',
      faunaDir,
    ]);
    expect(cliParsed.subcommand).toBe('import');
    expect(cliParsed.grounded).toBe(false);
    expect(cliParsed.lodTriangles).toEqual([1200, 300, 100]);

    const cliOut = runFaunaImportCli(
      [
        srcB,
        '--id',
        'glider/sky-manta',
        '--plan',
        'glider',
        '--species',
        '2',
        '--licence',
        'CC-BY-4.0 (Test Author)',
        '--out',
        faunaDir,
      ],
      dir,
    );
    expect(cliOut.code).toBe(0);
    expect(cliOut.stdout[0]).toContain('Imported glider/sky-manta (glider)');

    const manifest = JSON.parse(readFileSync(join(faunaDir, 'manifest.json'), 'utf8')) as {
      version: number;
      models: Array<{ id: string; plan: string; speciesId?: number; file: string }>;
    };
    expect(manifest.version).toBe(1);
    expect(manifest.models.map((m) => m.id)).toEqual(['glider/sky-manta', 'grazer/meadow-stag']);
    const firstFile = manifest.models[0]?.file ?? '';
    expect(
      decodeModelGlb(new Uint8Array(readFileSync(join(faunaDir, firstFile)))).lods,
    ).toHaveLength(3);

    expect(runFaunaImportCli(['--help'], dir).code).toBe(0);
    expect(runFaunaImportCli([srcA, '--id', 'only-id'], dir).code).toBe(1);
  });
});
