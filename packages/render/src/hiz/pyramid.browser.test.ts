import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGpu, type Gpu } from '../device/device.ts';
import { mat4, viewProjection } from '../frame/camera.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createHiZPyramid, HIZ_OCCLUSION_WGSL, reduceMinReversedZCpu } from './index.ts';

let gpu: Gpu | null = null;

beforeAll(async () => {
  if (await navigator.gpu?.requestAdapter()) {
    gpu = await createGpu();
  }
});

afterAll(() => {
  gpu?.device.destroy();
  gpu = null;
});

function writeDepthRect(
  device: GPUDevice,
  depthTex: GPUTexture,
  width: number,
  height: number,
  fillDepthFn: (x: number, y: number) => number,
): void {
  const wgsl = /* wgsl */ `
    struct Params { width: u32, height: u32 };
    @group(0) @binding(0) var<uniform> dims: Params;
    @group(0) @binding(1) var<storage, read> data: array<f32>;

    @vertex
    fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
      let x = f32((vid & 1u) * 2u) * 2.0 - 1.0;
      let y = f32((vid >> 1u) * 2u) * 2.0 - 1.0;
      return vec4<f32>(x, y, 0.0, 1.0);
    }

    @fragment
    fn fs(@builtin(position) pos: vec4<f32>) -> @builtin(frag_depth) f32 {
      let ix = min(u32(pos.x), dims.width - 1u);
      let iy = min(u32(pos.y), dims.height - 1u);
      return data[iy * dims.width + ix];
    }
  `;
  const values = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) values[y * width + x] = fillDepthFn(x, y);
  }
  const uBuf = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(uBuf, 0, new Uint32Array([width, height, 0, 0]));
  const sBuf = device.createBuffer({
    size: values.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(sBuf, 0, values);

  const mod = device.createShaderModule({ code: wgsl });
  const pipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: mod, entryPoint: 'vs' },
    fragment: { module: mod, entryPoint: 'fs', targets: [] },
    depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
  });
  const bg = device.createBindGroup({
    layout: pipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uBuf } },
      { binding: 1, resource: { buffer: sBuf } },
    ],
  });
  const enc = device.createCommandEncoder();
  const rp = enc.beginRenderPass({
    colorAttachments: [],
    depthStencilAttachment: {
      view: depthTex.createView(),
      depthClearValue: 0,
      depthLoadOp: 'clear',
      depthStoreOp: 'store',
    },
  });
  rp.setPipeline(pipe);
  rp.setBindGroup(0, bg);
  rp.draw(3);
  rp.end();
  device.queue.submit([enc.finish()]);
  uBuf.destroy();
  sBuf.destroy();
}

async function readMipFloat(
  device: GPUDevice,
  tex: GPUTexture,
  mipLevel: number,
  width: number,
  height: number,
): Promise<Float32Array> {
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const readBuf = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer(
    { texture: tex, mipLevel },
    { buffer: readBuf, bytesPerRow, rowsPerImage: height },
    { width, height, depthOrArrayLayers: 1 },
  );
  device.queue.submit([enc.finish()]);
  await readBuf.mapAsync(GPUMapMode.READ);
  const mapped = new Uint8Array(readBuf.getMappedRange());
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = new Float32Array(mapped.buffer, mapped.byteOffset + y * bytesPerRow, width);
    out.set(row, y * width);
  }
  readBuf.unmap();
  readBuf.destroy();
  return out;
}

describe('HiZPyramid WebGPU runtime', () => {
  it('matches CPU conservative min reduction for odd (17x11) and even (64x64) depth targets with zero validation errors', async () => {
    if (!gpu) return;
    const { device } = gpu;

    for (const [w, h] of [
      [17, 11],
      [64, 64],
    ] as const) {
      for (const forcePortable of [false, true]) {
        device.pushErrorScope('validation');
        const depthTex = device.createTexture({
          size: { width: w, height: h },
          format: 'depth32float',
          usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        });
        const srcArr = new Float32Array(w * h);
        writeDepthRect(device, depthTex, w, h, (x, y) => {
          // Place a deep background hole on the odd border edge (x=w-1, y=h-1) and center
          const v =
            (x === w - 1 && y === h - 1) || (x === 3 && y === 5)
              ? 0.04
              : 0.25 + ((x * 7 + y * 13) % 19) * 0.03;
          srcArr[y * w + x] = v;
          return v;
        });

        const pyramid = createHiZPyramid(device, { forcePortable });
        const enc = device.createCommandEncoder();
        pyramid.encode(enc, depthTex.createView(), w, h);
        device.queue.submit([enc.finish()]);

        expect(pyramid.texture).not.toBeNull();
        let cpuCur = reduceMinReversedZCpu(srcArr, w, h);
        for (let m = 0; m < pyramid.mipCount; m++) {
          if (m > 0) cpuCur = reduceMinReversedZCpu(cpuCur.dst, cpuCur.width, cpuCur.height);
          const gpuMip = await readMipFloat(
            device,
            pyramid.texture as GPUTexture,
            m,
            cpuCur.width,
            cpuCur.height,
          );
          for (let i = 0; i < gpuMip.length; i++) {
            expect(gpuMip[i]).toBeCloseTo(cpuCur.dst[i] ?? 0, 5);
          }
        }
        pyramid.destroy();
        depthTex.destroy();
        const err = await device.popErrorScope();
        expect(err?.message ?? null).toBeNull();
      }
    }
  });

  it('verifies HIZ_OCCLUSION_WGSL conservative AABB occlusion on GPU and meets < 0.20 ms 1080p Metal 3 budget', async () => {
    if (!gpu) return;
    const { device } = gpu;
    device.pushErrorScope('validation');

    const w = 1920;
    const h = 1080;
    const depthTex = device.createTexture({
      size: { width: w, height: h },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    // Half screen (left u < 0.5) has near wall at z = 0.5; right half (u >= 0.5) is sky z = 0.0
    writeDepthRect(device, depthTex, w, h, (x) => (x < w / 2 ? 0.5 : 0.0));
    const depthView = depthTex.createView();

    const pyramid = createHiZPyramid(device);
    const warmupEnc = device.createCommandEncoder();
    pyramid.encode(warmupEnc, depthView, w, h);
    device.queue.submit([warmupEnc.finish()]);

    // Test WGSL isAabbOccludedByHiZ in compute shader (Arcward +x forward, +y right, +z up)
    const vp = mat4();
    viewProjection(0, 0, Math.PI / 3, w / h, vp);

    const cullWgsl = /* wgsl */ `
      struct Box { aabbMin: vec4<f32>, aabbMax: vec4<f32> };
      struct Uniforms { viewProj: mat4x4<f32>, mip0Size: vec2<f32>, mipCount: u32, _pad: u32 };
      @group(0) @binding(0) var<uniform> u: Uniforms;
      @group(0) @binding(1) var hizTex: texture_2d<f32>;
      @group(0) @binding(2) var<storage, read> boxes: array<Box>;
      @group(0) @binding(3) var<storage, read_write> occluded: array<u32>;
      ${HIZ_OCCLUSION_WGSL}
      @compute @workgroup_size(64)
      fn csTest(@builtin(global_invocation_id) gid: vec3<u32>) {
        if (gid.x >= arrayLength(&boxes)) { return; }
        let b = boxes[gid.x];
        occluded[gid.x] = select(0u, 1u, isAabbOccludedByHiZ(
          b.aabbMin.xyz, b.aabbMax.xyz, u.viewProj, hizTex, u.mip0Size, u.mipCount, 0.0001
        ));
      }
    `;
    const uBuf = device.createBuffer({
      size: 80,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const uBytes = new ArrayBuffer(80);
    new Float32Array(uBytes, 0, 16).set(vp);
    new Float32Array(uBytes, 64, 2).set([pyramid.mip0Width, pyramid.mip0Height]);
    new Uint32Array(uBytes, 72, 1)[0] = pyramid.mipCount;
    device.queue.writeBuffer(uBuf, 0, uBytes);

    // 0: Left quarter (u ~ 0.21..0.30, strictly clear of u=0.5 wall edge) behind z=0.5 wall => OCCLUDED (1)
    // 1: Right-side (y > 0 -> u >= 0.5) sky z=0.0 => VISIBLE (0)
    // 2: Left-side in front of wall (x=0.3..0.45 -> reversed-Z > 0.55 > 0.5) => VISIBLE (0)
    // 3: Camera-straddling box => VISIBLE (0)
    const boxes = new Float32Array([
      20, -12, -1, 0, 22, -8, 1, 0, 20, 1, -1, 0, 22, 4, 1, 0, 0.3, -0.2, -0.08, 0, 0.45, -0.05,
      0.08, 0, -1, -1, -1, 0, 2, 1, 1, 0,
    ]);
    const boxBuf = device.createBuffer({
      size: boxes.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(boxBuf, 0, boxes);
    const outBuf = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
    });
    const readOut = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    const cullPipe = device.createComputePipeline({
      layout: 'auto',
      compute: { module: device.createShaderModule({ code: cullWgsl }), entryPoint: 'csTest' },
    });
    const cullBg = device.createBindGroup({
      layout: cullPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uBuf } },
        { binding: 1, resource: pyramid.textureView as GPUTextureView },
        { binding: 2, resource: { buffer: boxBuf } },
        { binding: 3, resource: { buffer: outBuf } },
      ],
    });
    const testEnc = device.createCommandEncoder();
    const cp = testEnc.beginComputePass();
    cp.setPipeline(cullPipe);
    cp.setBindGroup(0, cullBg);
    cp.dispatchWorkgroups(1);
    cp.end();
    testEnc.copyBufferToBuffer(outBuf, 0, readOut, 0, 16);
    device.queue.submit([testEnc.finish()]);

    await readOut.mapAsync(GPUMapMode.READ);
    const flags = Array.from(new Uint32Array(readOut.getMappedRange()));
    readOut.unmap();
    expect(flags).toEqual([1, 0, 0, 0]);

    // Timestamp measurement at 1920x1080 if hardware adapter supports timestamp-query
    const adapter = await navigator.gpu.requestAdapter();
    if (device.features.has('timestamp-query') && !isSoftwareWebGpuAdapter(adapter)) {
      const qs = device.createQuerySet({ type: 'timestamp', count: 2 });
      const qResolve = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      const qRead = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const samplesMs: number[] = [];
      for (let run = 0; run < 6; run++) {
        const enc = device.createCommandEncoder();
        pyramid.encode(enc, depthView, w, h, {
          querySet: qs,
          beginningOfPassWriteIndex: 0,
          endOfPassWriteIndex: 1,
        });
        enc.resolveQuerySet(qs, 0, 2, qResolve, 0);
        enc.copyBufferToBuffer(qResolve, 0, qRead, 0, 16);
        device.queue.submit([enc.finish()]);
        await qRead.mapAsync(GPUMapMode.READ);
        const ts = new BigUint64Array(qRead.getMappedRange());
        const ns = Number((ts[1] ?? 0n) - (ts[0] ?? 0n));
        qRead.unmap();
        if (run >= 1) samplesMs.push(ns / 1e6);
      }
      samplesMs.sort((a, b) => a - b);
      const medMs = samplesMs[Math.floor(samplesMs.length / 2)] ?? 0;
      console.info(
        `[hiz-pyramid] 1920x1080 (${pyramid.mipCount} mips, subgroups=${pyramid.usesSubgroups}) Metal 3 GPU median=${medMs.toFixed(4)} ms (budget=0.2000 ms)`,
      );
      expect(medMs).toBeLessThan(0.2);
      qs.destroy();
      qResolve.destroy();
      qRead.destroy();
    }

    uBuf.destroy();
    boxBuf.destroy();
    outBuf.destroy();
    readOut.destroy();
    pyramid.destroy();
    depthTex.destroy();
    const err = await device.popErrorScope();
    expect(err).toBeNull();
  });
});
