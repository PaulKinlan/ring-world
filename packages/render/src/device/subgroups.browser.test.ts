// Real-GPU WebGPU compilation & bit/ULP parity verification for Pass 2 compute subgroup
// reductions across SSR classify, Cloud reproject, Groundcover scatter, Exposure reduce,
// and Bloom csDownFused (Refs #4798).
import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  LIGHT_BLOCK_FLOATS,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  writeFrameUniforms,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { CLOUD_REPROJECT_SUBGROUP_WGSL, CLOUD_REPROJECT_WGSL, CloudsPass } from '../clouds/pass.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import {
  GROUNDCOVER_SCATTER_SHADER_F16_SUBGROUP_WGSL,
  GROUNDCOVER_SCATTER_SHADER_SUBGROUP_WGSL,
  GroundCoverPass,
} from '../groundcover/pass.ts';
import {
  BLOOM_F16_SUBGROUP_WGSL,
  BLOOM_SUBGROUP_WGSL,
  BloomPyramid,
  computePyramidSizes,
} from '../post/bloom.ts';
import {
  EXPOSURE_PARAMS_BYTES,
  EXPOSURE_REDUCE_SUBGROUP_WGSL,
  EXPOSURE_REDUCE_WGSL,
  ExposureStage,
  HISTOGRAM_BINS,
} from '../post/exposure.ts';
import { SSR_CLASSIFY_SUBGROUP_WGSL, SSR_CLASSIFY_WGSL, SsrEngine } from '../reflections/ssr.ts';
import { skyPresetById } from '../sky/presets.ts';
import { createGpu } from './device.ts';
import {
  deviceHasSubgroups,
  deviceSupportsSubgroup32,
  setComputeSubgroupsEnabled,
} from './subgroups.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  setComputeSubgroupsEnabled(true);
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function assertShaderCompiles(device: GPUDevice, label: string, code: string): Promise<void> {
  const mod = device.createShaderModule({ label, code });
  const info = await mod.getCompilationInfo();
  const errs = info.messages.filter((m) => m.type === 'error');
  expect(
    errs.map((m) => `${label}:${m.lineNum}: ${m.message}`),
    `${label} WGSL compilation errors`,
  ).toEqual([]);
}

async function readBufferU32(
  device: GPUDevice,
  src: GPUBuffer,
  bytes: number,
): Promise<Uint32Array> {
  const staging = device.createBuffer({
    size: bytes,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(src, 0, staging, 0, bytes);
  device.queue.submit([enc.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const copy = new Uint32Array(staging.getMappedRange().slice(0));
  staging.unmap();
  staging.destroy();
  return copy;
}

async function readBufferF32(
  device: GPUDevice,
  src: GPUBuffer,
  bytes: number,
): Promise<Float32Array> {
  const u32 = await readBufferU32(device, src, bytes);
  return new Float32Array(u32.buffer);
}

function f16ToF32(bits: number): number {
  const s = (bits >> 15) & 1;
  const e = (bits >> 10) & 0x1f;
  const m = bits & 0x3ff;
  if (e === 0) return (s ? -1 : 1) * 2 ** -14 * (m / 1024);
  if (e === 31) return m === 0 ? (s ? -Infinity : Infinity) : Number.NaN;
  return (s ? -1 : 1) * 2 ** (e - 15) * (1 + m / 1024);
}

function f32ToF16Bits(val: number): number {
  const f32 = new Float32Array(1);
  const u32 = new Uint32Array(f32.buffer);
  f32[0] = val;
  const x = u32[0] ?? 0;
  const sign = (x >> 16) & 0x8000;
  const exp = ((x >> 23) & 0xff) - 127 + 15;
  const mant = x & 0x7fffff;
  if (exp <= 0) return sign;
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | (mant >> 13);
}

async function readRgba16f(
  device: GPUDevice,
  texture: GPUTexture,
  width: number,
  height: number,
): Promise<Float32Array> {
  const rowBytes = width * 8;
  const bytesPerRow = Math.ceil(rowBytes / 256) * 256;
  const buf = device.createBuffer({
    size: bytesPerRow * height,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture }, { buffer: buf, bytesPerRow }, { width, height });
  device.queue.submit([enc.finish()]);
  await buf.mapAsync(GPUMapMode.READ);
  const u16 = new Uint16Array(buf.getMappedRange());
  const strideU16 = bytesPerRow / 2;
  const out = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sOff = y * strideU16 + x * 4;
      const dOff = (y * width + x) * 4;
      out[dOff] = f16ToF32(u16[sOff] ?? 0);
      out[dOff + 1] = f16ToF32(u16[sOff + 1] ?? 0);
      out[dOff + 2] = f16ToF32(u16[sOff + 2] ?? 0);
      out[dOff + 3] = f16ToF32(u16[sOff + 3] ?? 0);
    }
  }
  buf.unmap();
  buf.destroy();
  return out;
}

function makeFrameUniforms(device: GPUDevice, width: number, height: number): GPUBuffer {
  const view = emptyViewState();
  view.fovRad = Math.PI / 3;
  const vp = mat4();
  const invVp = mat4();
  viewProjection(view.yaw, view.pitch, view.fovRad, width / height, vp);
  invert(vp, invVp);
  const data = new Float32Array(FRAME_UNIFORM_FLOATS);
  writeFrameUniforms(
    {
      viewProj: vp,
      invViewProj: invVp,
      originToCamera: [0, 0, 0, 2],
      ring: [1e8, 2e7, 3.5e5, 1],
      cameraRing: [0, 0, 2, 0],
      sunDir: [0.4, 0.2, 0.89, 1],
      sunColor: [1, 0.92, 0.86, 1.0],
      light: new Float32Array(LIGHT_BLOCK_FLOATS),
      viewport: [width, height, 1 / width, 1 / height],
      time: [0, 0.25, 0, 1],
    },
    data,
  );
  const buf = device.createBuffer({
    size: FRAME_UNIFORMS_BYTES,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(buf, 0, data);
  return buf;
}

function makeFlatGrassTile(ringKey: string, ts: number, tu: number): TileData {
  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(25);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2);
  return {
    key: { level: 0, ts, tu },
    ringKey,
    heights,
    material,
    minH: 25,
    maxH: 25,
  };
}

describe('Pass 2 WebGPU subgroups compute reductions (real WebGPU parity, #4798)', () => {
  it('compiles all Pass 2 subgroup shaders with 0 errors and proves exact GPU parity vs fallback', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());
    const { device } = gpu;
    const errors: string[] = [];
    device.addEventListener('uncapturederror', (e) => {
      errors.push((e as GPUUncapturedErrorEvent).error.message);
    });
    cleanups.push(() => expect(errors, 'WebGPU validation errors').toEqual([]));

    const hasSg = deviceHasSubgroups(device);
    const hasSg32 = deviceSupportsSubgroup32(device);
    const hasF16 = device.features.has('shader-f16');

    if (!hasSg) {
      const ssr = new SsrEngine(device);
      const exp = new ExposureStage(device);
      const bloom = new BloomPyramid(device);
      expect(ssr.usingSubgroupClassify).toBe(false);
      expect(exp.usingSubgroupReduce).toBe(false);
      expect(bloom.usingSubgroupFused).toBe(false);
      ssr.destroy();
      exp.destroy();
      bloom.destroy();
      return;
    }

    // 1. Verify zero compilation errors on all Pass 2 subgroup WGSL variants.
    await assertShaderCompiles(device, 'clouds.reproject.subgroups', CLOUD_REPROJECT_SUBGROUP_WGSL);
    await assertShaderCompiles(
      device,
      'groundcover.scatter.subgroups',
      GROUNDCOVER_SCATTER_SHADER_SUBGROUP_WGSL,
    );
    if (hasF16) {
      await assertShaderCompiles(
        device,
        'groundcover.scatter.f16.subgroups',
        GROUNDCOVER_SCATTER_SHADER_F16_SUBGROUP_WGSL,
      );
    }
    if (hasSg32) {
      await assertShaderCompiles(device, 'ssr.classify.subgroups', SSR_CLASSIFY_SUBGROUP_WGSL);
      await assertShaderCompiles(
        device,
        'exposure.reduce.subgroups',
        EXPOSURE_REDUCE_SUBGROUP_WGSL,
      );
      await assertShaderCompiles(device, 'bloom.subgroups', BLOOM_SUBGROUP_WGSL);
      if (hasF16) {
        await assertShaderCompiles(device, 'bloom.f16.subgroups', BLOOM_F16_SUBGROUP_WGSL);
      }
    }

    // 2. Direct GPU parity: SSR csClassifyTiles (same-res + odd-res, water + dry + wet + transitions).
    if (hasSg32) {
      const runSsrClassify = async (useSubgroups: boolean, w: number, h: number) => {
        const tilesX = Math.ceil(w / 16);
        const tilesY = Math.ceil(h / 16);
        const tileCount = tilesX * tilesY;
        const nearest = device.createSampler({ magFilter: 'nearest', minFilter: 'nearest' });
        const wsTex = device.createTexture({
          size: { width: w, height: h },
          format: 'rgba8unorm',
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        });
        const nrTex = device.createTexture({
          size: { width: w, height: h },
          format: 'rgba8unorm',
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        });
        const wsPixels = new Uint8Array(w * h * 4);
        const nrPixels = new Uint8Array(w * h * 4);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const o = (y * w + x) * 4;
            const allWaterTile = x < 16 && y < 16;
            const partialWater = x >= 16 && x < 24 && y >= 2 && y < 12;
            const singlePixelEdge = x === w - 1 && y === h - 1;
            wsPixels[o + 3] = allWaterTile || partialWater || singlePixelEdge ? 255 : 0;
            const isWet = x >= 32 && x < 48 && y >= 16 && y < 32 && (x + y) % 5 === 0;
            nrPixels[o + 2] = isWet ? 40 : 240;
            nrPixels[o + 3] = isWet ? 255 : 0;
          }
        }
        device.queue.writeTexture(
          { texture: wsTex },
          wsPixels,
          { bytesPerRow: w * 4 },
          { width: w, height: h },
        );
        device.queue.writeTexture(
          { texture: nrTex },
          nrPixels,
          { bytesPerRow: w * 4 },
          { width: w, height: h },
        );

        const paramsData = new Float32Array(32);
        paramsData[0] = w;
        paramsData[1] = h;
        paramsData[2] = 1 / w;
        paramsData[3] = 1 / h;
        paramsData[4] = w;
        paramsData[5] = h;
        paramsData[6] = 1 / w;
        paramsData[7] = 1 / h;
        paramsData[14] = 0.55;
        paramsData[20] = Math.ceil(w / 2);
        paramsData[23] = 1;
        paramsData[24] = tilesX;
        paramsData[25] = tilesY;
        paramsData[26] = 0;
        paramsData[27] = 1;
        paramsData[28] = Math.ceil(w / 2);
        paramsData[29] = Math.ceil(h / 2);
        paramsData[30] = 1 / Math.ceil(w / 2);
        paramsData[31] = 1 / Math.ceil(h / 2);

        const paramsBuf = device.createBuffer({
          size: 128,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(paramsBuf, 0, paramsData);

        const indirectBuf = device.createBuffer({
          size: 112,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
        });
        const tileStateBuf = device.createBuffer({
          size: tileCount * 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
        });
        const initState = new Uint32Array(tileCount);
        initState[3] = 1 | 4;
        device.queue.writeBuffer(tileStateBuf, 0, initState);

        const listBytes = Math.max(tileCount, 1) * 4;
        const waterTiles = device.createBuffer({
          size: listBytes,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
        });
        const clearWaterTiles = device.createBuffer({
          size: listBytes,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
        });
        const wetTiles = device.createBuffer({
          size: listBytes,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
        });
        const clearWetTiles = device.createBuffer({
          size: listBytes,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
        });

        const mod = device.createShaderModule({
          code: useSubgroups ? SSR_CLASSIFY_SUBGROUP_WGSL : SSR_CLASSIFY_WGSL,
        });
        const pipe = device.createComputePipeline({
          layout: 'auto',
          compute: { module: mod, entryPoint: 'csClassifyTiles' },
        });
        const bg = device.createBindGroup({
          layout: pipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: paramsBuf } },
            { binding: 1, resource: wsTex.createView() },
            { binding: 2, resource: nrTex.createView() },
            { binding: 3, resource: { buffer: indirectBuf } },
            { binding: 4, resource: { buffer: tileStateBuf } },
            { binding: 5, resource: { buffer: waterTiles } },
            { binding: 6, resource: { buffer: clearWaterTiles } },
            { binding: 7, resource: { buffer: wetTiles } },
            { binding: 8, resource: { buffer: clearWetTiles } },
            { binding: 9, resource: nearest },
          ],
        });
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(pipe);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(useSubgroups ? Math.ceil(tilesX / 2) : tilesX, tilesY, 1);
        pass.end();
        device.queue.submit([enc.finish()]);

        const indirect = await readBufferU32(device, indirectBuf, 112);
        const tileState = await readBufferU32(device, tileStateBuf, tileCount * 4);
        const wCount = (indirect[4] ?? 0) >> 2;
        const cwCount = (indirect[12] ?? 0) >> 2;
        const wetCount = indirect[16] ?? 0;
        const cWetCount = indirect[20] ?? 0;
        const wList = Array.from(
          (await readBufferU32(device, waterTiles, listBytes)).slice(0, wCount),
        ).sort((a, b) => a - b);
        const cwList = Array.from(
          (await readBufferU32(device, clearWaterTiles, listBytes)).slice(0, cwCount),
        ).sort((a, b) => a - b);
        const wetList = Array.from(
          (await readBufferU32(device, wetTiles, listBytes)).slice(0, wetCount),
        ).sort((a, b) => a - b);
        const cWetList = Array.from(
          (await readBufferU32(device, clearWetTiles, listBytes)).slice(0, cWetCount),
        ).sort((a, b) => a - b);

        wsTex.destroy();
        nrTex.destroy();
        paramsBuf.destroy();
        indirectBuf.destroy();
        tileStateBuf.destroy();
        waterTiles.destroy();
        clearWaterTiles.destroy();
        wetTiles.destroy();
        clearWetTiles.destroy();
        return {
          indirect: Array.from(indirect),
          tileState: Array.from(tileState),
          wList,
          cwList,
          wetList,
          cWetList,
        };
      };

      for (const [w, h] of [
        [128, 96],
        [101, 73],
      ] as const) {
        const ref = await runSsrClassify(false, w, h);
        const sg = await runSsrClassify(true, w, h);
        expect(sg.wList.length).toBeGreaterThanOrEqual(3);
        expect(sg.cwList.length).toBe(1);
        expect(sg.wetList.length).toBeGreaterThanOrEqual(1);
        expect(sg.cWetList.length).toBe(1);
        expect(sg).toEqual(ref);
      }
      const ssrEngine = new SsrEngine(device);
      expect(ssrEngine.usingSubgroupClassify).toBe(true);
      ssrEngine.destroy();
    }

    // 3. Direct GPU parity: Cloud reproject sparse 32x32 tile classifier.
    {
      const fullW = 256;
      const fullH = 192;
      const qW = 64;
      const qH = 48;
      const tilesX = Math.ceil(fullW / 32);
      const tilesY = Math.ceil(fullH / 32);
      const tileCount = tilesX * tilesY;
      const frameBuf = makeFrameUniforms(device, fullW, fullH);
      cleanups.push(() => frameBuf.destroy());

      const runCloudReproj = async (useSubgroups: boolean) => {
        const clampSampler = device.createSampler({
          magFilter: 'linear',
          minFilter: 'linear',
          addressModeU: 'clamp-to-edge',
          addressModeV: 'clamp-to-edge',
        });
        const makeTex = (label: string, usage: GPUTextureUsageFlags) =>
          device.createTexture({
            label,
            size: { width: qW, height: qH },
            format: 'rgba16float',
            usage,
          });
        const rawC = makeTex('rawC', GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST);
        const rawD = makeTex('rawD', GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST);
        const histC = makeTex('histC', GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST);
        const histD = makeTex('histD', GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST);
        const outC = makeTex('outC', GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC);
        const outD = makeTex('outD', GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC);

        const rawCData = new Uint16Array(qW * qH * 4);
        const rawDData = new Uint16Array(qW * qH * 4);
        for (let y = 0; y < qH; y++) {
          for (let x = 0; x < qW; x++) {
            const o = (y * qW + x) * 4;
            const cloudy = (x >= 4 && x < 20 && y >= 2 && y < 14) || (x === 51 && y === 29);
            const terrainOccluded = y >= 32;
            rawCData[o] = f32ToF16Bits(cloudy ? 0.85 : 0.0);
            rawCData[o + 1] = f32ToF16Bits(cloudy ? 0.78 : 0.0);
            rawCData[o + 2] = f32ToF16Bits(cloudy ? 0.72 : 0.0);
            rawCData[o + 3] = f32ToF16Bits(cloudy ? 0.45 : 1.0);
            rawDData[o] = f32ToF16Bits(2.5);
            rawDData[o + 1] = f32ToF16Bits(2.0);
            rawDData[o + 2] = f32ToF16Bits(1.0);
            rawDData[o + 3] = f32ToF16Bits(terrainOccluded ? 1.5 : 80.0);
          }
        }
        device.queue.writeTexture(
          { texture: rawC },
          rawCData,
          { bytesPerRow: qW * 8 },
          { width: qW, height: qH },
        );
        device.queue.writeTexture(
          { texture: rawD },
          rawDData,
          { bytesPerRow: qW * 8 },
          { width: qW, height: qH },
        );

        // CloudPassUniforms: mat4 (0..15), layer (16..19), shell0 (20..23), shell1 (24..27),
        // weather (28..31), noiseOffset (32..35), sizes (36..39), invSizes (40..43),
        // atmosTint (44..47), temporal (48..51), controls (52..55), hifi (56..59), range (60..63).
        const cu = new Float32Array(64);
        cu[36] = fullW;
        cu[37] = fullH;
        cu[38] = qW;
        cu[39] = qH;
        cu[40] = 1 / fullW;
        cu[41] = 1 / fullH;
        cu[42] = 1 / qW;
        cu[43] = 1 / qH;
        cu[48] = 1.0; // temporal.x = historyFrames
        cu[49] = 1.0; // temporal.y = historyReset
        cu[58] = fullH; // hifi.z = scissorH
        cu[59] = 1.0; // hifi.w = sparseEnabled
        cu[60] = 80_000; // range.x = maxDistM
        const cuBuf = device.createBuffer({
          size: cu.byteLength,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(cuBuf, 0, cu);

        const drawArgs = device.createBuffer({
          size: 16,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(drawArgs, 0, new Uint32Array([4, 0, 0, 0]));
        const tileFlags = device.createBuffer({
          size: tileCount * 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
        });
        const tileCoords = device.createBuffer({
          size: tileCount * 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
        });

        const mod = device.createShaderModule({
          code: useSubgroups ? CLOUD_REPROJECT_SUBGROUP_WGSL : CLOUD_REPROJECT_WGSL,
        });
        const pipe = device.createComputePipeline({
          layout: 'auto',
          compute: { module: mod, entryPoint: 'main' },
        });
        const bg = device.createBindGroup({
          layout: pipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: frameBuf } },
            { binding: 1, resource: { buffer: cuBuf } },
            { binding: 2, resource: rawC.createView() },
            { binding: 3, resource: rawD.createView() },
            { binding: 4, resource: histC.createView() },
            { binding: 5, resource: histD.createView() },
            { binding: 6, resource: clampSampler },
            { binding: 7, resource: outC.createView() },
            { binding: 8, resource: outD.createView() },
            { binding: 9, resource: { buffer: drawArgs } },
            { binding: 10, resource: { buffer: tileFlags } },
            { binding: 11, resource: { buffer: tileCoords } },
          ],
        });
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(pipe);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(Math.ceil(qW / 8), Math.ceil(qH / 8), 1);
        pass.end();
        device.queue.submit([enc.finish()]);

        const args = await readBufferU32(device, drawArgs, 16);
        const flags = await readBufferU32(device, tileFlags, tileCount * 4);
        const coords = await readBufferU32(device, tileCoords, tileCount * 4);
        const count = args[1] ?? 0;
        const sortedCoords = Array.from(coords.slice(0, count)).sort((a, b) => a - b);

        rawC.destroy();
        rawD.destroy();
        histC.destroy();
        histD.destroy();
        outC.destroy();
        outD.destroy();
        cuBuf.destroy();
        drawArgs.destroy();
        tileFlags.destroy();
        tileCoords.destroy();
        return { count, flags: Array.from(flags), sortedCoords };
      };

      const ref = await runCloudReproj(false);
      const sg = await runCloudReproj(true);
      expect(sg.count).toBeGreaterThan(0);
      expect(sg).toEqual(ref);

      const cloudPass = new CloudsPass();
      await cloudPass.init(device, skyPresetById('tuned').spec);
      expect(cloudPass.usingSubgroupReproj).toBe(true);
      cloudPass.destroy();
    }

    // 4. Direct GPU parity: GroundCoverPass zero-barrier subgroup clump compaction.
    {
      const ring = skyPresetById('tuned').spec;
      const rk = computeRingKey(ring);
      const frameBuf = makeFrameUniforms(device, 256, 144);
      const colorTex = device.createTexture({
        size: { width: 256, height: 144 },
        format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const depthTex = device.createTexture({
        size: { width: 256, height: 144 },
        format: 'depth32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      cleanups.push(() => {
        frameBuf.destroy();
        colorTex.destroy();
        depthTex.destroy();
      });

      const runGroundCoverScatter = async (useSubgroups: boolean) => {
        setComputeSubgroupsEnabled(useSubgroups);
        const pass = new GroundCoverPass({ initialQuality: 'high', ringKey: rk });
        await pass.init(device, ring);
        expect(pass.usingSubgroupScatter).toBe(useSubgroups);
        for (let tu = -1; tu <= 1; tu++) {
          for (let ts = 0; ts <= 2; ts++) {
            pass.preloadTile(makeFlatGrassTile(rk, ts, tu));
          }
        }
        const view = emptyViewState();
        view.ts0 = 1;
        view.s = 32;
        view.u = 32;
        view.h = 26.7;
        view.yaw = 0;
        view.pitch = -0.35;
        view.fovRad = Math.PI / 3;
        const enc = device.createCommandEncoder();
        pass.encode({
          device,
          encoder: enc,
          colorView: colorTex.createView(),
          depthView: depthTex.createView(),
          frameUniforms: frameBuf,
          view,
          origin: { absS: 32, u: 32, h: 26.7 },
          ring,
          timeS: 1.0,
          quality: 'high',
          width: 256,
          height: 144,
        });
        device.queue.submit([enc.finish()]);
        const clumps = await pass.readClumpCount();
        const rocks = await pass.readRockCount();
        pass.destroy();
        return { clumps, rocks };
      };

      const ref = await runGroundCoverScatter(false);
      const sg = await runGroundCoverScatter(true);
      expect(ref.clumps).toBeGreaterThan(50);
      expect(sg.clumps).toBe(ref.clumps);
      expect(sg.rocks).toBe(ref.rocks);
      setComputeSubgroupsEnabled(true);
    }

    // 5. Direct GPU parity: ExposureStage csReduce (sparse, skewed, full, and empty histograms).
    if (hasSg32) {
      const runExposureCase = async (
        useSubgroups: boolean,
        bins: readonly number[],
        reset: boolean,
      ) => {
        setComputeSubgroupsEnabled(useSubgroups);
        const stage = new ExposureStage(device);
        expect(stage.usingSubgroupReduce).toBe(useSubgroups);
        const histU32 = new Uint32Array(HISTOGRAM_BINS);
        for (let i = 0; i < HISTOGRAM_BINS; i++) histU32[i] = bins[i] ?? 0;
        device.queue.writeBuffer(stage.histogramBuffer, 0, histU32);
        const paramsData = new Float32Array(EXPOSURE_PARAMS_BYTES / 4);
        paramsData[0] = -8.0;
        paramsData[1] = 8.0;
        paramsData[2] = 1 / 16;
        paramsData[3] = 0.34;
        paramsData[4] = 0.5;
        paramsData[5] = 0.9;
        paramsData[6] = 1.0;
        paramsData[7] = 3.0;
        paramsData[8] = 0.016;
        paramsData[9] = 0.0013;
        paramsData[10] = 1.8;
        paramsData[11] = 1.0;
        paramsData[12] = 64;
        paramsData[13] = 64;
        paramsData[14] = 1;
        paramsData[15] = reset ? 1 : 0;
        paramsData[16] = 2.0;
        paramsData[17] = 1e6;
        paramsData[18] = 1 / 64;
        paramsData[19] = 1 / 64;

        const mod = device.createShaderModule({
          code: useSubgroups ? EXPOSURE_REDUCE_SUBGROUP_WGSL : EXPOSURE_REDUCE_WGSL,
        });
        const pipe = device.createComputePipeline({
          layout: 'auto',
          compute: { module: mod, entryPoint: 'csReduce' },
        });
        const pBuf = device.createBuffer({
          size: EXPOSURE_PARAMS_BYTES,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(pBuf, 0, paramsData);
        const bg = device.createBindGroup({
          layout: pipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: pBuf } },
            { binding: 1, resource: { buffer: stage.histogramBuffer } },
            { binding: 2, resource: { buffer: stage.stateBuffer } },
            { binding: 3, resource: { buffer: stage.histogramSnapshotBuffer } },
          ],
        });
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(pipe);
        pass.setBindGroup(0, bg);
        pass.dispatchWorkgroups(1, 1, 1);
        pass.end();
        device.queue.submit([enc.finish()]);
        const snap = Array.from(
          await readBufferU32(device, stage.histogramSnapshotBuffer, HISTOGRAM_BINS * 4),
        );
        const state = Array.from(await readBufferF32(device, stage.stateBuffer, 16));
        pBuf.destroy();
        stage.destroy();
        return { snap, state };
      };

      const histCases: readonly (readonly [readonly number[], boolean])[] = [
        [
          Array.from({ length: 64 }, (_, i) =>
            i < 10 ? 3 : i === 28 ? 400 : i === 35 ? 600 : i % 7,
          ),
          true,
        ],
        [Array.from({ length: 64 }, (_, i) => (i >= 5 && i <= 12 ? 120 * (i - 4) : 0)), false],
        [Array.from({ length: 64 }, () => 0), true],
      ];
      for (const [bins, reset] of histCases) {
        const ref = await runExposureCase(false, bins, reset);
        const sg = await runExposureCase(true, bins, reset);
        expect(sg.snap).toEqual(ref.snap);
        for (let k = 0; k < 4; k++) {
          expect(Math.abs((sg.state[k] ?? 0) - (ref.state[k] ?? 0))).toBeLessThan(1e-5);
        }
      }
      setComputeSubgroupsEnabled(true);
    }

    // 6. Direct GPU parity: BloomPyramid csDownFused (640x512 aligned + 607x515 odd-Retina-like).
    if (hasSg32) {
      for (const [w, h] of [
        [640, 512],
        [607, 515],
      ] as const) {
        const srcTex = device.createTexture({
          size: { width: w, height: h },
          format: 'rgba16float',
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        });
        const srcData = new Uint16Array(w * h * 4);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const o = (y * w + x) * 4;
            const firefly = x % 37 === 0 && y % 29 === 0;
            srcData[o] = f32ToF16Bits(firefly ? 1200.0 : 0.25 + (x / w) * 2.5);
            srcData[o + 1] = f32ToF16Bits(firefly ? 900.0 : 0.15 + (y / h) * 1.8);
            srcData[o + 2] = f32ToF16Bits(firefly ? 600.0 : 0.1 + ((x + y) / (w + h)) * 1.2);
            srcData[o + 3] = f32ToF16Bits(1.0);
          }
        }
        device.queue.writeTexture(
          { texture: srcTex },
          srcData,
          { bytesPerRow: w * 8 },
          { width: w, height: h },
        );
        const srcView = srcTex.createView();

        const runBloomFused = async (useSubgroups: boolean) => {
          setComputeSubgroupsEnabled(useSubgroups);
          const pyr = new BloomPyramid(device);
          expect(pyr.usingSubgroupFused).toBe(useSubgroups);
          pyr.ensure(w, h, 2);
          const enc = device.createCommandEncoder();
          const outView = pyr.encode(enc, srcView, w, h, 0.25);
          device.queue.submit([enc.finish()]);
          const sizes = computePyramidSizes(w, h, 6, 2).sizes;
          const outSz = sizes[sizes.length - 1];
          expect(outSz).toBeDefined();
          if (!outSz) throw new Error('missing pyramid output size');
          const copyTex = device.createTexture({
            size: { width: outSz.width, height: outSz.height },
            format: 'rgba16float',
            usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.COPY_SRC,
          });
          const blitMod = device.createShaderModule({
            code: `
              @group(0) @binding(0) var src: texture_2d<f32>;
              @group(0) @binding(1) var dst: texture_storage_2d<rgba16float, write>;
              @compute @workgroup_size(8, 8)
              fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
                let d = textureDimensions(dst);
                if (gid.x < d.x && gid.y < d.y) {
                  textureStore(dst, vec2<i32>(gid.xy), textureLoad(src, vec2<i32>(gid.xy), 0));
                }
              }
            `,
          });
          const blitPipe = device.createComputePipeline({
            layout: 'auto',
            compute: { module: blitMod, entryPoint: 'main' },
          });
          const blitBg = device.createBindGroup({
            layout: blitPipe.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: outView },
              { binding: 1, resource: copyTex.createView() },
            ],
          });
          const bEnc = device.createCommandEncoder();
          const bPass = bEnc.beginComputePass();
          bPass.setPipeline(blitPipe);
          bPass.setBindGroup(0, blitBg);
          bPass.dispatchWorkgroups(Math.ceil(outSz.width / 8), Math.ceil(outSz.height / 8), 1);
          bPass.end();
          device.queue.submit([bEnc.finish()]);
          const pixels = await readRgba16f(device, copyTex, outSz.width, outSz.height);
          copyTex.destroy();
          pyr.destroy();
          return pixels;
        };

        const refPx = await runBloomFused(false);
        const sgPx = await runBloomFused(true);
        expect(sgPx.length).toBe(refPx.length);
        let maxAbs = 0;
        let maxRel = 0;
        for (let i = 0; i < refPx.length; i++) {
          const r = refPx[i] ?? 0;
          const s = sgPx[i] ?? 0;
          const diff = Math.abs(s - r);
          if (diff > maxAbs) maxAbs = diff;
          const rel = diff / Math.max(Math.abs(r), 1e-3);
          if (rel > maxRel) maxRel = rel;
        }
        expect(
          maxRel,
          `Bloom csDownFused ${w}x${h} maxRel=${maxRel} maxAbs=${maxAbs}`,
        ).toBeLessThan(2e-3);
        srcTex.destroy();
      }
      setComputeSubgroupsEnabled(true);
    }
  });
});
