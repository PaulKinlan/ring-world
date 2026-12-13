// Per-frame render CPU hot paths: pure-JS/TS FIRST, then WASM-vs-TS paired comparisons (#5640).
// Covers camera/frustum math, FrameUniformWriter, pass filtering, terrain/select (11 pg),
// models/cull-pack (27 pg), shadows/cascades (SIMD), and atmosphere-hifi/luts (SIMD)
// against FRAME_BUDGET_MS.renderCpu <= 3.0 ms/frame (Design 70).
import {
  type DecodedModel,
  emptyViewState,
  MODEL_INSTANCE_FIELD as F,
  FRAME_BUDGET_MS,
  FRAME_UNIFORMS_BYTES,
  MODEL_INSTANCE_STRIDE,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { expect, test } from 'vitest';
import {
  buildMultiScatterLutCpu,
  buildSkyViewLutCpu,
  buildSkyViewLutCpuTs,
  buildTransmittanceLutCpu,
  buildTransmittanceLutCpuTs,
} from './atmosphere-hifi/luts.ts';
import { hifiAtmosParams } from './atmosphere-hifi/model.ts';
import { setForceAtmosHifiLutsWasmFallback } from './atmosphere-hifi/wasm/index.ts';
import { applyJitter, buildPrevViewProj, invert, mat4, viewProjection } from './frame/camera.ts';
import type { HifiFrameContext } from './frame/hifi-hooks.ts';
import { isPassEnabled, type PassMeta } from './frame/pass-filter.ts';
import { FrameUniformWriter } from './frame/uniforms.ts';
import { ModelPass, type ModelSource } from './models/pass.ts';
import { setModelsCullPackWasmFallbackForTesting } from './models/wasm.ts';
import {
  computeCascades,
  computeCascadesTs,
  createCascadeFrame,
  createCascadeInput,
} from './shadows/cascades.ts';
import { cullShadowCasterSpheres, cullShadowCasterSpheresTs } from './shadows/casters.ts';
import { SHADOW_UNIFORM_FLOATS } from './shadows/layout.ts';
import { setShadowCascadesWasmFallbackForTest } from './shadows/wasm/runtime.ts';
import { skyPresetById } from './sky/presets.ts';
import { createSelectScratch, selectTilesInto } from './terrain/select.ts';
import { setTerrainSelectWasmFallbackForTesting } from './terrain/wasm.ts';

const RING: RingSpec = skyPresetById('tuned').spec;
const VIEW = emptyViewState();
VIEW.ts0 = 128;
VIEW.s = 21.5;
VIEW.u = 180;
VIEW.h = 48;
VIEW.yaw = 0.42;
VIEW.pitch = -0.14;
VIEW.fovRad = 1.15;
VIEW.timeS = 36_400;

const CAM_POS: RingPos = { ts0: VIEW.ts0, s: VIEW.s, u: VIEW.u, h: VIEW.h };
let sink = 0;

test('render-cpu: pure-TS frame math (camera VP/inv, FrameUniformWriter, pass-filter)', async ({
  bench,
}) => {
  const vp = mat4();
  const inv = mat4();
  const jit = mat4();
  const prevVp = mat4();
  const toCamera = new Float64Array([1.2, -0.4, 48]);
  const writer = new FrameUniformWriter();

  const dummyMetas: PassMeta[] = Array.from({ length: 32 }, (_, idx) => ({
    flag: idx % 3 === 0 ? `flag-${idx % 6}` : undefined,
    supersededBy: idx % 5 === 0 ? ['atmo-hifi'] : undefined,
  }));
  const activeFlags = new Set(['flag-0', 'flag-3', 'atmo-hifi']);

  const r = await bench.compare(
    bench('camera VP+inv+jitter+prev (100f)', () => {
      let acc = 0;
      for (let i = 0; i < 100; i++) {
        viewProjection(0.42 + i * 1e-4, -0.14, 1.15, 16 / 9, vp);
        invert(vp, inv);
        applyJitter(vp, 0.0004, -0.0003, jit);
        buildPrevViewProj(vp, 1.2, -0.4, 0.1, prevVp);
        acc += (inv[0] as number) + (prevVp[15] as number);
      }
      sink += acc;
    }),
    bench('FrameUniformWriter.write (100f)', () => {
      let acc = 0;
      for (let i = 0; i < 100; i++) {
        const out = writer.write({
          ring: RING,
          view: VIEW,
          toCamera,
          width: 1280,
          height: 720,
          outputWidth: 2560,
          outputHeight: 1440,
          jitterX: 0.25,
          jitterY: -0.25,
          frameIndex: i,
          exposure: 1.0,
        });
        acc += (out[0] as number) + (out[64] as number);
      }
      sink += acc;
    }),
    bench('isPassEnabled filter (100f x 32 passes)', () => {
      let acc = 0;
      for (let i = 0; i < 100; i++) {
        for (let p = 0; p < dummyMetas.length; p++) {
          if (isPassEnabled(dummyMetas[p] as PassMeta, activeFlags, RING)) acc++;
        }
      }
      sink += acc;
    }),
    { time: 80, warmupTime: 25, iterations: 6 },
  );

  const camUs = (r.get('camera VP+inv+jitter+prev (100f)').latency.mean * 1e3) / 100;
  const uniUs = (r.get('FrameUniformWriter.write (100f)').latency.mean * 1e3) / 100;
  const passUs = (r.get('isPassEnabled filter (100f x 32 passes)').latency.mean * 1e3) / 100;
  const totalFrameUs = camUs + uniUs + passUs;
  console.log(
    `[render-pure-ts-frame] camera=${camUs.toFixed(2)}us uniforms=${uniUs.toFixed(2)}us passFilter=${passUs.toFixed(2)}us sum=${totalFrameUs.toFixed(2)}us (${((totalFrameUs / 1000 / FRAME_BUDGET_MS.renderCpu) * 100).toFixed(2)}% of ${FRAME_BUDGET_MS.renderCpu}ms renderCpu) verdict=JS_WINS`,
  );
  expect(Number.isFinite(sink)).toBe(true);
});

test('render-cpu: terrain/select (11 pg) & shadows/cascades (SIMD) pure-TS vs WASM', async ({
  bench,
}) => {
  const scratch = createSelectScratch(1024);
  const selectParams = {
    ring: RING,
    cam: CAM_POS,
    yaw: VIEW.yaw,
    pitch: VIEW.pitch,
    fovRad: VIEW.fovRad,
    aspect: 16 / 9,
    viewportHeight: 1080,
    quality: 'high' as const,
    refH: 0,
    frustumCull: true,
    maxTiles: 512,
  };

  let countTs = 0;
  let countWasm = 0;
  try {
    setTerrainSelectWasmFallbackForTesting(true);
    countTs = selectTilesInto(selectParams, scratch);
    setTerrainSelectWasmFallbackForTesting(false);
    countWasm = selectTilesInto(selectParams, scratch);
  } finally {
    setTerrainSelectWasmFallbackForTesting(false);
  }
  expect(countWasm).toBe(countTs);
  expect(countWasm).toBeGreaterThan(0);

  const cIn = createCascadeInput();
  cIn.sunX = 0.42;
  cIn.sunY = 0.31;
  cIn.sunZ = 0.85;
  cIn.cascades = 4;
  cIn.mapSize = 2048;
  cIn.yaw = VIEW.yaw;
  cIn.pitch = VIEW.pitch;
  const cFrameTs = createCascadeFrame();
  const cFrameW = createCascadeFrame();
  const cUniforms = new Float32Array(SHADOW_UNIFORM_FLOATS);
  const SPHERE_N = 1024;
  const spheres = new Float32Array(SPHERE_N * 4);
  const maskTs = new Uint8Array(SPHERE_N);
  const maskW = new Uint8Array(SPHERE_N);
  {
    let st = 0x51a7_7777;
    const rnd = (): number => {
      st = (Math.imul(st, 1664525) + 1013904223) >>> 0;
      return st / 4294967296;
    };
    for (let i = 0; i < SPHERE_N; i++) {
      spheres[i * 4] = (rnd() - 0.5) * 900;
      spheres[i * 4 + 1] = (rnd() - 0.5) * 900;
      spheres[i * 4 + 2] = (rnd() - 0.5) * 200;
      spheres[i * 4 + 3] = 2 + rnd() * 25;
    }
  }
  const cntTs = computeCascadesTs(cIn, cUniforms, cFrameTs);
  const cntW = computeCascades(cIn, cUniforms, cFrameW);
  expect(cntW).toBe(cntTs);
  const hitTs = cullShadowCasterSpheresTs(cFrameTs, spheres, SPHERE_N, maskTs);
  const hitW = cullShadowCasterSpheres(cFrameW, spheres, SPHERE_N, maskW);
  expect(hitW).toBe(hitTs);

  const runSelect = (fallback: boolean): void => {
    try {
      setTerrainSelectWasmFallbackForTesting(fallback);
      sink += selectTilesInto(selectParams, scratch);
    } finally {
      setTerrainSelectWasmFallbackForTesting(false);
    }
  };

  const r = await bench.compare(
    bench('terrain.selectTilesInto (TS)', () => runSelect(true)),
    bench('terrain.selectTilesInto (WASM)', () => runSelect(false)),
    bench('shadows.computeCascades 4-CSM (TS)', () => {
      sink += computeCascadesTs(cIn, cUniforms, cFrameTs);
    }),
    bench('shadows.computeCascades 4-CSM (WASM)', () => {
      setShadowCascadesWasmFallbackForTest(false);
      sink += computeCascades(cIn, cUniforms, cFrameW);
    }),
    bench('shadows.cullSpheres 1024 (TS)', () => {
      sink += cullShadowCasterSpheresTs(cFrameTs, spheres, SPHERE_N, maskTs);
    }),
    bench('shadows.cullSpheres 1024 (WASM)', () => {
      sink += cullShadowCasterSpheres(cFrameW, spheres, SPHERE_N, maskW);
    }),
    { time: 80, warmupTime: 25, iterations: 6 },
  );

  for (const label of [
    'terrain.selectTilesInto',
    'shadows.computeCascades 4-CSM',
    'shadows.cullSpheres 1024',
  ] as const) {
    const tsMs = r.get(`${label} (TS)`).latency.mean;
    const wMs = r.get(`${label} (WASM)`).latency.mean;
    console.log(
      `[render-cull] ${label.padEnd(30)} ts=${tsMs.toFixed(4)}ms wasm=${wMs.toFixed(4)}ms speedup=${(tsMs / wMs).toFixed(2)}x`,
    );
  }
  expect(Number.isFinite(sink)).toBe(true);
});

test('render-cpu: models/cull-pack (27 pg, 4096 instances) & atmosphere-hifi/luts (SIMD) pure-TS vs WASM', async ({
  bench,
}) => {
  // Ensure GPUShaderStage exists in Node for ModelPass.init().
  if (typeof globalThis.GPUShaderStage === 'undefined') {
    Object.defineProperty(globalThis, 'GPUShaderStage', {
      value: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
      configurable: true,
    });
  }
  if (typeof globalThis.GPUBufferUsage === 'undefined') {
    Object.defineProperty(globalThis, 'GPUBufferUsage', {
      value: {
        MAP_READ: 1,
        MAP_WRITE: 2,
        COPY_SRC: 4,
        COPY_DST: 8,
        INDEX: 16,
        VERTEX: 32,
        UNIFORM: 64,
        STORAGE: 128,
        INDIRECT: 256,
        QUERY_RESOLVE: 512,
      },
      configurable: true,
    });
  }

  let drawCalls = 0;
  const device = {
    createBuffer: (desc: GPUBufferDescriptor) =>
      ({ label: desc.label ?? '', size: desc.size, destroy() {} }) as unknown as GPUBuffer,
    createTexture: (desc: GPUTextureDescriptor) =>
      ({
        label: desc.label ?? '',
        createView: () => ({ label: `${desc.label ?? ''}.view` }) as unknown as GPUTextureView,
        destroy() {},
      }) as unknown as GPUTexture,
    createSampler: () => ({}) as unknown as GPUSampler,
    createShaderModule: () => ({}) as unknown as GPUShaderModule,
    createBindGroupLayout: () => ({}) as unknown as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as unknown as GPUPipelineLayout,
    createBindGroup: () => ({}) as unknown as GPUBindGroup,
    createRenderPipelineAsync: () => Promise.resolve({} as GPURenderPipeline),
    queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
  } as unknown as GPUDevice;
  const encoder = {
    beginRenderPass: () =>
      ({
        setPipeline() {},
        setBindGroup() {},
        setVertexBuffer() {},
        setIndexBuffer() {},
        drawIndexed(_ic: number, inst = 1) {
          drawCalls += inst;
        },
        end() {},
      }) as unknown as GPURenderPassEncoder,
  } as unknown as GPUCommandEncoder;
  const frameUniforms = {
    label: 'frameUniforms',
    size: FRAME_UNIFORMS_BYTES,
    destroy() {},
  } as unknown as GPUBuffer;
  const colorView = { label: 'scene.color' } as unknown as GPUTextureView;
  const depthView = { label: 'scene.depth' } as unknown as GPUTextureView;

  const INST_N = 4096;
  const instances = new Float32Array(INST_N * MODEL_INSTANCE_STRIDE);
  {
    let st = 0x1357_2468;
    const rnd = (): number => {
      st = (Math.imul(st, 1664525) + 1013904223) >>> 0;
      return st / 4294967296;
    };
    for (let i = 0; i < INST_N; i++) {
      const o = i * MODEL_INSTANCE_STRIDE;
      instances[o + F.x] = 15 + rnd() * 600;
      instances[o + F.y] = (rnd() - 0.5) * 450;
      instances[o + F.z] = (rnd() - 0.5) * 20;
      instances[o + F.yaw] = rnd() * 6.28318;
      instances[o + F.scale] = 0.8 + rnd() * 1.6;
      instances[o + F.modelIndex] = i & 15;
      instances[o + F.tintSeed] = rnd();
      instances[o + F.fade] = 1.0;
    }
  }
  const models: DecodedModel[] = Array.from({ length: 16 }, (_, id) => {
    const radius = 3 + (id % 5) * 2;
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
  });
  const getModel: ModelSource = (id) => models[id & 15] ?? null;
  const pass = new ModelPass({ getModel });
  await pass.init(device, RING);
  pass.setInstances(instances, INST_N);

  let frameSeq = 1;
  const ctx: HifiFrameContext = {
    device,
    encoder,
    colorView,
    depthView,
    frameUniforms,
    ring: RING,
    view: VIEW,
    origin: { absS: 0, u: 0, h: 10 },
    width: 1280,
    height: 720,
    timeS: 10,
    quality: 'high',
    frameSeq,
    prepassRan: false,
  };
  const nextCtx = (): HifiFrameContext => ({ ...ctx, frameSeq: ++frameSeq });
  let visTs = 0;
  let visWasm = 0;
  try {
    setModelsCullPackWasmFallbackForTesting(true);
    pass.encode(nextCtx());
    visTs = pass.stats.visible;
    setModelsCullPackWasmFallbackForTesting(false);
    pass.encode(nextCtx());
    visWasm = pass.stats.visible;
  } finally {
    setModelsCullPackWasmFallbackForTesting(false);
  }
  expect(visWasm).toBe(visTs);
  expect(visWasm).toBeGreaterThan(0);

  const runModelPass = (fallback: boolean): void => {
    try {
      setModelsCullPackWasmFallbackForTesting(fallback);
      drawCalls = 0;
      pass.encode(nextCtx());
      sink += drawCalls + pass.stats.visible;
    } finally {
      setModelsCullPackWasmFallbackForTesting(false);
    }
  };

  const atmosParams = hifiAtmosParams(RING);
  const transLut = buildTransmittanceLutCpu(atmosParams, 64, 16, 20);
  const msLut = buildMultiScatterLutCpu(atmosParams, transLut, 16, 4);
  const sunDir: readonly [number, number, number] = [0.42, 0.31, 0.85];

  const r = await bench.compare(
    bench('models.cullPack 4096 (TS)', () => runModelPass(true)),
    bench('models.cullPack 4096 (WASM)', () => runModelPass(false)),
    bench('atmosHifi.transmittance 128x32 (TS)', () => {
      sink += buildTransmittanceLutCpuTs(atmosParams, 128, 32, 40).data[0] as number;
    }),
    bench('atmosHifi.transmittance 128x32 (WASM)', () => {
      setForceAtmosHifiLutsWasmFallback(false);
      sink += buildTransmittanceLutCpu(atmosParams, 128, 32, 40).data[0] as number;
    }),
    bench('atmosHifi.skyView 64x32 (TS)', () => {
      sink += buildSkyViewLutCpuTs(atmosParams, transLut, msLut, 200, sunDir, 64, 32, 16)
        .data[0] as number;
    }),
    bench('atmosHifi.skyView 64x32 (WASM)', () => {
      setForceAtmosHifiLutsWasmFallback(false);
      sink += buildSkyViewLutCpu(atmosParams, transLut, msLut, 200, sunDir, 64, 32, 16)
        .data[0] as number;
    }),
    { time: 80, warmupTime: 25, iterations: 6 },
  );

  for (const label of [
    'models.cullPack 4096',
    'atmosHifi.transmittance 128x32',
    'atmosHifi.skyView 64x32',
  ] as const) {
    const tsMs = r.get(`${label} (TS)`).latency.mean;
    const wMs = r.get(`${label} (WASM)`).latency.mean;
    console.log(
      `[render-heavy] ${label.padEnd(32)} ts=${tsMs.toFixed(4)}ms wasm=${wMs.toFixed(4)}ms speedup=${(tsMs / wMs).toFixed(2)}x`,
    );
  }
  pass.destroy();
  expect(Number.isFinite(sink)).toBe(true);
});
