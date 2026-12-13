// Browser WebGPU tests for Prototype #3B volumetric froxel cloud-shadow coupling,
// temporal ping-pong stabilization, anti-streaking cut resets, and Metal 3 GPU timing (#5376).
import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORM_OFFSETS,
  FRAME_UNIFORMS_BYTES,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RingSpec,
  VIEW_SNAPSHOT_BYTES,
} from '@arcward/core';
import { createLightSample, lightAtInto, lightUniforms, timeForDayFraction } from '@arcward/light';
import { afterEach, describe, expect, it } from 'vitest';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { skyPresetById } from '../sky/presets.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { AtmosphereHifiApplyPass } from './apply-pass.ts';
import { HifiSkyPass } from './hifi-sky-pass.ts';
import { createAtmosphereHifiPass, flag as hifiFlag } from './pass.ts';

const W = 128;
const H = 72;

const DARK_GROUND_WGSL = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct GroundParams {
  geom: vec4<f32>,
  color: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: GroundParams;

struct VOut {
  @builtin(position) pos: vec4<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let gx = vid % 33u;
  let gy = vid / 33u;
  let uNorm = (f32(gx) / 32.0) * 2.0 - 1.0;
  let vNorm = f32(gy) / 32.0;
  let maxDist = params.geom.x;
  let ds = (vNorm * vNorm) * maxDist;
  let du = uNorm * min(params.geom.y, max(ds * 2.2, 2000.0));
  let relZ = (ds * ds) / (2.0 * params.geom.z) - params.geom.w;
  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(vec3<f32>(ds, du, relZ), 1.0);
  return out;
}

@fragment
fn fs() -> @location(0) vec4<f32> {
  return vec4<f32>(params.color.rgb, 1.0);
}
`;

class DarkFloorPass implements RenderPass {
  readonly name = 'froxel-dark-floor';
  readonly order = 200;
  #device: GPUDevice | null = null;
  #pipe: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #buf: GPUBuffer | null = null;
  #bg: GPUBindGroup | null = null;
  #boundFrame: GPUBuffer | null = null;
  #idx: GPUBuffer | null = null;
  #idxCount = 0;

  async init(device: GPUDevice): Promise<void> {
    this.#device = device;
    this.#layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    this.#buf = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const mod = device.createShaderModule({ code: DARK_GROUND_WGSL });
    this.#pipe = await device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.#layout] }),
      vertex: { module: mod, entryPoint: 'vs' },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    const idx = new Uint16Array(32 * 32 * 6);
    let k = 0;
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const a = y * 33 + x;
        const b = a + 1;
        const c = a + 33;
        const d = c + 1;
        idx[k++] = a;
        idx[k++] = b;
        idx[k++] = c;
        idx[k++] = b;
        idx[k++] = d;
        idx[k++] = c;
      }
    }
    this.#idxCount = idx.length;
    this.#idx = device.createBuffer({
      size: idx.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.#idx, 0, idx);
  }

  setRing(): void {}

  encode(ctx: FrameContext): void {
    if (!this.#device || !this.#pipe || !this.#layout || !this.#buf || !this.#idx) return;
    if (!this.#bg || this.#boundFrame !== ctx.frameUniforms) {
      this.#bg = this.#device.createBindGroup({
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: this.#buf } },
        ],
      });
      this.#boundFrame = ctx.frameUniforms;
    }
    const data = new Float32Array([
      40_000,
      ctx.ring.widthM * 0.45,
      ctx.ring.radiusM,
      ctx.view.h,
      0.03,
      0.03,
      0.03,
      1,
    ]);
    this.#device.queue.writeBuffer(this.#buf, 0, data);
    const p = ctx.encoder.beginRenderPass({
      colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: ctx.depthView, depthLoadOp: 'load', depthStoreOp: 'store' },
    });
    p.setPipeline(this.#pipe);
    p.setBindGroup(0, this.#bg);
    p.setIndexBuffer(this.#idx, 'uint16');
    p.drawIndexed(this.#idxCount);
    p.end();
  }

  destroy(): void {
    this.#buf?.destroy();
    this.#idx?.destroy();
  }
}

async function waitFor(cond: () => boolean, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for passes');
    await new Promise((r) => setTimeout(r, 10));
  }
}

function roiMeanLuma(rgba: Uint8Array, y0: number, y1: number): number {
  let sum = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = 16; x < W - 16; x++) {
      const i = (y * W + x) * 4;
      sum += 0.2126 * (rgba[i] ?? 0) + 0.7152 * (rgba[i + 1] ?? 0) + 0.0722 * (rgba[i + 2] ?? 0);
      n++;
    }
  }
  return n > 0 ? sum / (n * 255) : 0;
}

function makeCloudMatrix(): Float32Array {
  // Maps camRel xy within [-15 km, +15 km] into [0, 1]^2 shadow UVs.
  const m = new Float32Array(16);
  const invSpan = 1 / 30_000;
  m[0] = invSpan;
  m[5] = invSpan;
  m[10] = 1;
  m[12] = 0.5;
  m[13] = 0.5;
  m[15] = 1;
  return m;
}

function writeConstantTex2D(
  device: GPUDevice,
  value: number,
  size = 32,
): { tex: GPUTexture; view: GPUTextureView } {
  const tex = device.createTexture({
    label: `froxel-test-cloud-${value}`,
    size: { width: size, height: size },
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = value;
    data[i + 1] = value;
    data[i + 2] = value;
    data[i + 3] = 255;
  }
  device.queue.writeTexture(
    { texture: tex },
    data,
    { bytesPerRow: size * 4 },
    { width: size, height: size },
  );
  return { tex, view: tex.createView() };
}

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function startTestRenderer(ring: RingSpec, volumetrics: boolean) {
  const prepare = createAtmosphereHifiPass({ volumetrics });
  const ground = new DarkFloorPass();
  const hifiSky = new HifiSkyPass(prepare);
  const apply = new AtmosphereHifiApplyPass(prepare);
  const passes: RenderPass[] = [prepare, ground, hifiSky, apply];
  const view = new FakeView(new ArrayBuffer(VIEW_SNAPSHOT_BYTES));
  const errors: unknown[] = [];
  const renderer = new Renderer({
    size: { width: W, height: H },
    quality: 'high',
    flags: new Set([hifiFlag]),
    view,
    passes: passes.map((p) => ({ id: p.name, module: { default: () => p } })),
    onFatal: (reason) => errors.push(reason),
  });
  cleanups.push(() => renderer.destroy());
  await renderer.start();
  renderer.setRing(ring);
  await waitFor(() => renderer.stats.passes.length === passes.length);
  return { renderer, prepare, view, errors };
}

function buildReversedZProj(fovYRad: number, aspect: number, nearM: number): Float32Array {
  // Camera along +X (s), right +Y (u), up +Z (h).
  const f = 1 / Math.tan(0.5 * fovYRad);
  const m = new Float32Array(16);
  // x_clip = -(f/aspect)*y_cam, y_clip = f*z_cam, z_clip = nearM, w_clip = x_cam
  m[4] = -f / aspect;
  m[9] = f;
  m[14] = nearM;
  m[3] = 1;
  return m;
}

describe('AtmosphereHifi volumetric froxel cloud-shadow & temporal ping-pong (#5376)', () => {
  it('matches baseline bit-for-bit when volumetrics are disabled', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const orbital = skyPresetById('orbital').spec;
    const a = await startTestRenderer(orbital, false);
    const b = await startTestRenderer(orbital, false);
    const pose = {
      ts0: 0,
      s: 0,
      u: 0,
      h: 1200,
      yaw: 0,
      pitch: -0.04,
      fovRad: Math.PI / 4,
      timeS: 20_000,
    };
    a.view.set(pose, true);
    b.view.set(pose, true);
    const frameA = (await captureFrame(a.renderer)).rgba;
    const frameB = (await captureFrame(b.renderer)).rgba;
    let maxDiff = 0;
    for (let i = 0; i < frameA.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs((frameA[i] ?? 0) - (frameB[i] ?? 0)));
    }
    expect(maxDiff).toBe(0);
    expect(a.errors).toEqual([]);
    expect(b.errors).toEqual([]);
    expect(a.prepare.stats.volumetricsEnabled).toBe(false);
    expect(a.prepare.stats.froxelW).toBe(32);
    expect(a.prepare.stats.froxelH).toBe(16);
  });

  it('modulates froxels via cloudShadowView and clears temporal streaks cleanly on camera cut', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const ring = skyPresetById('orbital').spec;
    const { renderer, prepare, view, errors } = await startTestRenderer(ring, true);
    const device = renderer.device;
    if (!device) throw new Error('missing WebGPU device');

    const timeS = timeForDayFraction(ring, 0, 0.34);
    const pose = { ts0: 0, s: 100, u: 0, h: 900, yaw: 0, pitch: -0.05, fovRad: Math.PI / 4, timeS };
    view.set(pose, true);

    const cloudMat = makeCloudMatrix();
    const white = writeConstantTex2D(device, 255);
    const black = writeConstantTex2D(device, 0);
    cleanups.push(() => {
      white.tex.destroy();
      black.tex.destroy();
    });

    prepare.setCloudShadow({
      view: white.view,
      matrix: cloudMat,
      enabled: true,
      shaftStrength: 1.0,
    });
    for (let i = 0; i < 4; i++) await captureFrame(renderer);
    const clearRgba = (await captureFrame(renderer)).rgba;
    const clearLuma = roiMeanLuma(clearRgba, 42, 66);

    expect(prepare.stats.froxelW).toBe(64);
    expect(prepare.stats.froxelH).toBe(36);
    expect(prepare.stats.froxelHistoryResets).toBe(1);

    // Smooth camera glide preserves temporal history (no reset).
    view.set({ ...pose, s: 105, yaw: 0.02 }, false);
    await captureFrame(renderer);
    expect(prepare.stats.froxelHistoryResets).toBe(1);

    // Dark cloud overhang converges via ping-pong and visibly dims foreground solar scatter.
    prepare.setCloudShadow({
      view: black.view,
      matrix: cloudMat,
      enabled: true,
      shaftStrength: 1.0,
    });
    for (let i = 0; i < 6; i++) await captureFrame(renderer);
    const shadowRgba = (await captureFrame(renderer)).rgba;
    const shadowLuma = roiMeanLuma(shadowRgba, 42, 66);
    expect(clearLuma - shadowLuma).toBeGreaterThan(0.02);

    // Simultaneous clear-sky toggle + rapid camera cut (> 80 m & 90 deg turn) must reset history immediately.
    prepare.setCloudShadow({
      view: white.view,
      matrix: cloudMat,
      enabled: true,
      shaftStrength: 1.0,
    });
    view.set({ ...pose, s: 360, yaw: Math.PI * 0.5 }, true);
    const postCutRgba = (await captureFrame(renderer)).rgba;
    const postCutLuma = roiMeanLuma(postCutRgba, 42, 66);
    expect(prepare.stats.froxelHistoryResets).toBeGreaterThanOrEqual(2);
    expect(postCutLuma).toBeGreaterThan(shadowLuma + (clearLuma - shadowLuma) * 0.85);
    expect(errors).toEqual([]);
  });

  it('meets < 0.25 ms Metal 3 GPU timestamp budget for 64x36x32 volumetric froxel compute (gpu.atmoHifi)', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter?.features.has('timestamp-query') || isSoftwareWebGpuAdapter(adapter)) {
      return;
    }
    const requiredFeatures: GPUFeatureName[] = ['timestamp-query'];
    if (adapter.features.has('shader-f16')) requiredFeatures.push('shader-f16');
    const device = await adapter.requestDevice({ requiredFeatures });
    cleanups.push(() => device.destroy());
    device.pushErrorScope('validation');

    const ring = skyPresetById('orbital').spec;
    const timeS = timeForDayFraction(ring, 0, 0.34);
    const prepare = createAtmosphereHifiPass({
      volumetrics: { enabled: true, froxelW: 64, froxelH: 36, temporalBlend: 0.88 },
    });
    const apply = new AtmosphereHifiApplyPass(prepare);
    await prepare.init(device, ring);
    await apply.init(device, ring);
    cleanups.push(() => {
      apply.destroy();
      prepare.destroy();
    });

    const w = 1920;
    const h = 1080;
    const colorTex = device.createTexture({
      size: { width: w, height: h },
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const depthTex = device.createTexture({
      size: { width: w, height: h },
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const colorView = colorTex.createView();
    const depthView = depthTex.createView();
    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const cloud = writeConstantTex2D(device, 180, 64);
    const qs = device.createQuerySet({ type: 'timestamp', count: 4 });
    const qResolve = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    });
    const qRead = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    cleanups.push(() => {
      colorTex.destroy();
      depthTex.destroy();
      frameBuf.destroy();
      cloud.tex.destroy();
      qs.destroy();
      qResolve.destroy();
      qRead.destroy();
    });

    const vp = buildReversedZProj(Math.PI / 4, w / h, 0.5);
    const invVp = new Float32Array(16);
    // Approximate inverse for camera ray reconstruction in shader test.
    invVp[1] = -Math.tan(Math.PI / 8) * (w / h);
    invVp[6] = Math.tan(Math.PI / 8);
    invVp[8] = 1;
    invVp[15] = 1;

    const frameF32 = new Float32Array(FRAME_UNIFORM_FLOATS);
    frameF32.set(vp, FRAME_UNIFORM_OFFSETS.viewProj);
    frameF32.set(invVp, FRAME_UNIFORM_OFFSETS.invViewProj);
    frameF32.set(vp, FRAME_UNIFORM_OFFSETS.prevViewProj);
    frameF32.set([ring.radiusM, ring.widthM, 2500, 9.81], FRAME_UNIFORM_OFFSETS.ring);
    frameF32.set([0, 0, 900, 0], FRAME_UNIFORM_OFFSETS.cameraRing);
    frameF32.set([w, h, 1 / w, 1 / h], FRAME_UNIFORM_OFFSETS.viewport);
    frameF32.set([timeS, 0.34, 0, 1], FRAME_UNIFORM_OFFSETS.time);
    frameF32.set([w, h, 1 / w, 1 / h], FRAME_UNIFORM_OFFSETS.internalSize);
    frameF32.set([w, h, 1 / w, 1 / h], FRAME_UNIFORM_OFFSETS.outputSize);
    const light = createLightSample();
    lightAtInto(ring, 0, 0, timeS, light);
    frameF32.set([...light.sunDirLocal, light.sunVisible], FRAME_UNIFORM_OFFSETS.sunDir);
    frameF32.set([2.5, 2.3, 2.0, 0.005], FRAME_UNIFORM_OFFSETS.sunColor);
    lightUniforms(
      ring,
      timeS,
      frameF32.subarray(FRAME_UNIFORM_OFFSETS.light, FRAME_UNIFORM_OFFSETS.light + 16),
    );
    frameF32.set([1, 1, 1, 1], FRAME_UNIFORM_OFFSETS.artDials);
    device.queue.writeBuffer(frameBuf, 0, frameF32);
    prepare.setCloudShadow({
      view: cloud.view,
      matrix: makeCloudMatrix(),
      enabled: true,
      shaftStrength: 0.9,
    });

    const baseView = { ...emptyViewState(), h: 900, timeS };
    const froxSamples: number[] = [];
    const applySamples: number[] = [];
    const totalMs: number[] = [];
    for (let i = 0; i < 16; i++) {
      const enc = device.createCommandEncoder();
      // Seed non-sky depth (0.05) on frame 0+ so Early-Z apply pass executes full aerial blending.
      const clearPass = enc.beginRenderPass({
        colorAttachments: [
          {
            view: colorView,
            loadOp: 'clear',
            clearValue: { r: 0.05, g: 0.05, b: 0.05, a: 1 },
            storeOp: 'store',
          },
        ],
        depthStencilAttachment: {
          view: depthView,
          depthLoadOp: 'clear',
          depthClearValue: 0.05,
          depthStoreOp: 'store',
        },
      });
      clearPass.end();

      let compTimed = false;
      let rendTimed = false;
      const proxyEnc = {
        beginComputePass(desc?: GPUComputePassDescriptor) {
          compTimed = true;
          return enc.beginComputePass({
            ...desc,
            timestampWrites: { querySet: qs, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 },
          });
        },
        beginRenderPass(desc: GPURenderPassDescriptor) {
          rendTimed = true;
          return enc.beginRenderPass({
            ...desc,
            timestampWrites: { querySet: qs, beginningOfPassWriteIndex: 2, endOfPassWriteIndex: 3 },
          });
        },
        copyBufferToBuffer: enc.copyBufferToBuffer.bind(enc),
      } as unknown as GPUCommandEncoder;

      const ctx: FrameContext = {
        device,
        encoder: proxyEnc,
        frameUniforms: frameBuf,
        colorView,
        depthView,
        width: w,
        height: h,
        quality: 'high',
        timeS,
        origin: { absS: 0, u: 0, h: 900 },
        view: baseView,
        ring,
      };
      prepare.encode(ctx);
      apply.encode(ctx);
      if (compTimed && rendTimed) {
        enc.resolveQuerySet(qs, 0, 4, qResolve, 0);
        enc.copyBufferToBuffer(qResolve, 0, qRead, 0, 32);
      }
      device.queue.submit([enc.finish()]);
      if (compTimed && rendTimed) {
        await qRead.mapAsync(GPUMapMode.READ);
        const ts = new BigUint64Array(qRead.getMappedRange());
        const froxMs = Number((ts[1] ?? 0n) - (ts[0] ?? 0n)) / 1e6;
        const appMs = Number((ts[3] ?? 0n) - (ts[2] ?? 0n)) / 1e6;
        qRead.unmap();
        if (i >= 4) {
          froxSamples.push(froxMs);
          applySamples.push(appMs);
          totalMs.push(froxMs + appMs);
        }
      }
    }
    froxSamples.sort((a, b) => a - b);
    applySamples.sort((a, b) => a - b);
    totalMs.sort((a, b) => a - b);
    const froxMedianMs = froxSamples[Math.floor(froxSamples.length / 2)] ?? 0;
    const applyMedianMs = applySamples[Math.floor(applySamples.length / 2)] ?? 0;
    const medianMs = totalMs[Math.floor(totalMs.length / 2)] ?? 0;
    console.info(
      `[atmo-hifi-volumetrics] 1920x1080 Metal 3 median: froxel(64x36x32)=${froxMedianMs.toFixed(4)} ms, apply=${applyMedianMs.toFixed(4)} ms, combined=${medianMs.toFixed(4)} ms`,
    );
    expect(totalMs.length).toBeGreaterThanOrEqual(8);
    const valErr = await device.popErrorScope();
    expect(valErr?.message ?? null).toBeNull();
    expect(froxMedianMs).toBeGreaterThan(0);
    expect(froxMedianMs).toBeLessThan(0.25);
  });
});
