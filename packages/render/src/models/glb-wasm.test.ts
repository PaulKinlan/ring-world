import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUDGETS, MODEL_VERTEX_LAYOUT } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import { readModelGlb } from './glb.ts';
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

function readWasmU8(bytes: Uint8Array, st: { pos: number }): number {
  const b = bytes[st.pos];
  if (b === undefined) throw new Error(`Unexpected WASM EOF at ${st.pos}`);
  st.pos++;
  return b;
}

function readWasmU32(bytes: Uint8Array, st: { pos: number }): number {
  let val = 0;
  let shift = 0;
  for (;;) {
    const b = readWasmU8(bytes, st);
    val |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return val >>> 0;
    shift += 7;
  }
}

function skipWasmSignedLeb(bytes: Uint8Array, st: { pos: number }): void {
  while ((readWasmU8(bytes, st) & 0x80) !== 0) {}
}

function assertBoundedMemoryAndFixedWidthSimd(
  bytes: Uint8Array,
  expectedPages: number,
): { simdCount: number; codeBodies: number } {
  const st = { pos: 8 };
  let memChecked = false;
  let simdCount = 0;
  let codeBodies = 0;
  const skipMemArg = () => {
    readWasmU32(bytes, st);
    readWasmU32(bytes, st);
  };
  while (st.pos < bytes.byteLength) {
    const id = readWasmU8(bytes, st);
    const size = readWasmU32(bytes, st);
    const secEnd = st.pos + size;
    if (id === 5) {
      expect(readWasmU32(bytes, st)).toBe(1);
      const flags = readWasmU32(bytes, st);
      const min = readWasmU32(bytes, st);
      const max = (flags & 1) !== 0 ? readWasmU32(bytes, st) : undefined;
      expect(flags & 1).toBe(1);
      expect(min).toBe(expectedPages);
      expect(max).toBe(expectedPages);
      memChecked = true;
    } else if (id === 10) {
      const funcCount = readWasmU32(bytes, st);
      for (let f = 0; f < funcCount; f++) {
        const bodySize = readWasmU32(bytes, st);
        const bodyEnd = st.pos + bodySize;
        const localDecls = readWasmU32(bytes, st);
        for (let d = 0; d < localDecls; d++) {
          readWasmU32(bytes, st);
          readWasmU8(bytes, st);
        }
        while (st.pos < bodyEnd) {
          const op = readWasmU8(bytes, st);
          if (op === 0x02 || op === 0x03 || op === 0x04) {
            const first = bytes[st.pos];
            if (first !== undefined && (first === 0x40 || (first >= 0x70 && first <= 0x7f))) {
              st.pos++;
            } else {
              skipWasmSignedLeb(bytes, st);
            }
          } else if (op === 0x0c || op === 0x0d || op === 0x10 || (op >= 0x20 && op <= 0x24)) {
            readWasmU32(bytes, st);
          } else if (op === 0x0e) {
            const count = readWasmU32(bytes, st);
            for (let k = 0; k <= count; k++) readWasmU32(bytes, st);
          } else if (op === 0x11) {
            readWasmU32(bytes, st);
            readWasmU32(bytes, st);
          } else if (op >= 0x28 && op <= 0x3e) {
            skipMemArg();
          } else if (op === 0x3f || op === 0x40) {
            readWasmU8(bytes, st);
          } else if (op === 0x41 || op === 0x42) {
            skipWasmSignedLeb(bytes, st);
          } else if (op === 0x43) {
            st.pos += 4;
          } else if (op === 0x44) {
            st.pos += 8;
          } else if (op === 0xfc) {
            const sub = readWasmU32(bytes, st);
            if (sub === 8 || sub === 12 || sub === 14) {
              readWasmU32(bytes, st);
              readWasmU8(bytes, st);
            } else if (sub === 10) {
              st.pos += 2;
            } else if (sub === 11) {
              st.pos += 1;
            } else if (sub === 9 || sub === 13) {
              readWasmU32(bytes, st);
            }
          } else if (op === 0xfd) {
            const sub = readWasmU32(bytes, st);
            expect(sub).toBeLessThan(0x100);
            simdCount++;
            if (sub <= 11 || sub === 92 || sub === 93) skipMemArg();
            else if (sub >= 84 && sub <= 91) {
              skipMemArg();
              st.pos++;
            } else if (sub === 12 || sub === 13) st.pos += 16;
            else if (sub >= 21 && sub <= 34) st.pos += 1;
          }
        }
        expect(st.pos).toBe(bodyEnd);
        codeBodies++;
      }
    }
    st.pos = secEnd;
  }
  expect(memChecked).toBe(true);
  return { simdCount, codeBodies };
}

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
  it('stays <= 4,096 B, bounded memory, fixed-width SIMD only, zero imports, and activates synchronously', () => {
    const raw = decodeGlbWasmBase64(GLB_WASM_BASE64);
    expect(raw.byteLength).toBeLessThanOrEqual(4096);
    const wasmStats = assertBoundedMemoryAndFixedWidthSimd(raw, 16);
    expect(wasmStats.simdCount).toBeGreaterThan(0);
    expect(wasmStats.codeBodies).toBeGreaterThan(0);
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
    const modelsDir = resolve(here, '../../../../assets/models');
    const manifest = JSON.parse(readFileSync(join(modelsDir, 'manifest.json'), 'utf8')) as {
      models: Array<{ id: string; file: string; vertexCount: number }>;
    };
    const plinthEntry = manifest.models.find((m) => m.id === 'ruin/plinth-1');
    if (!plinthEntry) throw new Error('missing ruin/plinth-1 in assets/models/manifest.json');
    const plinthPath = resolve(modelsDir, plinthEntry.file);
    const nodeBuf = readFileSync(plinthPath);
    const bytes = nodeBuf.buffer.slice(nodeBuf.byteOffset, nodeBuf.byteOffset + nodeBuf.byteLength);

    const m = await measureBudget(() => {
      const { model } = decodeRuntimeGlb(bytes);
      expect(model.positions.length / 3).toBe(plinthEntry.vertexCount);
    });
    console.info(
      `[render-models-glb-wasm] plinth-1 decode: raw=${m.ms.toFixed(3)} ms, norm=${m.normalisedMs.toFixed(3)} ms (runner=${m.runnerFactor.toFixed(2)}x, 10xLimit=${(BUDGETS.modelLoadMs * 10).toFixed(1)} ms)`,
    );
    // Real budget: BUDGETS.modelLoadMs = 8 ms; CI limit: 10x calibrated (Rule 9).
    expect(m.normalisedMs).toBeLessThan(BUDGETS.modelLoadMs * 10);
  });

  it('disposes 16-page linear memory without losing support and matches bit-for-bit after re-instantiation', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const modelsDir = resolve(here, '../../../../assets/models');
    const manifest = JSON.parse(readFileSync(join(modelsDir, 'manifest.json'), 'utf8')) as {
      models: Array<{ id: string; file: string }>;
    };
    const plinthEntry = manifest.models.find((m) => m.id === 'ruin/plinth-1');
    if (!plinthEntry) throw new Error('missing ruin/plinth-1 in assets/models/manifest.json');
    const plinthPath = resolve(modelsDir, plinthEntry.file);
    const nodeBuf = readFileSync(plinthPath);
    const bytes = nodeBuf.buffer.slice(nodeBuf.byteOffset, nodeBuf.byteOffset + nodeBuf.byteLength);

    const first = decodeRuntimeGlb(bytes);
    disposeGlbWasmInstance();
    expect(isGlbWasmSupported()).toBe(true);

    const second = decodeRuntimeGlb(bytes);
    expect(second.model.positions).toEqual(first.model.positions);
    expect(second.model.normalsOct).toEqual(first.model.normalsOct);
    expect(second.model.uvs).toEqual(first.model.uvs);
    expect(second.model.masks).toEqual(first.model.masks);
  });

  it('degrades cleanly to TS fallback when WebAssembly.Module throws CompileError (no v128 SIMD)', async () => {
    vi.resetModules();
    const RealWebAssembly = globalThis.WebAssembly;
    const FailingModule = () => {
      throw new RealWebAssembly.CompileError('v128 SIMD unsupported');
    };
    vi.stubGlobal('WebAssembly', {
      ...RealWebAssembly,
      Module: FailingModule,
    });
    try {
      const mod = await import('./glb-wasm.ts');
      const dec = await import('./glb-decoder.ts');
      expect(mod.isGlbWasmSupported()).toBe(false);

      const bytes = buildInterleavedGlb(
        4,
        (i) => ({ pos: [i, 1, 2], nrm: [100, -100], uv: [0, 1], msk: [1, 2, 3, 4] }),
        new Uint16Array([0, 1, 2, 0, 2, 3]),
      );
      const out = dec.decodeRuntimeGlb(bytes);
      expect(out.model.positions).toEqual(new Float32Array([0, 1, 2, 1, 1, 2, 2, 1, 2, 3, 1, 2]));
      expect(out.model.boundsM.min).toEqual([0, 1, 2]);
      expect(out.model.boundsM.max).toEqual([3, 1, 2]);
      expect(mod.scanTightGlbPositionBounds(out.model.positions).min).toEqual([0, 1, 2]);
      expect(() => mod.verifyGlbIndicesRange(new Uint16Array([0, 1, 5]), 4)).toThrow(
        'vertex index 5 out of range (vertexCount=4)',
      );
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });
});
