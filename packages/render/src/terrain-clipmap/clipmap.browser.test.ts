import { measureBudget } from '@arcward/perfkit';
import { afterAll, describe, expect, it } from 'vitest';
import { createGpu, type Gpu } from '../device/device.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import {
  evalClipmapTerrainCpu,
  TERRAIN_CLIPMAP_SAMPLE_WGSL,
  TerrainMaterialClipmap,
} from './index.ts';

let sharedGpu: Gpu | null = null;
async function getGpu(): Promise<Gpu | null> {
  if (!(await navigator.gpu?.requestAdapter())) return null;
  if (!sharedGpu) sharedGpu = await createGpu();
  return sharedGpu;
}

afterAll(() => {
  sharedGpu?.device.destroy();
  sharedGpu = null;
});

function srgbByteToLinear(byteVal: number): number {
  const c = byteVal / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

describe('TerrainMaterialClipmap WebGPU runtime (Prototype #1 T6, #5376)', () => {
  it('compiles bake+sample WGSL cleanly, removes toroidal wrap seams, and meets stationary/moving budgets', async () => {
    const gpu = await getGpu();
    if (!gpu) return;
    const { device } = gpu;
    device.pushErrorScope('validation');

    const cm = new TerrainMaterialClipmap({
      tier: 'low', // 512x512 = 8x8 blocks/level -> 256 blocks total
      maxBlocksPerFrame: 16,
      waterLevelM: 0,
      seed: 0,
    });
    await cm.init(device);
    expect(cm.ready).toBe(true);

    // 1. Converge clipmap centered at (64.0, 64.0) so L0 (64 m span) wraps cleanly across 0/512!
    for (let i = 0; i < 20; i++) {
      const enc = device.createCommandEncoder();
      const summary = cm.update(enc, 64.0, 64.0, 16);
      device.queue.submit([enc.finish()]);
      if (summary.pendingBlocks === 0) break;
    }
    await device.queue.onSubmittedWorkDone();

    // Stationary subsequent frame executes 0 blocks!
    {
      const enc = device.createCommandEncoder();
      const stat = cm.update(enc, 64.0, 64.0);
      device.queue.submit([enc.finish()]);
      expect(stat.dirtyBlocks).toBe(0);
      expect(stat.stationary).toBe(true);
    }

    // 2. Render full-screen sample across worldSU around wrap seam x in [63.5 .. 64.5], u = 64.2
    const W = 32;
    const H = 8;
    const sampleShaderCode = /* wgsl */ `
${TERRAIN_CLIPMAP_SAMPLE_WGSL}

struct ProbeUniform {
  startS: f32,
  stepS: f32,
  worldU: f32,
  pad: f32,
};

@group(0) @binding(0) var<uniform> info: ClipmapSampleInfo;
@group(0) @binding(1) var<uniform> probe: ProbeUniform;
@group(0) @binding(2) var albedoTex: texture_2d_array<f32>;
@group(0) @binding(3) var normalTex: texture_2d_array<f32>;
@group(0) @binding(4) var samp: sampler;

@vertex fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
  let x = f32((vid << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(vid & 2u) * 2.0 - 1.0;
  return vec4<f32>(x, y, 0.0, 1.0);
}

@fragment fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let worldS = probe.startS + (pos.x - 0.5) * probe.stepS;
  let res = sampleTerrainClipmap(vec2<f32>(worldS, probe.worldU), albedoTex, normalTex, samp, info);
  return vec4<f32>(clipmapSrgbInvTest(res.albedo), res.normal.z * 0.5 + 0.5);
}

fn clipmapSrgbInvTest(c: vec3<f32>) -> vec3<f32> {
  let x = clamp(c, vec3<f32>(0.0), vec3<f32>(1.0));
  return select(1.055 * pow(max(x, vec3<f32>(0.0031308)), vec3<f32>(1.0 / 2.4)) - 0.055, x * 12.92, x <= vec3<f32>(0.0031308));
}
`;
    const sampleMod = device.createShaderModule({
      label: 'clipmap.sample-probe',
      code: sampleShaderCode,
    });
    const probePipe = await device.createRenderPipelineAsync({
      label: 'clipmap.sample-probe',
      layout: 'auto',
      vertex: { module: sampleMod, entryPoint: 'vs' },
      fragment: { module: sampleMod, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
      primitive: { topology: 'triangle-list' },
    });
    const probeBuf = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const startS = 63.0;
    const stepS = 0.0625;
    const worldU = 64.25;
    device.queue.writeBuffer(probeBuf, 0, new Float32Array([startS, stepS, worldU, 0]));

    const outTex = device.createTexture({
      size: [W, H],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const bg = device.createBindGroup({
      layout: probePipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: cm.infoUniformBuffer as GPUBuffer } },
        { binding: 1, resource: { buffer: probeBuf } },
        { binding: 2, resource: cm.albedoRoughnessView as GPUTextureView },
        { binding: 3, resource: cm.normalFlagsView as GPUTextureView },
        { binding: 4, resource: cm.sampler as GPUSampler },
      ],
    });
    const readBuf = device.createBuffer({
      size: 256 * H,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    {
      const enc = device.createCommandEncoder();
      const rp = enc.beginRenderPass({
        colorAttachments: [
          {
            view: outTex.createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      rp.setPipeline(probePipe);
      rp.setBindGroup(0, bg);
      rp.draw(3);
      rp.end();
      enc.copyTextureToBuffer(
        { texture: outTex },
        { buffer: readBuf, bytesPerRow: 256 },
        { width: W, height: H },
      );
      device.queue.submit([enc.finish()]);
    }
    await readBuf.mapAsync(GPUMapMode.READ);
    const px = new Uint8Array(readBuf.getMappedRange());

    // Check analytical parity and zero wrap seam across worldS = 64.0 (pixel 16)
    let maxAlbErr = 0;
    let maxSeamJump = 0;
    for (let x = 0; x < W; x++) {
      const ws = startS + x * stepS;
      const cpu = evalClipmapTerrainCpu(ws, worldU, 0, 0, 0);
      const rLin = srgbByteToLinear(px[x * 4] ?? 0);
      const gLin = srgbByteToLinear(px[x * 4 + 1] ?? 0);
      const bLin = srgbByteToLinear(px[x * 4 + 2] ?? 0);
      maxAlbErr = Math.max(
        maxAlbErr,
        Math.abs(rLin - cpu.albedoLinear[0]),
        Math.abs(gLin - cpu.albedoLinear[1]),
        Math.abs(bLin - cpu.albedoLinear[2]),
      );
      if (x > 0) {
        const dr = Math.abs((px[x * 4] ?? 0) - (px[(x - 1) * 4] ?? 0));
        const dg = Math.abs((px[x * 4 + 1] ?? 0) - (px[(x - 1) * 4 + 1] ?? 0));
        maxSeamJump = Math.max(maxSeamJump, dr, dg);
      }
    }
    readBuf.unmap();
    expect(maxAlbErr).toBeLessThan(0.035);
    expect(maxSeamJump).toBeLessThanOrEqual(8);

    // 3. Measure steady-state amortized High (1024x1024) Metal 3 moving update GPU budget
    cm.resize('high');
    let highCamS = 0;
    for (let i = 0; i < 80; i++) {
      const enc = device.createCommandEncoder();
      const s = cm.update(enc, highCamS, 0, 16);
      device.queue.submit([enc.finish()]);
      if (s.pendingBlocks === 0) break;
    }
    await device.queue.onSubmittedWorkDone();

    const adapter = await navigator.gpu.requestAdapter();
    if (!isSoftwareWebGpuAdapter(adapter)) {
      const statBefore = cm.stats();
      const encStat = device.createCommandEncoder();
      const s0 = cm.update(encStat, highCamS, 0);
      device.queue.submit([encStat.finish()]);
      expect(s0.dirtyBlocks).toBe(0);
      expect(cm.stats().stationarySkips).toBeGreaterThan(statBefore.stationarySkips);

      const N = 8;
      const movBudget = await measureBudget(
        async () => {
          for (let k = 0; k < N; k++) {
            highCamS += 8.0; // shift L0 by 1 full 64x64 strip per step, capped <= 8 blocks
            const enc = device.createCommandEncoder();
            cm.update(enc, highCamS, 0, 8);
            device.queue.submit([enc.finish()]);
          }
          await device.queue.onSubmittedWorkDone();
        },
        { rounds: 6, warmups: 2 },
      );
      const perFrameMs = movBudget.normalisedMs / N;
      console.info(
        `[terrain-clipmap] Metal 3 1024x1024 amortized moving (N=${N}, <=8 blocks/frame): ${perFrameMs.toFixed(4)} ms/frame (maxSeamJump=${maxSeamJump}, maxAlbErr=${maxAlbErr.toFixed(4)})`,
      );
      expect(perFrameMs).toBeLessThan(0.25);
    }

    readBuf.destroy();
    probeBuf.destroy();
    outTex.destroy();
    cm.destroy();
    const err = await device.popErrorScope();
    expect(err?.message ?? null).toBeNull();
  });
});
