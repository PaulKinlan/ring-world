// WebGPU shader compilation, GPU-vs-TS numerical parity, backlit canopy glow, and wind motion
// tests for `packages/render/src/vegetation-look/` (task `render-vegetation-look`, #162).
import { FRAME_UNIFORMS_BYTES, FRAME_UNIFORMS_WGSL, writeFrameUniforms } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpu } from '../device/device.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import {
  buildVegetationLookWgsl,
  DEFAULT_IMPOSTOR_FADE_END_M,
  DEFAULT_IMPOSTOR_FADE_START_M,
  farForestTerrainColor,
  foliageClumpDetail,
  shadeFoliage,
  VEGETATION_LOOK_WGSL,
  type WindUniform,
  windAt,
  windBladeDisplacement,
  windOffset,
  windTreeDisplacement,
} from './index.ts';
import {
  buildVegetationPreviewWgsl,
  PREVIEW_PARAMS_BYTES,
  VEGETATION_PREVIEW_WGSL,
} from './preview-shader.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

let cachedSoftware: boolean | undefined;
async function isSoftware(): Promise<boolean> {
  if (cachedSoftware === undefined) {
    const adapter = await navigator.gpu?.requestAdapter();
    cachedSoftware = isSoftwareWebGpuAdapter(adapter);
  }
  return cachedSoftware;
}

async function assertCompiles(device: GPUDevice, label: string, code: string) {
  const mod = device.createShaderModule({ label, code });
  const info = await mod.getCompilationInfo();
  const errors = info.messages.filter((m) => m.type === 'error');
  expect(
    errors,
    `${label}: ${errors.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`).join('; ')}`,
  ).toEqual([]);
  return mod;
}

const PARITY_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  CYLINDER_MATH_WGSL,
  VEGETATION_LOOK_WGSL,
  /* wgsl */ `
struct CaseIn {
  worldPos: vec4<f32>,   // s, u, h, phase
  wind: vec4<f32>,       // vx, vy, gust, timeS
  albedo: vec4<f32>,     // r, g, b, thickness
  normal: vec4<f32>,     // nx, ny, nz, shadow
  viewDir: vec4<f32>,    // vx, vy, vz, stiffness
  sunDir: vec4<f32>,     // lx, ly, lz, distM
  sunCol: vec4<f32>,     // sr, sg, sb, cover
};

struct CaseOut {
  windVal: vec4<f32>,    // windAt.xyz, 0
  offsetVal: vec4<f32>,  // windOffset.xyz, 0
  treeVal: vec4<f32>,    // windTreeDisplacement.xyz, 0
  bladeVal: vec4<f32>,   // windBladeDisplacement.xyz, 0
  clumpAlb: vec4<f32>,   // clump.albedo.xyz, clump.thickness
  shaded: vec4<f32>,     // shadeFoliage.xyz, 0
  farCol: vec4<f32>,     // farForestTerrainColor.xyz, 0
};

@group(0) @binding(0) var<storage, read> cases: array<CaseIn>;
@group(0) @binding(1) var<storage, read_write> results: array<CaseOut>;

@compute @workgroup_size(1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let c = cases[gid.x];
  var o: CaseOut;
  let w = windAt(c.worldPos.xy, c.wind);
  let off = windOffset(c.worldPos.xyz, c.viewDir.w, c.worldPos.w, c.wind);
  let tr = windTreeDisplacement(c.worldPos.xy, vec3<f32>(1.1, -0.6, c.worldPos.z), 1.0 - c.viewDir.w, 1.0, c.worldPos.w, c.wind);
  let bl = windBladeDisplacement(c.worldPos.xy, 0.72, 1.0 - c.viewDir.w, 0.9, c.worldPos.w, c.wind);
  let cl = foliageClumpDetail(c.albedo.rgb, c.normal.xyz, c.worldPos.xyz, 0.6, c.albedo.w, c.sunDir.w);
  let sh = shadeFoliage(vec3<f32>(0.06, 0.05, 0.06), c.albedo.rgb, c.normal.xyz, c.viewDir.xyz, c.sunDir.xyz, c.sunCol.rgb, c.albedo.w, c.normal.w);
  let fc = farForestTerrainColor(vec3<f32>(0.20, 0.26, 0.11), c.albedo.rgb, c.sunCol.w, c.sunDir.w, ${DEFAULT_IMPOSTOR_FADE_START_M}.0, ${DEFAULT_IMPOSTOR_FADE_END_M}.0, c.normal.xyz, c.viewDir.xyz);
  o.windVal = vec4<f32>(w, 0.0);
  o.offsetVal = vec4<f32>(off, 0.0);
  o.treeVal = vec4<f32>(tr, 0.0);
  o.bladeVal = vec4<f32>(bl, 0.0);
  o.clumpAlb = vec4<f32>(cl.albedo, cl.thickness);
  o.shaded = vec4<f32>(sh, 0.0);
  o.farCol = vec4<f32>(fc, 0.0);
  results[gid.x] = o;
}
`,
);

describe('vegetation-look (WebGPU)', () => {
  it('compiles WGSL includes and matches TypeScript reference mirrors on GPU', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    const { device } = gpu;
    cleanups.push(() => device.destroy());

    const module = await assertCompiles(device, 'vegetation-look-parity', PARITY_WGSL);
    const pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module, entryPoint: 'main' },
    });

    interface InputRow {
      worldPos: [number, number, number, number];
      wind: WindUniform;
      albedo: [number, number, number, number];
      normal: [number, number, number, number];
      viewDir: [number, number, number, number];
      sunDir: [number, number, number, number];
      sunCol: [number, number, number, number];
    }
    const rows: InputRow[] = [
      // Backlit crimson canopy in moderate breeze.
      {
        worldPos: [24.5, -18.2, 6.4, 0.8],
        wind: [5.5, 2.1, 0.75, 9.25],
        albedo: [0.48, 0.07, 0.06, 0.16],
        normal: [-0.82, 0.14, 0.55, 1.0],
        viewDir: [-0.98, 0.04, -0.19, 0.15],
        sunDir: [0.985, 0.0, 0.174, 18.0],
        sunCol: [1.8, 1.25, 0.72, 0.85],
      },
      // Still air + pinned root + opaque bark + far ridge past impostor range.
      {
        worldPos: [512.0, 1020.5, 0.0, 2.1],
        wind: [0, 0, 0, 42.0],
        albedo: [0.14, 0.09, 0.08, 1.0],
        normal: [0.0, 0.0, 1.0, 1.0],
        viewDir: [-0.88, 0.12, 0.46, 1.0],
        sunDir: [0.9, 0.2, 0.38, 3400.0],
        sunCol: [1.6, 1.4, 1.1, 0.9],
      },
      // Alien turquoise foliage in cast shadow + mid far-forest transition.
      {
        worldPos: [987.3, 42.7, 9.1, 4.4],
        wind: [-7.2, 3.8, 0.92, 120.5],
        albedo: [0.09, 0.54, 0.5, 0.12],
        normal: [-0.7, -0.3, 0.64, 0.0],
        viewDir: [-0.96, -0.1, -0.26, 0.3],
        sunDir: [0.94, 0.1, 0.32, 2400.0],
        sunCol: [1.5, 1.5, 1.4, 0.7],
      },
      // Alien violet foliage front-lit near clump detail fade boundary.
      {
        worldPos: [143.6, 777.9, 4.8, 1.3],
        wind: [0.0, 0.0, 0.6, 7.5],
        albedo: [0.44, 0.14, 0.58, 0.28],
        normal: [0.76, 0.18, 0.62, 0.8],
        viewDir: [0.85, -0.2, 0.49, 0.45],
        sunDir: [0.82, 0.15, 0.55, 130.0],
        sunCol: [1.7, 1.45, 1.2, 0.5],
      },
      // Non-finite world coords / wind time regression (#828): WGSL wrap helpers must return finite 0.0, never NaN.
      {
        worldPos: [Number.NaN, Number.POSITIVE_INFINITY, 6.4, 0.8],
        wind: [5.5, 2.1, 0.75, Number.POSITIVE_INFINITY],
        albedo: [0.48, 0.07, 0.06, 0.16],
        normal: [-0.82, 0.14, 0.55, 1.0],
        viewDir: [-0.98, 0.04, -0.19, 0.15],
        sunDir: [0.985, 0.0, 0.174, 18.0],
        sunCol: [1.8, 1.25, 0.72, 0.85],
      },
    ];

    const floatsPerIn = 28;
    const floatsPerOut = 28;
    const inData = new Float32Array(rows.length * floatsPerIn);
    rows.forEach((r, i) => {
      const b = i * floatsPerIn;
      inData.set(r.worldPos, b);
      inData.set(r.wind, b + 4);
      inData.set(r.albedo, b + 8);
      inData.set(r.normal, b + 12);
      inData.set(r.viewDir, b + 16);
      inData.set(r.sunDir, b + 20);
      inData.set(r.sunCol, b + 24);
    });

    const inBuf = device.createBuffer({
      size: inData.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const outBuf = device.createBuffer({
      size: rows.length * floatsPerOut * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const readBuf = device.createBuffer({
      size: outBuf.size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    cleanups.push(() => {
      inBuf.destroy();
      outBuf.destroy();
      readBuf.destroy();
    });

    device.queue.writeBuffer(inBuf, 0, inData);
    const bg = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: inBuf } },
        { binding: 1, resource: { buffer: outBuf } },
      ],
    });
    const enc = device.createCommandEncoder();
    const cp = enc.beginComputePass();
    cp.setPipeline(pipeline);
    cp.setBindGroup(0, bg);
    cp.dispatchWorkgroups(rows.length);
    cp.end();
    enc.copyBufferToBuffer(outBuf, 0, readBuf, 0, outBuf.size);
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();

    await readBuf.mapAsync(GPUMapMode.READ);
    const got = new Float32Array(readBuf.getMappedRange().slice(0));
    readBuf.unmap();

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] as InputRow;
      const b = i * floatsPerOut;
      const expWind = windAt(r.worldPos[0], r.worldPos[1], r.wind);
      const expOff = windOffset(
        r.worldPos[0],
        r.worldPos[1],
        r.worldPos[2],
        r.viewDir[3],
        r.worldPos[3],
        r.wind,
      );
      const expTree = windTreeDisplacement(
        r.worldPos[0],
        r.worldPos[1],
        1.1,
        -0.6,
        r.worldPos[2],
        1 - r.viewDir[3],
        1,
        r.worldPos[3],
        r.wind,
      );
      const expBlade = windBladeDisplacement(
        r.worldPos[0],
        r.worldPos[1],
        0.72,
        1 - r.viewDir[3],
        0.9,
        r.worldPos[3],
        r.wind,
      );
      const expClump = foliageClumpDetail(
        [r.albedo[0], r.albedo[1], r.albedo[2]],
        [r.normal[0], r.normal[1], r.normal[2]],
        [r.worldPos[0], r.worldPos[1], r.worldPos[2]],
        0.6,
        r.albedo[3],
        r.sunDir[3],
      );
      const expShaded = shadeFoliage(
        [0.06, 0.05, 0.06],
        [r.albedo[0], r.albedo[1], r.albedo[2]],
        [r.normal[0], r.normal[1], r.normal[2]],
        [r.viewDir[0], r.viewDir[1], r.viewDir[2]],
        [r.sunDir[0], r.sunDir[1], r.sunDir[2]],
        [r.sunCol[0], r.sunCol[1], r.sunCol[2]],
        r.albedo[3],
        r.normal[3],
      );
      const expFar = farForestTerrainColor(
        [0.2, 0.26, 0.11],
        [r.albedo[0], r.albedo[1], r.albedo[2]],
        r.sunCol[3],
        r.sunDir[3],
        DEFAULT_IMPOSTOR_FADE_START_M,
        DEFAULT_IMPOSTOR_FADE_END_M,
        [r.normal[0], r.normal[1], r.normal[2]],
        [r.viewDir[0], r.viewDir[1], r.viewDir[2]],
      );
      for (let k = 0; k < 3; k++) {
        expect(Number.isFinite(got[b + k])).toBe(true);
        expect(Number.isFinite(got[b + 4 + k])).toBe(true);
        expect(Number.isFinite(got[b + 8 + k])).toBe(true);
        expect(Number.isFinite(got[b + 12 + k])).toBe(true);
        expect(Number.isFinite(got[b + 16 + k])).toBe(true);
        expect(Number.isFinite(got[b + 20 + k])).toBe(true);
        expect(Number.isFinite(got[b + 24 + k])).toBe(true);
        expect(got[b + k]).toBeCloseTo(expWind[k] as number, 2);
        expect(got[b + 4 + k]).toBeCloseTo(expOff[k] as number, 3);
        expect(got[b + 8 + k]).toBeCloseTo(expTree[k] as number, 3);
        expect(got[b + 12 + k]).toBeCloseTo(expBlade[k] as number, 3);
        expect(got[b + 16 + k]).toBeCloseTo(expClump.albedo[k] as number, 3);
        expect(got[b + 20 + k]).toBeCloseTo(expShaded[k] as number, 3);
        expect(got[b + 24 + k]).toBeCloseTo(expFar[k] as number, 3);
      }
      expect(Number.isFinite(got[b + 19])).toBe(true);
      expect(got[b + 19]).toBeCloseTo(expClump.thickness, 3);
    }
  });

  it('renders visibly backlit canopies and coherent wind shift in the standalone into-the-star preview', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const sw = await isSoftware();
    const gpu = await createGpu();
    const { device } = gpu;
    cleanups.push(() => device.destroy());

    const W = sw ? 64 : 128;
    const H = sw ? 36 : 72;
    const bytesPerRow = Math.ceil((W * 4) / 256) * 256;
    const module = await assertCompiles(device, 'vegetation-preview', VEGETATION_PREVIEW_WGSL);
    const pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list', frontFace: 'cw', cullMode: 'none' },
    });

    const tex = device.createTexture({
      size: { width: W, height: H },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const paramBuf = device.createBuffer({
      size: PREVIEW_PARAMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const readBuf = device.createBuffer({
      size: bytesPerRow * H,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    cleanups.push(() => {
      tex.destroy();
      frameBuf.destroy();
      paramBuf.destroy();
      readBuf.destroy();
    });

    const bg = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: frameBuf } },
        { binding: 1, resource: { buffer: paramBuf } },
      ],
    });

    const fCpu = new Float32Array(FRAME_UNIFORMS_BYTES / 4);
    const ident = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const render = async (viewMode: number, wind: WindUniform): Promise<Uint8Array> => {
      writeFrameUniforms(
        {
          viewProj: ident,
          invViewProj: ident,
          originToCamera: [0, 0, 0, 2.2],
          ring: [50_000_000, 1_000_000, 200_000, 1],
          cameraRing: [0, 0, 2.2, 0],
          sunDir: [0.9848, 0.0, 0.1736, 1.0],
          sunColor: [2.4, 1.55, 0.82, 0.01],
          light: new Float32Array(16),
          viewport: [W, H, 1 / W, 1 / H],
          time: [wind[3], 0.268, 0, 1.0],
          wind,
        },
        fCpu,
      );
      device.queue.writeBuffer(frameBuf, 0, fCpu);
      device.queue.writeBuffer(paramBuf, 0, new Float32Array([viewMode, 0.5, W, H, 0, 0.09, 0, 0]));
      const enc = device.createCommandEncoder();
      const rp = enc.beginRenderPass({
        colorAttachments: [
          {
            view: tex.createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
          },
        ],
      });
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, bg);
      rp.draw(3);
      rp.end();
      enc.copyTextureToBuffer(
        { texture: tex },
        { buffer: readBuf, bytesPerRow },
        { width: W, height: H },
      );
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
      await readBuf.mapAsync(GPUMapMode.READ);
      const copy = new Uint8Array(readBuf.getMappedRange().slice(0));
      readBuf.unmap();
      return copy;
    };

    const backlit0 = await render(0, [6.5, 2.2, 0.85, 0.0]);
    const opaque0 = await render(1, [6.5, 2.2, 0.85, 0.0]);
    const backlit1 = await render(0, [6.5, 2.2, 0.85, 1.8]);
    const still0 = await render(0, [0, 0, 0, 0.0]);
    const still5 = await render(0, [0, 0, 0, 5.0]);

    let lumaBack = 0;
    let lumaOpaq = 0;
    let canopyPixels = 0;
    let windDiff = 0;
    let stillMaxDiff = 0;
    for (let y = Math.floor(H * 0.25); y < Math.floor(H * 0.62); y++) {
      for (let x = Math.floor(W * 0.15); x < Math.floor(W * 0.85); x++) {
        const idx = y * bytesPerRow + x * 4;
        const rb = backlit0[idx] as number;
        const gb = backlit0[idx + 1] as number;
        const bb = backlit0[idx + 2] as number;
        const ro = opaque0[idx] as number;
        const go = opaque0[idx + 1] as number;
        const bo = opaque0[idx + 2] as number;
        lumaBack += rb * 0.2126 + gb * 0.7152 + bb * 0.0722;
        lumaOpaq += ro * 0.2126 + go * 0.7152 + bo * 0.0722;
        canopyPixels++;
      }
    }
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = y * bytesPerRow + x * 4;
        for (let c = 0; c < 3; c++) {
          windDiff += Math.abs((backlit1[idx + c] as number) - (backlit0[idx + c] as number));
          stillMaxDiff = Math.max(
            stillMaxDiff,
            Math.abs((still5[idx + c] as number) - (still0[idx + c] as number)),
          );
        }
      }
    }
    expect(lumaBack / canopyPixels).toBeGreaterThan((lumaOpaq / canopyPixels) * 1.1);
    expect(windDiff / (W * H * 3 * 255)).toBeGreaterThan(0.002);
    expect(stillMaxDiff).toBe(0);
  });

  it('compiles shader-f16 foliage and preview modules cleanly when supported (#736)', async () => {
    if (!(await hasWebGpu())) return;
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    if (!gpu.device.features.has('shader-f16')) return;

    const f16ParityWgsl = `enable f16;\n${composeWgsl(
      FRAME_UNIFORMS_WGSL,
      CYLINDER_MATH_WGSL,
      buildVegetationLookWgsl(true).replace(/^enable f16;\n/, ''),
      /* wgsl */ `
@compute @workgroup_size(1)
fn main() {
  let c = foliageClumpDetail(vec3<f32>(0.24, 0.42, 0.14), vec3<f32>(0.0, 0.0, 1.0), vec3<f32>(1.0, 2.0, 3.0), 0.5, 0.25, 18.0);
  let s = shadeFoliage(vec3<f32>(0.2, 0.25, 0.18), c.albedo, c.normal, vec3<f32>(1.0, 0.0, 0.1), vec3<f32>(-1.0, 0.0, 0.2), vec3<f32>(3.0, 2.2, 1.6), c.thickness, 1.0);
  let f = farForestTerrainColor(vec3<f32>(0.18, 0.22, 0.15), c.albedo, 0.85, 2400.0, 1800.0, 3000.0, c.normal, vec3<f32>(0.0, 0.0, 1.0));
  _ = s + f;
}
`,
    )}`;
    await assertCompiles(gpu.device, 'vegetation-look-f16', f16ParityWgsl);
    await assertCompiles(gpu.device, 'vegetation-preview-f16', buildVegetationPreviewWgsl(true));
  });
});
