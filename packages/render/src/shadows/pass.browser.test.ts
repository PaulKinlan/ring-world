import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_WGSL,
  PASS_ORDER,
  writeFrameUniforms,
} from '@arcward/core';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import * as contactShadowsPassModule from '../contact-shadows/pass.ts';
import { debugRing } from '../debug/ring.ts';
import { createGpu, type Gpu } from '../device/device.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import type { TerrainTileSource } from '../terrain/pass.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { CONTACT_SHADOWS_PASS_ORDER, ContactShadowsRenderPass } from './contact-pass.ts';
import { FunctionTerrainSource } from './function-source.ts';
import { SHADOW_UNIFORM_FLOATS, SHADOW_UNIFORM_OFFSETS } from './layout.ts';
import * as shadowsPassModule from './pass.ts';
import { ShadowsPass, flag as shadowsFlag } from './pass.ts';
import { shadowAtWgsl } from './shadow-at.ts';

interface SharedGpu {
  gpu: Gpu;
  isSoftware: boolean;
}

let sharedGpuPromise: Promise<SharedGpu> | null = null;
let activeGpuErrors: string[] | null = null;

async function getSharedGpu(): Promise<SharedGpu> {
  if (!sharedGpuPromise) {
    sharedGpuPromise = createGpu().then((gpu) => {
      gpu.device.addEventListener('uncapturederror', (e) => {
        activeGpuErrors?.push((e as GPUUncapturedErrorEvent).error.message);
      });
      return { gpu, isSoftware: isSoftwareWebGpuAdapter(gpu.adapter) };
    });
  }
  return sharedGpuPromise;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  activeGpuErrors = null;
});

afterAll(async () => {
  if (!sharedGpuPromise) return;
  const { gpu } = await sharedGpuPromise.catch(() => ({ gpu: null }));
  sharedGpuPromise = null;
  gpu?.device.destroy();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

describe('ShadowsPass (discovery & composition)', () => {
  it('is discovered behind ?flags=render-shadows at PASS_ORDER.shadows', () => {
    const all: PassEntry[] = [
      { id: 'shadows', module: shadowsPassModule },
      { id: 'contact-shadows', module: contactShadowsPassModule },
    ];
    const entry = all.find((e) => e.id === 'shadows');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(shadowsFlag);
    expect(entry?.module.flag).toBe('render-shadows');
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'shadows')).toBe(false);
    expect(enabledPasses(all, new Set(['render-shadows'])).some((e) => e.id === 'shadows')).toBe(
      true,
    );
    const pass = entry?.module.default();
    expect(pass?.name).toBe('shadows');
    expect(pass?.order).toBe(PASS_ORDER.shadows);

    const contactEntry = all.find((e) => e.id === 'contact-shadows');
    expect(contactEntry).toBeDefined();
    expect(contactEntry?.module.flag).toBe('render-shadows');
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'contact-shadows')).toBe(false);
    expect(
      enabledPasses(all, new Set(['render-shadows'])).some((e) => e.id === 'contact-shadows'),
    ).toBe(true);
    const contactPass = contactEntry?.module.default();
    expect(contactPass?.name).toBe('contact-shadows');
    expect(contactPass?.order).toBe(CONTACT_SHADOWS_PASS_ORDER);
    expect(contactPass?.order).toBeGreaterThan(PASS_ORDER.prepass);
    expect(contactPass?.order).toBeLessThan(PASS_ORDER.ambient);
  });

  it('compiles shadowAtWgsl at group 1 and runs init -> setRing -> encode -> destroy cleanly', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const {
      gpu: { device },
    } = await getSharedGpu();
    const gpuErrors: string[] = [];
    activeGpuErrors = gpuErrors;

    const pass = new ShadowsPass();
    const ring = debugRing();
    await pass.init(device, ring);
    const resources = pass.resources;
    expect(resources).not.toBeNull();
    if (!resources) throw new Error('ShadowsPass.resources missing after init');

    // Verify shadowAtWgsl(1) builds a valid GPUPipelineLayout + ComputePipeline with resources.layout.
    const module = device.createShaderModule({
      code: /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
${shadowAtWgsl(1)}
@group(0) @binding(1) var<storage, read_write> outVis: array<f32>;
@compute @workgroup_size(1)
fn main() {
  outVis[0] = shadowAt(vec3<f32>(10.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, 1.0));
}`,
    });
    const info = await module.getCompilationInfo();
    expect(info.messages.filter((m) => m.type === 'error')).toEqual([]);

    if (device.features.has('shader-f16')) {
      const f16Module = device.createShaderModule({
        code: /* wgsl */ `enable f16;
${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
${shadowAtWgsl(1, true)}
@group(0) @binding(1) var<storage, read_write> outVis: array<f32>;
@compute @workgroup_size(1)
fn main() {
  outVis[0] = shadowAt(vec3<f32>(10.0, 0.0, 0.0), vec3<f32>(0.0, 0.0, 1.0));
}`,
      });
      const f16Info = await f16Module.getCompilationInfo();
      expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
    }

    const g0Layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const pipeline = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [g0Layout, resources.layout] }),
      compute: { module, entryPoint: 'main' },
    });

    const vp = mat4();
    const invVp = mat4();
    viewProjection(0, 0, 1.1, 16 / 9, vp);
    invert(vp, invVp);
    const fData = new Float32Array(FRAME_UNIFORM_FLOATS);
    writeFrameUniforms(
      {
        viewProj: vp,
        invViewProj: invVp,
        originToCamera: [0, 0, 0, 1.7],
        ring: [ring.radiusM, ring.widthM, ring.rimWallHeightM, ring.gravityG],
        cameraRing: [0, 0, 1.7, 0],
        sunDir: [0, 0, 1, 1],
        sunColor: [1, 1, 1, 0.005],
        light: new Float32Array(16),
        viewport: [128, 72, 1 / 128, 1 / 72],
        time: [0, 0.5, 0, 1],
      },
      fData,
    );
    const fBuf = device.createBuffer({
      size: fData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(fBuf, 0, fData);
    const outBuf = device.createBuffer({
      size: 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const readBuf = device.createBuffer({
      size: 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    const encoder = device.createCommandEncoder();
    pass.setRing(ring);
    pass.encode({
      device,
      encoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      frameUniforms: fBuf,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 1.7 },
      ring,
      timeS: 0,
      quality: 'low',
      width: 128,
      height: 72,
    });
    expect(resources.uniformData.length).toBe(SHADOW_UNIFORM_FLOATS);

    const cp = encoder.beginComputePass();
    cp.setPipeline(pipeline);
    cp.setBindGroup(
      0,
      device.createBindGroup({
        layout: g0Layout,
        entries: [
          { binding: 0, resource: { buffer: fBuf } },
          { binding: 1, resource: { buffer: outBuf } },
        ],
      }),
    );
    cp.setBindGroup(1, resources.bindGroup);
    cp.dispatchWorkgroups(1);
    cp.end();
    encoder.copyBufferToBuffer(outBuf, 0, readBuf, 0, 4);
    device.queue.submit([encoder.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    const vis = new Float32Array(readBuf.getMappedRange())[0];
    readBuf.unmap();
    expect(vis).toBe(1);

    // Auto-binds TerrainPass.terrainTileSource (#309) from HifiFrameContext.passes (#152),
    // clears if the tile source tears down, and never overrides an explicit source.
    const tex = device.createTexture({
      size: { width: 67, height: 67, depthOrArrayLayers: 1 },
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING,
    });
    const fakeTileSource: TerrainTileSource = {
      ringKey: '' as TerrainTileSource['ringKey'],
      heightView: tex.createView({ dimension: '2d-array' }),
      slopeView: tex.createView({ dimension: '2d-array' }),
      materialView: tex.createView({ dimension: '2d-array' }),
      generation: 1,
      capacity: 1,
      residentTiles: 0,
      lookupSlot: () => null,
    };
    const fakeTerrainPass = {
      name: 'terrain',
      order: PASS_ORDER.terrain,
      terrainTileSource: fakeTileSource as TerrainTileSource | null,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
    };
    const hifiEncoder = device.createCommandEncoder();
    const hifiCtx: HifiFrameContext = {
      device,
      encoder: hifiEncoder,
      colorView: undefined as unknown as GPUTextureView,
      depthView: undefined as unknown as GPUTextureView,
      frameUniforms: fBuf,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 1.7 },
      ring,
      timeS: 0,
      quality: 'low',
      width: 128,
      height: 72,
      passes: [fakeTerrainPass, pass],
    };
    pass.encode(hifiCtx);
    expect(pass.heightfield.terrainSource?.heightView).toBe(fakeTileSource.heightView);

    fakeTerrainPass.terrainTileSource = null;
    pass.encode(hifiCtx);
    expect(pass.heightfield.terrainSource).toBeNull();

    const explicit = new FunctionTerrainSource(device, () => 0, ring.circumferenceM);
    pass.heightfield.setTerrainSource(explicit);
    fakeTerrainPass.terrainTileSource = fakeTileSource;
    pass.encode(hifiCtx);
    expect(pass.heightfield.terrainSource).toBe(explicit);
    device.queue.submit([hifiEncoder.finish()]);

    cleanups.push(() => {
      pass.destroy();
      explicit.destroy();
      tex.destroy();
      readBuf.destroy();
      outBuf.destroy();
      fBuf.destroy();
      expect(gpuErrors).toEqual([]);
    });
  });

  it('runs ContactShadowsRenderPass after prepass and softens translucent foliage occluders (#1056)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const {
      gpu: { device },
      isSoftware,
    } = await getSharedGpu();
    const gpuErrors: string[] = [];
    activeGpuErrors = gpuErrors;

    const W = 128;
    const H = 72;
    const camH = 1.7;
    const vp = mat4();
    const invVp = mat4();
    viewProjection(0, -0.35, 1.1, W / H, vp);
    invert(vp, invVp);
    const elev = 0.42;
    const ring = debugRing();

    const fData = new Float32Array(FRAME_UNIFORM_FLOATS);
    writeFrameUniforms(
      {
        viewProj: vp,
        invViewProj: invVp,
        originToCamera: [0, 0, 0, camH],
        ring: [ring.radiusM, ring.widthM, ring.rimWallHeightM, ring.gravityG],
        cameraRing: [0, 0, camH, 0],
        sunDir: [Math.cos(elev), 0, Math.sin(elev), 1],
        sunColor: [1, 1, 1, 0.005],
        light: new Float32Array(16),
        viewport: [W, H, 1 / W, 1 / H],
        time: [0, 0.5, 0, 1],
      },
      fData,
    );
    const fBuf = device.createBuffer({
      size: fData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(fBuf, 0, fData);

    // Ground plane + small caster box at s in [4.2, 4.5], u in [-0.25, 0.25], height 0.30 m.
    const groundVerts = new Float32Array([
      0.5,
      -15,
      -camH,
      20,
      -15,
      -camH,
      20,
      15,
      -camH,
      0.5,
      -15,
      -camH,
      20,
      15,
      -camH,
      0.5,
      15,
      -camH,
    ]);
    const boxVerts = new Float32Array([
      // Front face (s = 4.2) facing camera
      4.2,
      -0.25,
      -camH,
      4.2,
      0.25,
      -camH,
      4.2,
      0.25,
      -camH + 0.3,
      4.2,
      -0.25,
      -camH,
      4.2,
      0.25,
      -camH + 0.3,
      4.2,
      -0.25,
      -camH + 0.3,
      // Top face
      4.2,
      -0.25,
      -camH + 0.3,
      4.5,
      -0.25,
      -camH + 0.3,
      4.5,
      0.25,
      -camH + 0.3,
      4.2,
      -0.25,
      -camH + 0.3,
      4.5,
      0.25,
      -camH + 0.3,
      4.2,
      0.25,
      -camH + 0.3,
    ]);
    const gBuf = device.createBuffer({
      size: groundVerts.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    const bBuf = device.createBuffer({
      size: boxVerts.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(gBuf, 0, groundVerts);
    device.queue.writeBuffer(bBuf, 0, boxVerts);

    const depthTex = device.createTexture({
      size: { width: W, height: H },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const nrTex = device.createTexture({
      size: { width: W, height: H },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const depthView = depthTex.createView();
    const nrView = nrTex.createView();

    const preMod = device.createShaderModule({
      code: /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> flagVal: vec4<f32>;
@vertex fn vs(@location(0) pos: vec3<f32>) -> @builtin(position) vec4<f32> {
  return frame.viewProj * vec4<f32>(pos, 1.0);
}
@fragment fn fs() -> @location(0) vec4<f32> {
  return vec4<f32>(0.5, 0.5, 0.6, flagVal.x);
}`,
    });
    const preLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    const prePipe = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [preLayout] }),
      vertex: {
        module: preMod,
        entryPoint: 'vs',
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
        ],
      },
      fragment: { module: preMod, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    const opaqueFlagBuf = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const foliageFlagBuf = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(opaqueFlagBuf, 0, new Float32Array([1 / 255, 0, 0, 0]));
    device.queue.writeBuffer(foliageFlagBuf, 0, new Float32Array([3 / 255, 0, 0, 0]));
    const bgOpaque = device.createBindGroup({
      layout: preLayout,
      entries: [
        { binding: 0, resource: { buffer: fBuf } },
        { binding: 1, resource: { buffer: opaqueFlagBuf } },
      ],
    });
    const bgFoliage = device.createBindGroup({
      layout: preLayout,
      entries: [
        { binding: 0, resource: { buffer: fBuf } },
        { binding: 1, resource: { buffer: foliageFlagBuf } },
      ],
    });

    const contactPass = new ContactShadowsRenderPass();
    await contactPass.init(device, ring);
    const resources = contactPass.resources;
    expect(resources).not.toBeNull();
    if (!resources) throw new Error('ContactShadowsRenderPass.resources missing');

    const evalMod = device.createShaderModule({
      code: /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
${shadowAtWgsl(1)}
@group(0) @binding(1) var<storage, read_write> outVis: array<f32>;
@compute @workgroup_size(1)
fn main() {
  outVis[0] = shadowAt(vec3<f32>(3.95, 0.0, -1.7), vec3<f32>(0.0, 0.0, 1.0));
}`,
    });
    const evalIoLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const evalPipe = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [evalIoLayout, resources.layout] }),
      compute: { module: evalMod, entryPoint: 'main' },
    });
    const outBuf = device.createBuffer({
      size: 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const readBuf = device.createBuffer({
      size: 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const evalIoBg = device.createBindGroup({
      layout: evalIoLayout,
      entries: [
        { binding: 0, resource: { buffer: fBuf } },
        { binding: 1, resource: { buffer: outBuf } },
      ],
    });

    const runCase = async (groundBg: GPUBindGroup, boxBg: GPUBindGroup): Promise<number> => {
      const enc = device.createCommandEncoder();
      const rp = enc.beginRenderPass({
        colorAttachments: [
          {
            view: nrView,
            clearValue: { r: 0.5, g: 0.5, b: 1, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
        depthStencilAttachment: {
          view: depthView,
          depthClearValue: 0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.setPipeline(prePipe);
      rp.setBindGroup(0, groundBg);
      rp.setVertexBuffer(0, gBuf);
      rp.draw(groundVerts.length / 3);
      rp.setBindGroup(0, boxBg);
      rp.setVertexBuffer(0, bBuf);
      rp.draw(boxVerts.length / 3);
      rp.end();

      contactPass.encode({
        device,
        encoder: enc,
        colorView: nrView,
        depthView,
        frameUniforms: fBuf,
        view: emptyViewState(),
        origin: { absS: 0, u: 0, h: camH },
        ring,
        timeS: 0,
        quality: 'high',
        width: W,
        height: H,
        prepassRan: true,
        targets: {
          internalWidth: W,
          internalHeight: H,
          views: { normalRoughness: nrView },
        },
      } as unknown as HifiFrameContext);

      expect(resources.uniformData[SHADOW_UNIFORM_OFFSETS.contactInfo]).toBe(1);
      const cp = enc.beginComputePass();
      cp.setPipeline(evalPipe);
      cp.setBindGroup(0, evalIoBg);
      cp.setBindGroup(1, resources.bindGroup);
      cp.dispatchWorkgroups(1);
      cp.end();
      enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, 4);
      device.queue.submit([enc.finish()]);
      await readBuf.mapAsync(GPUMapMode.READ);
      const v = new Float32Array(readBuf.getMappedRange())[0] as number;
      readBuf.unmap();
      return v;
    };

    const solidVis = await runCase(bgOpaque, bgOpaque);
    const foliageOnGroundVis = await runCase(bgOpaque, bgFoliage);
    const foliageOnFoliageVis = await runCase(bgFoliage, bgFoliage);

    expect(solidVis).toBeLessThan(0.25);
    expect(foliageOnGroundVis).toBeGreaterThan(0.35);
    expect(foliageOnGroundVis).toBeLessThan(0.65);
    expect(foliageOnFoliageVis).toBeGreaterThan(0.6);
    expect(foliageOnFoliageVis).toBeLessThan(0.85);

    // Regression guard (#1190): simulate an earlier pass in the SAME CommandEncoder binding
    // ShadowResources.bindGroup (holding the previous frame's contact shadow texture) BEFORE
    // ContactShadowsRenderPass resizes, downgrades to 'low', or releases on prepassRan=false.
    // Must submit cleanly with zero "Destroyed texture [Texture \"contact shadows\"]" errors.
    const smallW = 96;
    const smallH = 54;
    const smallDepth = device.createTexture({
      size: { width: smallW, height: smallH },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const smallNr = device.createTexture({
      size: { width: smallW, height: smallH },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const runPreBoundTransition = async (opts: {
      w: number;
      h: number;
      depth: GPUTexture;
      nr: GPUTexture;
      quality: 'high' | 'low';
      prepassRan: boolean;
    }): Promise<void> => {
      const enc = device.createCommandEncoder();
      // Earlier pass (order < 155) binds previous frame's ShadowResources.bindGroup.
      const pre = enc.beginComputePass();
      pre.setPipeline(evalPipe);
      pre.setBindGroup(0, evalIoBg);
      pre.setBindGroup(1, resources.bindGroup);
      pre.dispatchWorkgroups(1);
      pre.end();

      // ContactShadowsRenderPass (order 155) resizes / downgrades / releases in the SAME encoder.
      contactPass.encode({
        device,
        encoder: enc,
        colorView: undefined as unknown as GPUTextureView,
        depthView: opts.depth.createView(),
        frameUniforms: fBuf,
        view: emptyViewState(),
        origin: { absS: 0, u: 0, h: camH },
        ring,
        timeS: 0,
        quality: opts.quality,
        width: opts.w,
        height: opts.h,
        prepassRan: opts.prepassRan,
        targets: {
          internalWidth: opts.w,
          internalHeight: opts.h,
          views: { normalRoughness: opts.nr.createView() },
        },
      } as unknown as HifiFrameContext);

      // Downstream lit pass (order > 155) binds the updated ShadowResources.bindGroup.
      const post = enc.beginComputePass();
      post.setPipeline(evalPipe);
      post.setBindGroup(0, evalIoBg);
      post.setBindGroup(1, resources.bindGroup);
      post.dispatchWorkgroups(1);
      post.end();

      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
    };

    // 1. Dynamic-resolution resize 128x72 -> 96x54 in same CommandEncoder.
    await runPreBoundTransition({
      w: smallW,
      h: smallH,
      depth: smallDepth,
      nr: smallNr,
      quality: 'high',
      prepassRan: true,
    });
    // 2. Hero -> laptop ('low') downgrade in same CommandEncoder.
    await runPreBoundTransition({
      w: smallW,
      h: smallH,
      depth: smallDepth,
      nr: smallNr,
      quality: 'low',
      prepassRan: true,
    });
    // 3. Re-enable hero then drop prepassRan=false in same CommandEncoder.
    await runPreBoundTransition({
      w: W,
      h: H,
      depth: depthTex,
      nr: nrTex,
      quality: 'high',
      prepassRan: true,
    });
    await runPreBoundTransition({
      w: W,
      h: H,
      depth: depthTex,
      nr: nrTex,
      quality: 'high',
      prepassRan: false,
    });

    // 4. ShadowsPass live high -> low -> high quality toggle in the same CommandEncoder after
    //    an earlier pass bound ShadowResources.bindGroup must not destroy the cascade map mid-submit (#1277).
    const shadowsPass = new ShadowsPass();
    await shadowsPass.init(device, ring);
    const qualities = isSoftware
      ? (['high', 'low', 'high'] as const)
      : (['high', 'low', 'high', 'low'] as const);
    for (const q of qualities) {
      const enc = device.createCommandEncoder();
      const pre = enc.beginComputePass();
      pre.setPipeline(evalPipe);
      pre.setBindGroup(0, evalIoBg);
      pre.setBindGroup(1, resources.bindGroup);
      pre.dispatchWorkgroups(1);
      pre.end();

      shadowsPass.encode({
        device,
        encoder: enc,
        colorView: undefined as unknown as GPUTextureView,
        depthView: depthTex.createView(),
        frameUniforms: fBuf,
        view: emptyViewState(),
        origin: { absS: 0, u: 0, h: camH },
        ring,
        timeS: 0,
        quality: q,
        width: W,
        height: H,
      });

      const post = enc.beginComputePass();
      post.setPipeline(evalPipe);
      post.setBindGroup(0, evalIoBg);
      post.setBindGroup(1, resources.bindGroup);
      post.dispatchWorkgroups(1);
      post.end();

      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
    }

    cleanups.push(() => {
      shadowsPass.destroy();
      contactPass.destroy();
      smallDepth.destroy();
      smallNr.destroy();
      readBuf.destroy();
      outBuf.destroy();
      opaqueFlagBuf.destroy();
      foliageFlagBuf.destroy();
      nrTex.destroy();
      depthTex.destroy();
      bBuf.destroy();
      gBuf.destroy();
      fBuf.destroy();
      expect(gpuErrors).toEqual([]);
    });
  });
});
