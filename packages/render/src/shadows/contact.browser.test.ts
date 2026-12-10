// Browser WebGPU test for ContactShadowPass: rasterizes a ground plane plus a small rock
// box into reversed-Z depth32float, runs ContactShadowPass on WebGPU, and checks that
// pixels behind the rock relative to the star are shadowed while flat ground and lit side
// stay unshadowed, and that laptop quality disables contact shadows cleanly.
import {
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  FRAME_UNIFORMS_WGSL,
  writeFrameUniforms,
} from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createGpu } from '../device/device.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import { SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { ContactShadowPass } from './contact.ts';
import { CONTACT_SHADOW_FORMAT } from './contact-math.ts';
import { SHADOW_UNIFORM_OFFSETS } from './layout.ts';
import { ShadowResources } from './resources.ts';
import { shadowAtWgsl } from './shadow-at.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

function projectToPixel(
  vp: ArrayLike<number>,
  width: number,
  height: number,
  x: number,
  y: number,
  z: number,
): { px: number; py: number } {
  const cx = (vp[0] ?? 0) * x + (vp[4] ?? 0) * y + (vp[8] ?? 0) * z + (vp[12] ?? 0);
  const cy = (vp[1] ?? 0) * x + (vp[5] ?? 0) * y + (vp[9] ?? 0) * z + (vp[13] ?? 0);
  const cw = (vp[3] ?? 0) * x + (vp[7] ?? 0) * y + (vp[11] ?? 0) * z + (vp[15] ?? 0);
  const uvX = (cx / cw) * 0.5 + 0.5;
  const uvY = 0.5 - (cy / cw) * 0.5;
  return { px: Math.floor(uvX * width), py: Math.floor(uvY * height) };
}

function boxMesh(
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number,
): Float32Array {
  const p = [
    [minX, minY, minZ],
    [maxX, minY, minZ],
    [maxX, maxY, minZ],
    [minX, maxY, minZ],
    [minX, minY, maxZ],
    [maxX, minY, maxZ],
    [maxX, maxY, maxZ],
    [minX, maxY, maxZ],
  ] as const;
  const tris = [
    [4, 5, 6],
    [4, 6, 7],
    [1, 0, 3],
    [1, 3, 2],
    [0, 1, 5],
    [0, 5, 4],
    [2, 3, 7],
    [2, 7, 6],
    [1, 2, 6],
    [1, 6, 5],
    [3, 0, 4],
    [3, 4, 7],
  ] as const;
  const out = new Float32Array(tris.length * 9);
  let k = 0;
  for (const [a, b, c] of tris) {
    for (const idx of [a, b, c]) {
      const v = p[idx] as readonly [number, number, number];
      out[k++] = v[0];
      out[k++] = v[1];
      out[k++] = v[2];
    }
  }
  return out;
}

describe('ContactShadowPass (WebGPU)', () => {
  it('darkens ground behind a small rock on hero and disables cleanly on laptop', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    const { device } = gpu;
    const gpuErrors: string[] = [];
    device.addEventListener('uncapturederror', (e) => {
      gpuErrors.push((e as GPUUncapturedErrorEvent).error.message);
    });

    const W = 128;
    const H = 72;
    const vp = mat4();
    const invVp = mat4();
    viewProjection(0, -0.35, 1.1, W / H, vp);
    invert(vp, invVp);

    const elev = 0.42;
    const sunX = Math.cos(elev);
    const sunZ = Math.sin(elev);

    const frameData = new Float32Array(FRAME_UNIFORM_FLOATS);
    writeFrameUniforms(
      {
        viewProj: vp,
        invViewProj: invVp,
        originToCamera: [0, 0, 0, 1.7],
        ring: [1e6, 50000, 1000, 1],
        cameraRing: [0, 0, 1.7, 0],
        sunDir: [sunX, 0, sunZ, 1],
        sunColor: [1, 1, 1, 0.005],
        light: new Float32Array(16),
        viewport: [W, H, 1 / W, 1 / H],
        time: [0, 0.5, 0, 1],
      },
      frameData,
    );
    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(frameBuf, 0, frameData);

    // Geometry: ground slab (z in [-2.0, -1.7]) + near rock at s in [4.2, 4.5] + far rock at s in [38.0, 39.2]
    // sized for the 128x72 test viewport's normalBias (~0.78 m at 37.5 m) so it occludes at 37.5 m.
    const groundVerts = boxMesh(-2, 45, -25, 25, -2.0, -1.7);
    const rockVerts = boxMesh(4.2, 4.5, -0.3, 0.3, -1.7, -1.35);
    const farRockVerts = boxMesh(38.0, 39.2, -1.5, 1.5, -1.7, 0.2);
    const allVerts = new Float32Array(groundVerts.length + rockVerts.length + farRockVerts.length);
    allVerts.set(groundVerts, 0);
    allVerts.set(rockVerts, groundVerts.length);
    allVerts.set(farRockVerts, groundVerts.length + rockVerts.length);
    const vBuf = device.createBuffer({
      size: allVerts.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(vBuf, 0, allVerts);

    const depthTex = device.createTexture({
      size: { width: W, height: H },
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const depthView = depthTex.createView();

    const preLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
    });
    const preMod = device.createShaderModule({
      code: /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@vertex fn vs(@location(0) pos: vec3<f32>) -> @builtin(position) vec4<f32> {
  return frame.viewProj * vec4<f32>(pos, 1.0);
}`,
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
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    const preBg = device.createBindGroup({
      layout: preLayout,
      entries: [{ binding: 0, resource: { buffer: frameBuf } }],
    });

    const resources = ShadowResources.for(device);
    const contact = new ContactShadowPass(device);

    // Also verify shadowAtWgsl(1) samples contactShadow without double-fading in the 30-45 m band.
    const checkMod = device.createShaderModule({
      code: /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
${shadowAtWgsl(1)}
@group(0) @binding(1) var<storage, read_write> outVis: array<f32>;
@compute @workgroup_size(1)
fn main() {
  outVis[0] = shadowAt(vec3<f32>(3.95, 0.0, -1.7), vec3<f32>(0.0, 0.0, 1.0));
  outVis[1] = shadowAt(vec3<f32>(37.5, 0.0, -1.7), vec3<f32>(0.0, 0.0, 1.0));
}`,
    });
    const checkInfo = await checkMod.getCompilationInfo();
    expect(checkInfo.messages.filter((m) => m.type === 'error')).toEqual([]);
    const checkIoLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const checkPipe = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [checkIoLayout, resources.layout] }),
      compute: { module: checkMod, entryPoint: 'main' },
    });
    const checkOutBuf = device.createBuffer({
      size: 8,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const checkReadBuf = device.createBuffer({
      size: 8,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    const enc = device.createCommandEncoder();
    const rp = enc.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    rp.setPipeline(prePipe);
    rp.setBindGroup(0, preBg);
    rp.setVertexBuffer(0, vBuf);
    rp.draw(allVerts.length / 3);
    rp.end();

    // Hero enables contact shadows and binds into ShadowResources.
    contact.encode(enc, resources, frameBuf, depthView, W, H, 'high');
    expect(resources.uniformData[SHADOW_UNIFORM_OFFSETS.contactInfo]).toBe(1);
    expect(contact.texture?.format).toBe(CONTACT_SHADOW_FORMAT);

    const bytesPerRow = Math.ceil((W * 4) / 256) * 256;
    const readBuf = device.createBuffer({
      size: bytesPerRow * H,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    cleanups.push(() => {
      contact.destroy();
      resources.destroy();
      readBuf.destroy();
      checkOutBuf.destroy();
      checkReadBuf.destroy();
      depthTex.destroy();
      vBuf.destroy();
      frameBuf.destroy();
      device.destroy();
    });
    const checkPass = enc.beginComputePass();
    checkPass.setPipeline(checkPipe);
    checkPass.setBindGroup(
      0,
      device.createBindGroup({
        layout: checkIoLayout,
        entries: [
          { binding: 0, resource: { buffer: frameBuf } },
          { binding: 1, resource: { buffer: checkOutBuf } },
        ],
      }),
    );
    checkPass.setBindGroup(1, resources.bindGroup);
    checkPass.dispatchWorkgroups(1);
    checkPass.end();
    enc.copyBufferToBuffer(checkOutBuf, 0, checkReadBuf, 0, 8);
    enc.copyTextureToBuffer(
      { texture: contact.texture as GPUTexture },
      { buffer: readBuf, bytesPerRow },
      { width: W, height: H },
    );
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();
    expect(gpuErrors).toEqual([]);
    await readBuf.mapAsync(GPUMapMode.READ);
    await checkReadBuf.mapAsync(GPUMapMode.READ);
    const data = new Uint8Array(readBuf.getMappedRange());
    const sampled = Array.from(new Float32Array(checkReadBuf.getMappedRange()));

    const behind = projectToPixel(vp, W, H, 3.95, 0, -1.7);
    const behindFar = projectToPixel(vp, W, H, 37.5, 0, -1.7);
    const ahead = projectToPixel(vp, W, H, 6.8, 0, -1.7);
    const flatSide = projectToPixel(vp, W, H, 3.95, 2.5, -1.7);
    const readPx = (p: { px: number; py: number }) =>
      (data[p.py * bytesPerRow + p.px * 4] ?? 255) / 255;

    const visBehind = readPx(behind);
    const visBehindFar = readPx(behindFar);
    const visAhead = readPx(ahead);
    const visSide = readPx(flatSide);
    readBuf.unmap();
    checkReadBuf.unmap();

    expect(visBehind).toBeLessThan(0.25);
    expect(visAhead).toBeGreaterThan(0.95);
    expect(visSide).toBeGreaterThan(0.95);
    // At ~37.5 m (midpoint of 30-45 m fade), contact visibility is ~0.5 and shadowAt matches it
    // directly without applying the distance fade a second time (~0.75).
    expect(visBehindFar).toBeLessThan(0.68);
    expect(Math.abs((sampled[1] ?? 1) - visBehindFar)).toBeLessThan(0.05);

    // Laptop disables contact shadows cleanly.
    const enc2 = device.createCommandEncoder();
    contact.encode(enc2, resources, frameBuf, depthView, W, H, 'low');
    device.queue.submit([enc2.finish()]);
    await device.queue.onSubmittedWorkDone();
    expect(gpuErrors).toEqual([]);
    expect(resources.uniformData[SHADOW_UNIFORM_OFFSETS.contactInfo]).toBe(0);
  });

  it('reports usingF16, settles waitForPendingPipelines, and freezes IGN jitter bit-identically under reducedMotion on real WebGPU', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    const { device, adapter } = gpu;
    const isSoftware = isSoftwareWebGpuAdapter(adapter);
    const gpuErrors: string[] = [];
    device.addEventListener('uncapturederror', (e) => {
      gpuErrors.push((e as GPUUncapturedErrorEvent).error.message);
    });

    const W = 128;
    const H = 72;
    const vp = mat4();
    const invVp = mat4();
    viewProjection(0, -0.35, 1.1, W / H, vp);
    invert(vp, invVp);
    const elev = 0.42;
    const sunX = Math.cos(elev);
    const sunZ = Math.sin(elev);

    const frameData = new Float32Array(FRAME_UNIFORM_FLOATS);
    const writeFrame = (frameIdx: number) => {
      writeFrameUniforms(
        {
          viewProj: vp,
          invViewProj: invVp,
          originToCamera: [0, 0, 0, 1.7],
          ring: [1e6, 50000, 1000, 1],
          cameraRing: [0, 0, 1.7, 0],
          sunDir: [sunX, 0, sunZ, 1],
          sunColor: [1, 1, 1, 0.005],
          light: new Float32Array(16),
          viewport: [W, H, 1 / W, 1 / H],
          time: [frameIdx * 0.016, 0.5, frameIdx, 1],
        },
        frameData,
      );
      device.queue.writeBuffer(frameBuf, 0, frameData);
    };

    const frameBuf = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    writeFrame(0);

    const groundVerts = boxMesh(-2, 45, -25, 25, -2.0, -1.7);
    const rockVerts = boxMesh(4.2, 4.5, -0.3, 0.3, -1.7, -1.35);
    const allVerts = new Float32Array(groundVerts.length + rockVerts.length);
    allVerts.set(groundVerts, 0);
    allVerts.set(rockVerts, groundVerts.length);
    const vBuf = device.createBuffer({
      size: allVerts.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(vBuf, 0, allVerts);

    const depthTex = device.createTexture({
      size: { width: W, height: H },
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const depthView = depthTex.createView();

    const preLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }],
    });
    const preMod = device.createShaderModule({
      code: /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@vertex fn vs(@location(0) pos: vec3<f32>) -> @builtin(position) vec4<f32> {
  return frame.viewProj * vec4<f32>(pos, 1.0);
}`,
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
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    const preBg = device.createBindGroup({
      layout: preLayout,
      entries: [{ binding: 0, resource: { buffer: frameBuf } }],
    });

    const resources = ShadowResources.for(device);
    const contact = new ContactShadowPass(device, { reducedMotion: true });
    const bytesPerRow = Math.ceil((W * 4) / 256) * 256;
    const readBufA = device.createBuffer({
      size: bytesPerRow * H,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const readBufB = device.createBuffer({
      size: bytesPerRow * H,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    cleanups.push(() => {
      contact.destroy();
      resources.destroy();
      readBufA.destroy();
      readBufB.destroy();
      depthTex.destroy();
      vBuf.destroy();
      frameBuf.destroy();
      device.destroy();
    });

    expect(contact.usingF16).toBe(device.features.has('shader-f16'));
    expect(contact.lastUsedF16).toBe(contact.usingF16);
    if (!isSoftware) {
      expect(contact.usingF16).toBe(device.features.has('shader-f16'));
    }

    const depthEnc = device.createCommandEncoder();
    const rp = depthEnc.beginRenderPass({
      colorAttachments: [],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
    });
    rp.setPipeline(prePipe);
    rp.setBindGroup(0, preBg);
    rp.setVertexBuffer(0, vBuf);
    rp.draw(allVerts.length / 3);
    rp.end();
    device.queue.submit([depthEnc.finish()]);

    // Warm specialized slot (no-NR, sameDims=true, reducedMotion=true) and settle it cleanly.
    const warmEnc = device.createCommandEncoder();
    contact.encode(warmEnc, resources, frameBuf, depthView, W, H, 'high', null, true);
    device.queue.submit([warmEnc.finish()]);
    await contact.waitForPendingPipelines();
    expect(contact.pendingSpecializedPipelineCount).toBe(0);

    const runCapture = async (frameIdx: number, dstBuf: GPUBuffer): Promise<Uint8Array> => {
      writeFrame(frameIdx);
      const enc = device.createCommandEncoder();
      contact.encode(enc, resources, frameBuf, depthView, W, H, 'high', null, true);
      enc.copyTextureToBuffer(
        { texture: contact.texture as GPUTexture },
        { buffer: dstBuf, bytesPerRow },
        { width: W, height: H },
      );
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
      await dstBuf.mapAsync(GPUMapMode.READ);
      const copy = new Uint8Array(dstBuf.getMappedRange()).slice();
      dstBuf.unmap();
      return copy;
    };

    const shot0 = await runCapture(0, readBufA);
    const shot37 = await runCapture(37, readBufB);
    let diffBytes = 0;
    for (let i = 0; i < shot0.length; i++) {
      if (shot0[i] !== shot37[i]) diffBytes++;
    }
    expect(diffBytes, 'reducedMotion freezes contact shadow IGN jitter across frames').toBe(0);
    expect(gpuErrors).toEqual([]);

    // Poison sunDir.z / sunDir.w with NaN: ordered early-out `!(sunDir.z > 0.0)` must write 1.0 (255) everywhere.
    writeFrameUniforms(
      {
        viewProj: vp,
        invViewProj: invVp,
        originToCamera: [0, 0, 0, 1.7],
        ring: [1e6, 50000, 1000, 1],
        cameraRing: [0, 0, 1.7, 0],
        sunDir: [Number.NaN, 0, Number.NaN, Number.NaN],
        sunColor: [1, 1, 1, 0.005],
        light: new Float32Array(16),
        viewport: [W, H, 1 / W, 1 / H],
        time: [0, 0.5, 0, 1],
      },
      frameData,
    );
    device.queue.writeBuffer(frameBuf, 0, frameData);
    const nanEnc = device.createCommandEncoder();
    contact.encode(nanEnc, resources, frameBuf, depthView, W, H, 'high', null, true);
    nanEnc.copyTextureToBuffer(
      { texture: contact.texture as GPUTexture },
      { buffer: readBufA, bytesPerRow },
      { width: W, height: H },
    );
    device.queue.submit([nanEnc.finish()]);
    await device.queue.onSubmittedWorkDone();
    await readBufA.mapAsync(GPUMapMode.READ);
    const nanPixels = new Uint8Array(readBufA.getMappedRange());
    let nonWhite = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if ((nanPixels[y * bytesPerRow + x * 4] ?? 0) !== 255) nonWhite++;
      }
    }
    readBufA.unmap();
    expect(nonWhite, 'NaN sunDir early-outs to unshadowed 1.0 across all pixels').toBe(0);
    expect(gpuErrors).toEqual([]);

    contact.destroy();
    expect(contact.usingF16).toBe(false);
    expect(contact.lastUsedF16).toBe(false);
    expect(contact.pendingSpecializedPipelineCount).toBe(0);
  });
});
