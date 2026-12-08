import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_WGSL,
  PASS_ORDER,
  writeFrameUniforms,
} from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { createGpu } from '../device/device.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { SHADOW_UNIFORM_FLOATS } from './layout.ts';
import { ShadowsPass, flag as shadowsFlag } from './pass.ts';
import { shadowAtWgsl } from './shadow-at.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

describe('ShadowsPass (discovery & composition)', () => {
  it('is discovered behind ?flags=render-shadows at PASS_ORDER.shadows', () => {
    const all = discoverPasses();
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
  });

  it('compiles shadowAtWgsl at group 1 and runs init -> setRing -> encode -> destroy cleanly', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    const { device } = gpu;
    const gpuErrors: string[] = [];
    device.addEventListener('uncapturederror', (e) => {
      gpuErrors.push((e as GPUUncapturedErrorEvent).error.message);
    });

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

    cleanups.push(() => {
      pass.destroy();
      readBuf.destroy();
      outBuf.destroy();
      fBuf.destroy();
      expect(gpuErrors).toEqual([]);
      device.destroy();
    });
  });
});
