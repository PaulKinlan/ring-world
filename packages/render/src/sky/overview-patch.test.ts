// Unit, bit-exact mip parity, mock-GPU, and budget tests for partial overview texel patching (#5202)
// covering `patchOverviewAlbedoMips`, `SkyPass`, `HifiSkyPass`, and `OverviewSkirtPass`.
import type { OverviewData } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { HifiSkyPass } from '../atmosphere-hifi/hifi-sky-pass.ts';
import { debugRing } from '../debug/ring.ts';
import { OverviewSkirtPass } from '../horizon-skirt/pass.ts';
import {
  buildAlbedoMipLevels,
  buildAlbedoMipLevelsTs,
  type OverviewTexelPatch,
  overviewMipCount,
  patchOverviewAlbedoMips,
} from './overview.ts';
import { createSkyPass } from './pass.ts';

interface WriteTexCall {
  readonly label: string;
  readonly mipLevel: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly bytes: Uint8Array;
}

function makeMockGpuDevice(maxTextureDimension2D = 8192): {
  device: GPUDevice;
  writes: WriteTexCall[];
} {
  const g = globalThis as Record<string, unknown>;
  g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 };
  g.GPUBufferUsage ??= {
    MAP_READ: 1,
    MAP_WRITE: 2,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
    INDIRECT: 256,
    QUERY_RESOLVE: 512,
  };
  g.GPUTextureUsage ??= {
    COPY_SRC: 1,
    COPY_DST: 2,
    TEXTURE_BINDING: 4,
    STORAGE_BINDING: 8,
    RENDER_ATTACHMENT: 16,
  };

  const writes: WriteTexCall[] = [];
  const device = {
    limits: { maxTextureDimension2D },
    features: new Set<string>(),
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createShaderModule: () => ({}) as GPUShaderModule,
    createRenderPipeline: () => ({}) as GPURenderPipeline,
    createRenderPipelineAsync: async () => ({}) as GPURenderPipeline,
    createBuffer: () => ({ destroy() {} }) as unknown as GPUBuffer,
    createSampler: () => ({}) as GPUSampler,
    createBindGroup: () => ({}) as GPUBindGroup,
    createTexture: (desc: GPUTextureDescriptor) =>
      ({
        label: desc.label ?? '',
        createView: () => ({}) as GPUTextureView,
        destroy() {},
      }) as unknown as GPUTexture,
    queue: {
      writeBuffer() {},
      writeTexture(
        dest: GPUTexelCopyTextureInfo,
        data: BufferSource,
        _layout: GPUTexelCopyBufferLayout,
        size: GPUExtent3DStrict,
      ) {
        const view = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data);
        const orig = (dest.origin ?? {}) as { x?: number; y?: number };
        const sz = size as { width?: number; height?: number };
        writes.push({
          label: dest.texture.label ?? '',
          mipLevel: dest.mipLevel ?? 0,
          x: orig.x ?? 0,
          y: orig.y ?? 0,
          width: sz.width ?? 1,
          height: sz.height ?? 1,
          bytes: view.slice(),
        });
      },
    },
  } as unknown as GPUDevice;

  return { device, writes };
}

function makePatternAlbedo(width: number, height: number): Uint8Array {
  const albedo = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      albedo[o] = (x * 37 + y * 17 + 11) & 0xff;
      albedo[o + 1] = (x * 13 + y * 53 + 29) & 0xff;
      albedo[o + 2] = (x * 7 + y * 23 + 97) & 0xff;
      albedo[o + 3] = (x + y) % 5 === 0 ? 255 : 0; // water mask
    }
  }
  return albedo;
}

function makeOverview(
  width: number,
  height: number,
  rows: readonly [number, number] = [0, height],
  ringKey = 'ring-patch-test',
): OverviewData {
  const rowCount = rows[1] - rows[0];
  const full = makePatternAlbedo(width, height);
  const start = rows[0] * width * 4;
  return {
    ringKey,
    width,
    height,
    rows: [rows[0], rows[1]],
    albedo: full.slice(start, start + rowCount * width * 4),
    heights: new Float32Array(width * rowCount),
  };
}

describe('overview partial texel patching (#5202)', () => {
  it('matches buildAlbedoMipLevelsTs bit-for-bit across pow2, odd, 1x1, duplicate, and invalid patches', () => {
    const cases: Array<{ width: number; height: number; patches: OverviewTexelPatch[] }> = [
      {
        width: 256,
        height: 32,
        patches: [
          { x: 0, y: 0, rgb: [12, 220, 44] },
          { x: 255, y: 31, rgb: [240, 180, 10] },
          { x: 13, y: 7, rgb: [5, 190, 95] },
          { x: 12, y: 7, rgb: [15, 200, 105] }, // sibling sharing mip-1 parent with (13, 7)
          { x: 13, y: 7, rgb: [33, 177, 88] }, // duplicate last-write-wins
        ],
      },
      {
        width: 15,
        height: 7,
        patches: [
          { x: 0, y: 0, rgb: [250, 20, 30] },
          { x: 14, y: 6, rgb: [10, 250, 20] }, // trailing odd edge texel (no mip-1 parent)
          { x: 13, y: 5, rgb: [40, 120, 210] },
        ],
      },
      {
        width: 1,
        height: 1,
        patches: [{ x: 0, y: 0, rgb: [99, 88, 77] }],
      },
    ];

    for (const c of cases) {
      const shadow = makePatternAlbedo(c.width, c.height);
      const alphaBefore = new Uint8Array(c.width * c.height);
      for (let i = 0; i < alphaBefore.length; i++) alphaBefore[i] = shadow[i * 4 + 3] ?? 0;

      const mips = buildAlbedoMipLevels(shadow, c.width, c.height);
      const writes: Array<{ mip: number; x: number; y: number; rgba: Uint8Array }> = [];
      const noisyPatches: OverviewTexelPatch[] = [
        ...c.patches,
        { x: -1, y: 0, rgb: [1, 2, 3] },
        { x: c.width, y: 0, rgb: [1, 2, 3] },
        { x: 0, y: c.height, rgb: [1, 2, 3] },
        { x: 1.5, y: 0, rgb: [1, 2, 3] },
        { x: Number.NaN, y: 0, rgb: [1, 2, 3] },
      ];

      const count = patchOverviewAlbedoMips(
        shadow,
        mips,
        c.width,
        c.height,
        noisyPatches,
        (mip, x, y, rgba) => {
          writes.push({ mip, x, y, rgba: rgba.slice() });
        },
      );
      expect(count).toBeGreaterThan(0);

      // Alpha channel must be untouched everywhere.
      for (let i = 0; i < alphaBefore.length; i++) {
        expect(shadow[i * 4 + 3]).toBe(alphaBefore[i]);
      }

      // Every mip level must match a fresh full rebuild bit-for-bit.
      const fresh = buildAlbedoMipLevelsTs(shadow, c.width, c.height);
      expect(mips.length).toBe(fresh.length);
      for (let l = 0; l < fresh.length; l++) {
        expect(mips[l]?.data).toEqual(fresh[l]?.data);
      }

      // Every emitted write must match the final mip buffer at that coordinate.
      for (const w of writes) {
        const buf = w.mip === 0 ? shadow : (mips[w.mip - 1]?.data as Uint8Array);
        const lw = w.mip === 0 ? c.width : (mips[w.mip - 1]?.width ?? 0);
        const off = (w.y * lw + w.x) * 4;
        expect(Array.from(w.rgba)).toEqual([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]]);
      }
    }
  });

  it('writes only 1x1 texels per mip level on SkyPass, HifiSkyPass, and OverviewSkirtPass', async () => {
    const ring = debugRing();
    const width = 64;
    const height = 16;
    const mipCount = overviewMipCount(width, height);
    const fullOv = makeOverview(width, height);
    const patch: OverviewTexelPatch[] = [{ x: 19, y: 5, rgb: [42, 198, 64] }];

    // Compute exact expected RGBA at every mip level via a full rebuild.
    const refShadow = fullOv.albedo.slice();
    const refOff = (5 * width + 19) * 4;
    refShadow[refOff] = 42;
    refShadow[refOff + 1] = 198;
    refShadow[refOff + 2] = 64;
    const refMips = buildAlbedoMipLevelsTs(refShadow, width, height);

    // 1. SkyPass
    const skyGpu = makeMockGpuDevice();
    const sky = createSkyPass();
    expect(sky.patchOverview(patch)).toBe(false); // pre-init
    await sky.init(skyGpu.device, ring);
    sky.uploadOverview(fullOv);
    skyGpu.writes.length = 0;
    expect(sky.patchOverview(patch)).toBe(true);
    expect(skyGpu.writes).toHaveLength(mipCount);
    for (let m = 0; m < mipCount; m++) {
      const w = skyGpu.writes[m] as WriteTexCall;
      expect(w.label).toBe('sky overview albedo');
      expect(w.mipLevel).toBe(m);
      expect(w.width).toBe(1);
      expect(w.height).toBe(1);
      const expX = 19 >> m;
      const expY = 5 >> m;
      expect(w.x).toBe(expX);
      expect(w.y).toBe(expY);
      const refBuf = m === 0 ? refShadow : (refMips[m - 1]?.data as Uint8Array);
      const refW = m === 0 ? width : (refMips[m - 1]?.width ?? 1);
      const o = (expY * refW + expX) * 4;
      expect(Array.from(w.bytes)).toEqual([refBuf[o], refBuf[o + 1], refBuf[o + 2], refBuf[o + 3]]);
    }
    sky.destroy();
    expect(sky.patchOverview(patch)).toBe(false);

    // 2. HifiSkyPass
    const hifiGpu = makeMockGpuDevice();
    const hifi = new HifiSkyPass();
    expect(hifi.patchOverview(patch)).toBe(false); // pre-init
    await hifi.init(hifiGpu.device, ring);
    hifi.uploadOverview(fullOv);
    hifiGpu.writes.length = 0;
    expect(hifi.patchOverview(patch)).toBe(true);
    expect(hifiGpu.writes).toHaveLength(mipCount);
    expect(hifiGpu.writes.every((w) => w.width === 1 && w.height === 1)).toBe(true);
    expect(Array.from(hifiGpu.writes[mipCount - 1]?.bytes ?? [])).toEqual(
      Array.from(refMips[mipCount - 2]?.data ?? []),
    );
    hifi.destroy();
    expect(hifi.patchOverview(patch)).toBe(false);

    // 3. OverviewSkirtPass (requires complete overview before patching)
    const skirtGpu = makeMockGpuDevice();
    const skirt = new OverviewSkirtPass();
    expect(skirt.patchOverview(patch)).toBe(false); // pre-init
    await skirt.init(skirtGpu.device, ring);
    skirt.uploadOverview(makeOverview(width, height, [0, 8]));
    expect(skirt.patchOverview(patch)).toBe(false); // partial band only
    skirt.uploadOverview(makeOverview(width, height, [8, 16]));
    skirtGpu.writes.length = 0;
    expect(skirt.patchOverview(patch)).toBe(true);
    expect(skirtGpu.writes).toHaveLength(mipCount);
    expect(skirtGpu.writes.every((w) => w.width === 1 && w.height === 1)).toBe(true);
    expect(Array.from(skirtGpu.writes[mipCount - 1]?.bytes ?? [])).toEqual(
      Array.from(refMips[mipCount - 2]?.data ?? []),
    );
    skirt.destroy();
    expect(skirt.patchOverview(patch)).toBe(false);
  });

  it('returns false when the overview was horizontally downsampled so callers fall back cleanly', async () => {
    const ring = debugRing();
    const smallLimitGpu = makeMockGpuDevice(64);
    const sky = createSkyPass();
    await sky.init(smallLimitGpu.device, ring);
    sky.uploadOverview(makeOverview(128, 16)); // downsampled 2x to 64x16
    expect(sky.patchOverview([{ x: 10, y: 2, rgb: [10, 200, 30] }])).toBe(false);
    sky.destroy();
  });

  it('patches a 2048x64 overview texel well under 0.1 ms CPU budget', async () => {
    const width = 2048;
    const height = 64;
    const shadow = makePatternAlbedo(width, height);
    const mips = buildAlbedoMipLevels(shadow, width, height);
    const patches: OverviewTexelPatch[] = [{ x: 1023, y: 31, rgb: [58, 174, 62] }];
    let emitted = 0;

    const BATCH = 1000;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < BATCH; i++) {
          patchOverviewAlbedoMips(shadow, mips, width, height, patches, () => {
            emitted++;
          });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 2 },
    );
    const usPerPatch = (m.ms / BATCH) * 1000;
    const normUsPerPatch = (m.normalisedMs / BATCH) * 1000;
    console.log(
      `patchOverviewAlbedoMips (2048x64, 1 texel): best=${usPerPatch.toFixed(2)} µs (${normUsPerPatch.toFixed(2)} µs norm, runner ${m.runnerFactor.toFixed(2)})`,
    );
    expect(emitted).toBeGreaterThan(0);
    // Real budget: < 100 µs (0.1 ms). Shared CI ceiling: 10x = 1000 µs (AGENTS.md rule 9).
    expect(normUsPerPatch).toBeLessThan(1000);
  });
});
