// WebGPU compile, GPU-vs-TS mirror parity, flat-to-streamed `SurfaceLibrary` fallback/upload,
// and 3-province x 3-distance (2 m, 50 m, 1 km) render checks for `render-surface-materials` (#161).
import {
  FRAME_UNIFORMS_BYTES,
  FRAME_UNIFORMS_WGSL,
  NEUTRAL_SEASON_LOOK,
  type SeasonLook,
  writeFrameUniforms,
} from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpu } from '../../device/device.ts';
import { SEASON_LOOK_WGSL } from '../../season-look/index.ts';
import { composeWgsl } from '../../wgsl/index.ts';
import {
  activeProvinceSurfaceIds,
  applySeasonDryGrass,
  computeLayerWeights,
  computeSnowFactor,
  computeTriplanarFactor,
  computeTriplanarWeights,
  createSurfaceLibrary,
  evaluateStrataTint,
  heightBlendWeights,
  resolveProvinceSurfaceSet,
  SURFACE_IDS,
  type SurfaceManifest,
  type SurfacePngPixels,
  terrainMaterialWgsl,
} from './index.ts';
import { SURFACE_PREVIEW_PARAMS_BYTES, SURFACE_PREVIEW_WGSL } from './preview-shader.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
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

function makeSyntheticManifest(size = 32): SurfaceManifest {
  return {
    version: 1,
    normalConvention: 'opengl-plus-y',
    surfaces: SURFACE_IDS.map((id) => ({
      id,
      defaultTileSizeM: 3.0,
      stats: { meanHeight: 0.5, stdHeight: 0.18, meanRoughness: 0.72, stdRoughness: 0.1 },
      tiers: {
        '1k': {
          bc: {
            normal: {
              path: `${id}.n.ktx2`,
              width: size,
              height: size,
              mipCount: 1,
              bytes: 16,
              sha256: '0',
            },
            hr: {
              path: `${id}.hr.ktx2`,
              width: size,
              height: size,
              mipCount: 1,
              bytes: 16,
              sha256: '0',
            },
          },
          fallback: {
            normal: {
              path: `${id}.n.png`,
              width: size,
              height: size,
              mipCount: 1,
              bytes: 16,
              sha256: '0',
            },
            hr: {
              path: `${id}.hr.png`,
              width: size,
              height: size,
              mipCount: 1,
              bytes: 16,
              sha256: '0',
            },
          },
        },
        '2k': {
          bc: {
            normal: {
              path: `${id}.n.ktx2`,
              width: size,
              height: size,
              mipCount: 1,
              bytes: 16,
              sha256: '0',
            },
            hr: {
              path: `${id}.hr.ktx2`,
              width: size,
              height: size,
              mipCount: 1,
              bytes: 16,
              sha256: '0',
            },
          },
          fallback: {
            normal: {
              path: `${id}.n.png`,
              width: size,
              height: size,
              mipCount: 1,
              bytes: 16,
              sha256: '0',
            },
            hr: {
              path: `${id}.hr.png`,
              width: size,
              height: size,
              mipCount: 1,
              bytes: 16,
              sha256: '0',
            },
          },
        },
      },
    })),
  };
}

function makeSyntheticTexture(kind: 'normal' | 'hr', seed: number, size = 32): SurfacePngPixels {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 4;
      const u = (x / size) * Math.PI * 2;
      const v = (y / size) * Math.PI * 2;
      const h =
        0.5 +
        0.28 * Math.sin(u * (2 + (seed % 3)) + seed) * Math.cos(v * (2 + ((seed + 1) % 3))) +
        0.18 * Math.sin((u + v) * 4 + seed * 1.7);
      if (kind === 'normal') {
        const nx = 0.55 * Math.cos(u * (2 + (seed % 3)) + seed);
        const ny = 0.55 * Math.sin(v * (2 + ((seed + 1) % 3)));
        const nz = Math.sqrt(Math.max(0.05, 1 - nx * nx - ny * ny));
        data[o] = Math.round((nx * 0.5 + 0.5) * 255);
        data[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
        data[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
        data[o + 3] = 255;
      } else {
        data[o] = Math.max(0, Math.min(255, Math.round(h * 255)));
        data[o + 1] = Math.max(0, Math.min(255, Math.round((0.45 + 0.45 * (1 - h)) * 255)));
        data[o + 2] = 0;
        data[o + 3] = 255;
      }
    }
  }
  return { width: size, height: size, data };
}

const PARITY_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  SEASON_LOOK_WGSL,
  terrainMaterialWgsl(1),
  /* wgsl */ `
struct CaseIn {
  normalAndSlope: vec4<f32>, // nx, ny, nz, slope
  env: vec4<f32>,            // heightM, moisture, materialId, maxLayers
  heights: vec4<f32>,        // h0, h1, h2, h3
  posAndStrata: vec4<f32>,   // detailS, detailU, strataStrength, invStepM
};

struct CaseOut {
  triAndFactor: vec4<f32>,   // tw.xyz, triFactor
  layerW: vec4<f32>,         // surfaceLayerWeights
  blendedW: vec4<f32>,       // surfaceHeightBlend
  strataAndSnow: vec4<f32>,  // strataTint.rgb, snowFactor
  dryGrass: vec4<f32>,       // surfaceApplyDryGrass(grassRgb).rgb, 0
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<storage, read> cases: array<CaseIn>;
@group(0) @binding(2) var<storage, read_write> results: array<CaseOut>;

@compute @workgroup_size(1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let c = cases[gid.x];
  let tw = surfaceTriplanarWeights(c.normalAndSlope.xyz, 4.0);
  let tf = surfaceTriplanarFactor(c.normalAndSlope.z, 0.78, 0.56);
  let lw = surfaceLayerWeights(c.normalAndSlope.w, c.env.x, c.env.y, u32(c.env.z), c.env.w);
  let bw = surfaceHeightBlend(lw, c.heights, 0.18);
  let st = surfaceStrataTint(
    c.posAndStrata.xy,
    c.env.x,
    c.posAndStrata.z,
    c.posAndStrata.w,
    vec3<f32>(0.88, 0.68, 0.48),
    vec3<f32>(0.34, 0.22, 0.18),
  );
  let sn = surfaceSnowFactor(c.env.x, c.normalAndSlope.w, u32(c.env.z), 700.0);
  let dg = surfaceApplyDryGrass(vec3<f32>(0.14, 0.34, 0.10), c.normalAndSlope.w, u32(c.env.z));
  var o: CaseOut;
  o.triAndFactor = vec4<f32>(tw, tf);
  o.layerW = lw;
  o.blendedW = bw;
  o.strataAndSnow = vec4<f32>(st, sn);
  o.dryGrass = vec4<f32>(dg, 0.0);
  results[gid.x] = o;
}
`,
);

describe('terrain surface materials (WebGPU, #161)', () => {
  it('compiles terrain-material.wgsl and matches TypeScript weight mirrors on GPU', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const { device } = await createGpu();
    cleanups.push(() => device.destroy());

    const module = await assertCompiles(device, 'terrain-material-parity', PARITY_WGSL);
    const pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module, entryPoint: 'main' },
    });

    const rows = [
      {
        n: [0.08, -0.05, 0.995] as const,
        slope: 0.05,
        h: 18,
        m: 0.1,
        mat: 2,
        maxL: 4 as const,
        hs: [0.7, 0.4, 0.5, 0.3] as const,
        s: 12.4,
        u: -8.1,
        st: 0.44,
        inv: 1 / 80,
      },
      {
        n: [0.82, 0.28, 0.498] as const,
        slope: 0.502,
        h: 420,
        m: 0.0,
        mat: 3,
        maxL: 2 as const,
        hs: [0.3, 0.55, 0.88, 0.2] as const,
        s: 145,
        u: 67,
        st: 0.44,
        inv: 1 / 80,
      },
      {
        n: [0.1, 0.05, 0.993] as const,
        slope: 0.007,
        h: 0.5,
        m: 0.95,
        mat: 1,
        maxL: 4 as const,
        hs: [0.42, 0.35, 0.6, 0.78] as const,
        s: -40,
        u: 92,
        st: 0.0,
        inv: 0.0,
      },
      {
        n: [0.48, -0.49, 0.727] as const,
        slope: 0.273,
        h: 860,
        m: 0.25,
        mat: 4,
        maxL: 2 as const,
        hs: [0.82, 0.64, 0.51, 0.4] as const,
        s: 310,
        u: -220,
        st: 0.18,
        inv: 1 / 64,
      },
    ];
    const inData = new Float32Array(rows.length * 16);
    rows.forEach((r, i) => {
      const b = i * 16;
      inData.set([r.n[0], r.n[1], r.n[2], r.slope], b);
      inData.set([r.h, r.m, r.mat, r.maxL], b + 4);
      inData.set(r.hs, b + 8);
      inData.set([r.s, r.u, r.st, r.inv], b + 12);
    });

    const outStrideFloats = 20;
    const outBytes = rows.length * outStrideFloats * 4;
    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const inBuf = device.createBuffer({
      size: inData.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const outBuf = device.createBuffer({
      size: outBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const readBuf = device.createBuffer({
      size: outBytes,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    cleanups.push(() => {
      frameBuf.destroy();
      inBuf.destroy();
      outBuf.destroy();
      readBuf.destroy();
    });

    device.queue.writeBuffer(inBuf, 0, inData);
    const bg = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: frameBuf } },
        { binding: 1, resource: { buffer: inBuf } },
        { binding: 2, resource: { buffer: outBuf } },
      ],
    });
    const fCpu = new Float32Array(FRAME_UNIFORMS_BYTES / 4);
    const ident = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const looks: readonly SeasonLook[] = [
      NEUTRAL_SEASON_LOOK,
      { ...NEUTRAL_SEASON_LOOK, leaf: 0.1, snow: 0.9, snowLineShiftM: -350 },
      { ...NEUTRAL_SEASON_LOOK, dry: 1.0, snowLineShiftM: 250 },
    ];
    for (const season of looks) {
      writeFrameUniforms(
        {
          viewProj: ident,
          invViewProj: ident,
          originToCamera: [0, 0, 0, 10],
          ring: [50_000_000, 1_000_000, 200_000, 1],
          cameraRing: [0, 0, 10, 0],
          sunDir: [0, 0, 1, 1],
          sunColor: [1, 1, 1, 0.01],
          light: new Float32Array(16),
          viewport: [64, 64, 1 / 64, 1 / 64],
          time: [0, 0.5, 0, 1],
          season,
        },
        fCpu,
      );
      device.queue.writeBuffer(frameBuf, 0, fCpu);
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
        const r = rows[i];
        if (!r) continue;
        const b = i * outStrideFloats;
        const expTri = computeTriplanarWeights(r.n[0], r.n[1], r.n[2], 4.0);
        const expTf = computeTriplanarFactor(r.n[2], 0.78, 0.56);
        const expLw = computeLayerWeights({
          slope: r.slope,
          heightM: r.h,
          moisture: r.m,
          materialId: r.mat,
          maxLayers: r.maxL,
        });
        const expBw = heightBlendWeights(expLw, r.hs, 0.18);
        const expSt = evaluateStrataTint(
          r.s,
          r.u,
          r.h,
          r.st,
          r.inv,
          [0.88, 0.68, 0.48],
          [0.34, 0.22, 0.18],
        );
        const expSn = computeSnowFactor(r.h, r.slope, r.mat, 700.0, season);
        const expDry = applySeasonDryGrass([0.14, 0.34, 0.1], r.slope, r.mat, season);
        for (let k = 0; k < 3; k++) {
          expect(got[b + k]).toBeCloseTo(expTri[k] ?? 0, 3);
          expect(got[b + 12 + k]).toBeCloseTo(expSt[k] ?? 0, 3);
          expect(got[b + 16 + k]).toBeCloseTo(expDry[k] ?? 0, 3);
        }
        expect(got[b + 3]).toBeCloseTo(expTf, 3);
        for (let k = 0; k < 4; k++) {
          expect(got[b + 4 + k]).toBeCloseTo(expLw[k] ?? 0, 3);
          expect(got[b + 8 + k]).toBeCloseTo(expBw[k] ?? 0, 3);
        }
        expect(got[b + 15]).toBeCloseTo(expSn, 3);
      }
    }
  });

  it('starts ready with flat fallback, streams fallback textures cleanly, and differentiates 3 provinces across 2 m, 50 m, and 1 km', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const { device } = await createGpu();
    cleanups.push(() => device.destroy());

    const manifest = makeSyntheticManifest(32);
    const lib = createSurfaceLibrary(device, {
      quality: 'high',
      enabled: true,
      province: 'banded-reach',
      baseUrl: 'https://surfaces.test/',
      formatOverride: 'fallback',
      fetchFn: async (url) => {
        if (url.endsWith('manifest.json')) {
          return new Response(JSON.stringify(manifest), { status: 200 });
        }
        return new Response(new TextEncoder().encode(url), { status: 200 });
      },
      decodePngFn: async (bytes) => {
        const label = new TextDecoder().decode(bytes);
        const kind = label.endsWith('.n.png') ? 'normal' : 'hr';
        const idx = Math.max(
          0,
          SURFACE_IDS.findIndex((id) => label.includes(id)),
        );
        return makeSyntheticTexture(kind, idx + 1, 32);
      },
    });
    cleanups.push(() => lib.destroy());

    expect(lib.state).toBe('idle');
    expect(lib.readyCount).toBe(0);

    const W = 96;
    const H = 64;
    const bytesPerRow = Math.ceil((W * 4) / 256) * 256;
    const module = await assertCompiles(device, 'surface-preview', SURFACE_PREVIEW_WGSL);
    const frameBgl = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    const pipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [frameBgl, lib.bindGroupLayout] }),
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
      size: SURFACE_PREVIEW_PARAMS_BYTES,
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
    const frameBg = device.createBindGroup({
      layout: frameBgl,
      entries: [
        { binding: 0, resource: { buffer: frameBuf } },
        { binding: 1, resource: { buffer: paramBuf } },
      ],
    });
    const fCpu = new Float32Array(FRAME_UNIFORMS_BYTES / 4);
    const ident = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

    const renderShot = async (
      camPos: [number, number, number],
      pitch: number,
      matId: number,
      season?: Readonly<SeasonLook>,
    ) => {
      writeFrameUniforms(
        {
          viewProj: ident,
          invViewProj: ident,
          originToCamera: [0, 0, 0, camPos[2]],
          ring: [50_000_000, 1_000_000, 200_000, 1],
          cameraRing: [camPos[0], camPos[1], camPos[2], 0],
          sunDir: [0.62, 0.44, 0.65, 1.0],
          sunColor: [1.5, 1.38, 1.2, 0.01],
          light: new Float32Array(16),
          viewport: [W, H, 1 / W, 1 / H],
          time: [0, 0.36, 0, 1.0],
          wind: [0, 0, 0, 0],
          ...(season ? { season } : {}),
        },
        fCpu,
      );
      device.queue.writeBuffer(frameBuf, 0, fCpu);
      device.queue.writeBuffer(
        paramBuf,
        0,
        new Float32Array([
          camPos[0],
          camPos[1],
          camPos[2],
          0.55,
          0,
          pitch,
          matId,
          2600,
          0.26,
          0.24,
          0.22,
          0.85,
        ]),
      );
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
      rp.setBindGroup(0, frameBg);
      rp.setBindGroup(1, lib.bindGroup);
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
      const pixels = new Uint8Array(readBuf.getMappedRange().slice(0));
      readBuf.unmap();
      return pixels;
    };

    const statsOf = (img: Uint8Array) => {
      let r = 0;
      let g = 0;
      let b = 0;
      let grad = 0;
      let n = 0;
      for (let y = Math.floor(H * 0.45); y < H - 1; y++) {
        for (let x = 2; x < W - 2; x++) {
          const i = y * bytesPerRow + x * 4;
          const ir = i + 4;
          const c0 = img[i] ?? 0;
          const c1 = img[i + 1] ?? 0;
          const c2 = img[i + 2] ?? 0;
          r += c0;
          g += c1;
          b += c2;
          grad +=
            Math.abs(c0 - (img[ir] ?? 0)) +
            Math.abs(c1 - (img[ir + 1] ?? 0)) +
            Math.abs(c2 - (img[ir + 2] ?? 0));
          n++;
        }
      }
      return { mean: [r / n, g / n, b / n] as const, grad: grad / (n * 3) };
    };

    const closeFlat = await renderShot([0, 0, 2.2], -0.78, 1);
    const bandedIds = activeProvinceSurfaceIds(lib.province, true);
    const report = await lib.startStreaming();
    expect(report.failed).toEqual([]);
    expect(report.loaded).toBe(bandedIds.length);
    expect(report.loaded).toBeLessThan(SURFACE_IDS.length);
    expect(lib.state).toBe('ready');

    const closeBanded = await renderShot([0, 0, 2.2], -0.78, 1);
    const midBanded = await renderShot([-8, 0, 16], -0.18, 3);
    const farBanded = await renderShot([-260, 0, 220], -0.18, 3);
    const closeFoundation = await renderShot([0, 0, 2.2], -0.78, 5);
    expect(statsOf(closeBanded).grad).toBeGreaterThan(statsOf(closeFlat).grad * 1.4);
    expect(statsOf(closeBanded).grad).toBeGreaterThan(statsOf(farBanded).grad * 1.5);
    expect(statsOf(midBanded).mean[0]).toBeGreaterThan(30);
    expect(statsOf(closeFoundation).grad).toBeGreaterThan(0);

    lib.setProvince(resolveProvinceSurfaceSet('redwold'));
    const redReport = await lib.startStreaming();
    expect(redReport.failed).toEqual([]);
    expect(lib.readyCount).toBeGreaterThan(bandedIds.length);
    const closeRedwold = await renderShot([0, 0, 2.2], -0.78, 2);
    lib.setProvince('blue-shelf');
    const blueReport = await lib.startStreaming();
    expect(blueReport.failed).toEqual([]);
    const closeBlue = await renderShot([0, 0, 2.2], -0.78, 3);

    const distRgb = (a: readonly [number, number, number], b: readonly [number, number, number]) =>
      Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    expect(distRgb(statsOf(closeBanded).mean, statsOf(closeRedwold).mean)).toBeGreaterThan(20);
    expect(distRgb(statsOf(closeRedwold).mean, statsOf(closeBlue).mean)).toBeGreaterThan(20);
    expect(distRgb(statsOf(closeBanded).mean, statsOf(closeBlue).mean)).toBeGreaterThan(20);

    // Flag disabled produces identical baseline across provinces.
    lib.setEnabled(false);
    const offBlue = await renderShot([0, 0, 2.2], -0.78, 2);
    lib.setProvince('redwold');
    const offRed = await renderShot([0, 0, 2.2], -0.78, 2);
    expect(offBlue).toEqual(offRed);

    // Repeated quality toggles preserve clean Metal 3 rendering without validation errors.
    lib.setEnabled(true);
    const bgHigh = lib.bindGroup;
    lib.setQuality('low');
    const bgLow = lib.bindGroup;
    expect(bgLow).not.toBe(bgHigh);
    lib.setQuality('high');
    const toggledShot = await renderShot([0, 0, 2.2], -0.78, 2);
    expect(statsOf(toggledShot).mean[0]).toBeGreaterThan(20);

    // Season look (#5210): neutral matches omitted bit-for-bit, deep winter whitens flat
    // grassland strongly, and dry summer shifts grass warmer toward straw.
    lib.setProvince('bloom-downs');
    await lib.startStreaming();
    const omittedGrass = await renderShot([0, 0, 2.2], -0.78, 2);
    const neutralGrass = await renderShot([0, 0, 2.2], -0.78, 2, NEUTRAL_SEASON_LOOK);
    expect(neutralGrass).toEqual(omittedGrass);
    const winterGrass = await renderShot([0, 0, 2.2], -0.78, 2, {
      ...NEUTRAL_SEASON_LOOK,
      leaf: 0.05,
      snow: 0.95,
      snowLineShiftM: -450,
    });
    const dryGrass = await renderShot([0, 0, 2.2], -0.78, 2, {
      ...NEUTRAL_SEASON_LOOK,
      dry: 1.0,
      snowLineShiftM: 250,
    });
    const sNeutral = statsOf(neutralGrass).mean;
    const sWinter = statsOf(winterGrass).mean;
    const sDry = statsOf(dryGrass).mean;
    const lumaNeutral = sNeutral[0] + sNeutral[1] + sNeutral[2];
    const lumaWinter = sWinter[0] + sWinter[1] + sWinter[2];
    expect(lumaWinter).toBeGreaterThan(lumaNeutral + 90);
    expect(sDry[0] - sDry[1]).toBeGreaterThan(sNeutral[0] - sNeutral[1] + 6);
  });
});
