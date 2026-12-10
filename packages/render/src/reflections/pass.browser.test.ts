import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  LIGHT_BLOCK_FLOATS,
  RENDER_TARGETS,
  writeFrameUniforms,
} from '@arcward/core';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createGpu, type Gpu } from '../device/device.ts';
import { invert, mat4, NEAR_M, viewProjection } from '../frame/camera.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { skyPresetById } from '../sky/presets.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { composeWgsl } from '../wgsl/compose.ts';
import { OCTAHEDRAL_WGSL, octEncode } from '../wgsl/octahedral.ts';
import * as localPassModule from './pass.ts';
import { createReflectionsPass, REFLECTION_AT_WGSL, flag as reflFlag } from './pass.ts';
import { PROBE_WGSL } from './probe.ts';
import {
  buildSsrWgsl,
  HIZ_WGSL,
  OPAQUE_COMPOSITE_WGSL,
  projectCamRel,
  SSR_CLASSIFY_WGSL,
  SSR_RESOLVE_F16_WGSL,
  SSR_RESOLVE_WGSL,
  SSR_WGSL,
  traceFlatMirrorScreenPoint,
} from './ssr.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

let sharedGpu: Gpu | null = null;
afterAll(() => {
  sharedGpu?.device.destroy();
  sharedGpu = null;
});

async function getSharedGpu(): Promise<Gpu> {
  if (!sharedGpu) sharedGpu = await createGpu();
  return sharedGpu;
}

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

const f32Tmp = new Float32Array(1);
const u32Tmp = new Uint32Array(f32Tmp.buffer);

function f32ToF16(val: number): number {
  f32Tmp[0] = val;
  const bits = u32Tmp[0] as number;
  const sign = (bits >>> 16) & 0x8000;
  const exp = ((bits >>> 23) & 0xff) - 127 + 15;
  let mant = bits & 0x007fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x00800000) >>> (1 - exp);
    return sign | ((mant + 0x00001000) >>> 13);
  }
  if (exp >= 31) return sign | 0x7bff;
  return sign | (exp << 10) | ((mant + 0x00001000) >>> 13);
}

function f16ToF32(h: number): number {
  const sign = (h & 0x8000) !== 0 ? -1 : 1;
  const exp = (h >>> 10) & 0x1f;
  const frac = h & 0x03ff;
  if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
  if (exp === 31) return frac === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
  return sign * 2 ** (exp - 15) * (1 + frac / 1024);
}

async function readRgba16Tex(
  device: GPUDevice,
  texture: GPUTexture,
): Promise<{ width: number; height: number; data: Float32Array }> {
  const { width, height } = texture;
  const bytesPerRow = Math.ceil((width * 8) / 256) * 256;
  const buf = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture }, { buffer: buf, bytesPerRow }, { width, height });
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const src = new Uint16Array(buf.getMappedRange());
  const out = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = (y * bytesPerRow) / 2;
    for (let x = 0; x < width * 4; x++) {
      out[y * width * 4 + x] = f16ToF32(src[row + x] ?? 0);
    }
  }
  buf.unmap();
  buf.destroy();
  return { width, height, data: out };
}

describe('render-reflections (WebGPU)', () => {
  it('is discovered behind ?flags=render-reflections at order 275', () => {
    const all = [{ id: 'reflections', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((e) => e.id === 'reflections');
    expect(entry?.module.flag).toBe(reflFlag);
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'reflections')).toBe(false);
    expect(enabledPasses(all, new Set([reflFlag])).some((e) => e.id === 'reflections')).toBe(true);
    expect(entry?.module.default().order).toBe(275);
  });

  it('compiles all reflection WGSL modules and the reflectionAt include with zero errors', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await getSharedGpu();
    const reflectionAtHarness = composeWgsl(
      OCTAHEDRAL_WGSL,
      /* wgsl */ `
        @group(0) @binding(0) var reflectionTex: texture_2d<f32>;
        @group(0) @binding(1) var reflectionProbe: texture_2d<f32>;
        @group(0) @binding(2) var reflectionSampler: sampler;
      `,
      REFLECTION_AT_WGSL,
      /* wgsl */ `
        @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
          let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
          return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
        }
        @fragment fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
          let c = reflectionAt(pos.xy * 0.01, vec3<f32>(1.0, 0.0, 0.2), 0.1);
          return vec4<f32>(c, 1.0);
        }
      `,
    );
    const modules: Array<readonly [string, string]> = [
      ['probe', PROBE_WGSL],
      ['hiz', HIZ_WGSL],
      ['ssr-classify', SSR_CLASSIFY_WGSL],
      ['ssr', SSR_WGSL],
      ['ssr-resolve', SSR_RESOLVE_WGSL],
      ['wet-composite', OPAQUE_COMPOSITE_WGSL],
      ['reflection-at', reflectionAtHarness],
    ];
    if (gpu.device.features.has('shader-f16')) {
      modules.push(['ssr-f16', buildSsrWgsl(true)], ['ssr-resolve-f16', SSR_RESOLVE_F16_WGSL]);
    }
    for (const [label, code] of modules) {
      const mod = gpu.device.createShaderModule({ label, code });
      const info = await mod.getCompilationInfo();
      const errs = info.messages.filter((m) => m.type === 'error');
      expect(errs, `${label}: ${errs.map((e) => e.message).join('; ')}`).toEqual([]);
    }
  });

  it('reflects a bright overhead beacon on a flat mirror to the predicted texel and falls back smoothly to the sky-and-arch probe on misses', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await getSharedGpu();
    const { device } = gpu;

    const w = 160;
    const h = 100;
    const waterZ = -2.0;
    const wallX = 30.0;
    const beaconCenter: readonly [number, number, number] = [wallX, 0, 4.0];

    const view = emptyViewState();
    view.yaw = 0;
    view.pitch = -0.02;
    view.fovRad = Math.PI / 3;
    const vp = mat4();
    const invVp = mat4();
    viewProjection(view.yaw, view.pitch, view.fovRad, w / h, vp);
    invert(vp, invVp);

    const expected = traceFlatMirrorScreenPoint({
      targetCamRel: beaconCenter,
      waterHeightCamRelM: waterZ,
      viewProj: vp,
      width: w,
      height: h,
    });
    expect(expected).not.toBeNull();
    if (!expected) return;

    const frameData = new Float32Array(FRAME_UNIFORM_FLOATS);
    const sunDir = [0.6, 0.3, Math.sqrt(1 - 0.36 - 0.09)] as const;
    writeFrameUniforms(
      {
        viewProj: vp,
        invViewProj: invVp,
        originToCamera: [0, 0, 0, -waterZ],
        ring: [1e8, 2e7, 3.5e5, 1],
        cameraRing: [0, 0, -waterZ, 0],
        sunDir: [sunDir[0], sunDir[1], sunDir[2], 1],
        sunColor: [1, 0.882, 0.828, 0.005],
        light: new Float32Array(LIGHT_BLOCK_FLOATS),
        viewport: [w, h, 1 / w, 1 / h],
        time: [0, 0.25, 0, 1],
      },
      frameData,
    );
    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(frameBuf, 0, frameData);

    // Populate sceneCopy with a glowing magenta vertical wall patch centered at `reflectedTargetUv`
    // (forward distance wallX -> reversed-Z depth NEAR_M / wallX) and open sky elsewhere.
    const sceneBpr = Math.ceil((w * 8) / 256) * 256;
    const sceneData = new Uint16Array((sceneBpr / 2) * h);
    const wsBpr = Math.ceil((w * 4) / 256) * 256;
    const wsData = new Uint8Array(wsBpr * h);
    const [nOctX, nOctY] = octEncode(0, 0, 1);
    const encNx = Math.round(nOctX * 255);
    const encNy = Math.round(nOctY * 255);
    const encOne = f32ToF16(1);
    const encEight = f32ToF16(8);
    const encZero = f32ToF16(0);

    const tx = expected.reflectedTargetUv[0] * w;
    const ty = expected.reflectedTargetUv[1] * h;
    const depthBpr = Math.ceil((w * 4) / 256) * 256;
    const depthData = new Float32Array((depthBpr / 4) * h);
    const wdData = new Float32Array((depthBpr / 4) * h);
    const wallDepth = NEAR_M / wallX;

    for (let y = 0; y < h; y++) {
      const row = (y * sceneBpr) / 2;
      const wsRow = y * wsBpr;
      const dRow = (y * depthBpr) / 4;
      const ndcY = 1 - ((y + 0.5) / h) * 2;
      for (let x = 0; x < w; x++) {
        const o = row + x * 4;
        // Beacon pillar band from horizon up through `ty` at `x ≈ tx` (width 20 px, leaves flanks as pure sky).
        if (Math.abs(x - tx) <= 10 && y >= ty - 10 && y <= ty + 10) {
          sceneData[o] = encEight;
          sceneData[o + 1] = encZero;
          sceneData[o + 2] = encEight;
          sceneData[o + 3] = encOne;
          depthData[dRow + x] = wallDepth;
        }
        // Lower half below horizon is calm horizontal mirror water (#349 split prepass layout:
        // r32float reversed-Z waterDepth + rgba8unorm waterSurface [octN.x, octN.y, rough, kind]).
        if (y > h * 0.5) {
          const wo = wsRow + x * 4;
          wsData[wo] = encNx;
          wsData[wo + 1] = encNy;
          wsData[wo + 2] = 0;
          wsData[wo + 3] = 255;
          const ndcX = ((x + 0.5) / w) * 2 - 1;
          const rx =
            (invVp[0] ?? 0) * ndcX + (invVp[4] ?? 0) * ndcY + (invVp[8] ?? 0) + (invVp[12] ?? 0);
          const ry =
            (invVp[1] ?? 0) * ndcX + (invVp[5] ?? 0) * ndcY + (invVp[9] ?? 0) + (invVp[13] ?? 0);
          const rz =
            (invVp[2] ?? 0) * ndcX + (invVp[6] ?? 0) * ndcY + (invVp[10] ?? 0) + (invVp[14] ?? 0);
          const rw =
            (invVp[3] ?? 0) * ndcX + (invVp[7] ?? 0) * ndcY + (invVp[11] ?? 0) + (invVp[15] ?? 0);
          if (rw > 1e-6 && rz / rw < -1e-5) {
            const tW = waterZ / (rz / rw);
            const proj = projectCamRel([(rx / rw) * tW, (ry / rw) * tW, waterZ], vp);
            if (proj.clipW > 0) wdData[dRow + x] = proj.depth;
          }
        }
      }
    }

    const sceneTex = device.createTexture({
      size: { width: w, height: h },
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const wsTex = device.createTexture({
      size: { width: w, height: h },
      format: RENDER_TARGETS.waterSurface.format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const wdTex = device.createTexture({
      size: { width: w, height: h },
      format: RENDER_TARGETS.waterDepth.format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const depthTex = device.createTexture({
      size: { width: w, height: h },
      format: 'depth32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: sceneTex },
      sceneData,
      { bytesPerRow: sceneBpr },
      { width: w, height: h },
    );
    device.queue.writeTexture(
      { texture: wsTex },
      wsData,
      { bytesPerRow: wsBpr },
      { width: w, height: h },
    );
    device.queue.writeTexture(
      { texture: wdTex },
      wdData,
      { bytesPerRow: depthBpr },
      { width: w, height: h },
    );
    // depth32float cannot use writeTexture directly in WebGPU; render it via a tiny depth-write pass.
    const depthStage = device.createTexture({
      size: { width: w, height: h },
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: depthStage },
      depthData,
      { bytesPerRow: depthBpr },
      { width: w, height: h },
    );
    const depthCopyTex = device.createTexture({
      size: { width: w, height: h },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const dMod = device.createShaderModule({
      code: /* wgsl */ `
        @group(0) @binding(0) var src: texture_2d<f32>;
        @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
          let p = vec2<f32>(f32((i << 1u) & 2u), f32(i & 2u));
          return vec4<f32>(p * 2.0 - 1.0, 0.0, 1.0);
        }
        @fragment fn fs(@builtin(position) pos: vec4<f32>) -> @builtin(frag_depth) f32 {
          return textureLoad(src, vec2<i32>(pos.xy), 0).x;
        }
      `,
    });
    const dPipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: dMod, entryPoint: 'vs' },
      fragment: { module: dMod, entryPoint: 'fs', targets: [] },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
    });
    const dBg = device.createBindGroup({
      layout: dPipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: depthStage.createView() }],
    });

    const pass = createReflectionsPass();
    await pass.init(device, skyPresetById('tuned').spec);
    pass.setTuning({ temporalAlpha: 0, waterRoughness: 0.0, enableWetOpaque: false });
    cleanups.push(() => {
      pass.destroy();
      frameBuf.destroy();
      sceneTex.destroy();
      wsTex.destroy();
      wdTex.destroy();
      depthTex.destroy();
      depthStage.destroy();
      depthCopyTex.destroy();
    });

    const enc = device.createCommandEncoder();
    const dp = enc.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: {
        view: depthCopyTex.createView(),
        depthClearValue: 0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    dp.setPipeline(dPipe);
    dp.setBindGroup(0, dBg);
    dp.draw(3);
    dp.end();

    const encodeOpts = {
      encoder: enc,
      frameUniforms: frameBuf,
      sceneCopyView: sceneTex.createView(),
      depthView: depthCopyTex.createView(),
      waterSurfaceView: wsTex.createView(),
      waterDepthView: wdTex.createView(),
      sceneWidth: w,
      sceneHeight: h,
      quality: 'high' as const,
      camUM: 0,
      camHM: -waterZ,
      // Poisoned height proves csWaterSsr reconstructs the ray origin from r32float waterDepth (#349).
      waterHeightCamRelM: -9999,
      sunDir,
      skyLight: 1.0,
      warmth: 0.25,
      frameIndex: 0,
      resetHistory: true,
    };
    pass.encodeReflections(encodeOpts);
    device.queue.submit([enc.finish()]);
    expect(pass.probeRebuildCount).toBe(1);

    const imgDepth = await readRgba16Tex(device, pass.reflectionTexture as GPUTexture);
    const [mx, my] = expected.mirrorPx;
    const hitIdx = (my * w + mx) * 4;
    expect(imgDepth.data[hitIdx + 3] ?? 0).toBeGreaterThan(0.8);
    expect(imgDepth.data[hitIdx] ?? 0).toBeGreaterThan(5.0);
    expect(imgDepth.data[hitIdx + 2] ?? 0).toBeGreaterThan(5.0);
    expect(imgDepth.data[hitIdx + 1] ?? 0).toBeLessThan(1.0);

    // Second frame with identical lighting must reuse the cached octahedral probe (0 rebuilds),
    // and with waterDepthView omitted must also hit the beacon via analytic plane intersection.
    const enc2 = device.createCommandEncoder();
    pass.encodeReflections({
      ...encodeOpts,
      encoder: enc2,
      waterDepthView: null,
      waterHeightCamRelM: waterZ,
      frameIndex: 1,
      resetHistory: false,
    });
    device.queue.submit([enc2.finish()]);
    expect(pass.probeRebuildCount).toBe(1);

    const img = await readRgba16Tex(device, pass.reflectionTexture as GPUTexture);
    const hitR = img.data[hitIdx] ?? 0;
    const hitG = img.data[hitIdx + 1] ?? 0;
    const hitB = img.data[hitIdx + 2] ?? 0;
    const hitConf = img.data[hitIdx + 3] ?? 0;
    // Predicted mirror texel hits the bright magenta overhead beacon (high R & B, low G, high confidence).
    expect(hitConf).toBeGreaterThan(0.8);
    expect(hitR).toBeGreaterThan(5.0);
    expect(hitB).toBeGreaterThan(5.0);
    expect(hitG).toBeLessThan(1.0);

    // Far left flank misses the beacon cleanly and falls back to non-zero blue sky radiance from the probe.
    const missIdx = (my * w + 12) * 4;
    const missConf = img.data[missIdx + 3] ?? 0;
    const missB = img.data[missIdx + 2] ?? 0;
    expect(missConf).toBe(0);
    expect(missB).toBeGreaterThan(0.05);

    // Third frame shrinks scene dimensions (simulating taa dynamic-res resize) with real
    // geometry depth on the lower half and verifies half-res wetOpaque + wetComposite.
    const rw = w - 24;
    const rh = h - 16;
    const nrData = new Uint8Array(rw * rh * 4);
    const wetDepthData = new Float32Array(rw * rh);
    const encOct = octEncode(0, 0, 1);
    const rVp = mat4();
    const rInvVp = mat4();
    viewProjection(view.yaw, view.pitch, view.fovRad, rw / rh, rVp);
    invert(rVp, rInvVp);
    for (let y = 0; y < rh; y++) {
      const ndcY = 1 - ((y + 0.5) / rh) * 2;
      for (let x = 0; x < rw; x++) {
        const o = (y * rw + x) * 4;
        nrData[o] = Math.round((encOct[0] ?? 0.5) * 255);
        nrData[o + 1] = Math.round((encOct[1] ?? 0.5) * 255);
        nrData[o + 2] = 10; // low roughness (~0.04)
        nrData[o + 3] = y >= rh / 2 ? 230 : 0; // wet floor lower half, dry sky upper half
        if (y > rh * 0.52) {
          const ndcX = ((x + 0.5) / rw) * 2 - 1;
          const rx =
            (rInvVp[0] ?? 0) * ndcX +
            (rInvVp[4] ?? 0) * ndcY +
            (rInvVp[8] ?? 0) +
            (rInvVp[12] ?? 0);
          const ry =
            (rInvVp[1] ?? 0) * ndcX +
            (rInvVp[5] ?? 0) * ndcY +
            (rInvVp[9] ?? 0) +
            (rInvVp[13] ?? 0);
          const rz =
            (rInvVp[2] ?? 0) * ndcX +
            (rInvVp[6] ?? 0) * ndcY +
            (rInvVp[10] ?? 0) +
            (rInvVp[14] ?? 0);
          const rwProj =
            (rInvVp[3] ?? 0) * ndcX +
            (rInvVp[7] ?? 0) * ndcY +
            (rInvVp[11] ?? 0) +
            (rInvVp[15] ?? 0);
          if (rwProj > 1e-6 && rz / rwProj < -1e-5) {
            const tF = waterZ / (rz / rwProj);
            const pFloor = projectCamRel([(rx / rwProj) * tF, (ry / rwProj) * tF, waterZ], rVp);
            if (pFloor.clipW > 0) wetDepthData[y * rw + x] = pFloor.depth;
          }
        }
      }
    }

    const rSceneTex = device.createTexture({
      size: { width: rw, height: rh },
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const rWsTex = device.createTexture({
      size: { width: rw, height: rh },
      format: RENDER_TARGETS.waterSurface.format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const rDepthStage = device.createTexture({
      size: { width: rw, height: rh },
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const rDepthTex = device.createTexture({
      size: { width: rw, height: rh },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const nrTex = device.createTexture({
      size: { width: rw, height: rh },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const wetOutTex = device.createTexture({
      size: { width: rw, height: rh },
      format: 'rgba16float',
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC,
    });
    cleanups.push(() => {
      rSceneTex.destroy();
      rWsTex.destroy();
      rDepthStage.destroy();
      rDepthTex.destroy();
      nrTex.destroy();
      wetOutTex.destroy();
    });
    device.queue.writeTexture(
      { texture: nrTex },
      nrData,
      { bytesPerRow: rw * 4 },
      { width: rw, height: rh },
    );
    device.queue.writeTexture(
      { texture: rDepthStage },
      wetDepthData,
      { bytesPerRow: rw * 4 },
      { width: rw, height: rh },
    );

    const encResize = device.createCommandEncoder();
    const dCopyPass = encResize.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: {
        view: rDepthTex.createView(),
        depthClearValue: 0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    const dBg2 = device.createBindGroup({
      layout: dPipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: rDepthStage.createView() }],
    });
    dCopyPass.setPipeline(dPipe);
    dCopyPass.setBindGroup(0, dBg2);
    dCopyPass.draw(3);
    dCopyPass.end();

    const clearPass = encResize.beginRenderPass({
      colorAttachments: [
        {
          view: wetOutTex.createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: 'clear',
          storeOp: 'store',
        },
      ],
    });
    clearPass.end();
    pass.setTuning({ temporalAlpha: 0.8, waterRoughness: 0.0, enableWetOpaque: true });
    pass.encodeReflections({
      ...encodeOpts,
      encoder: encResize,
      sceneCopyView: rSceneTex.createView(),
      depthView: rDepthTex.createView(),
      waterSurfaceView: rWsTex.createView(),
      waterDepthView: null,
      normalRoughnessView: nrTex.createView(),
      colorViewForWetAdd: wetOutTex.createView(),
      colorFormat: 'rgba16float',
      sceneWidth: rw,
      sceneHeight: rh,
      frameIndex: 2,
      resetHistory: false,
    });
    device.queue.submit([encResize.finish()]);

    const wetOutImg = await readRgba16Tex(device, wetOutTex);
    const wetPx = (Math.floor(rh * 0.78) * rw + Math.floor(rw * 0.5)) * 4;
    const dryPx = (Math.floor(rh * 0.22) * rw + Math.floor(rw * 0.5)) * 4;
    expect(wetOutImg.data[wetPx + 2] ?? 0).toBeGreaterThan(0.02);
    expect((wetOutImg.data[dryPx] ?? 0) + (wetOutImg.data[dryPx + 2] ?? 0)).toBe(0);
  });

  it('executes quarterTrace + csResolveQuarter + clear transitions cleanly from wet to dry', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await getSharedGpu();
    const { device } = gpu;

    const isSoftware = isSoftwareWebGpuAdapter(gpu.adapter);
    // Keep w = 640 so reflW satisfies QUARTER_TRACE_MIN_WIDTH (640) on software adapters while scaling height 5.6x.
    const w = 640;
    const h = isSoftware ? 64 : 360;
    const view = emptyViewState();
    view.yaw = 0;
    view.pitch = -0.05;
    view.fovRad = Math.PI / 3;
    const vp = mat4();
    const invVp = mat4();
    viewProjection(view.yaw, view.pitch, view.fovRad, w / h, vp);
    invert(vp, invVp);

    const frameData = new Float32Array(FRAME_UNIFORM_FLOATS);
    const sunDir = [0.6, 0.3, Math.sqrt(1 - 0.36 - 0.09)] as const;
    writeFrameUniforms(
      {
        viewProj: vp,
        invViewProj: invVp,
        originToCamera: [0, 0, 0, 2],
        ring: [1e8, 2e7, 3.5e5, 1],
        cameraRing: [0, 0, 2, 0],
        sunDir: [sunDir[0], sunDir[1], sunDir[2], 1],
        sunColor: [1, 0.882, 0.828, 0.005],
        light: new Float32Array(LIGHT_BLOCK_FLOATS),
        viewport: [w, h, 1 / w, 1 / h],
        time: [0, 0.25, 0, 1],
      },
      frameData,
    );
    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const depthTex = device.createTexture({
      size: { width: w, height: h },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const sceneCopyTex = device.createTexture({
      size: { width: w, height: h },
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const wsTex = device.createTexture({
      size: { width: w, height: h },
      format: RENDER_TARGETS.waterSurface.format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const motionTex = device.createTexture({
      size: { width: w, height: h },
      format: RENDER_TARGETS.motion.format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const pass = createReflectionsPass();
    await pass.init(device, skyPresetById('tuned').spec);
    cleanups.push(() => {
      pass.destroy();
      frameBuf.destroy();
      depthTex.destroy();
      sceneCopyTex.destroy();
      wsTex.destroy();
      motionTex.destroy();
    });

    device.queue.writeBuffer(frameBuf, 0, frameData);
    const wsWet = new Uint8Array(w * h * 4);
    const [nx, ny] = octEncode(0, 0, 1);
    for (let y = h / 2; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        wsWet[o] = Math.round(nx * 255);
        wsWet[o + 1] = Math.round(ny * 255);
        wsWet[o + 2] = 0;
        wsWet[o + 3] = 255;
      }
    }
    device.queue.writeTexture(
      { texture: wsTex },
      wsWet,
      { bytesPerRow: w * 4 },
      { width: w, height: h },
    );

    const runOne = (frameIndex: number, resetHistory: boolean) => {
      const enc = device.createCommandEncoder();
      if (frameIndex === 0) {
        const dp = enc.beginRenderPass({
          colorAttachments: [],
          depthStencilAttachment: {
            view: depthTex.createView(),
            depthClearValue: 0,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        });
        dp.end();
      }
      pass.setTuning({ temporalAlpha: 0.8, waterRoughness: 0.02, enableWetOpaque: false });
      pass.encodeReflections({
        encoder: enc,
        frameUniforms: frameBuf,
        sceneCopyView: sceneCopyTex.createView(),
        depthView: depthTex.createView(),
        waterSurfaceView: wsTex.createView(),
        waterDepthView: null,
        normalRoughnessView: null,
        motionView: motionTex.createView(),
        sceneWidth: w,
        sceneHeight: h,
        quality: 'high',
        camUM: 0,
        camHM: 2,
        waterHeightCamRelM: -2,
        sunDir,
        skyLight: 1.0,
        warmth: 0.25,
        frameIndex,
        resetHistory,
      });
      device.queue.submit([enc.finish()]);
    };

    runOne(0, true);
    runOne(1, false);
    const wetImg = await readRgba16Tex(device, pass.reflectionTexture as GPUTexture);
    const sampleWet = (Math.floor(h * 0.75) * w + Math.floor(w * 0.5)) * 4;
    const sampleDryTop = (Math.floor(h * 0.25) * w + Math.floor(w * 0.5)) * 4;
    expect(
      (wetImg.data[sampleWet] ?? 0) +
        (wetImg.data[sampleWet + 1] ?? 0) +
        (wetImg.data[sampleWet + 2] ?? 0),
    ).toBeGreaterThan(0.01);
    expect(
      (wetImg.data[sampleDryTop] ?? 0) +
        (wetImg.data[sampleDryTop + 1] ?? 0) +
        (wetImg.data[sampleDryTop + 2] ?? 0),
    ).toBe(0);

    // Transition all pixels to dry; csClearWaterTiles + csClearResolveTiles must zero stale history tiles.
    device.queue.writeTexture(
      { texture: wsTex },
      new Uint8Array(w * h * 4),
      { bytesPerRow: w * 4 },
      { width: w, height: h },
    );
    runOne(2, false);
    const dryImg = await readRgba16Tex(device, pass.reflectionTexture as GPUTexture);
    expect(
      (dryImg.data[sampleWet] ?? 0) +
        (dryImg.data[sampleWet + 1] ?? 0) +
        (dryImg.data[sampleWet + 2] ?? 0),
    ).toBe(0);

    // Verify shader-f16 telemetry mirror and 0-byte deduplication on bit-identical steady-state frame.
    expect(pass.usingF16).toBe(device.features.has('shader-f16'));
    expect(pass.lastUsedF16).toBe(pass.usingF16);
    runOne(2, false);
    expect(pass.lastUploadedBytes).toBe(0);
    await device.queue.onSubmittedWorkDone();

    pass.destroy();
    expect(pass.usingF16).toBe(false);
    expect(pass.lastUsedF16).toBe(false);
    expect(pass.lastUploadedBytes).toBe(0);
  });

  it('runs quarter-trace SSR + temporal resolve at 640x360 against half-res 320x180 waterSurface (#4722)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const { device } = await getSharedGpu();
    const w = 640;
    const h = 360;
    const ww = 320;
    const wh = 180;
    const view = { ...emptyViewState(), pitch: -0.25 };
    const vp = mat4();
    const invVp = mat4();
    viewProjection(view.yaw, view.pitch, view.fovRad, w / h, vp);
    invert(vp, invVp);
    const frameData = new Float32Array(FRAME_UNIFORM_FLOATS);
    const sunDir = [0.6, 0.3, Math.sqrt(1 - 0.36 - 0.09)] as const;
    writeFrameUniforms(
      {
        viewProj: vp,
        invViewProj: invVp,
        originToCamera: [0, 0, 0, 2],
        ring: [1e8, 2e7, 3.5e5, 1],
        cameraRing: [0, 0, 2, 0],
        sunDir: [sunDir[0], sunDir[1], sunDir[2], 1],
        sunColor: [1, 0.882, 0.828, 0.005],
        light: new Float32Array(LIGHT_BLOCK_FLOATS),
        viewport: [w, h, 1 / w, 1 / h],
        time: [0, 0.25, 0, 1],
      },
      frameData,
    );
    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const depthTex = device.createTexture({
      size: { width: w, height: h },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const sceneCopyTex = device.createTexture({
      size: { width: w, height: h },
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const wsTex = device.createTexture({
      size: { width: ww, height: wh },
      format: RENDER_TARGETS.waterSurface.format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const motionTex = device.createTexture({
      size: { width: w, height: h },
      format: RENDER_TARGETS.motion.format,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const pass = createReflectionsPass();
    await pass.init(device, skyPresetById('tuned').spec);
    cleanups.push(() => {
      pass.destroy();
      frameBuf.destroy();
      depthTex.destroy();
      sceneCopyTex.destroy();
      wsTex.destroy();
      motionTex.destroy();
    });

    device.queue.writeBuffer(frameBuf, 0, frameData);
    const wsWet = new Uint8Array(ww * wh * 4);
    const [nx, ny] = octEncode(0, 0, 1);
    for (let y = wh / 2; y < wh; y++) {
      for (let x = 0; x < ww; x++) {
        const o = (y * ww + x) * 4;
        wsWet[o] = Math.round(nx * 255);
        wsWet[o + 1] = Math.round(ny * 255);
        wsWet[o + 3] = 255;
      }
    }
    device.queue.writeTexture(
      { texture: wsTex },
      wsWet,
      { bytesPerRow: ww * 4 },
      { width: ww, height: wh },
    );

    device.pushErrorScope('validation');
    for (let f = 0; f < 2; f++) {
      const enc = device.createCommandEncoder();
      if (f === 0) {
        const dp = enc.beginRenderPass({
          colorAttachments: [],
          depthStencilAttachment: {
            view: depthTex.createView(),
            depthClearValue: 0,
            depthLoadOp: 'clear',
            depthStoreOp: 'store',
          },
        });
        dp.end();
      }
      pass.setTuning({ temporalAlpha: 0.8, waterRoughness: 0.02, enableWetOpaque: false });
      pass.encodeReflections({
        encoder: enc,
        frameUniforms: frameBuf,
        sceneCopyView: sceneCopyTex.createView(),
        depthView: depthTex.createView(),
        waterSurfaceView: wsTex.createView(),
        waterDepthView: null,
        normalRoughnessView: null,
        motionView: motionTex.createView(),
        sceneWidth: w,
        sceneHeight: h,
        waterWidth: ww,
        waterHeight: wh,
        quality: 'high',
        camUM: 0,
        camHM: 2,
        waterHeightCamRelM: -2,
        sunDir,
        skyLight: 1.0,
        warmth: 0.25,
        frameIndex: f,
        resetHistory: f === 0,
      });
      device.queue.submit([enc.finish()]);
    }
    const img = await readRgba16Tex(device, pass.reflectionTexture as GPUTexture);
    const wetIdx = (Math.floor(h * 0.75) * w + Math.floor(w * 0.5)) * 4;
    const dryIdx = (Math.floor(h * 0.25) * w + Math.floor(w * 0.5)) * 4;
    expect(
      (img.data[wetIdx] ?? 0) + (img.data[wetIdx + 1] ?? 0) + (img.data[wetIdx + 2] ?? 0),
    ).toBeGreaterThan(0.01);
    expect(
      (img.data[dryIdx] ?? 0) + (img.data[dryIdx + 1] ?? 0) + (img.data[dryIdx + 2] ?? 0),
    ).toBe(0);
    await device.queue.onSubmittedWorkDone();
    expect(await device.popErrorScope()).toBeNull();
  });
});
