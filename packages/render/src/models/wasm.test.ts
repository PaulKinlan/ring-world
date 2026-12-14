// Pure-Node contract, differential parity, edge-case & Rule-9 budget tests for
// `packages/render/src/models/wasm.ts` and `cull-pack-kernel.wat` (`#1876`).
// Zero raw `performance.now()` calls and zero `wat2wasm` subprocess invocations.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  type DecodedModel,
  emptyViewState,
  MODEL_INSTANCE_FIELD as F,
  FRAME_UNIFORMS_BYTES,
  MODEL_INSTANCE_STRIDE,
  type RingSpec,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { skyPresetById } from '../sky/presets.ts';
import { ModelPass, type ModelSource } from './pass.ts';
import { MODELS_CULL_PACK_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeModelsWasmBase64,
  getModelsCullPackWasmKernel,
  MODELS_WASM_MAX_INSTANCES,
  MODELS_WASM_MEMORY_PAGES,
  setModelsCullPackWasmFallbackForTesting,
} from './wasm.ts';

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

const WASM_PATH = resolve(import.meta.dirname, './wasm/cull-pack-kernel.wasm');
const RING: RingSpec = skyPresetById('tuned').spec;

function makeModelWithRadius(radius: number): DecodedModel {
  return {
    positions: new Float32Array([0, 0, 0, radius, 0, 0, 0, radius, 0]),
    normalsOct: new Int16Array([0, 0, 0, 0, 0, 0]),
    uvs: new Uint16Array([0, 0, 0, 0, 0, 0]),
    masks: new Uint8Array(12),
    indices: new Uint16Array([0, 1, 2]),
    lods: [
      { firstIndex: 0, indexCount: 3 },
      { firstIndex: 0, indexCount: 3 },
      { firstIndex: 0, indexCount: 3 },
    ],
    boundsM: { min: [0, 0, 0], max: [radius, radius, 0], radius },
  };
}

function makeTestGpu() {
  const writes: Array<{ label: string; f32: Float32Array }> = [];
  const draws: Array<{
    indexCount: number;
    instanceCount: number;
    firstIndex: number;
    firstInstance: number;
  }> = [];

  const device = {
    createBuffer: (desc: GPUBufferDescriptor) =>
      ({
        label: desc.label ?? '',
        size: desc.size,
        destroy: () => {},
      }) as unknown as GPUBuffer,
    createTexture: (desc: GPUTextureDescriptor) =>
      ({
        label: desc.label ?? '',
        createView: () => ({ label: `${desc.label ?? ''}.view` }) as unknown as GPUTextureView,
        destroy: () => {},
      }) as unknown as GPUTexture,
    createSampler: () => ({}) as unknown as GPUSampler,
    createShaderModule: () => ({}) as unknown as GPUShaderModule,
    createBindGroupLayout: () => ({}) as unknown as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as unknown as GPUPipelineLayout,
    createBindGroup: () => ({}) as unknown as GPUBindGroup,
    createRenderPipelineAsync: () => Promise.resolve({} as GPURenderPipeline),
    queue: {
      writeBuffer: (
        buf: GPUBuffer,
        _offset: number,
        data: ArrayBufferLike | ArrayBufferView,
        dataOffset = 0,
        size?: number,
      ) => {
        if (buf.label !== 'models.instances') return;
        const view = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset + dataOffset, size ?? data.byteLength)
          : new Uint8Array(data, dataOffset, size);
        const copy = new Uint8Array(view.byteLength);
        copy.set(view);
        writes.push({
          label: buf.label ?? '',
          f32: new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4)),
        });
      },
      writeTexture: () => {},
      submit: () => {},
    },
  } as unknown as GPUDevice;

  const encoder = {
    beginRenderPass: () =>
      ({
        setPipeline() {},
        setBindGroup() {},
        setVertexBuffer() {},
        setIndexBuffer() {},
        drawIndexed(
          indexCount: number,
          instanceCount = 1,
          firstIndex = 0,
          _baseVertex = 0,
          firstInstance = 0,
        ) {
          draws.push({ indexCount, instanceCount, firstIndex, firstInstance });
        },
        end() {},
      }) as unknown as GPURenderPassEncoder,
  } as unknown as GPUCommandEncoder;

  const frameUniforms = {
    label: 'frameUniforms',
    size: FRAME_UNIFORMS_BYTES,
    destroy: () => {},
  } as unknown as GPUBuffer;
  const colorView = { label: 'scene.color' } as unknown as GPUTextureView;
  const depthView = { label: 'scene.depth' } as unknown as GPUTextureView;

  const makeCtx = (
    frameSeq: number,
    viewOverrides: Partial<ReturnType<typeof emptyViewState>> = {},
    dims?: { width?: number; height?: number },
  ): HifiFrameContext => ({
    device,
    encoder,
    colorView,
    depthView,
    frameUniforms,
    ring: RING,
    view: { ...emptyViewState(), yaw: 0, pitch: 0, fovRad: 1.0, h: 10, ...viewOverrides },
    origin: { absS: 0, u: 0, h: 10 },
    width: dims?.width ?? 1440,
    height: dims?.height ?? 900,
    timeS: frameSeq,
    quality: 'high',
    frameSeq,
    prepassRan: false,
  });

  return { device, writes, draws, makeCtx };
}

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function buildRandomInstances(count: number, seed: number, maxModelId: number): Float32Array {
  const rand = lcg(seed);
  const packed = new Float32Array(count * MODEL_INSTANCE_STRIDE);
  for (let i = 0; i < count; i++) {
    const o = i * MODEL_INSTANCE_STRIDE;
    const mode = i % 11;
    let x = (rand() - 0.35) * 400;
    let y = (rand() - 0.5) * 320;
    let z = (rand() - 0.5) * 180;
    if (mode === 0) {
      // Close: LOD 0 / inside sphere
      x = 1.5 + rand() * 3;
      y = (rand() - 0.5) * 2;
      z = (rand() - 0.5) * 2;
    } else if (mode === 1) {
      // Near 160 px threshold band (~10-16 m for r=1.5..2)
      x = 12 + rand() * 14;
      y = (rand() - 0.5) * 4;
      z = (rand() - 0.5) * 4;
    } else if (mode === 2) {
      // Near 40 px threshold band (~45-90 m)
      x = 45 + rand() * 55;
      y = (rand() - 0.5) * 18;
      z = (rand() - 0.5) * 14;
    } else if (mode === 3) {
      // Behind camera
      x = -10 - rand() * 80;
    }
    packed[o + F.x] = x;
    packed[o + F.y] = y;
    packed[o + F.z] = z;
    packed[o + F.yaw] = (rand() - 0.5) * Math.PI * 2;
    packed[o + F.scale] = mode === 4 ? 0.4 + rand() * 0.6 : 0.7 + rand() * 1.8;
    packed[o + F.modelIndex] = Math.floor(rand() * maxModelId);
    packed[o + F.tintSeed] = rand();
    packed[o + F.fade] = mode === 5 ? 0.1 + rand() * 0.85 : 1.0;
  }
  return packed;
}

async function runPreparedComparison(opts: {
  instances: Float32Array;
  count: number;
  getModel: ModelSource;
  thresholds?: readonly number[];
  bandOctaves?: number;
  view?: Partial<ReturnType<typeof emptyViewState>>;
  width?: number;
  height?: number;
}): Promise<{
  wasm: {
    entries: number;
    visible: number;
    drawsLit: number;
    staged: Float32Array;
    draws: Array<{
      indexCount: number;
      instanceCount: number;
      firstIndex: number;
      firstInstance: number;
    }>;
  };
  ts: {
    entries: number;
    visible: number;
    drawsLit: number;
    staged: Float32Array;
    draws: Array<{
      indexCount: number;
      instanceCount: number;
      firstIndex: number;
      firstInstance: number;
    }>;
  };
}> {
  const runOnce = async (useFallback: boolean) => {
    setModelsCullPackWasmFallbackForTesting(useFallback);
    const gpu = makeTestGpu();
    const pass = new ModelPass({
      getModel: opts.getModel,
      lodThresholdsPx: opts.thresholds,
      lodBandOctaves: opts.bandOctaves,
    });
    await pass.init(gpu.device, RING);
    pass.setInstances(opts.instances, opts.count);
    pass.encode(gpu.makeCtx(1, opts.view, { width: opts.width, height: opts.height }));
    const staged = gpu.writes[0]?.f32 ?? new Float32Array(0);
    const result = {
      entries: pass.stats.entries,
      visible: pass.stats.visible,
      drawsLit: pass.stats.drawsLit,
      staged,
      draws: gpu.draws,
    };
    pass.destroy();
    return result;
  };

  const wasm = await runOnce(false);
  const ts = await runOnce(true);
  setModelsCullPackWasmFallbackForTesting(false);
  return { wasm, ts };
}

describe('ModelPass WAT/WASM cull & pack kernel (#1876)', () => {
  beforeEach(() => {
    setModelsCullPackWasmFallbackForTesting(false);
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      UNIFORM: 64,
      STORAGE: 128,
      COPY_DST: 8,
      COPY_SRC: 4,
      INDEX: 16,
      VERTEX: 32,
    });
    vi.stubGlobal('GPUTextureUsage', {
      COPY_SRC: 1,
      COPY_DST: 2,
      TEXTURE_BINDING: 4,
      STORAGE_BINDING: 8,
      RENDER_ATTACHMENT: 16,
    });
  });

  afterEach(() => {
    setModelsCullPackWasmFallbackForTesting(false);
    vi.unstubAllGlobals();
  });

  it('keeps committed .wasm <= 4,096 B, zero imports, and bit-identical to bytes.ts', () => {
    const diskBytes = new Uint8Array(readFileSync(WASM_PATH));
    const embeddedBytes = decodeModelsWasmBase64(MODELS_CULL_PACK_WASM_B64);
    expect(Buffer.compare(diskBytes, embeddedBytes)).toBe(0);
    expect(diskBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(diskBytes.byteLength).toBeGreaterThan(256);
    expect(WebAssembly.validate(diskBytes)).toBe(true);

    const mod = new WebAssembly.Module(diskBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const wasmStats = assertBoundedMemoryAndFixedWidthSimd(diskBytes, MODELS_WASM_MEMORY_PAGES);
    expect(wasmStats.simdCount).toBeGreaterThan(0);
    expect(wasmStats.codeBodies).toBeGreaterThan(0);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('memory');
    expect(exportNames).toContain('pass1_cull_count');
    expect(exportNames).toContain('pass2_pack');

    const kernel = getModelsCullPackWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.memory.buffer.byteLength).toBe(MODELS_WASM_MEMORY_PAGES * 65_536);
    expect(kernel?.instances.length).toBe(MODELS_WASM_MAX_INSTANCES * MODEL_INSTANCE_STRIDE);
  });

  it('matches TS fallback within <= 1e-5 across 4,000 multi-model, multi-LOD, rotated-view instances', async () => {
    const models = [
      makeModelWithRadius(1.2),
      makeModelWithRadius(3.5),
      makeModelWithRadius(0.65),
      makeModelWithRadius(8.0),
      null,
      makeModelWithRadius(2.4),
    ];
    const getModel: ModelSource = (mi) => models[mi] ?? null;

    for (const [count, view] of [
      [500, { yaw: 0.42, pitch: -0.18, fovRad: 1.05 }],
      [4000, { yaw: -1.15, pitch: 0.24, fovRad: 1.25 }],
    ] as const) {
      const instances = buildRandomInstances(count, 1337 + count, 8);
      const { wasm, ts } = await runPreparedComparison({
        instances,
        count,
        getModel,
        view,
        width: 1920,
        height: 1080,
      });

      expect(wasm.entries).toBe(ts.entries);
      expect(wasm.visible).toBe(ts.visible);
      expect(wasm.drawsLit).toBe(ts.drawsLit);
      expect(wasm.draws).toEqual(ts.draws);
      expect(wasm.staged.length).toBe(ts.staged.length);
      for (let i = 0; i < ts.staged.length; i++) {
        expect(Math.abs((wasm.staged[i] as number) - (ts.staged[i] as number))).toBeLessThanOrEqual(
          1e-5,
        );
      }
    }
  });

  it('handles 0 instances, NaN/Inf/edge inputs, custom thresholds & band=0 identically to TS', async () => {
    const edgeCount = 14;
    const packed = new Float32Array(edgeCount * MODEL_INSTANCE_STRIDE);
    const put = (
      idx: number,
      x: number,
      y: number,
      z: number,
      scale: number,
      modelIndex: number,
      fade: number,
    ) => {
      const o = idx * MODEL_INSTANCE_STRIDE;
      packed[o + F.x] = x;
      packed[o + F.y] = y;
      packed[o + F.z] = z;
      packed[o + F.yaw] = idx * 0.2;
      packed[o + F.scale] = scale;
      packed[o + F.modelIndex] = modelIndex;
      packed[o + F.tintSeed] = 0.25 + idx * 0.03;
      packed[o + F.fade] = fade;
    };

    put(0, 10, 0, 0, 1, -1, 1); // negative modelIndex
    put(1, 10, 0, 0, 1, 256, 1); // modelIndex >= MAX_MODELS
    put(2, 10, 0, 0, 1, Number.NaN, 1); // NaN modelIndex
    put(3, 10, 0, 0, 1, 0, 0); // fade == 0
    put(4, 10, 0, 0, 1, 0, -0.5); // fade < 0
    put(5, 10, 0, 0, 1, 0, Number.NaN); // NaN fade
    put(6, 10, 0, 0, 0, 0, 1); // scale == 0
    put(7, 10, 0, 0, -2, 0, 1); // scale < 0
    put(8, 10, 0, 0, Number.NaN, 0, 1); // NaN scale
    put(9, Number.NaN, 0, 0, 1, 0, 1); // NaN pos
    put(10, Number.POSITIVE_INFINITY, 0, 0, 1, 0, 1); // +Inf pos
    put(11, 0.2, 0.1, 0, 1, 255, 0.6); // inside sphere (dist <= r) on max valid model 255
    put(12, 35, 0, 0, 1, 0, Number.POSITIVE_INFINITY); // Inf fade clamped to 1
    put(13, 12, 0, 0, 1, 1, 1); // model 1 has zero radius -> skipped

    const zeroModel = makeModelWithRadius(0);
    const validModel = makeModelWithRadius(2.0);
    const getModel: ModelSource = (mi) => (mi === 1 ? zeroModel : validModel);

    // 0 instances path
    const emptyCmp = await runPreparedComparison({
      instances: new Float32Array(0),
      count: 0,
      getModel,
    });
    expect(emptyCmp.wasm.entries).toBe(0);
    expect(emptyCmp.wasm.visible).toBe(0);
    expect(emptyCmp.ts.entries).toBe(0);

    // Default thresholds + edge cases
    const edgeCmp = await runPreparedComparison({
      instances: packed,
      count: edgeCount,
      getModel,
    });
    expect(edgeCmp.wasm.entries).toBe(edgeCmp.ts.entries);
    expect(edgeCmp.wasm.visible).toBe(edgeCmp.ts.visible);
    expect(edgeCmp.wasm.staged).toEqual(edgeCmp.ts.staged);

    // Custom 2-level thresholds and bandOctaves = 0
    const customCmp = await runPreparedComparison({
      instances: packed,
      count: edgeCount,
      getModel,
      thresholds: [120],
      bandOctaves: 0,
    });
    expect(customCmp.wasm.entries).toBe(customCmp.ts.entries);
    expect(customCmp.wasm.staged).toEqual(customCmp.ts.staged);

    // Isolated two-ModelPass radius caches must not leak across instances
    const gpuA = makeTestGpu();
    const gpuB = makeTestGpu();
    const passA = new ModelPass({ getModel: () => makeModelWithRadius(2.0) });
    const passB = new ModelPass({ getModel: () => makeModelWithRadius(0.2) });
    await passA.init(gpuA.device, RING);
    await passB.init(gpuB.device, RING);
    const one = new Float32Array(MODEL_INSTANCE_STRIDE);
    one[F.x] = 200;
    one[F.scale] = 1;
    one[F.modelIndex] = 0;
    one[F.fade] = 1;
    passA.setInstances(one, 1);
    passB.setInstances(one, 1);
    passA.encode(gpuA.makeCtx(1));
    passB.encode(gpuB.makeCtx(1));
    expect(passA.stats.visible).toBe(1);
    expect(passB.stats.visible).toBe(1);
    passA.destroy();
    passB.destroy();

    // `workerd` CSP fallback path verification
    setModelsCullPackWasmFallbackForTesting(true);
    expect(getModelsCullPackWasmKernel()).toBeNull();
  });

  it('stays comfortably within Rule-9 10x prepare budget for 2,000 mixed instances', async () => {
    const models = [makeModelWithRadius(1.5), makeModelWithRadius(3.0), makeModelWithRadius(5.0)];
    const gpu = makeTestGpu();
    const pass = new ModelPass({ getModel: (mi) => models[mi % models.length] ?? null });
    await pass.init(gpu.device, RING);
    const count = 2000;
    const packed = buildRandomInstances(count, 4242, 3);
    pass.setInstances(packed, count);

    let seq = 1;
    // Real budget: <= 0.25 ms for 2,000 instances cull + pack; Rule-9 10x CI limit: 2.50 ms.
    const budgetMs = 0.25;
    const { normalisedMs, runnerFactor } = await measureBudget(
      () => {
        pass.preparePrepass(gpu.makeCtx(seq++, { yaw: 0.3, pitch: -0.1, fovRad: 1.1 }));
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    console.info(
      `[render-models-wasm] 2,000 instances preparePrepass norm=${normalisedMs.toFixed(4)}ms (runnerFactor=${runnerFactor.toFixed(2)}, 10xLimit=${(budgetMs * 10).toFixed(2)}ms)`,
    );
    expect(normalisedMs).toBeLessThanOrEqual(budgetMs * 10);
    pass.destroy();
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
      const wasmMod = await import('./wasm.ts');
      const passMod = await import('./pass.ts');
      expect(wasmMod.getModelsCullPackWasmKernel()).toBeNull();

      const gpu = makeTestGpu();
      const pass = new passMod.ModelPass({ getModel: () => makeModelWithRadius(2.0) });
      await pass.init(gpu.device, RING);
      const count = 32;
      const packed = buildRandomInstances(count, 99, 1);
      pass.setInstances(packed, count);
      pass.encode(gpu.makeCtx(1, { yaw: 0.3, pitch: -0.1, fovRad: 1.1 }));
      expect(pass.stats.entries).toBeGreaterThan(0);
      expect(pass.stats.visible).toBeGreaterThan(0);
      pass.destroy();
    } finally {
      vi.stubGlobal('WebAssembly', RealWebAssembly);
      vi.resetModules();
    }
  });
});
