// Loop triangle subdivision surface evaluator with boundary & semi-sharp crease rules
// (`v128` SIMD + bit-equivalent TS parity).
import type { SourceMesh } from '@arcward/core';
import {
  buildCreaseMap,
  buildVertRules,
  makeEdgeKey,
  nextLevelWeight,
  packVec3ToVec4,
} from './subd-shared.ts';
import type { SubdivideOptions, TriCage } from './types.ts';
import { computeSculptCreaseNormals } from './uv-normals-glb.ts';
import {
  align16,
  ensureSculptWasmBytes,
  getSubdTaubinWasm,
  SUBD_TAUBIN_MAX_BYTES,
} from './wasm/runtime.ts';

const LOOP_BETA_LUT_LEN = 32;
const LOOP_BETA_LUT = (() => {
  const lut = new Float32Array(LOOP_BETA_LUT_LEN);
  for (let n = 1; n < LOOP_BETA_LUT_LEN; n++) {
    if (n === 3) {
      lut[n] = 3 / 16;
    } else {
      const c = 3 / 8 + 0.25 * Math.cos((Math.PI * 2) / n);
      lut[n] = (5 / 8 - c * c) / n;
    }
  }
  return lut;
})();

function loopPointsTs(
  vertCount: number,
  edgeCount: number,
  pos3: Float32Array,
  edgeIdx: Int32Array,
  edgeSharp: Float32Array,
  nbrOff: Int32Array,
  nbrAdj: Int32Array,
  ruleBytes: Int32Array,
  ruleBlend: Float32Array,
): { edgePts3: Float32Array; vertPts3: Float32Array } {
  const edgePts3 = new Float32Array(edgeCount * 3);
  for (let e = 0; e < edgeCount; e++) {
    const eo = e * 4;
    const v0 = (edgeIdx[eo] ?? 0) * 3;
    const v1 = (edgeIdx[eo + 1] ?? 0) * 3;
    const opp0 = (edgeIdx[eo + 2] ?? 0) * 3;
    const opp1Raw = edgeIdx[eo + 3] ?? -1;
    const sharpX = ((pos3[v0] ?? 0) + (pos3[v1] ?? 0)) * 0.5;
    const sharpY = ((pos3[v0 + 1] ?? 0) + (pos3[v1 + 1] ?? 0)) * 0.5;
    const sharpZ = ((pos3[v0 + 2] ?? 0) + (pos3[v1 + 2] ?? 0)) * 0.5;
    const w = edgeSharp[e] ?? 0;

    if (opp1Raw < 0 || w >= 1) {
      edgePts3[e * 3] = sharpX;
      edgePts3[e * 3 + 1] = sharpY;
      edgePts3[e * 3 + 2] = sharpZ;
    } else {
      const opp1 = opp1Raw * 3;
      const smX =
        ((pos3[v0] ?? 0) + (pos3[v1] ?? 0)) * 0.375 +
        ((pos3[opp0] ?? 0) + (pos3[opp1] ?? 0)) * 0.125;
      const smY =
        ((pos3[v0 + 1] ?? 0) + (pos3[v1 + 1] ?? 0)) * 0.375 +
        ((pos3[opp0 + 1] ?? 0) + (pos3[opp1 + 1] ?? 0)) * 0.125;
      const smZ =
        ((pos3[v0 + 2] ?? 0) + (pos3[v1 + 2] ?? 0)) * 0.375 +
        ((pos3[opp0 + 2] ?? 0) + (pos3[opp1 + 2] ?? 0)) * 0.125;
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

    const start = nbrOff[v] ?? 0;
    const end = nbrOff[v + 1] ?? 0;
    const n = end - start;
    let smX = vx;
    let smY = vy;
    let smZ = vz;
    if (n > 2) {
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let p = start; p < end; p++) {
        const np = (nbrAdj[p] ?? 0) * 3;
        sx += pos3[np] ?? 0;
        sy += pos3[np + 1] ?? 0;
        sz += pos3[np + 2] ?? 0;
      }
      const beta = LOOP_BETA_LUT[Math.min(n, LOOP_BETA_LUT_LEN - 1)] ?? 0;
      const selfW = 1 - n * beta;
      smX = selfW * vx + beta * sx;
      smY = selfW * vy + beta * sy;
      smZ = selfW * vz + beta * sz;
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

  return { edgePts3, vertPts3 };
}

function loopStep(
  positions: Float32Array,
  indices: Uint32Array,
  creases: Map<number, number>,
  useWasm: boolean,
): { positions: Float32Array; indices: Uint32Array; creases: Map<number, number> } {
  const vertCount = Math.floor(positions.length / 3);
  const triCount = Math.floor(indices.length / 3);

  const edgeMap = new Map<number, number>();
  const edgePairs: [number, number][] = [];
  const edgeOpp0: number[] = [];
  const edgeOpp1: number[] = [];
  const nbrSets: number[][] = Array.from({ length: vertCount }, () => []);

  for (let ti = 0; ti < triCount; ti++) {
    const o = ti * 3;
    const tri = [indices[o] ?? 0, indices[o + 1] ?? 0, indices[o + 2] ?? 0] as const;
    for (let i = 0; i < 3; i++) {
      const a = tri[i] ?? 0;
      const b = tri[(i + 1) % 3] ?? 0;
      const opp = tri[(i + 2) % 3] ?? 0;
      const key = makeEdgeKey(a, b);
      let eIdx = edgeMap.get(key);
      if (eIdx === undefined) {
        eIdx = edgePairs.length;
        edgeMap.set(key, eIdx);
        edgePairs.push(a < b ? [a, b] : [b, a]);
        edgeOpp0.push(opp);
        edgeOpp1.push(-1);
        nbrSets[a]?.push(b);
        nbrSets[b]?.push(a);
      } else {
        edgeOpp1[eIdx] = opp;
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
    const o1 = edgeOpp1[e] ?? -1;
    edgeIdx[eo] = pair[0];
    edgeIdx[eo + 1] = pair[1];
    edgeIdx[eo + 2] = edgeOpp0[e] ?? 0;
    edgeIdx[eo + 3] = o1;
    const w = creases.get(makeEdgeKey(pair[0], pair[1])) ?? 0;
    edgeRawWeight[e] = w;
    edgeBoundary[e] = o1 < 0 ? 1 : 0;
    edgeSharp[e] = o1 < 0 ? 1 : Math.min(1, Math.max(0, w));
  }

  const nbrOff = new Int32Array(vertCount + 1);
  let totalNbr = 0;
  for (let v = 0; v < vertCount; v++) {
    nbrOff[v] = totalNbr;
    totalNbr += nbrSets[v]?.length ?? 0;
  }
  nbrOff[vertCount] = totalNbr;
  const nbrAdj = new Int32Array(totalNbr);
  let nCur = 0;
  for (let v = 0; v < vertCount; v++) {
    for (const nbr of nbrSets[v] ?? []) nbrAdj[nCur++] = nbr;
  }

  const { ruleBytes, ruleBlend } = buildVertRules(vertCount, edgePairs, edgeSharp, edgeBoundary);

  let edgePts3: Float32Array | null = null;
  let vertPts3: Float32Array | null = null;

  if (useWasm) {
    const wasm = getSubdTaubinWasm();
    if (wasm) {
      let cur = 0;
      const posPtr = cur;
      cur = align16(posPtr + vertCount * 16);
      const eIdxPtr = cur;
      cur = align16(eIdxPtr + edgeIdx.byteLength);
      const eSharpPtr = cur;
      cur = align16(eSharpPtr + edgeSharp.byteLength);
      const nOffPtr = cur;
      cur = align16(nOffPtr + nbrOff.byteLength);
      const nAdjPtr = cur;
      cur = align16(nAdjPtr + nbrAdj.byteLength);
      const vRulePtr = cur;
      cur = align16(vRulePtr + ruleBytes.byteLength);
      const lutPtr = cur;
      cur = align16(lutPtr + LOOP_BETA_LUT.byteLength);
      const outEdgePtr = cur;
      cur = align16(outEdgePtr + edgeCount * 16);
      const outVertPtr = cur;
      const totalBytes = align16(outVertPtr + vertCount * 16);

      if (ensureSculptWasmBytes(wasm.memory, totalBytes, SUBD_TAUBIN_MAX_BYTES)) {
        const buf = wasm.memory.buffer;
        const f32 = new Float32Array(buf);
        const i32 = new Int32Array(buf);
        f32.set(packVec3ToVec4(positions, vertCount), posPtr >>> 2);
        i32.set(edgeIdx, eIdxPtr >>> 2);
        f32.set(edgeSharp, eSharpPtr >>> 2);
        i32.set(nbrOff, nOffPtr >>> 2);
        i32.set(nbrAdj, nAdjPtr >>> 2);
        i32.set(ruleBytes, vRulePtr >>> 2);
        f32.set(LOOP_BETA_LUT, lutPtr >>> 2);

        wasm.loop_edge_points_simd(edgeCount, posPtr, eIdxPtr, eSharpPtr, outEdgePtr);
        wasm.loop_vert_points_simd(
          vertCount,
          posPtr,
          nOffPtr,
          nAdjPtr,
          vRulePtr,
          lutPtr,
          LOOP_BETA_LUT_LEN,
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
        edgePts3 = readVec3(outEdgePtr, edgeCount);
      }
    }
  }

  if (!edgePts3 || !vertPts3) {
    const ts = loopPointsTs(
      vertCount,
      edgeCount,
      positions,
      edgeIdx,
      edgeSharp,
      nbrOff,
      nbrAdj,
      ruleBytes,
      ruleBlend,
    );
    edgePts3 = ts.edgePts3;
    vertPts3 = ts.vertPts3;
  }

  const nextPos = new Float32Array((vertCount + edgeCount) * 3);
  nextPos.set(vertPts3, 0);
  nextPos.set(edgePts3, vertCount * 3);

  const nextIndices = new Uint32Array(triCount * 12);
  let wIdx = 0;
  for (let ti = 0; ti < triCount; ti++) {
    const o = ti * 3;
    const a = indices[o] ?? 0;
    const b = indices[o + 1] ?? 0;
    const c = indices[o + 2] ?? 0;
    const ab = vertCount + (edgeMap.get(makeEdgeKey(a, b)) ?? 0);
    const bc = vertCount + (edgeMap.get(makeEdgeKey(b, c)) ?? 0);
    const ca = vertCount + (edgeMap.get(makeEdgeKey(c, a)) ?? 0);
    nextIndices[wIdx++] = a;
    nextIndices[wIdx++] = ab;
    nextIndices[wIdx++] = ca;
    nextIndices[wIdx++] = ab;
    nextIndices[wIdx++] = b;
    nextIndices[wIdx++] = bc;
    nextIndices[wIdx++] = ca;
    nextIndices[wIdx++] = bc;
    nextIndices[wIdx++] = c;
    nextIndices[wIdx++] = ab;
    nextIndices[wIdx++] = bc;
    nextIndices[wIdx++] = ca;
  }

  const nextCreases = new Map<number, number>();
  for (let e = 0; e < edgeCount; e++) {
    const w = nextLevelWeight(edgeRawWeight[e] ?? 0);
    if (w <= 0) continue;
    const pair = edgePairs[e] as [number, number];
    const ePt = vertCount + e;
    nextCreases.set(makeEdgeKey(pair[0], ePt), w);
    nextCreases.set(makeEdgeKey(ePt, pair[1]), w);
  }

  return { positions: nextPos, indices: nextIndices, creases: nextCreases };
}

/** Subdivides a triangle control cage using Loop subdivision with boundary & crease rules. */
export function subdivideLoop(cage: TriCage, options: SubdivideOptions = {}): SourceMesh {
  const levels = Math.max(0, Math.floor(options.levels ?? 1));
  const useWasm = options.useWasm ?? true;
  const defMat = Math.max(0, Math.min(7, Math.floor(options.materialId ?? 0)));

  let positions: Float32Array<ArrayBufferLike> = new Float32Array(cage.positions);
  let indices: Uint32Array<ArrayBufferLike> = new Uint32Array(cage.indices);
  let creases = buildCreaseMap(cage.creases);

  for (let lv = 0; lv < levels; lv++) {
    const step = loopStep(positions, indices, creases, useWasm);
    positions = step.positions;
    indices = step.indices;
    creases = step.creases;
  }

  return computeSculptCreaseNormals(positions, indices, {
    creaseDeg: options.creaseDeg ?? 42,
    uvMode: options.uvMode ?? 'box',
    defaultMaterialId: defMat,
  });
}
