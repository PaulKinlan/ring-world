// WebGPU tests for the model pass (render-model-pass, #1102), with a cube built in memory
// standing in for the model store:
// - found behind ?flags=models, not without it;
// - both shader modules compile;
// - one frame: a cube instance changes pixels and writes depth; zero instances leave the
//   frame byte-identical and open no render pass;
// - the prepass writes depth, normal and motion, and the lit pass at depth 'equal' then
//   draws the same pixels;
// - the cube casts a shadow into the cascades (sampled the way shadowAt samples them);
// - steady-state frames create no GPU objects;
// - a model listing its material names in another order renders as its base-order twin.
import {
  type DecodedModel,
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  type FrameContext,
  MODEL_INSTANCE_STRIDE,
  type ViewState,
  writeFrameUniforms,
} from '@arcward/core';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { invert, mat4, NEAR_M, transform, viewProjection } from '../frame/camera.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { CascadeShadowPart } from '../shadows/cascade-part.ts';
import { SHADOW_BINDING, SHADOW_UNIFORMS_WGSL } from '../shadows/layout.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { octEncode } from '../wgsl/octahedral.ts';
import { MODEL_MATERIAL_SLOTS } from './material/palette.ts';
import {
  MODEL_CASTER_WGSL,
  MODEL_HDR_CAP,
  MODEL_SHADER_F16_WGSL,
  MODEL_SHADER_WGSL,
} from './model.wgsl.ts';
import * as localPassModule from './pass.ts';
import { MODELS_PASS_ORDER, ModelPass, type ModelPassOptions, flag as modelsFlag } from './pass.ts';

const W = 64;
const H = 64;
const FOV = 1.2;
const CAM_H = 2;
const SUN: [number, number, number] = normalize3([-0.45, 0.25, 0.86]);

const cleanups: (() => void)[] = [];
let sharedRigGpu: {
  device: GPUDevice;
  software: boolean;
  errors: string[];
} | null = null;
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});
afterAll(() => {
  sharedRigGpu?.device.destroy();
  sharedRigGpu = null;
});

async function getSharedRigGpu() {
  if (sharedRigGpu) {
    sharedRigGpu.errors.length = 0;
    return sharedRigGpu;
  }
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('no adapter');
  const software = isSoftwareWebGpuAdapter(adapter);
  const device = await adapter.requestDevice();
  const errors: string[] = [];
  device.addEventListener('uncapturederror', (e) => errors.push(e.error.message));
  sharedRigGpu = { device, software, errors };
  return sharedRigGpu;
}

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

function normalize3(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** A unit cube, base centred on the origin, in the model file's space (+y up, CCW out). */
/** A 1 m cube; `faceIds` (6, one per face) are the material ids in its masks, default all 0. */
function cubeModel(faceIds: readonly number[] = [0, 0, 0, 0, 0, 0]): DecodedModel {
  type V = [number, number, number];
  // Normal n with tangents a, b where a x b = n, so (-a-b, a-b, a+b, -a+b) is CCW seen from outside.
  const faces: [V, V, V][] = [
    [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
    [
      [-1, 0, 0],
      [0, 0, 1],
      [0, 1, 0],
    ],
    [
      [0, 1, 0],
      [0, 0, 1],
      [1, 0, 0],
    ],
    [
      [0, -1, 0],
      [1, 0, 0],
      [0, 0, 1],
    ],
    [
      [0, 0, 1],
      [1, 0, 0],
      [0, 1, 0],
    ],
    [
      [0, 0, -1],
      [0, 1, 0],
      [1, 0, 0],
    ],
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const masks: number[] = [];
  const indices: number[] = [];
  const corners: [number, number][] = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ];
  for (const [f, [n, a, b]] of faces.entries()) {
    const base = positions.length / 3;
    const [ex, ey] = octEncode(n[0], n[1], n[2]);
    for (const [ka, kb] of corners) {
      positions.push(
        0.5 * (n[0] + ka * a[0] + kb * b[0]),
        0.5 + 0.5 * (n[1] + ka * a[1] + kb * b[1]),
        0.5 * (n[2] + ka * a[2] + kb * b[2]),
      );
      normals.push(Math.round((ex * 2 - 1) * 32767), Math.round((ey * 2 - 1) * 32767));
      uvs.push(ka > 0 ? 65535 : 0, kb > 0 ? 65535 : 0);
      masks.push(faceIds[f] ?? 0, 255, 0, 0);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const idx = new Uint16Array(indices);
  return {
    positions: new Float32Array(positions),
    normalsOct: new Int16Array(normals),
    uvs: new Uint16Array(uvs),
    masks: new Uint8Array(masks),
    indices: idx,
    // Every level is the whole cube: enough to exercise level choice and cross-fades.
    lods: [
      { firstIndex: 0, indexCount: idx.length },
      { firstIndex: 0, indexCount: idx.length },
      { firstIndex: 0, indexCount: idx.length },
    ],
    boundsM: { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5], radius: Math.sqrt(0.25 + 1 + 0.25) },
  };
}

/** One instance record (core MODEL_INSTANCE_FIELD order). */
function instances(...list: [number, number, number, number, number, number][]): Float32Array {
  const out = new Float32Array(list.length * MODEL_INSTANCE_STRIDE);
  list.forEach(([x, y, z, yaw, scale, fade], i) => {
    out.set([x, y, z, yaw, scale, 0, 0.5, fade], i * MODEL_INSTANCE_STRIDE);
  });
  return out;
}

function halfToFloat(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (f / 1024);
  if (e === 31) return f ? Number.NaN : s * Number.POSITIVE_INFINITY;
  return s * 2 ** (e - 15) * (1 + f / 1024);
}

async function rig(material?: ModelPassOptions['material']) {
  const { device, software, errors } = await getSharedRigGpu();
  const ring = debugRing();
  const tex = (format: GPUTextureFormat, extra = 0) =>
    device.createTexture({
      size: [W, H],
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | extra,
    });
  const color = tex('rgba16float');
  const depth = tex('depth32float');
  const normal = tex('rgba8unorm');
  const motion = tex('rg16float');
  const frameUniforms = device.createBuffer({
    size: FRAME_UNIFORMS_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const view: ViewState = emptyViewState();
  view.ts0 = 0;
  view.s = 100;
  view.u = 0;
  view.h = CAM_H;
  view.fovRad = FOV;
  view.pitch = -0.15;

  const vp = mat4();
  const ivp = mat4();
  const uniformData = new Float32Array(FRAME_UNIFORM_FLOATS);
  function writeUniforms(): void {
    viewProjection(view.yaw, view.pitch, FOV, W / H, vp);
    invert(vp, ivp);
    const px = [W, H, 1 / W, 1 / H] as const;
    writeFrameUniforms(
      {
        viewProj: vp,
        invViewProj: ivp,
        originToCamera: [0, 0, 0, CAM_H],
        ring: [ring.radiusM, ring.widthM, 0, 1],
        cameraRing: [0, 0, CAM_H, 0],
        sunDir: [SUN[0], SUN[1], SUN[2], 1],
        sunColor: [3, 2.9, 2.7, 0.0047],
        light: new Float32Array(16),
        viewport: px,
        time: [0, 0.5, 0, 1],
      },
      uniformData,
    );
    device.queue.writeBuffer(frameUniforms, 0, uniformData);
  }
  writeUniforms();

  const ctx: HifiFrameContext = {
    device,
    encoder: null as unknown as GPUCommandEncoder,
    colorView: color.createView(),
    depthView: depth.createView(),
    frameUniforms,
    view,
    origin: { absS: 100, u: 0, h: 0 },
    ring,
    timeS: 0,
    quality: 'low',
    width: W,
    height: H,
  };

  const pass = new ModelPass({ getModel: () => cube, material });
  const cube = cubeModel();
  await pass.init(device, ring);
  cleanups.push(() => {
    pass.destroy();
    color.destroy();
    depth.destroy();
    normal.destroy();
    motion.destroy();
    frameUniforms.destroy();
  });

  /** Clears colour and depth (as the core does), then runs `body` on one encoder. */
  function frame(body: (enc: GPUCommandEncoder) => void): void {
    const enc = device.createCommandEncoder();
    enc
      .beginRenderPass({
        colorAttachments: [
          {
            view: ctx.colorView,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0.01, g: 0.02, b: 0.03, a: 1 },
          },
        ],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      })
      .end();
    ctx.encoder = enc;
    ctx.prepassRan = false;
    body(enc);
    device.queue.submit([enc.finish()]);
  }

  /** The lit pass alone, without a prepass ('greater' and depth write). */
  function litFrame(): void {
    frame(() => pass.encode(ctx));
  }

  /** The prepass (as PrepassPass opens it), then the lit pass at depth 'equal'. */
  function prepassFrame(): void {
    frame((enc) => {
      pass.preparePrepass(ctx);
      const rp = enc.beginRenderPass({
        colorAttachments: [
          {
            view: normal.createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0.5, g: 0.5, b: 1, a: 0 },
          },
          {
            view: motion.createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 2, g: 2, b: 0, a: 0 },
          },
        ],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthLoadOp: 'load',
          depthStoreOp: 'store',
        },
      });
      pass.prepass(ctx, rp);
      rp.end();
      ctx.prepassRan = true;
      pass.encode(ctx);
    });
  }

  async function read(texture: GPUTexture, bytesPerPixel: number): Promise<Uint8Array> {
    const bytesPerRow = Math.ceil((W * bytesPerPixel) / 256) * 256;
    const buf = device.createBuffer({
      size: bytesPerRow * H,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture }, { buffer: buf, bytesPerRow }, { width: W, height: H });
    device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buf.getMappedRange());
    const out = new Uint8Array(W * H * bytesPerPixel);
    for (let y = 0; y < H; y++) {
      out.set(
        src.subarray(y * bytesPerRow, y * bytesPerRow + W * bytesPerPixel),
        y * W * bytesPerPixel,
      );
    }
    buf.unmap();
    buf.destroy();
    return out;
  }

  const readColor = async () => {
    const b = await read(color, 8);
    const u16 = new Uint16Array(b.buffer);
    return Float32Array.from(u16, halfToFloat);
  };
  const readDepth = async () => new Float32Array((await read(depth, 4)).buffer);
  const readNormal = () => read(normal, 4);
  const readColorBytes = () => read(color, 8);

  async function settled(): Promise<string[]> {
    await device.queue.onSubmittedWorkDone();
    return errors;
  }

  return {
    device,
    software,
    ring,
    view,
    ctx,
    pass,
    writeUniforms,
    frame,
    litFrame,
    prepassFrame,
    readColor,
    readColorBytes,
    readDepth,
    readNormal,
    settled,
  };
}

/** Pixel index of the camera-relative point p, or -1 if off screen. */
function pixelOf(view: ViewState, p: [number, number, number]): number {
  const vp = mat4();
  viewProjection(view.yaw, view.pitch, FOV, W / H, vp);
  const c = transform(vp, p[0], p[1], p[2], 1, new Float64Array(4));
  const x = c[0] as number;
  const y = c[1] as number;
  const w = c[3] as number;
  const px = Math.floor(((x / w) * 0.5 + 0.5) * W);
  const py = Math.floor((0.5 - (y / w) * 0.5) * H);
  if (px < 0 || px >= W || py < 0 || py >= H) return -1;
  return py * W + px;
}

// A 2 m cube standing on the ground 8 m ahead, centre at about 1 m above the ground.
const CUBE_X = 8;
const GROUND_Z = -CAM_H;
const CUBE = instances([CUBE_X, 0, GROUND_Z, 0.4, 2, 1]);
const CUBE_CENTRE: [number, number, number] = [CUBE_X, 0, GROUND_Z + 1];

describe('ModelPass discovery and shaders', () => {
  it('is discovered behind ?flags=models only, between trees and ground cover', () => {
    const all = [{ id: 'models', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((e) => e.id === 'models');
    expect(entry?.module.flag).toBe('models');
    expect(modelsFlag).toBe('models');
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'models')).toBe(false);
    expect(enabledPasses(all, new Set(['models'])).some((e) => e.id === 'models')).toBe(true);
    const made = entry?.module.default();
    expect(made?.name).toBe('models');
    expect(made?.order).toBe(MODELS_PASS_ORDER);
    expect(MODELS_PASS_ORDER).toBeGreaterThan(220);
    expect(MODELS_PASS_ORDER).toBeLessThan(240);
  });

  it('compiles the lit/prepass and shadow caster modules', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const adapter = await navigator.gpu.requestAdapter();
    const device = await (adapter as GPUAdapter).requestDevice();
    cleanups.push(() => device.destroy());
    for (const [label, code] of [
      ['models', MODEL_SHADER_WGSL],
      ['models.shadow', MODEL_CASTER_WGSL],
    ] as const) {
      const info = await device.createShaderModule({ label, code }).getCompilationInfo();
      const errs = info.messages.filter((m) => m.type === 'error').map((m) => m.message);
      expect(errs, `${label}: ${errs.join('; ')}`).toEqual([]);
    }
  });
});

describe('ModelPass one frame (WebGPU)', () => {
  it('draws a cube instance: changes pixels and writes depth; zero instances change nothing', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const r = await rig();

    // Zero instances: byte-identical to the cleared frame, and no render pass.
    r.litFrame();
    const empty = await r.readColorBytes();
    const emptyDepth = await r.readDepth();
    let opened = 0;
    r.frame((enc) => {
      const begin = enc.beginRenderPass.bind(enc);
      enc.beginRenderPass = (d: GPURenderPassDescriptor) => {
        opened++;
        return begin(d);
      };
      r.pass.encode(r.ctx);
      r.pass.preparePrepass(r.ctx);
    });
    expect(opened).toBe(0);
    expect(r.pass.hasPrepassWork).toBe(false);
    expect(await r.readColorBytes()).toEqual(empty);

    r.pass.setInstances(CUBE, 1);
    r.litFrame();
    const col = await r.readColor();
    const dep = await r.readDepth();
    const centre = pixelOf(r.view, CUBE_CENTRE);
    expect(centre).toBeGreaterThanOrEqual(0);
    let changed = 0;
    for (let i = 0; i < W * H; i++) {
      if (dep[i] !== emptyDepth[i]) changed++;
    }
    console.log(
      `models: ${changed} px of ${W * H} covered; centre rgb ${[0, 1, 2].map((k) => col[centre * 4 + k]?.toFixed(3)).join(',')} depth ${dep[centre]}`,
    );
    expect(changed).toBeGreaterThan(20);
    expect(dep[centre]).toBeGreaterThan(0);
    expect(dep[0]).toBe(0); // top-left corner is sky
    const lum = (col[centre * 4] as number) + (col[centre * 4 + 1] as number);
    expect(lum).toBeGreaterThan(0.03 + 0.01);
    expect(r.pass.stats.entries).toBe(1);
    expect(r.pass.stats.visible).toBe(1);
    expect(r.pass.stats.drawsLit).toBe(1);

    // Winding: with back faces culled, the face toward the camera (x = CUBE_X - 1) is what
    // is drawn, not the far one. Reversed infinite Z: depth = NEAR / forward distance.
    r.pass.setInstances(instances([CUBE_X, 0, GROUND_Z, 0, 2, 1]), 1);
    r.litFrame();
    const front: [number, number, number] = [CUBE_X - 1, 0, GROUND_Z + 1];
    const fwd = [Math.cos(r.view.pitch), 0, Math.sin(r.view.pitch)] as const;
    const frontDist = front[0] * fwd[0] + front[2] * fwd[2];
    const frontDepth = (await r.readDepth())[pixelOf(r.view, front)] as number;
    expect(frontDepth).toBeCloseTo(NEAR_M / frontDist, 4);

    // Orientation: a model whose body sits 2 m along its nose (+z) and drawn at half scale
    // 4 m ahead lands where the plain cube 8 m ahead does when yaw is 0 (nose along +s), and
    // 4 m to the right (+u) when yaw is pi/2.
    const refDepth = await r.readDepth();
    const nosed = cubeModel();
    for (let i = 2; i < nosed.positions.length; i += 3) {
      nosed.positions[i] = (nosed.positions[i] as number) + 2;
    }
    const nosePass = new ModelPass({ getModel: () => nosed });
    await nosePass.init(r.device, r.ring);
    cleanups.push(() => nosePass.destroy());
    nosePass.setInstances(instances([CUBE_X - 4, 0, GROUND_Z, 0, 2, 1]), 1);
    r.frame(() => nosePass.encode(r.ctx));
    const noseDepth = await r.readDepth();
    let maxRel = 0;
    for (let i = 0; i < W * H; i++) {
      const a = refDepth[i] as number;
      const b = noseDepth[i] as number;
      if ((a === 0) !== (b === 0)) maxRel = 1;
      else if (a > 0) maxRel = Math.max(maxRel, Math.abs(a - b) / a);
    }
    expect(maxRel).toBeLessThan(1e-3);
    nosePass.setInstances(instances([CUBE_X - 4, -4, GROUND_Z, Math.PI / 2, 2, 1]), 1);
    r.frame(() => nosePass.encode(r.ctx));
    const turned = await r.readDepth();
    expect(turned[pixelOf(r.view, [CUBE_X - 4, 0, GROUND_Z + 1])]).toBeGreaterThan(0);
    // Where yaw 0 would have put it: empty.
    expect(turned[pixelOf(r.view, [CUBE_X, -4, GROUND_Z + 1])]).toBe(0);

    // Behind the camera: nothing on screen, but it stays in the shadow list.
    r.pass.setInstances(instances([-8, 0, GROUND_Z, 0, 2, 1]), 1);
    r.litFrame();
    expect(r.pass.stats.entries).toBe(1);
    expect(r.pass.stats.visible).toBe(0);
    expect(await r.readColorBytes()).toEqual(empty);

    // Back to zero: identical to the empty frame again.
    r.pass.setInstances(CUBE, 0);
    r.litFrame();
    expect(await r.readColorBytes()).toEqual(empty);
    expect(await r.settled()).toEqual([]);
  });

  it('prepass writes depth, normal and motion, and the equal-depth lit pass matches the plain lit pass', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const r = await rig();
    r.pass.setInstances(CUBE, 1);
    r.litFrame();
    const plain = await r.readColor();
    const plainDepth = await r.readDepth();

    r.prepassFrame();
    const eq = await r.readColor();
    const eqDepth = await r.readDepth();
    const nrm = await r.readNormal();
    const centre = pixelOf(r.view, CUBE_CENTRE);
    expect(eqDepth).toEqual(plainDepth);
    expect(nrm[centre * 4 + 3]).toBe(1); // material flag byte
    expect(nrm[3]).toBe(0); // sky keeps the clear value
    let maxDiff = 0;
    for (let i = 0; i < W * H * 4; i++) {
      maxDiff = Math.max(maxDiff, Math.abs((eq[i] as number) - (plain[i] as number)));
    }
    expect(maxDiff).toBeLessThan(1e-3);
    expect(await r.settled()).toEqual([]);
  });

  it('cross-fades two levels with complementary dither: every covered pixel drawn once', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const r = await rig();
    // A size right at the level 0/1 threshold: both copies are drawn.
    const fade = new ModelPass({
      getModel: () => cubeModel(),
      lodThresholdsPx: [1e9, 1],
      lodBandOctaves: 40,
    });
    await fade.init(r.device, r.ring);
    cleanups.push(() => fade.destroy());
    fade.setInstances(CUBE, 1);
    r.frame(() => fade.encode(r.ctx));
    expect(fade.stats.entries).toBe(2);
    expect(fade.stats.visible).toBe(2);
    const faded = await r.readDepth();

    r.pass.setInstances(CUBE, 1);
    r.litFrame();
    const solid = await r.readDepth();
    let covered = 0;
    let holes = 0;
    for (let i = 0; i < W * H; i++) {
      if (solid[i] !== 0) {
        covered++;
        if (faded[i] === 0) holes++;
      }
    }
    expect(covered).toBeGreaterThan(20);
    expect(holes).toBe(0);
    expect(await r.settled()).toEqual([]);
  });

  it('creates no GPU objects in steady-state frames', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const r = await rig();
    r.pass.setInstances(CUBE, 1);
    r.prepassFrame(); // first frame uploads the mesh and makes the instance buffer
    const dev = r.device as unknown as Record<string, (...a: unknown[]) => unknown>;
    let made = 0;
    const restore: [string, (...a: unknown[]) => unknown][] = [];
    for (const k of ['createBuffer', 'createBindGroup', 'createTexture']) {
      const orig = dev[k] as (...a: unknown[]) => unknown;
      restore.push([k, orig]);
      dev[k] = (...a: unknown[]) => {
        made++;
        return orig.apply(r.device, a);
      };
    }
    try {
      for (let i = 0; i < 5; i++) {
        r.view.yaw = 0.01 * i;
        r.prepassFrame();
        r.litFrame();
      }
    } finally {
      for (const [k, f] of restore) dev[k] = f;
    }
    expect(made).toBe(0);
    expect(await r.settled()).toEqual([]);
  });

  it('colours models from ring condition, culture seed, and province material without extra allocations (#1434)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const r = await rig();
    r.pass.setInstances(CUBE, 1);

    r.pass.setRing({ ...r.ring, condition: 'pristine', seed: 11n });
    r.pass.setMaterial({ province: 'desert' });
    await r.pass.waitForPendingPipelines();
    r.litFrame();
    const pristine = await r.readColor();

    r.pass.setRing({ ...r.ring, condition: 'wrecked', seed: 99n });
    r.pass.setMaterial({ province: 'highland' });
    await r.pass.waitForPendingPipelines();
    r.litFrame();
    const wrecked = await r.readColor();

    let delta = 0;
    for (let i = 0; i < pristine.length; i += 4) {
      delta +=
        Math.abs((pristine[i] as number) - (wrecked[i] as number)) +
        Math.abs((pristine[i + 1] as number) - (wrecked[i + 1] as number)) +
        Math.abs((pristine[i + 2] as number) - (wrecked[i + 2] as number));
    }
    expect(delta).toBeGreaterThan(5);
    expect(await r.settled()).toEqual([]);
  });
});

describe('ModelPass per-model material names (WebGPU, #2320)', () => {
  it('renders a model whose ids are in another order the same as its base-order twin', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const r = await rig({ province: 'highland', condition: 'weathered', cultureSeed: 7n });
    // Base model: one base material per face, names in the base order (the identity).
    const faceBase = [0, 1, 2, 3, 5, 6];
    const base = cubeModel(faceBase);
    // Twin: the same faces, but its own local ids name the materials in another order.
    const twinNames = ['stone', 'marking', 'primary', 'accent', 'metal', 'secondary'];
    const twin = cubeModel(
      faceBase.map((b) => twinNames.indexOf(MODEL_MATERIAL_SLOTS[b] as string)),
    );
    r.pass.setModelSource((m) => (m === 0 ? base : m === 1 ? twin : null));

    async function draw(model: number, x: number, scale: number): Promise<Float32Array> {
      const one = instances([x, 0, GROUND_Z, 0.4, scale, 1]);
      one[5] = model;
      r.pass.setInstances(one, 1);
      r.litFrame();
      return r.readColor();
    }
    function maxDiff(a: Float32Array, b: Float32Array): number {
      let d = 0;
      for (let i = 0; i < a.length; i++) {
        d = Math.max(d, Math.abs((a[i] as number) - (b[i] as number)));
      }
      return d;
    }

    // Near (full surface) and far (past 100 m: the macro surface and roughness).
    for (const [x, scale] of [
      [CUBE_X, 2],
      [130, 32],
    ] as const) {
      r.pass.setModelMaterials([{ materials: MODEL_MATERIAL_SLOTS }, { materials: twinNames }]);
      const a = await draw(0, x, scale);
      const b = await draw(1, x, scale);
      expect(maxDiff(a, b)).toBeLessThan(1e-3);
      // Without its names the twin's raw ids pick other materials: the check can fail.
      r.pass.setModelMaterials(null);
      const raw = await draw(1, x, scale);
      expect(maxDiff(a, raw)).toBeGreaterThan(0.01);
    }
    expect(await r.settled()).toEqual([]);
  });
});

describe('ModelPass CPU cost (WebGPU)', () => {
  it('sorts and uploads 4096 instances well inside the render CPU budget', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const r = await rig();
    const n = 4096;
    const packed = new Float32Array(n * MODEL_INSTANCE_STRIDE);
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    for (let i = 0; i < n; i++) {
      packed.set(
        [
          (rnd() - 0.5) * 2000,
          (rnd() - 0.5) * 2000,
          GROUND_Z,
          rnd() * 6.28,
          1 + rnd() * 4,
          0,
          rnd(),
          1,
        ],
        i * MODEL_INSTANCE_STRIDE,
      );
    }
    r.pass.setInstances(packed, n);
    const warmupFrames = r.software ? 2 : 5;
    const sampleFrames = r.software ? 5 : 21;
    for (let i = 0; i < warmupFrames; i++) r.litFrame(); // warm up
    const times: number[] = [];
    for (let i = 0; i < sampleFrames; i++) {
      r.view.yaw = i * 0.3;
      r.litFrame();
      times.push(r.pass.stats.prepareCpuMs);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)] as number;
    const worst = times[times.length - 1] as number;
    console.log(
      `models prepare: ${n} instances, median ${median.toFixed(3)} ms, worst ${worst.toFixed(3)} ms; entries ${r.pass.stats.entries}, visible ${r.pass.stats.visible}`,
    );
    // Real budget: renderCpu 3 ms for the whole render worker (core budgets). CI fails only at
    // 10x, on the median, since tests share busy machines (AGENTS.md rule 9).
    expect(median).toBeLessThan(30);
    expect(await r.settled()).toEqual([]);
  });
});

describe('ModelPass shadows (WebGPU)', () => {
  it('casts a shadow into the cascades: under the cube is shaded, beside it is lit', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const r = await rig();
    const resources = ShadowResources.for(r.device);
    const part = new CascadeShadowPart({
      star: (_ctx, out) => {
        out.x = 0;
        out.y = 0;
        out.z = 1;
        out.visible = 1;
      },
    });
    part.init(r.device, r.ring, resources);
    cleanups.push(() => part.destroy());

    const probeLayout = r.device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const probe = r.device.createComputePipeline({
      layout: r.device.createPipelineLayout({
        bindGroupLayouts: [resources.layout, probeLayout],
      }),
      compute: {
        entryPoint: 'main',
        module: r.device.createShaderModule({
          code: /* wgsl */ `${SHADOW_UNIFORMS_WGSL}
@group(0) @binding(${SHADOW_BINDING.uniforms}) var<uniform> shadow: ShadowUniforms;
@group(0) @binding(${SHADOW_BINDING.cascadeMap}) var cascadeMap: texture_depth_2d_array;
@group(0) @binding(${SHADOW_BINDING.cascadeSampler}) var cascadeSampler: sampler_comparison;
@group(1) @binding(0) var<uniform> at: array<vec4<f32>, 2>;
@group(1) @binding(1) var<storage, read_write> result: array<f32, 2>;
@compute @workgroup_size(1) fn main() {
  for (var i = 0u; i < 2u; i++) {
    let clip = shadow.cascadeViewProj[0] * vec4<f32>(at[i].xyz, 1.0);
    let uv = clip.xy * vec2<f32>(0.5, -0.5) + 0.5;
    result[i] = textureSampleCompareLevel(cascadeMap, cascadeSampler, uv, 0, clip.z);
  }
}`,
        }),
      },
    });
    const probeIn = r.device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const probeOut = r.device.createBuffer({
      size: 8,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    cleanups.push(() => {
      probeIn.destroy();
      probeOut.destroy();
    });
    const group = r.device.createBindGroup({
      layout: probeLayout,
      entries: [
        { binding: 0, resource: { buffer: probeIn } },
        { binding: 1, resource: { buffer: probeOut } },
      ],
    });
    // Ground just under the cube's centre, and 6 m to the side.
    r.device.queue.writeBuffer(
      probeIn,
      0,
      new Float32Array([CUBE_X, 0, GROUND_Z, 0, CUBE_X, 6, GROUND_Z, 0]),
    );

    async function sample(): Promise<[number, number]> {
      const ctx: FrameContext = r.ctx;
      const enc = r.device.createCommandEncoder();
      ctx.encoder = enc;
      part.encode(ctx, resources);
      resources.flush();
      const cp = enc.beginComputePass();
      cp.setPipeline(probe);
      cp.setBindGroup(0, resources.bindGroup);
      cp.setBindGroup(1, group);
      cp.dispatchWorkgroups(1);
      cp.end();
      const read = r.device.createBuffer({
        size: 8,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      enc.copyBufferToBuffer(probeOut, 0, read, 0, 8);
      r.device.queue.submit([enc.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      const v = new Float32Array(read.getMappedRange().slice(0));
      read.unmap();
      read.destroy();
      return [v[0] as number, v[1] as number];
    }

    r.pass.setInstances(CUBE, 1);
    const [under, beside] = await sample();
    expect(part.stats.casters).toBeGreaterThanOrEqual(1);
    expect(r.pass.shadowCascadeMask & 1).toBe(1);
    expect(r.pass.stats.drawsShadow).toBeGreaterThan(0);
    expect(under).toBe(0);
    expect(beside).toBe(1);

    // No instances: first frame clears stale depth (under === 1), steady-state frame opens 0 passes.
    r.pass.setInstances(CUBE, 0);
    const [underEmpty] = await sample();
    expect(r.pass.shadowCascadeMask).toBe(0);
    expect(r.pass.stats.drawsShadow).toBe(0);
    expect(underEmpty).toBe(1);
    const [underSteady] = await sample();
    expect(r.pass.shadowCascadeMask).toBe(0);
    expect(part.stats.passes).toBe(0);
    expect(r.pass.stats.drawsShadow).toBe(0);
    expect(underSteady).toBe(1);

    // Out-of-range cube (2000 m ahead, beyond shadow distance): mask === 0 and 0 passes opened.
    r.pass.setInstances(instances([2000, 0, GROUND_Z, 0, 2, 1]), 1);
    const [underOutOfRange] = await sample();
    expect(r.pass.shadowCascadeMask).toBe(0);
    expect(part.stats.passes).toBe(0);
    expect(r.pass.stats.drawsShadow).toBe(0);
    expect(underOutOfRange).toBe(1);

    // Cube strictly beyond cascade 0's sphere, inside outer cascade: skips cascade 0!
    const far0 = part.frame.farM[0] as number;
    const farLast = part.frame.farM[part.stats.cascades - 1] as number;
    const outerX = Math.max(far0 + 60, (far0 + farLast) * 0.5);
    r.pass.setInstances(instances([outerX, 0, GROUND_Z, 0, 2, 1]), 1);
    await sample();
    expect(r.pass.shadowCascadeMask & 1).toBe(0);
    expect(r.pass.shadowCascadeMask).toBeGreaterThan(0);
    expect(part.stats.passes).toBeLessThan(part.stats.cascades);
    expect(await r.settled()).toEqual([]);
  });
});

describe('ModelPass PBR material realism polish (WebGPU)', () => {
  function writeSun(
    r: Awaited<ReturnType<typeof rig>>,
    sunDir: readonly [number, number, number, number],
    sunColor: readonly [number, number, number, number],
  ): void {
    const vp = mat4();
    const ivp = mat4();
    viewProjection(r.view.yaw, r.view.pitch, FOV, W / H, vp);
    invert(vp, ivp);
    const px = [W, H, 1 / W, 1 / H] as const;
    const data = new Float32Array(FRAME_UNIFORM_FLOATS);
    writeFrameUniforms(
      {
        viewProj: vp,
        invViewProj: ivp,
        originToCamera: [0, 0, 0, CAM_H],
        ring: [r.ring.radiusM, r.ring.widthM, 0, 1],
        cameraRing: [0, 0, CAM_H, 0],
        sunDir: [...sunDir],
        sunColor: [...sunColor],
        light: new Float32Array(16),
        viewport: px,
        time: [0, 0.5, 0, 1],
      },
      data,
    );
    r.device.queue.writeBuffer(r.ctx.frameUniforms, 0, data);
  }

  function cubeWithMasks(faceIds: readonly number[], aoByte: number, edgeByte = 0): DecodedModel {
    const m = cubeModel(faceIds);
    for (let i = 0; i < m.masks.length; i += 4) {
      m.masks[i + 1] = aoByte;
      m.masks[i + 2] = edgeByte;
    }
    return m;
  }

  function pixelLuma(rgba: Float32Array, pxIdx: number): number {
    const r = rgba[pxIdx * 4] ?? 0;
    const g = rgba[pxIdx * 4 + 1] ?? 0;
    const b = rgba[pxIdx * 4 + 2] ?? 0;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  it('renders horizon sky-bounce on shaded metal, Fresnel + night beacon dimming on glass, micro-cavity AO on stone, and Prepass parity', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const r = await rig({ province: 'redwold', condition: 'weathered', cultureSeed: 19n });
    const metalCube = cubeWithMasks([3, 3, 3, 3, 3, 3], 255, 64);
    const glassCube = cubeWithMasks([7, 7, 7, 7, 7, 7], 255, 0);
    const stoneExposed = cubeWithMasks([5, 5, 5, 5, 5, 5], 255, 48);
    const stoneCavity = cubeWithMasks([5, 5, 5, 5, 5, 5], 60, 0);
    const mixedCube = cubeWithMasks([3, 4, 5, 7, 3, 5], 200, 96);
    const models = [metalCube, glassCube, stoneExposed, stoneCavity, mixedCube];
    r.pass.setModelSource((id) => models[id] ?? null);

    const drawModel = async (modelId: number, usePrepass = false): Promise<Float32Array> => {
      const inst = instances([CUBE_X, 0, GROUND_Z, 0.35, 2, 1]);
      inst[5] = modelId;
      r.pass.setInstances(inst, 1);
      if (usePrepass) r.prepassFrame();
      else r.litFrame();
      return r.readColor();
    };

    const centre = pixelOf(r.view, CUBE_CENTRE);
    expect(centre).toBeGreaterThanOrEqual(0);

    // 1. Shaded metal (sun behind the cube: +x sunDir means front -x face has ndotl = 0)
    //    must still reflect bright analytic horizon sky-bounce instead of turning pitch black.
    writeSun(r, [0.92, 0.0, 0.39, 1], [3, 2.9, 2.7, 0.0047]);
    const shadedMetal = await drawModel(0);
    const shadedMetalLuma = pixelLuma(shadedMetal, centre);
    expect(shadedMetalLuma).toBeGreaterThan(0.035);

    // 2. Luminous glass & canopy Fresnel: midday glass is bright, dims gracefully at night
    //    while keeping subtle readable beacon glow above dark matte stone.
    writeSun(r, [SUN[0], SUN[1], SUN[2], 1], [3, 2.9, 2.7, 0.0047]);
    const dayGlass = await drawModel(1);
    const dayGlassLuma = pixelLuma(dayGlass, centre);

    writeSun(r, [SUN[0], SUN[1], -0.35, 0], [0.05, 0.06, 0.1, 0.0047]);
    const nightGlass = await drawModel(1);
    const nightStone = await drawModel(2);
    const nightGlassLuma = pixelLuma(nightGlass, centre);
    const nightStoneLuma = pixelLuma(nightStone, centre);
    expect(dayGlassLuma).toBeGreaterThan(nightGlassLuma * 1.4);
    expect(nightGlassLuma).toBeGreaterThan(nightStoneLuma * 1.5);

    // 3. Micro-cavity AO contrast on carved stone + Prepass depthCompare: 'equal' parity on mixed roles.
    writeSun(r, [SUN[0], SUN[1], SUN[2], 1], [3, 2.9, 2.7, 0.0047]);
    const expStoneLuma = pixelLuma(await drawModel(2), centre);
    const cavStoneLuma = pixelLuma(await drawModel(3), centre);
    expect(expStoneLuma).toBeGreaterThan(cavStoneLuma * 1.35);

    const mixedLit = await drawModel(4, false);
    const mixedEq = await drawModel(4, true);
    let maxDiff = 0;
    for (let i = 0; i < mixedLit.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs((mixedLit[i] ?? 0) - (mixedEq[i] ?? 0)));
    }
    expect(maxDiff).toBeLessThan(1e-3);

    console.log(
      `[models-pbr] shadedMetal=${shadedMetalLuma.toFixed(3)} dayGlass=${dayGlassLuma.toFixed(3)} nightGlass=${nightGlassLuma.toFixed(3)} nightStone=${nightStoneLuma.toFixed(3)} stoneExp=${expStoneLuma.toFixed(3)} stoneCav=${cavStoneLuma.toFixed(3)} eqMaxDiff=${maxDiff.toExponential(2)}`,
    );
    expect(await r.settled()).toEqual([]);
  });

  it('renders 64 mixed PBR material roles at 1080p and 1440p and meets Metal 3 gpu.models budget', async (t) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return t.skip();
    const hardwareGpu = !isSoftwareWebGpuAdapter(adapter);
    const hasTs = hardwareGpu && adapter.features.has('timestamp-query');
    const device = await adapter.requestDevice(
      hasTs ? { requiredFeatures: ['timestamp-query'] } : {},
    );
    const errors: string[] = [];
    device.addEventListener('uncapturederror', (e) => errors.push(e.error.message));
    cleanups.push(() => device.destroy());

    const ring = debugRing();
    const mixed = cubeWithMasks([3, 4, 5, 7, 0, 2], 190, 80);
    const pass = new ModelPass({
      getModel: () => mixed,
      material: { province: 'redwold', condition: 'weathered', cultureSeed: 19n },
    });
    await pass.init(device, ring);
    cleanups.push(() => pass.destroy());

    const count = 64;
    const insts = new Float32Array(count * MODEL_INSTANCE_STRIDE);
    for (let i = 0; i < count; i++) {
      const row = Math.floor(i / 8);
      const col = i % 8;
      insts.set(
        [8 + row * 7, (col - 3.5) * 4.5, -CAM_H, (i * 0.41) % 6.28, 1.6, 0, (i % 17) / 17, 1],
        i * MODEL_INSTANCE_STRIDE,
      );
    }
    pass.setInstances(insts, count);

    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    cleanups.push(() => frameUniforms.destroy());
    const qs = hasTs ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
    const resolveBuf = hasTs
      ? device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        })
      : null;
    const readBuf = hasTs
      ? device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
      : null;
    cleanups.push(() => {
      qs?.destroy();
      resolveBuf?.destroy();
      readBuf?.destroy();
    });

    const tiers = hardwareGpu
      ? ([
          { label: 'laptop 1080p', width: 1920, height: 1080 },
          { label: 'hero 1440p', width: 2560, height: 1440 },
        ] as const)
      : ([{ label: 'software 160x90', width: 160, height: 90 }] as const);
    for (const tier of tiers) {
      const color = device.createTexture({
        size: [tier.width, tier.height],
        format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const depth = device.createTexture({
        size: [tier.width, tier.height],
        format: 'depth32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const view: ViewState = {
        ...emptyViewState(),
        ts0: 0,
        s: 100,
        u: 0,
        h: CAM_H,
        fovRad: FOV,
        pitch: -0.15,
      };
      const vp = mat4();
      const ivp = mat4();
      viewProjection(view.yaw, view.pitch, FOV, tier.width / tier.height, vp);
      invert(vp, ivp);
      const uData = new Float32Array(FRAME_UNIFORM_FLOATS);
      writeFrameUniforms(
        {
          viewProj: vp,
          invViewProj: ivp,
          originToCamera: [0, 0, 0, CAM_H],
          ring: [ring.radiusM, ring.widthM, 0, 1],
          cameraRing: [0, 0, CAM_H, 0],
          sunDir: [SUN[0], SUN[1], SUN[2], 1],
          sunColor: [3, 2.9, 2.7, 0.0047],
          light: new Float32Array(16),
          viewport: [tier.width, tier.height, 1 / tier.width, 1 / tier.height],
          time: [0, 0.5, 0, 1],
        },
        uData,
      );
      device.queue.writeBuffer(frameUniforms, 0, uData);
      const ctx: HifiFrameContext = {
        device,
        encoder: null as unknown as GPUCommandEncoder,
        colorView: color.createView(),
        depthView: depth.createView(),
        frameUniforms,
        view,
        origin: { absS: 100, u: 0, h: 0 },
        ring,
        timeS: 0,
        quality: 'high',
        width: tier.width,
        height: tier.height,
      };

      const timesMs: number[] = [];
      const frameCount = hardwareGpu ? 14 : 2;
      for (let f = 0; f < frameCount; f++) {
        const enc = device.createCommandEncoder();
        enc
          .beginRenderPass({
            colorAttachments: [
              {
                view: ctx.colorView,
                loadOp: 'clear',
                storeOp: 'store',
                clearValue: { r: 0, g: 0, b: 0, a: 1 },
              },
            ],
            depthStencilAttachment: {
              view: ctx.depthView,
              depthClearValue: 0,
              depthLoadOp: 'clear',
              depthStoreOp: 'store',
            },
          })
          .end();
        const origBegin = enc.beginRenderPass.bind(enc);
        let tagged = false;
        if (qs) {
          enc.beginRenderPass = (desc: GPURenderPassDescriptor) => {
            if (!tagged) {
              tagged = true;
              return origBegin({
                ...desc,
                timestampWrites: {
                  querySet: qs,
                  beginningOfPassWriteIndex: 0,
                  endOfPassWriteIndex: 1,
                },
              });
            }
            return origBegin(desc);
          };
        }
        ctx.encoder = enc;
        pass.encode(ctx);
        if (qs && resolveBuf && readBuf && tagged) {
          enc.resolveQuerySet(qs, 0, 2, resolveBuf, 0);
          enc.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, 16);
        }
        device.queue.submit([enc.finish()]);
        if (qs && readBuf && tagged) {
          await readBuf.mapAsync(GPUMapMode.READ);
          const pair = new BigUint64Array(readBuf.getMappedRange());
          const dtMs = Number((pair[1] ?? 0n) - (pair[0] ?? 0n)) / 1e6;
          readBuf.unmap();
          if (f >= 2 && Number.isFinite(dtMs) && dtMs >= 0) timesMs.push(dtMs);
        }
      }
      color.destroy();
      depth.destroy();
      if (hardwareGpu && timesMs.length > 0) {
        timesMs.sort((a, b) => a - b);
        const p50 = timesMs[Math.floor(timesMs.length * 0.5)] as number;
        const p95 = timesMs[
          Math.min(timesMs.length - 1, Math.floor(timesMs.length * 0.95))
        ] as number;
        console.log(
          `[models-pbr] Metal 3 gpu.models ${tier.label} (64 mixed PBR instances, n=${timesMs.length}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms`,
        );
        // Real hardware GPU budget: 1.0 ms -> 10x Rule-9 CI guard = 10 ms.
        expect(p50).toBeLessThan(10);
      }
    }
    await device.queue.onSubmittedWorkDone();
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);
    expect(pass.usingF16).toBe(device.features.has('shader-f16'));
    expect(errors).toEqual([]);
  });

  it('clamps extreme 1e6 and NaN/+Inf sunColor without f16 overflow or NaN pixels on rgba16float', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const requiredFeatures: GPUFeatureName[] = [];
    if (adapter.features.has('shader-f16')) requiredFeatures.push('shader-f16');
    const device = await adapter.requestDevice({ requiredFeatures });
    const errors: string[] = [];
    device.addEventListener('uncapturederror', (e) => errors.push(e.error.message));

    const ring = debugRing();
    const color = device.createTexture({
      size: [W, H],
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const depth = device.createTexture({
      size: [W, H],
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bytesPerRow = Math.ceil((W * 8) / 256) * 256;
    const readBuf = device.createBuffer({
      size: bytesPerRow * H,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    const cube = cubeModel([0, 2, 4, 5, 6, 7]);
    const pass = new ModelPass({ getModel: () => cube });
    cleanups.push(() => {
      pass.destroy();
      readBuf.destroy();
      frameUniforms.destroy();
      depth.destroy();
      color.destroy();
      device.destroy();
    });
    await pass.init(device, ring);
    await pass.waitForPendingPipelines();
    expect(pass.usingF16).toBe(device.features.has('shader-f16'));
    pass.setInstances(instances([5, 0, -0.5, 0.3, 2, 1]), 1);

    const view = emptyViewState();
    view.s = 100;
    view.h = CAM_H;
    view.fovRad = FOV;
    view.pitch = -0.15;
    const vp = mat4();
    const ivp = mat4();
    viewProjection(view.yaw, view.pitch, FOV, W / H, vp);
    invert(vp, ivp);
    const uData = new Float32Array(FRAME_UNIFORM_FLOATS);

    const runWithSun = async (
      sunColor: [number, number, number, number],
      sunVis: number,
      frameSeq: number,
    ): Promise<Float32Array> => {
      writeFrameUniforms(
        {
          viewProj: vp,
          invViewProj: ivp,
          originToCamera: [0, 0, 0, CAM_H],
          ring: [ring.radiusM, ring.widthM, 0, 1],
          cameraRing: [0, 0, CAM_H, 0],
          sunDir: [SUN[0], SUN[1], SUN[2], sunVis],
          sunColor,
          light: new Float32Array(16),
          viewport: [W, H, 1 / W, 1 / H],
          time: [0, 0.5, 0, 1],
        },
        uData,
      );
      device.queue.writeBuffer(frameUniforms, 0, uData);
      const enc = device.createCommandEncoder();
      enc
        .beginRenderPass({
          colorAttachments: [
            {
              view: color.createView(),
              loadOp: 'clear',
              storeOp: 'store',
              clearValue: { r: 0, g: 0, b: 0, a: 1 },
            },
          ],
          depthStencilAttachment: {
            view: depth.createView(),
            depthClearValue: 0,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        })
        .end();
      pass.encode({
        device,
        encoder: enc,
        colorView: color.createView(),
        depthView: depth.createView(),
        frameUniforms,
        view,
        origin: { absS: 100, u: 0, h: 0 },
        ring,
        timeS: 0,
        quality: 'high',
        width: W,
        height: H,
        frameSeq,
      } as HifiFrameContext);
      enc.copyTextureToBuffer(
        { texture: color },
        { buffer: readBuf, bytesPerRow },
        { width: W, height: H },
      );
      device.queue.submit([enc.finish()]);
      await readBuf.mapAsync(GPUMapMode.READ);
      const src = new Uint8Array(readBuf.getMappedRange());
      const packed = new Uint8Array(W * H * 8);
      for (let y = 0; y < H; y++) {
        packed.set(src.subarray(y * bytesPerRow, y * bytesPerRow + W * 8), y * W * 8);
      }
      readBuf.unmap();
      return Float32Array.from(new Uint16Array(packed.buffer), halfToFloat);
    };

    // 1. Extreme 1e6 star radiance (>> f16 max 65504) must preserve warm hue and cap <= MODEL_HDR_CAP.
    const extreme = await runWithSun([1e6, 5e5, 2.5e5, 0.0047], 1, 1);
    let litCount = 0;
    let maxChan = 0;
    let huePreservedCount = 0;
    for (let i = 0; i < extreme.length; i += 4) {
      const r = extreme[i] as number;
      const g = extreme[i + 1] as number;
      const b = extreme[i + 2] as number;
      const a = extreme[i + 3] as number;
      expect(Number.isFinite(r)).toBe(true);
      expect(Number.isFinite(g)).toBe(true);
      expect(Number.isFinite(b)).toBe(true);
      expect(Number.isFinite(a)).toBe(true);
      expect(r).toBeGreaterThanOrEqual(0);
      expect(g).toBeGreaterThanOrEqual(0);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(Math.max(r, g, b)).toBeLessThanOrEqual(MODEL_HDR_CAP + 0.05);
      const peak = Math.max(r, g, b);
      if (peak > maxChan) maxChan = peak;
      if (peak > 1.0) {
        litCount++;
        if (r > g && g > b) huePreservedCount++;
      }
    }
    expect(litCount).toBeGreaterThan(20);
    expect(huePreservedCount).toBeGreaterThan(10);
    expect(maxChan).toBeGreaterThan(2.5);
    expect(maxChan).toBeLessThanOrEqual(MODEL_HDR_CAP + 0.05);

    // 2. Poisoned NaN / +Inf / negative sunColor & NaN sunVis must produce 100% finite output.
    const poisoned = await runWithSun(
      [Number.NaN, Number.POSITIVE_INFINITY, -100, 0.0047],
      Number.NaN,
      2,
    );
    for (let i = 0; i < poisoned.length; i++) {
      expect(Number.isFinite(poisoned[i])).toBe(true);
      expect(poisoned[i]).toBeGreaterThanOrEqual(0);
    }

    await device.queue.onSubmittedWorkDone();
    expect(errors).toEqual([]);
  });

  it('compiles MODEL_SHADER_F16_WGSL and matches f32 ModelPass output across close + distant macro tiers (#736)', async (t) => {
    const probe = await navigator.gpu?.requestAdapter();
    if (!probe?.features.has('shader-f16')) return t.skip();

    const renderMode = async (enableF16: boolean) => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) throw new Error('WebGPU adapter unavailable');
      const device = await adapter.requestDevice({
        requiredFeatures: enableF16 ? ['shader-f16'] : [],
      });
      const errors: string[] = [];
      device.addEventListener('uncapturederror', (e) => errors.push(e.error.message));
      const ring = debugRing();
      const color = device.createTexture({
        size: [W, H],
        format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      const depth = device.createTexture({
        size: [W, H],
        format: 'depth32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const frameUniforms = device.createBuffer({
        size: FRAME_UNIFORMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const bytesPerRow = Math.ceil((W * 8) / 256) * 256;
      const readBuf = device.createBuffer({
        size: bytesPerRow * H,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const cube = cubeModel([0, 3, 4, 5, 6, 7]);
      const pass = new ModelPass({ getModel: () => cube });
      try {
        if (enableF16) {
          const info = await device
            .createShaderModule({ label: 'models.f16.check', code: MODEL_SHADER_F16_WGSL })
            .getCompilationInfo();
          expect(info.messages.filter((m) => m.type === 'error')).toEqual([]);
        }
        await pass.init(device, ring);
        pass.setMaterial({ cultureSeed: 7, condition: 'weathered', province: 'blue-shelf' });
        await pass.waitForPendingPipelines();
        expect(pass.usingF16).toBe(enableF16);
        // Close cube (5 m -> full 3D material) + distant cube (120 m -> modelSurfaceMacro)
        pass.setInstances(instances([5, -0.6, -0.5, 0.35, 1.8, 1], [120, 12, -0.5, 0.8, 18, 1]), 2);

        const view = emptyViewState();
        view.s = 100;
        view.h = CAM_H;
        view.fovRad = FOV;
        view.pitch = -0.15;
        const vp = mat4();
        const ivp = mat4();
        viewProjection(view.yaw, view.pitch, FOV, W / H, vp);
        invert(vp, ivp);
        const uData = new Float32Array(FRAME_UNIFORM_FLOATS);
        writeFrameUniforms(
          {
            viewProj: vp,
            invViewProj: ivp,
            originToCamera: [0, 0, 0, CAM_H],
            ring: [ring.radiusM, ring.widthM, 0, 1],
            cameraRing: [0, 0, CAM_H, 0],
            sunDir: [SUN[0], SUN[1], SUN[2], 1],
            sunColor: [2.2, 2.0, 1.8, 0.0047],
            light: new Float32Array(16),
            viewport: [W, H, 1 / W, 1 / H],
            time: [0, 0.5, 0, 1],
          },
          uData,
        );
        device.queue.writeBuffer(frameUniforms, 0, uData);
        const enc = device.createCommandEncoder();
        enc
          .beginRenderPass({
            colorAttachments: [
              {
                view: color.createView(),
                loadOp: 'clear',
                storeOp: 'store',
                clearValue: { r: 0, g: 0, b: 0, a: 1 },
              },
            ],
            depthStencilAttachment: {
              view: depth.createView(),
              depthClearValue: 0,
              depthLoadOp: 'clear',
              depthStoreOp: 'store',
            },
          })
          .end();
        pass.encode({
          device,
          encoder: enc,
          colorView: color.createView(),
          depthView: depth.createView(),
          frameUniforms,
          view,
          origin: { absS: 100, u: 0, h: 0 },
          ring,
          timeS: 0,
          quality: 'high',
          width: W,
          height: H,
          frameSeq: 1,
        } as HifiFrameContext);
        enc.copyTextureToBuffer(
          { texture: color },
          { buffer: readBuf, bytesPerRow },
          { width: W, height: H },
        );
        device.queue.submit([enc.finish()]);
        await readBuf.mapAsync(GPUMapMode.READ);
        const src = new Uint8Array(readBuf.getMappedRange());
        const packed = new Uint8Array(W * H * 8);
        for (let y = 0; y < H; y++) {
          packed.set(src.subarray(y * bytesPerRow, y * bytesPerRow + W * 8), y * W * 8);
        }
        readBuf.unmap();
        await device.queue.onSubmittedWorkDone();
        expect(errors).toEqual([]);
        return Float32Array.from(new Uint16Array(packed.buffer), halfToFloat);
      } finally {
        pass.destroy();
        readBuf.destroy();
        frameUniforms.destroy();
        depth.destroy();
        color.destroy();
        device.destroy();
      }
    };

    const px32 = await renderMode(false);
    const px16 = await renderMode(true);
    let nonZero = 0;
    let sumDiff = 0;
    let maxDiff = 0;
    for (let i = 0; i < px32.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        const a = px32[i + c] as number;
        const b = px16[i + c] as number;
        expect(Number.isFinite(a)).toBe(true);
        expect(Number.isFinite(b)).toBe(true);
        const d = Math.abs(a - b);
        sumDiff += d;
        if (d > maxDiff) maxDiff = d;
        if (a > 0.01) nonZero++;
      }
    }
    const meanDiff = sumDiff / ((px32.length / 4) * 3);
    expect(nonZero).toBeGreaterThan(200);
    expect(meanDiff).toBeLessThan(0.006);
    expect(maxDiff).toBeLessThan(0.04);
  });
});
