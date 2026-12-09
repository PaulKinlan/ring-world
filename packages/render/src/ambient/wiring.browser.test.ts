// Browser WebGPU tests for AmbientResources lit-pass wiring (#158 follow-up):
// - Asserts terrain & groundcover shaders bind @group(2) and tree mesh & impostor shaders bind
//   @group(3) via ambientSampleWgsl (replacing the neutral zero-binding stub) and compile cleanly.
// - Verifies TerrainPass, GroundCoverPass, and TreePass actively attenuate ambient sky-fill from
//   AmbientResources.setPacked(...) and restore cleanly on AmbientResources.clear().
// - Verifies PrepassPass + AmbientPass + TerrainPass + TreePass + GroundCoverPass run together
//   at high quality and survive mid-session AmbientPass.destroy() with zero WebGPU validation errors.
import {
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  PASS_ORDER,
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type PlantTile,
  type Quality,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { createGpu } from '../device/device.ts';
import { HIFI_FLAG } from '../frame/hifi-hooks.ts';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import {
  buildGroundCoverShaderWgsl,
  GroundCoverPass,
  flag as groundCoverFlag,
} from '../groundcover/pass.ts';
import { PrepassPass } from '../prepass/pass.ts';
import { skyLightFill } from '../sky/light-compat.ts';
import { buildTerrainShaderWgsl, TerrainPass } from '../terrain/pass.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import {
  buildTreeImpostorShaderWgsl,
  buildTreeMeshShaderWgsl,
  TreePass,
  flag as treesFlag,
} from '../trees/pass.ts';
import { generateSyntheticTreeMesh } from '../trees/synthetic.ts';
import { AmbientPass, flag as ambientFlag } from './pass.ts';
import { AMBIENT_BIND_GROUP, AmbientResources } from './resources.ts';

const W = 128;
const H = 72;
const SW_W = 96;
const SW_H = 54;

let cachedSoftware: boolean | undefined;
async function isSoftware(): Promise<boolean> {
  if (cachedSoftware === undefined) {
    const adapter = await navigator.gpu?.requestAdapter();
    cachedSoftware = isSoftwareWebGpuAdapter(adapter);
  }
  return cachedSoftware;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function waitFor(cond: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for renderer condition');
    await new Promise((res) => setTimeout(res, 10));
  }
}

const f32Scratch = new Float32Array(1);
const u32Scratch = new Uint32Array(f32Scratch.buffer);

function f32ToF16(val: number): number {
  f32Scratch[0] = val;
  const x = u32Scratch[0] ?? 0;
  const sign = (x >> 16) & 0x8000;
  let mant = x & 0x007f_ffff;
  let exp = (x >> 23) & 0xff;
  if (exp === 0xff) return sign | 0x7c00 | (mant !== 0 ? 1 : 0);
  exp = exp - 127 + 15;
  if (exp >= 31) return sign | 0x7c00;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x0080_0000) >> (1 - exp);
    return sign | ((mant + 0x1000) >> 13);
  }
  return sign | (exp << 10) | ((mant + 0x1000) >> 13);
}

function packAoDepthU32(ao: number, linearDepthM: number): number {
  return (f32ToF16(ao) | (f32ToF16(linearDepthM) << 16)) >>> 0;
}

function createPackedAoTexture(device: GPUDevice, ao: number, linearDepthM: number): GPUTexture {
  const tex = device.createTexture({
    label: `test.ambient.packed(${ao},${linearDepthM})`,
    size: { width: 4, height: 4 },
    format: 'r32uint',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const data = new Uint32Array(16).fill(packAoDepthU32(ao, linearDepthM));
  device.queue.writeTexture({ texture: tex }, data, { bytesPerRow: 16 }, { width: 4, height: 4 });
  cleanups.push(() => tex.destroy());
  return tex;
}

function makeFlatTile(
  ringKey: string,
  key: TileKey,
  heightM: number,
  materialId: number,
): TileData {
  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(heightM);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(materialId);
  return { key, ringKey, heights, material, minH: heightM, maxH: heightM };
}

function makeSingleTreeTile(
  ringKey: string,
  ts: number,
  tu: number,
  ds: number,
  du: number,
): PlantTile {
  const instances = new Float32Array(PLANT_INSTANCE_FLOATS);
  instances[PLANT_FIELD.ds] = ds;
  instances[PLANT_FIELD.du] = du;
  instances[PLANT_FIELD.h] = 0;
  instances[PLANT_FIELD.yaw] = 0;
  instances[PLANT_FIELD.scale] = 1.4;
  instances[PLANT_FIELD.species] = 0;
  instances[PLANT_FIELD.variant] = 0;
  instances[PLANT_FIELD.tint] = 0.5;
  return {
    key: { level: PLANT_TILE_LEVEL, ts, tu },
    ringKey,
    count: 1,
    instances,
  };
}

function meanLitLuma(
  rgba: Uint8Array,
  minChannel = 3,
): { count: number; sum: number; mean: number } {
  let count = 0;
  let sum = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i] ?? 0;
    const g = rgba[i + 1] ?? 0;
    const b = rgba[i + 2] ?? 0;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sum += luma;
    if (Math.max(r, g, b) > minChannel) count++;
  }
  return { count, sum, mean: sum / (rgba.length / 4) };
}

function preloadFlatNeighborhood(
  ringKey: string,
  materialId: number,
  preload: (tile: TileData) => void,
  heightM = 0,
): void {
  for (let tu = -1; tu <= 1; tu++) {
    for (let ts = 0; ts <= 2; ts++) {
      preload(makeFlatTile(ringKey, { level: 0, ts, tu }, heightM, materialId));
    }
  }
}

describe('AmbientResources lit-pass wiring (#158 follow-up)', () => {
  it('binds @group(2) in terrain & groundcover and @group(3) in tree mesh & impostor shaders without neutral stub', async (t) => {
    const terrainWgsl = buildTerrainShaderWgsl();
    const groundCoverWgsl = buildGroundCoverShaderWgsl();
    const treeMeshWgsl = buildTreeMeshShaderWgsl();
    const treeImpostorWgsl = buildTreeImpostorShaderWgsl();

    for (const [wgsl, expectedGroup] of [
      [terrainWgsl, AMBIENT_BIND_GROUP],
      [groundCoverWgsl, AMBIENT_BIND_GROUP],
      [treeMeshWgsl, 3],
      [treeImpostorWgsl, 3],
    ] as const) {
      expect(wgsl).toContain('ambientAtExplicit(');
      expect(wgsl).toContain('return ambientAtExplicit(');
      expect(wgsl).toContain(
        `@group(${expectedGroup}) @binding(0) var<uniform> ambientSampleParams: vec4<f32>;`,
      );
      expect(wgsl).toContain(
        `@group(${expectedGroup}) @binding(1) var ambientPackedTex: texture_2d<u32>;`,
      );
      expect(wgsl.match(/\bfn\s+ambientAt\s*\(/g)?.length).toBe(1);
      expect(wgsl).not.toContain('@ambient-stub-begin');
    }

    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    for (const [label, code] of [
      ['terrain-ambient-wired', terrainWgsl],
      ['groundcover-ambient-wired', groundCoverWgsl],
      ['trees-mesh-ambient-wired', treeMeshWgsl],
      ['trees-impostor-ambient-wired', treeImpostorWgsl],
    ] as const) {
      const mod = gpu.device.createShaderModule({ label, code });
      const info = await mod.getCompilationInfo();
      const errs = info.messages.filter((m) => m.type === 'error');
      expect(errs, `${label}: ${errs.map((e) => e.message).join('; ')}`).toEqual([]);
    }
  });

  it('modulates ambient fill and restores cleanly across TerrainPass, GroundCoverPass, and TreePass', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const sw = await isSoftware();
    const width = sw ? SW_W : W;
    const height = sw ? SW_H : H;
    const areaScale = (width * height) / (W * H);
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const dayS = timeForDayFraction(ring, 128, 0.5);

    const measurePassWithAmbient = async (
      kind: 'terrain' | 'groundcover' | 'trees',
      quality: Quality = 'low',
    ) => {
      const view = new FakeView();
      let gpuDevice: GPUDevice | null = null;
      const terrain =
        kind === 'terrain' ? new TerrainPass({ initialQuality: quality, detail: false }) : null;
      const groundCover =
        kind === 'groundcover'
          ? new GroundCoverPass({ initialQuality: quality, provinceStyleId: 'bloom-downs' })
          : null;
      const trees =
        kind === 'trees'
          ? new TreePass({
              initialQuality: quality,
              bakeViewsPerFrame: sw ? 8 : 16,
              frustumCull: false,
            })
          : null;
      const entries: PassEntry[] = [
        ...(terrain ? [{ id: 'terrain', module: { default: () => terrain } }] : []),
        ...(groundCover
          ? [{ id: 'groundcover', module: { default: () => groundCover, flag: groundCoverFlag } }]
          : []),
        ...(trees ? [{ id: 'trees', module: { default: () => trees, flag: treesFlag } }] : []),
      ];
      const r = new Renderer({
        size: { width, height },
        flags: new Set([groundCoverFlag, treesFlag]),
        quality,
        passes: entries,
        view,
        input: null,
        onDevice: (gpu) => {
          gpuDevice = gpu.device;
        },
      });
      cleanups.push(() => r.destroy());

      // Kill direct sunlight (sunDir[3] = 0) so rendered pixels reflect pure hemisphere ambient fill.
      r.uniforms.lightFill = (spec, v, sunDir, sunColor, light, time) => {
        skyLightFill(spec, v, sunDir, sunColor, light, time);
        sunDir[3] = 0;
      };

      await r.start();
      r.setRing(ring);
      await waitFor(() => r.stats.passes.length === 1 && gpuDevice !== null);
      const device = gpuDevice as unknown as GPUDevice;
      const ambient = AmbientResources.for(device);

      let depthDistM = 14;
      if (terrain) {
        // Use snow (material 4, linear [0.68, 0.72, 0.78]) so eclipse ambient-only terrain
        // (sunDir.w = 0 -> 0.12x skyFill) stays brightly above the ACES toe / minChannel = 3.
        preloadFlatNeighborhood(rk, 4, (tile) => terrain.preloadTile(tile));
        view.set(
          { ts0: 1, s: 32, u: 32, h: 14, yaw: 0.1, pitch: -1.45, fovRad: 1.2, timeS: dayS },
          true,
        );
        depthDistM = 14;
      } else if (groundCover) {
        preloadFlatNeighborhood(rk, 2, (tile) => groundCover.preloadTile(tile), 25);
        view.set(
          { ts0: 1, s: 32, u: 32, h: 26.8, yaw: 0.1, pitch: -0.35, fovRad: 1.2, timeS: dayS },
          true,
        );
        depthDistM = 10;
      } else if (trees) {
        trees.preloadMesh(generateSyntheticTreeMesh(ring.seed, 0, 0));
        trees.preloadTile(makeSingleTreeTile(rk, 0, 0, 18, 128));
        trees.flushImpostorsNextFrame();
        view.set(
          { ts0: 0, s: 2, u: 128, h: 5, yaw: 0, pitch: 0.05, fovRad: 1.2, timeS: dayS },
          true,
        );
        depthDistM = 16;
      }

      const darkTex = createPackedAoTexture(device, 0.0, depthDistM);
      const darkView = darkTex.createView();

      ambient.clear();
      r.frame();
      r.frame();
      const bright = meanLitLuma((await captureFrame(r)).rgba);

      ambient.setPacked(darkView, 1);
      r.frame();
      const dark = meanLitLuma((await captureFrame(r)).rgba);

      ambient.clear();
      r.frame();
      const restored = meanLitLuma((await captureFrame(r)).rgba);

      return { bright, dark, restored };
    };

    const tRes = await measurePassWithAmbient('terrain');
    expect(tRes.bright.count).toBeGreaterThan(Math.round(2_000 * areaScale));
    expect(tRes.dark.mean).toBeLessThan(tRes.bright.mean * 0.4);
    expect(tRes.restored.mean).toBeGreaterThan(tRes.dark.mean * 2.0);
    expect(tRes.restored.mean).toBeCloseTo(tRes.bright.mean, 0);

    const gRes = await measurePassWithAmbient('groundcover');
    expect(gRes.bright.count).toBeGreaterThan(Math.round(150 * areaScale));
    expect(gRes.dark.mean).toBeLessThan(gRes.bright.mean * 0.55);
    expect(gRes.restored.mean).toBeGreaterThan(gRes.dark.mean * 1.6);

    const treeRes = await measurePassWithAmbient('trees');
    expect(treeRes.bright.count).toBeGreaterThan(Math.round(50 * areaScale));
    expect(treeRes.dark.mean).toBeLessThan(treeRes.bright.mean * 0.5);
    expect(treeRes.restored.mean).toBeGreaterThan(treeRes.dark.mean * 1.8);
  }, 120_000);

  it('runs PrepassPass + AmbientPass + TerrainPass + TreePass + GroundCoverPass and survives AmbientPass.destroy() with zero validation errors', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const sw = await isSoftware();
    const width = sw ? SW_W : W;
    const height = sw ? SW_H : H;
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const dayS = timeForDayFraction(ring, 128, 0.5);
    const view = new FakeView();
    let gpuDevice: GPUDevice | null = null;
    const fatalErrors: string[] = [];

    const prepass = new PrepassPass();
    const ambientPass = new AmbientPass();
    const terrain = new TerrainPass({ initialQuality: 'high', detail: false });
    const trees = new TreePass({
      initialQuality: 'high',
      bakeViewsPerFrame: sw ? 8 : 16,
      frustumCull: false,
    });
    const groundCover = new GroundCoverPass({
      initialQuality: 'high',
      provinceStyleId: 'bloom-downs',
    });

    const r = new Renderer({
      size: { width, height },
      flags: new Set([HIFI_FLAG, ambientFlag, groundCoverFlag, treesFlag]),
      quality: 'high',
      passes: [
        { id: 'prepass', module: { default: () => prepass, flag: HIFI_FLAG } },
        { id: 'ambient', module: { default: () => ambientPass, flag: ambientFlag } },
        { id: 'terrain', module: { default: () => terrain } },
        { id: 'trees', module: { default: () => trees, flag: treesFlag } },
        { id: 'groundcover', module: { default: () => groundCover, flag: groundCoverFlag } },
      ],
      view,
      input: null,
      onFatal: (reason) => fatalErrors.push(reason),
      onDevice: (gpu) => {
        gpuDevice = gpu.device;
      },
    });
    r.uniforms.lightFill = skyLightFill;
    cleanups.push(() => r.destroy());

    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.length === 5 && gpuDevice !== null);
    const device = gpuDevice as unknown as GPUDevice;

    preloadFlatNeighborhood(rk, 2, (tile) => {
      terrain.preloadTile(tile);
      groundCover.preloadTile(tile);
    });
    trees.preloadMesh(generateSyntheticTreeMesh(ring.seed, 0, 0));
    trees.preloadTile(makeSingleTreeTile(rk, 0, 0, 18, 128));
    // Also place a distant tree in Band 2 (> 250 m on high? Band 2 covers far impostors) to exercise impostor prepass + equal bind groups.
    trees.preloadTile(makeSingleTreeTile(rk, 2, 0, 128, 128));
    trees.flushImpostorsNextFrame();

    device.pushErrorScope('validation');

    view.set({ ts0: 0, s: 2, u: 128, h: 10, yaw: 0, pitch: -0.1, fovRad: 1.2, timeS: dayS }, true);
    r.frame();
    r.frame();
    const imgHigh = await captureFrame(r);
    expect(imgHigh.rgba.length).toBe(width * height * 4);
    expect(ambientPass.stats.enabled).toBe(true);
    const ambientRes = AmbientResources.for(device);
    expect(ambientRes.gtaoStrength).toBe(1);
    expect(prepass.order).toBe(PASS_ORDER.prepass);

    // Resize internal targets (grow + shrink + quality flip) while PrepassPass + AmbientPass + lit passes run together (#771).
    r.resize(width + 32, height + 16, 1);
    r.frame();
    r.resize(width, height, 1);
    r.frame();
    r.setQuality('low');
    r.frame();
    r.setQuality('high');
    r.frame();
    expect(ambientPass.stats.enabled).toBe(true);

    // Destroy AmbientPass mid-session and ensure fallback resources prevent dangling G-buffer view errors.
    ambientPass.destroy();
    expect(ambientRes.gtaoStrength).toBe(0);
    r.frame();
    const imgAfterDestroy = await captureFrame(r);
    expect(imgAfterDestroy.rgba.length).toBe(width * height * 4);

    await device.queue.onSubmittedWorkDone();
    const validationErr = await device.popErrorScope();
    expect(validationErr).toBeNull();
    expect(fatalErrors).toEqual([]);
  }, 120_000);

  it('keeps pre-bound AmbientResources.bindGroup valid across same-encoder resize and high->low downgrade (#1240)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    const { device } = gpu;
    cleanups.push(() => device.destroy());

    const ring = debugRing();
    const pass = new AmbientPass();
    await pass.init(device, ring);
    cleanups.push(() => pass.destroy());

    const ambientRes = AmbientResources.acquire(device);
    cleanups.push(() => ambientRes.release());

    const probeMod = device.createShaderModule({
      label: 'ambient pre-order bind probe',
      code: /* wgsl */ `
        @group(0) @binding(0) var<uniform> ambientSampleParams: vec4<f32>;
        @group(0) @binding(1) var ambientPackedTex: texture_2d<u32>;
        @vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
          let p = vec2<f32>(f32((vi << 1u) & 2u), f32(vi & 2u));
          return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
        }
        @fragment fn fs() -> @location(0) vec4<f32> {
          let v = f32(textureLoad(ambientPackedTex, vec2<i32>(0, 0), 0).x & 255u) / 255.0;
          return vec4<f32>(v, ambientSampleParams.x, 0.0, 1.0);
        }
      `,
    });
    const probePipe = await device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [ambientRes.layout] }),
      vertex: { module: probeMod, entryPoint: 'vs' },
      fragment: { module: probeMod, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
    });
    const probeTex = device.createTexture({
      size: { width: 1, height: 1 },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    cleanups.push(() => probeTex.destroy());
    const probeView = probeTex.createView();

    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    cleanups.push(() => frameUniforms.destroy());

    const makeInputs = (width: number, height: number) => {
      const depthTex = device.createTexture({
        size: { width, height },
        format: 'depth32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      const normalTex = device.createTexture({
        size: { width, height },
        format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      const motionTex = device.createTexture({
        size: { width, height },
        format: 'rg16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      const colorTex = device.createTexture({
        size: { width, height },
        format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      cleanups.push(() => {
        depthTex.destroy();
        normalTex.destroy();
        motionTex.destroy();
        colorTex.destroy();
      });
      return {
        depthView: depthTex.createView(),
        normalRoughnessView: normalTex.createView(),
        motionView: motionTex.createView(),
        colorView: colorTex.createView(),
      };
    };

    const sw = await isSoftware();
    const hiW = sw ? 64 : 128;
    const hiH = sw ? 36 : 72;
    const loW = sw ? 48 : 96;
    const loH = sw ? 27 : 54;
    const g128 = makeInputs(hiW, hiH);
    const g96 = makeInputs(loW, loH);
    const runFrame = (
      inputs: ReturnType<typeof makeInputs>,
      width: number,
      height: number,
      quality: Quality,
      bindAmbientBefore: boolean,
    ) => {
      pass.setExternalInputs({
        depthView: inputs.depthView,
        normalRoughnessView: inputs.normalRoughnessView,
        motionView: inputs.motionView,
        internalWidth: width,
        internalHeight: height,
      });
      const encoder = device.createCommandEncoder();
      if (bindAmbientBefore) {
        const probe = encoder.beginRenderPass({
          colorAttachments: [{ view: probeView, loadOp: 'clear', storeOp: 'store' }],
        });
        probe.setPipeline(probePipe);
        probe.setBindGroup(0, ambientRes.bindGroup);
        probe.draw(3);
        probe.end();
      }
      pass.encode({
        device,
        encoder,
        colorView: inputs.colorView,
        depthView: inputs.depthView,
        frameUniforms,
        width,
        height,
        quality,
        ring,
        view: { ...emptyViewState(), h: 10 },
        origin: { absS: 0, u: 0, h: 10 },
        timeS: 0,
      });
      device.queue.submit([encoder.finish()]);
    };

    device.pushErrorScope('validation');
    // Frame 1: populate AmbientResources with packed GTAO history texture.
    runFrame(g128, hiW, hiH, 'high', false);
    expect(ambientRes.gtaoStrength).toBe(1);
    // Frame 2: pre-order pass binds prior AmbientResources.bindGroup, then AmbientPass resizes in same encoder.
    runFrame(g96, loW, loH, 'high', true);
    // Frame 3: pre-order pass binds smaller AmbientResources.bindGroup, then AmbientPass downgrades high -> low in same encoder.
    runFrame(g96, loW, loH, 'low', true);
    // Frame 4-5: settle deferred retirement queue.
    runFrame(g96, loW, loH, 'low', true);
    runFrame(g96, loW, loH, 'low', true);

    await device.queue.onSubmittedWorkDone();
    const err = await device.popErrorScope();
    expect(err?.message ?? null).toBeNull();
  }, 60_000);
});
