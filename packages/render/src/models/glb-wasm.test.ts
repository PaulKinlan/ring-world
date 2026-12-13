import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUDGETS, MODEL_VERTEX_LAYOUT } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { readModelGlb, readModelGlbWithLayout } from './glb.ts';
import { decodeRuntimeGlb } from './glb-decoder.ts';
import { GLB_WASM_BASE64 } from './glb-wasm/bytes.ts';
import {
  decodeGlbWasmBase64,
  disposeGlbWasmInstance,
  GLB_WASM_MAX_DEINTERLEAVE_VERTS,
  isGlbWasmSupported,
  scanTightGlbPositionBounds,
  setGlbWasmDisabled,
  unpackInterleavedGlbVertices,
  verifyGlbIndicesRange,
} from './glb-wasm.ts';

function collectGlbFiles(rootDir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(rootDir).sort()) {
    const full = join(rootDir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectGlbFiles(full));
    } else if (name.endsWith('.glb')) {
      out.push(full);
    }
  }
  return out;
}

function buildInterleavedGlb(
  vertexCount: number,
  fillVertex: (i: number) => {
    pos: [number, number, number];
    nrm: [number, number];
    uv: [number, number];
    msk: [number, number, number, number];
  },
  indices: Uint16Array | Uint32Array,
): ArrayBuffer {
  const stride = MODEL_VERTEX_LAYOUT.strideBytes;
  const vBytes = new Uint8Array(vertexCount * stride);
  const vDv = new DataView(vBytes.buffer);
  for (let i = 0; i < vertexCount; i++) {
    const base = i * stride;
    const v = fillVertex(i);
    vDv.setFloat32(base, v.pos[0], true);
    vDv.setFloat32(base + 4, v.pos[1], true);
    vDv.setFloat32(base + 8, v.pos[2], true);
    vDv.setInt16(base + 12, v.nrm[0], true);
    vDv.setInt16(base + 14, v.nrm[1], true);
    vDv.setUint16(base + 16, v.uv[0], true);
    vDv.setUint16(base + 18, v.uv[1], true);
    vBytes[base + 20] = v.msk[0];
    vBytes[base + 21] = v.msk[1];
    vBytes[base + 22] = v.msk[2];
    vBytes[base + 23] = v.msk[3];
  }
  const idxBytes = new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength);
  const align4 = (n: number): number => (n + 3) & ~3;
  const binLen = align4(vBytes.byteLength + idxBytes.byteLength);
  const bin = new Uint8Array(binLen);
  bin.set(vBytes, 0);
  const iOff = align4(vBytes.byteLength);
  bin.set(idxBytes, iOff);

  const doc = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: binLen }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: vBytes.byteLength, byteStride: stride },
      { buffer: 0, byteOffset: iOff, byteLength: idxBytes.byteLength },
    ],
    accessors: [
      { bufferView: 0, byteOffset: 0, componentType: 5126, count: vertexCount, type: 'VEC3' },
      {
        bufferView: 0,
        byteOffset: 12,
        componentType: 5122,
        normalized: true,
        count: vertexCount,
        type: 'VEC2',
      },
      {
        bufferView: 0,
        byteOffset: 16,
        componentType: 5123,
        normalized: true,
        count: vertexCount,
        type: 'VEC2',
      },
      {
        bufferView: 0,
        byteOffset: 20,
        componentType: 5121,
        normalized: true,
        count: vertexCount,
        type: 'VEC4',
      },
      {
        bufferView: 1,
        componentType: indices instanceof Uint32Array ? 5125 : 5123,
        count: indices.length,
        type: 'SCALAR',
      },
    ],
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: 0, _NORMAL_OCT: 1, TEXCOORD_0: 2, _MASKS: 3 },
            indices: 4,
            mode: 4,
          },
        ],
      },
    ],
  };

  const jsonRaw = new TextEncoder().encode(JSON.stringify(doc));
  const jsonLen = align4(jsonRaw.byteLength);
  const total = 12 + 8 + jsonLen + 8 + binLen;
  const buf = new ArrayBuffer(total);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  u8.set(jsonRaw, 20);
  for (let i = jsonRaw.byteLength; i < jsonLen; i++) u8[20 + i] = 0x20;
  const binHdr = 20 + jsonLen;
  dv.setUint32(binHdr, binLen, true);
  dv.setUint32(binHdr + 4, 0x004e4942, true);
  u8.set(bin, binHdr + 8);
  return buf;
}

describe('render-models GLB WAT/WASM kernel (#1963)', () => {
  it('stays <= 4,096 B with zero external imports and activates synchronously', () => {
    const raw = decodeGlbWasmBase64(GLB_WASM_BASE64);
    expect(raw.byteLength).toBeLessThanOrEqual(4096);
    const mod = new WebAssembly.Module(raw);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    expect(isGlbWasmSupported()).toBe(true);
  });

  it('matches TS fallback across every committed assets/models/*.glb asset', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const modelsRoot = resolve(here, '../../../../assets/models');
    const files = collectGlbFiles(modelsRoot);
    expect(files.length).toBeGreaterThanOrEqual(9);

    try {
      for (const file of files) {
        const nodeBuf = readFileSync(file);
        const ab = nodeBuf.buffer.slice(
          nodeBuf.byteOffset,
          nodeBuf.byteOffset + nodeBuf.byteLength,
        );

        setGlbWasmDisabled(false);
        const wasmOut = decodeRuntimeGlb(ab);

        setGlbWasmDisabled(true);
        const tsOut = decodeRuntimeGlb(ab);

        expect(wasmOut.model.positions).toEqual(tsOut.model.positions);
        expect(wasmOut.model.normalsOct).toEqual(tsOut.model.normalsOct);
        expect(wasmOut.model.uvs).toEqual(tsOut.model.uvs);
        expect(wasmOut.model.masks).toEqual(tsOut.model.masks);
        expect(wasmOut.model.indices).toEqual(tsOut.model.indices);
        expect(wasmOut.model.lods).toEqual(tsOut.model.lods);
        expect(wasmOut.model.boundsM.min).toEqual(tsOut.model.boundsM.min);
        expect(wasmOut.model.boundsM.max).toEqual(tsOut.model.boundsM.max);
        expect(
          Math.abs(wasmOut.model.boundsM.radius - tsOut.model.boundsM.radius),
        ).toBeLessThanOrEqual(1e-5);
        expect(wasmOut.interleavedVertexBytes?.byteLength).toBe(
          tsOut.interleavedVertexBytes?.byteLength,
        );
      }
    } finally {
      setGlbWasmDisabled(false);
    }
  });

  it('handles multi-chunk (>16,384 vertex) interleaved decoding, chunk errors, and index bounds parity', () => {
    const vertexCount = GLB_WASM_MAX_DEINTERLEAVE_VERTS + 617;
    const bytes = buildInterleavedGlb(
      vertexCount,
      (i) => ({
        pos: [
          i === vertexCount - 1 ? 12.5 : ((i % 97) - 48) * 0.25,
          ((i % 53) - 26) * 0.5,
          i === 0 ? -9.25 : ((i % 71) - 35) * 0.2,
        ],
        nrm: [(i * 13) % 32767, -((i * 7) % 32767)],
        uv: [(i * 19) & 0xffff, (i * 37) & 0xffff],
        msk: [i & 255, (i >> 1) & 255, (i >> 2) & 255, (i >> 3) & 255],
      }),
      new Uint32Array([0, 1, 2, 1000, GLB_WASM_MAX_DEINTERLEAVE_VERTS, vertexCount - 1]),
    );

    try {
      setGlbWasmDisabled(false);
      const wasmModel = readModelGlb(bytes);
      setGlbWasmDisabled(true);
      const tsModel = readModelGlb(bytes);

      expect(wasmModel.positions).toEqual(tsModel.positions);
      expect(wasmModel.normalsOct).toEqual(tsModel.normalsOct);
      expect(wasmModel.uvs).toEqual(tsModel.uvs);
      expect(wasmModel.masks).toEqual(tsModel.masks);
      expect(wasmModel.boundsM.min).toEqual(tsModel.boundsM.min);
      expect(wasmModel.boundsM.max).toEqual(tsModel.boundsM.max);
      expect(Math.abs(wasmModel.boundsM.radius - tsModel.boundsM.radius)).toBeLessThanOrEqual(1e-5);

      setGlbWasmDisabled(false);
      // Error in second interleaved chunk reports exact global vertex index.
      const badChunkVertex = GLB_WASM_MAX_DEINTERLEAVE_VERTS + 111;
      const badGlb = buildInterleavedGlb(
        vertexCount,
        (i) => ({
          pos: [i === badChunkVertex ? Number.POSITIVE_INFINITY : 1, 2, 3],
          nrm: [0, 0],
          uv: [0, 0],
          msk: [0, 0, 0, 0],
        }),
        new Uint32Array([0, 1, 2]),
      );
      expect(() => readModelGlb(badGlb)).toThrow(
        `non-finite vertex position at vertex ${badChunkVertex}`,
      );

      // Tight planar NaN/Inf + odd/even/tail Uint16 and Uint32 index failures.
      expect(() =>
        scanTightGlbPositionBounds(new Float32Array([0, 0, 0, 1, Number.NaN, 2])),
      ).toThrow('non-finite vertex position at vertex 1');
      expect(() => verifyGlbIndicesRange(new Uint16Array([0, 2, 1, 9, 0]), 3)).toThrow(
        'vertex index 9 out of range (vertexCount=3)',
      );
      expect(() => verifyGlbIndicesRange(new Uint16Array([0, 2, 5]), 3)).toThrow(
        'vertex index 5 out of range (vertexCount=3)',
      );
      expect(() => verifyGlbIndicesRange(new Uint32Array([0, 2, 7]), 3)).toThrow(
        'vertex index 7 out of range (vertexCount=3)',
      );

      // Fallback buffer paths stay intact even when output arrays are separately backed.
      const separatePos = new Float32Array(3);
      const separateNrm = new Int16Array(2);
      const separateUv = new Uint16Array(2);
      const separateMsk = new Uint8Array(4);
      const stride = MODEL_VERTEX_LAYOUT.strideBytes;
      const tiny = new ArrayBuffer(stride);
      new DataView(tiny).setFloat32(0, -1, true);
      new DataView(tiny).setFloat32(4, 2, true);
      new DataView(tiny).setFloat32(8, -2, true);
      const tinyBounds = unpackInterleavedGlbVertices(
        tiny,
        0,
        1,
        separatePos,
        separateNrm,
        separateUv,
        separateMsk,
      );
      expect(tinyBounds.radius).toBeCloseTo(3, 6);
    } finally {
      setGlbWasmDisabled(false);
    }
  });

  it('stays comfortably within Rule-9 10x modelLoadMs budget on real production .glb assets', async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const plinthPath = resolve(
      here,
      '../../../../assets/models/ruin/plinth-1/plinth-1.dd1ddf4e.glb',
    );
    const nodeBuf = readFileSync(plinthPath);
    const bytes = nodeBuf.buffer.slice(nodeBuf.byteOffset, nodeBuf.byteOffset + nodeBuf.byteLength);

    const m = await measureBudget(() => {
      const { model } = readModelGlbWithLayout(bytes);
      expect(model.positions.length / 3).toBe(9882);
    });
    console.info(
      `[render-models-glb-wasm] plinth-1 decode: raw=${m.ms.toFixed(3)} ms, norm=${m.normalisedMs.toFixed(3)} ms (runner=${m.runnerFactor.toFixed(2)}x, 10xLimit=${(BUDGETS.modelLoadMs * 10).toFixed(1)} ms)`,
    );
    // Real budget: BUDGETS.modelLoadMs = 8 ms; CI limit: 10x calibrated (Rule 9).
    expect(m.normalisedMs).toBeLessThan(BUDGETS.modelLoadMs * 10);
  });

  it('disposes 16-page linear memory without losing support and matches bit-for-bit after re-instantiation', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const plinthPath = resolve(
      here,
      '../../../../assets/models/ruin/plinth-1/plinth-1.dd1ddf4e.glb',
    );
    const nodeBuf = readFileSync(plinthPath);
    const bytes = nodeBuf.buffer.slice(nodeBuf.byteOffset, nodeBuf.byteOffset + nodeBuf.byteLength);

    const first = readModelGlbWithLayout(bytes);
    disposeGlbWasmInstance();
    expect(isGlbWasmSupported()).toBe(true);

    const second = readModelGlbWithLayout(bytes);
    expect(second.model.positions).toEqual(first.model.positions);
    expect(second.model.normalsOct).toEqual(first.model.normalsOct);
    expect(second.model.uvs).toEqual(first.model.uvs);
    expect(second.model.masks).toEqual(first.model.masks);
  });
});
