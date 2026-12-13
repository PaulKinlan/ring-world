// Pixar semi-sharp Catmull-Clark subdivision surface evaluator (`v128` SIMD + TS parity).
import type { SourceMesh } from '@arcward/core';
import {
  buildCreaseMap,
  buildVertRules,
  makeEdgeKey,
  nextLevelWeight,
  packVec3ToVec4,
} from './subd-shared.ts';
import type { QuadCage, SubdivideOptions } from './types.ts';
import { computeSculptCreaseNormals } from './uv-normals-glb.ts';
import {
  align16,
  ensureSculptWasmBytes,
  getSubdTaubinWasm,
  SUBD_TAUBIN_MAX_BYTES,
} from './wasm/runtime.ts';

interface CatmullClarkStep {
  readonly positions: Float32Array;
  readonly faces: readonly (readonly number[])[];
  readonly creases: Map<number, number>;
  readonly faceMaterials?: Uint8Array;
}

function catmullClarkPointsTs(
  vertCount: number,
  faceCount: number,
  edgeCount: number,
  pos3: Float32Array,
  faceOffsets: Int32Array,
  faceVerts: Int32Array,
  edgeIdx: Int32Array,
  edgeSharp: Float32Array,
  vFaceOff: Int32Array,
  vFaceAdj: Int32Array,
  vEdgeOff: Int32Array,
  vEdgeAdj: Int32Array,
  ruleBytes: Int32Array,
  ruleBlend: Float32Array,
): { facePts3: Float32Array; edgePts3: Float32Array; vertPts3: Float32Array } {
  const facePts3 = new Float32Array(faceCount * 3);
  for (let f = 0; f < faceCount; f++) {
    const start = faceOffsets[f] ?? 0;
    const end = faceOffsets[f + 1] ?? 0;
    const n = end - start;
    if (n <= 0) continue;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let p = start; p < end; p++) {
      const vp = (faceVerts[p] ?? 0) * 3;
      sx += pos3[vp] ?? 0;
      sy += pos3[vp + 1] ?? 0;
      sz += pos3[vp + 2] ?? 0;
    }
    const inv = 1 / n;
    facePts3[f * 3] = sx * inv;
    facePts3[f * 3 + 1] = sy * inv;
    facePts3[f * 3 + 2] = sz * inv;
  }

  const edgePts3 = new Float32Array(edgeCount * 3);
  for (let e = 0; e < edgeCount; e++) {
    const eo = e * 4;
    const v0 = (edgeIdx[eo] ?? 0) * 3;
    const v1 = (edgeIdx[eo + 1] ?? 0) * 3;
    const f0 = (edgeIdx[eo + 2] ?? 0) * 3;
    const f1Raw = edgeIdx[eo + 3] ?? -1;
    const sharpX = ((pos3[v0] ?? 0) + (pos3[v1] ?? 0)) * 0.5;
    const sharpY = ((pos3[v0 + 1] ?? 0) + (pos3[v1 + 1] ?? 0)) * 0.5;
    const sharpZ = ((pos3[v0 + 2] ?? 0) + (pos3[v1 + 2] ?? 0)) * 0.5;
    const w = edgeSharp[e] ?? 0;

    if (f1Raw < 0 || w >= 1) {
      edgePts3[e * 3] = sharpX;
      edgePts3[e * 3 + 1] = sharpY;
      edgePts3[e * 3 + 2] = sharpZ;
    } else {
      const f1 = f1Raw * 3;
      const smX =
        ((pos3[v0] ?? 0) + (pos3[v1] ?? 0) + (facePts3[f0] ?? 0) + (facePts3[f1] ?? 0)) * 0.25;
      const smY =
        ((pos3[v0 + 1] ?? 0) +
          (pos3[v1 + 1] ?? 0) +
          (facePts3[f0 + 1] ?? 0) +
          (facePts3[f1 + 1] ?? 0)) *
        0.25;
      const smZ =
        ((pos3[v0 + 2] ?? 0) +
          (pos3[v1 + 2] ?? 0) +
          (facePts3[f0 + 2] ?? 0) +
          (facePts3[f1 + 2] ?? 0)) *
        0.25;
      if (w <= 0) {
        edgePts3[e * 3] = smX;
        edgePts3[e * 3 + 1] = smY;
        edgePts3[e * 3 + 2] = smZ;
      } else {
        edgePts3[e * 3] = smX + (sharpX - smX) * w;
        edgePts3[e * 3 + 1] = smY + (sharpY - smY) * w;
        edgePts3[e * 3 + 2] = smZ + (sharpZ - smZ) * w;
      }
    }
  }

  const vertPts3 = new Float32Array(vertCount * 3);
  for (let v = 0; v < vertCount; v++) {
    const vp = v * 3;
    const vx = pos3[vp] ?? 0;
    const vy = pos3[vp + 1] ?? 0;
    const vz = pos3[vp + 2] ?? 0;
    const ro = v * 4;
    const rule = ruleBytes[ro] ?? 0;
    const blend = ruleBlend[ro + 1] ?? 0;

    if (rule === 2 && blend >= 1) {
      vertPts3[vp] = vx;
      vertPts3[vp + 1] = vy;
      vertPts3[vp + 2] = vz;
      continue;
    }

    const fStart = vFaceOff[v] ?? 0;
    const fEnd = vFaceOff[v + 1] ?? 0;
    const nFaces = fEnd - fStart;
    const eStart = vEdgeOff[v] ?? 0;
    const eEnd = vEdgeOff[v + 1] ?? 0;
    const nEdges = eEnd - eStart;

    let smX = vx;
    let smY = vy;
    let smZ = vz;
    if (nFaces > 0 && nFaces === nEdges) {
      let fx = 0;
      let fy = 0;
      let fz = 0;
      for (let p = fStart; p < fEnd; p++) {
        const fp = (vFaceAdj[p] ?? 0) * 3;
        fx += facePts3[fp] ?? 0;
        fy += facePts3[fp + 1] ?? 0;
        fz += facePts3[fp + 2] ?? 0;
      }
      let rx = 0;
      let ry = 0;
      let rz = 0;
      for (let p = eStart; p < eEnd; p++) {
        const eo = (vEdgeAdj[p] ?? 0) * 4;
        const a = (edgeIdx[eo] ?? 0) * 3;
        const b = (edgeIdx[eo + 1] ?? 0) * 3;
        rx += ((pos3[a] ?? 0) + (pos3[b] ?? 0)) * 0.5;
        ry += ((pos3[a + 1] ?? 0) + (pos3[b + 1] ?? 0)) * 0.5;
        rz += ((pos3[a + 2] ?? 0) + (pos3[b + 2] ?? 0)) * 0.5;
      }
      const inv = 1 / nFaces;
      smX = (fx * inv + 2 * (rx * inv) + (nFaces - 3) * vx) * inv;
      smY = (fy * inv + 2 * (ry * inv) + (nFaces - 3) * vy) * inv;
      smZ = (fz * inv + 2 * (rz * inv) + (nFaces - 3) * vz) * inv;
    }

    if (rule === 0) {
      vertPts3[vp] = smX;
      vertPts3[vp + 1] = smY;
      vertPts3[vp + 2] = smZ;
    } else {
      let crX = vx;
      let crY = vy;
      let crZ = vz;
      if (rule === 1) {
        const a = (ruleBytes[ro + 2] ?? 0) * 3;
        const b = (ruleBytes[ro + 3] ?? 0) * 3;
        crX = 0.75 * vx + 0.125 * ((pos3[a] ?? 0) + (pos3[b] ?? 0));
        crY = 0.75 * vy + 0.125 * ((pos3[a + 1] ?? 0) + (pos3[b + 1] ?? 0));
        crZ = 0.75 * vz + 0.125 * ((pos3[a + 2] ?? 0) + (pos3[b + 2] ?? 0));
      }
      vertPts3[vp] = smX + (crX - smX) * blend;
      vertPts3[vp + 1] = smY + (crY - smY) * blend;
      vertPts3[vp + 2] = smZ + (crZ - smZ) * blend;
    }
  }

  return { facePts3, edgePts3, vertPts3 };
}

function catmullClarkStep(step: CatmullClarkStep, useWasm: boolean): CatmullClarkStep {
  const { positions, faces, creases, faceMaterials } = step;
  const vertCount = Math.floor(positions.length / 3);
  const faceCount = faces.length;

  const faceOffsets = new Int32Array(faceCount + 1);
  let totalCorners = 0;
  for (let f = 0; f < faceCount; f++) {
    faceOffsets[f] = totalCorners;
    totalCorners += faces[f]?.length ?? 0;
  }
  faceOffsets[faceCount] = totalCorners;
  const faceVerts = new Int32Array(totalCorners);

  const edgeMap = new Map<number, number>();
  const edgePairs: [number, number][] = [];
  const edgeFaceA: number[] = [];
  const edgeFaceB: number[] = [];
  const vFaceSets: number[][] = Array.from({ length: vertCount }, () => []);
  const vEdgeSets: number[][] = Array.from({ length: vertCount }, () => []);

  let cursor = 0;
  for (let f = 0; f < faceCount; f++) {
    const face = faces[f] ?? [];
    const m = face.length;
    for (let i = 0; i < m; i++) {
      const a = face[i] ?? 0;
      const b = face[(i + 1) % m] ?? 0;
      faceVerts[cursor++] = a;
      vFaceSets[a]?.push(f);
      const key = makeEdgeKey(a, b);
      let eIdx = edgeMap.get(key);
      if (eIdx === undefined) {
        eIdx = edgePairs.length;
        edgeMap.set(key, eIdx);
        edgePairs.push(a < b ? [a, b] : [b, a]);
        edgeFaceA.push(f);
        edgeFaceB.push(-1);
        vEdgeSets[a]?.push(eIdx);
        vEdgeSets[b]?.push(eIdx);
      } else {
        edgeFaceB[eIdx] = f;
      }
    }
  }

  const edgeCount = edgePairs.length;
  const edgeIdx = new Int32Array(edgeCount * 4);
  const edgeSharp = new Float32Array(edgeCount);
  const edgeRawWeight = new Float32Array(edgeCount);
  const edgeBoundary = new Uint8Array(edgeCount);

  for (let e = 0; e < edgeCount; e++) {
    const pair = edgePairs[e] as [number, number];
    const eo = e * 4;
    const f1 = edgeFaceB[e] ?? -1;
    edgeIdx[eo] = pair[0];
    edgeIdx[eo + 1] = pair[1];
    edgeIdx[eo + 2] = edgeFaceA[e] ?? 0;
    edgeIdx[eo + 3] = f1;
    const w = creases.get(makeEdgeKey(pair[0], pair[1])) ?? 0;
    edgeRawWeight[e] = w;
    edgeBoundary[e] = f1 < 0 ? 1 : 0;
    edgeSharp[e] = f1 < 0 ? 1 : Math.min(1, Math.max(0, w));
  }

  const vFaceOff = new Int32Array(vertCount + 1);
  let totalVF = 0;
  for (let v = 0; v < vertCount; v++) {
    vFaceOff[v] = totalVF;
    totalVF += vFaceSets[v]?.length ?? 0;
  }
  vFaceOff[vertCount] = totalVF;
  const vFaceAdj = new Int32Array(totalVF);
  let vfCur = 0;
  for (let v = 0; v < vertCount; v++) {
    for (const f of vFaceSets[v] ?? []) vFaceAdj[vfCur++] = f;
  }

  const vEdgeOff = new Int32Array(vertCount + 1);
  let totalVE = 0;
  for (let v = 0; v < vertCount; v++) {
    vEdgeOff[v] = totalVE;
    totalVE += vEdgeSets[v]?.length ?? 0;
  }
  vEdgeOff[vertCount] = totalVE;
  const vEdgeAdj = new Int32Array(totalVE);
  let veCur = 0;
  for (let v = 0; v < vertCount; v++) {
    for (const e of vEdgeSets[v] ?? []) vEdgeAdj[veCur++] = e;
  }

  const { ruleBytes, ruleBlend } = buildVertRules(vertCount, edgePairs, edgeSharp, edgeBoundary);

  let facePts3: Float32Array | null = null;
  let edgePts3: Float32Array | null = null;
  let vertPts3: Float32Array | null = null;

  if (useWasm) {
    const wasm = getSubdTaubinWasm();
    if (wasm) {
      let byteCur = 0;
      const posPtr = byteCur;
      byteCur = align16(posPtr + vertCount * 16);
      const fOffPtr = byteCur;
      byteCur = align16(fOffPtr + faceOffsets.byteLength);
      const fVertPtr = byteCur;
      byteCur = align16(fVertPtr + faceVerts.byteLength);
      const eIdxPtr = byteCur;
      byteCur = align16(eIdxPtr + edgeIdx.byteLength);
      const eSharpPtr = byteCur;
      byteCur = align16(eSharpPtr + edgeSharp.byteLength);
      const vfOffPtr = byteCur;
      byteCur = align16(vfOffPtr + vFaceOff.byteLength);
      const vfAdjPtr = byteCur;
      byteCur = align16(vfAdjPtr + vFaceAdj.byteLength);
      const veOffPtr = byteCur;
      byteCur = align16(veOffPtr + vEdgeOff.byteLength);
      const veAdjPtr = byteCur;
      byteCur = align16(veAdjPtr + vEdgeAdj.byteLength);
      const vRulePtr = byteCur;
      byteCur = align16(vRulePtr + ruleBytes.byteLength);
      const outFacePtr = byteCur;
      byteCur = align16(outFacePtr + faceCount * 16);
      const outEdgePtr = byteCur;
      byteCur = align16(outEdgePtr + edgeCount * 16);
      const outVertPtr = byteCur;
      const totalBytes = align16(outVertPtr + vertCount * 16);

      if (ensureSculptWasmBytes(wasm.memory, totalBytes, SUBD_TAUBIN_MAX_BYTES)) {
        const buf = wasm.memory.buffer;
        const f32 = new Float32Array(buf);
        const i32 = new Int32Array(buf);
        f32.set(packVec3ToVec4(positions, vertCount), posPtr >>> 2);
        i32.set(faceOffsets, fOffPtr >>> 2);
        i32.set(faceVerts, fVertPtr >>> 2);
        i32.set(edgeIdx, eIdxPtr >>> 2);
        f32.set(edgeSharp, eSharpPtr >>> 2);
        i32.set(vFaceOff, vfOffPtr >>> 2);
        i32.set(vFaceAdj, vfAdjPtr >>> 2);
        i32.set(vEdgeOff, veOffPtr >>> 2);
        i32.set(vEdgeAdj, veAdjPtr >>> 2);
        i32.set(ruleBytes, vRulePtr >>> 2);

        wasm.cc_face_points_simd(faceCount, posPtr, fOffPtr, fVertPtr, outFacePtr);
        wasm.cc_edge_points_simd(edgeCount, posPtr, outFacePtr, eIdxPtr, eSharpPtr, outEdgePtr);
        wasm.cc_vert_points_simd(
          vertCount,
          posPtr,
          outFacePtr,
          vfOffPtr,
          vfAdjPtr,
          eIdxPtr,
          veOffPtr,
          veAdjPtr,
          vRulePtr,
          outVertPtr,
        );

        const outF32 = new Float32Array(wasm.memory.buffer);
        const readVec3 = (ptr: number, count: number): Float32Array => {
          const res = new Float32Array(count * 3);
          const base = ptr >>> 2;
          for (let i = 0; i < count; i++) {
            const s = base + i * 4;
            const d = i * 3;
            res[d] = outF32[s] ?? 0;
            res[d + 1] = outF32[s + 1] ?? 0;
            res[d + 2] = outF32[s + 2] ?? 0;
          }
          return res;
        };
        vertPts3 = readVec3(outVertPtr, vertCount);
        facePts3 = readVec3(outFacePtr, faceCount);
        edgePts3 = readVec3(outEdgePtr, edgeCount);
      }
    }
  }

  if (!facePts3 || !edgePts3 || !vertPts3) {
    const ts = catmullClarkPointsTs(
      vertCount,
      faceCount,
      edgeCount,
      positions,
      faceOffsets,
      faceVerts,
      edgeIdx,
      edgeSharp,
      vFaceOff,
      vFaceAdj,
      vEdgeOff,
      vEdgeAdj,
      ruleBytes,
      ruleBlend,
    );
    facePts3 = ts.facePts3;
    edgePts3 = ts.edgePts3;
    vertPts3 = ts.vertPts3;
  }

  const nextVertCount = vertCount + faceCount + edgeCount;
  const nextPos = new Float32Array(nextVertCount * 3);
  nextPos.set(vertPts3, 0);
  nextPos.set(facePts3, vertCount * 3);
  nextPos.set(edgePts3, (vertCount + faceCount) * 3);

  const nextFaces: number[][] = [];
  const nextFaceMats: number[] | null = faceMaterials ? [] : null;
  for (let f = 0; f < faceCount; f++) {
    const face = faces[f] ?? [];
    const m = face.length;
    const fPt = vertCount + f;
    const mat = faceMaterials ? (faceMaterials[f] ?? 0) : 0;
    for (let i = 0; i < m; i++) {
      const v = face[i] ?? 0;
      const vNext = face[(i + 1) % m] ?? 0;
      const vPrev = face[(i - 1 + m) % m] ?? 0;
      const eNext = vertCount + faceCount + (edgeMap.get(makeEdgeKey(v, vNext)) ?? 0);
      const ePrev = vertCount + faceCount + (edgeMap.get(makeEdgeKey(vPrev, v)) ?? 0);
      nextFaces.push([v, eNext, fPt, ePrev]);
      if (nextFaceMats) nextFaceMats.push(mat);
    }
  }

  const nextCreases = new Map<number, number>();
  for (let e = 0; e < edgeCount; e++) {
    const w = nextLevelWeight(edgeRawWeight[e] ?? 0);
    if (w <= 0) continue;
    const pair = edgePairs[e] as [number, number];
    const ePt = vertCount + faceCount + e;
    nextCreases.set(makeEdgeKey(pair[0], ePt), w);
    nextCreases.set(makeEdgeKey(ePt, pair[1]), w);
  }

  return {
    positions: nextPos,
    faces: nextFaces,
    creases: nextCreases,
    faceMaterials: nextFaceMats ? new Uint8Array(nextFaceMats) : undefined,
  };
}

/** Subdivides a quad/polygonal control cage using Pixar semi-sharp Catmull-Clark rules. */
export function subdivideCatmullClark(cage: QuadCage, options: SubdivideOptions = {}): SourceMesh {
  const levels = Math.max(0, Math.floor(options.levels ?? 1));
  const useWasm = options.useWasm ?? true;
  const defMat = Math.max(0, Math.min(7, Math.floor(options.materialId ?? 0)));

  let state: CatmullClarkStep = {
    positions: new Float32Array(cage.positions),
    faces: cage.faces,
    creases: buildCreaseMap(cage.creases),
    faceMaterials: cage.faceMaterialIds,
  };

  for (let lv = 0; lv < levels; lv++) {
    state = catmullClarkStep(state, useWasm);
  }

  // Triangulate quads/ngons and split materialIds if faceMaterials provided
  const indicesList: number[] = [];
  let triMatIds: Uint8Array | undefined;
  if (state.faceMaterials) {
    // Expand per-corner or assign dominant vertex material cleanly
    const vertMat = new Uint8Array(Math.floor(state.positions.length / 3)).fill(defMat);
    for (let f = 0; f < state.faces.length; f++) {
      const m = state.faceMaterials[f] ?? defMat;
      for (const v of state.faces[f] ?? []) vertMat[v] = m;
    }
    triMatIds = vertMat;
  }

  for (const face of state.faces) {
    if (face.length < 3) continue;
    const a = face[0] ?? 0;
    for (let i = 1; i < face.length - 1; i++) {
      indicesList.push(a, face[i] ?? 0, face[i + 1] ?? 0);
    }
  }

  return computeSculptCreaseNormals(state.positions, new Uint32Array(indicesList), {
    creaseDeg: options.creaseDeg ?? 42,
    uvMode: options.uvMode ?? 'box',
    materialIds: triMatIds,
    defaultMaterialId: defMat,
  });
}
