// Lazy GPU 5-layer texture_2d_array skin library for Arcward's procedural & GLB fauna (#5648).
// Initializes synchronously on frame 0 to 1x1 neutral placeholders (`normal=(128,128,255)`,
// `mr=(0,128,0)`, residency mask 0) so first view pays +0 B and zero stalls; streams BC5 KTX2
// (`bc5-rg-unorm`) or RGB8/RGBA8 PNG fallbacks per body plan (`0..4`) on demand.
import { parseKtx2Bc5 } from '../terrain/materials/ktx2.ts';
import { FAUNA_PLAN_COUNT } from './types.ts';

/** Uniform buffer byte size (`residencyLo: vec4<f32>`, `residencyHiAndScale: vec4<f32>`). */
export const FAUNA_SKIN_UNIFORMS_BYTES = 32;

const GPU_SHADER_STAGE_FRAGMENT = 0x2;
const GPU_BUFFER_USAGE_COPY_DST = 0x8;
const GPU_BUFFER_USAGE_UNIFORM = 0x40;
const GPU_TEXTURE_USAGE_COPY_DST = 0x2;
const GPU_TEXTURE_USAGE_TEXTURE_BINDING = 0x4;

export interface FaunaSkinRgbaPixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array<ArrayBuffer>;
}

export type FaunaSkinUploadInput =
  | {
      readonly format: 'bc5';
      readonly normalBytes: Uint8Array;
      readonly mrBytes: Uint8Array;
    }
  | {
      readonly format: 'png';
      readonly normalBytes: Uint8Array;
      readonly mrBytes: Uint8Array;
    }
  | {
      readonly format: 'rgba8';
      readonly width: number;
      readonly height?: number;
      readonly normalRgba: Uint8Array;
      readonly mrRgba: Uint8Array;
    };

export interface FaunaSkinLibraryOptions {
  /** Override BC5 capability check (primarily for unit tests). */
  readonly preferBc5?: boolean;
  /** Optional PNG decoder override for headless tests without `createImageBitmap`. */
  readonly decodePngFn?: (bytes: Uint8Array) => Promise<FaunaSkinRgbaPixels>;
}

export interface FaunaSkinLibrary {
  readonly layout: GPUBindGroupLayout;
  readonly bindGroup: GPUBindGroup;
  readonly supportsBc5: boolean;
  readonly residentCount: number;
  isPlanResident(planId: number): boolean;
  uploadPlanSkin(planId: number, skin: FaunaSkinUploadInput): Promise<boolean>;
  clearPlanSkin(planId: number): void;
  flushRetired(): void;
  destroy(): void;
}

interface MipRgba {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array<ArrayBuffer>;
}

function stageFragBit(): number {
  const s = (globalThis as { GPUShaderStage?: { FRAGMENT?: number } }).GPUShaderStage;
  return s?.FRAGMENT ?? GPU_SHADER_STAGE_FRAGMENT;
}

function bufUniformCopyDstBits(): number {
  const b = (globalThis as { GPUBufferUsage?: { UNIFORM?: number; COPY_DST?: number } })
    .GPUBufferUsage;
  return (b?.UNIFORM ?? GPU_BUFFER_USAGE_UNIFORM) | (b?.COPY_DST ?? GPU_BUFFER_USAGE_COPY_DST);
}

function texSampleCopyDstBits(): number {
  const t = (globalThis as { GPUTextureUsage?: { TEXTURE_BINDING?: number; COPY_DST?: number } })
    .GPUTextureUsage;
  return (
    (t?.TEXTURE_BINDING ?? GPU_TEXTURE_USAGE_TEXTURE_BINDING) |
    (t?.COPY_DST ?? GPU_TEXTURE_USAGE_COPY_DST)
  );
}

function isPow2(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && (n & (n - 1)) === 0;
}

function fullMipCount(w: number, h: number): number {
  return Math.floor(Math.log2(Math.max(1, w, h))) + 1;
}

function toArrayBufferCopy(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  const out = new Uint8Array(bytes.byteLength);
  out.set(bytes);
  return out;
}

/** Browser/worker PNG decoder using `createImageBitmap` + `OffscreenCanvas` (zero dependencies). */
export async function decodeFaunaSkinPng(bytes: Uint8Array): Promise<FaunaSkinRgbaPixels> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('decodeFaunaSkinPng: createImageBitmap/OffscreenCanvas unavailable');
  }
  const copy = toArrayBufferCopy(bytes);
  const blob = new Blob([copy], { type: 'image/png' });
  const bitmap = await createImageBitmap(blob, {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('decodeFaunaSkinPng: failed to acquire 2d context');
    ctx.drawImage(bitmap, 0, 0);
    const img = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    const data = new Uint8Array(img.data.byteLength);
    data.set(img.data);
    return { width: bitmap.width, height: bitmap.height, data };
  } finally {
    bitmap.close();
  }
}

/** Generates a full RGBA8 mip chain with 3D normal renormalization when `isNormal` is true. */
export function buildFaunaRgbaMips(
  width: number,
  height: number,
  rgba: Uint8Array,
  isNormal: boolean,
): MipRgba[] {
  if (!isPow2(width) || !isPow2(height) || rgba.byteLength < width * height * 4) {
    throw new RangeError(`buildFaunaRgbaMips: invalid ${width}x${height} RGBA buffer`);
  }
  const baseData = toArrayBufferCopy(rgba.subarray(0, width * height * 4));
  const levels: MipRgba[] = [{ width, height, data: baseData }];
  let prevW = width;
  let prevH = height;
  let prev = baseData;
  while (prevW > 1 || prevH > 1) {
    const nextW = Math.max(1, prevW >>> 1);
    const nextH = Math.max(1, prevH >>> 1);
    const next = new Uint8Array(nextW * nextH * 4);
    for (let y = 0; y < nextH; y++) {
      const sy0 = Math.min(prevH - 1, y * 2);
      const sy1 = Math.min(prevH - 1, sy0 + 1);
      for (let x = 0; x < nextW; x++) {
        const sx0 = Math.min(prevW - 1, x * 2);
        const sx1 = Math.min(prevW - 1, sx0 + 1);
        const i00 = (sy0 * prevW + sx0) * 4;
        const i10 = (sy0 * prevW + sx1) * 4;
        const i01 = (sy1 * prevW + sx0) * 4;
        const i11 = (sy1 * prevW + sx1) * 4;
        const dst = (y * nextW + x) * 4;
        if (isNormal) {
          const sx =
            (((prev[i00] ?? 128) + (prev[i10] ?? 128) + (prev[i01] ?? 128) + (prev[i11] ?? 128)) *
              0.25) /
              127.5 -
            1;
          const sy =
            (((prev[i00 + 1] ?? 128) +
              (prev[i10 + 1] ?? 128) +
              (prev[i01 + 1] ?? 128) +
              (prev[i11 + 1] ?? 128)) *
              0.25) /
              127.5 -
            1;
          const sz =
            (((prev[i00 + 2] ?? 255) +
              (prev[i10 + 2] ?? 255) +
              (prev[i01 + 2] ?? 255) +
              (prev[i11 + 2] ?? 255)) *
              0.25) /
              127.5 -
            1;
          const inv = 1 / Math.max(1e-6, Math.hypot(sx, sy, sz));
          next[dst] = Math.max(0, Math.min(255, Math.round((sx * inv * 0.5 + 0.5) * 255)));
          next[dst + 1] = Math.max(0, Math.min(255, Math.round((sy * inv * 0.5 + 0.5) * 255)));
          next[dst + 2] = Math.max(0, Math.min(255, Math.round((sz * inv * 0.5 + 0.5) * 255)));
          next[dst + 3] = 255;
        } else {
          next[dst] = Math.round(
            ((prev[i00] ?? 0) + (prev[i10] ?? 0) + (prev[i01] ?? 0) + (prev[i11] ?? 0)) * 0.25,
          );
          next[dst + 1] = Math.round(
            ((prev[i00 + 1] ?? 128) +
              (prev[i10 + 1] ?? 128) +
              (prev[i01 + 1] ?? 128) +
              (prev[i11 + 1] ?? 128)) *
              0.25,
          );
          next[dst + 2] = 0;
          next[dst + 3] = 255;
        }
      }
    }
    levels.push({ width: nextW, height: nextH, data: next });
    prevW = nextW;
    prevH = nextH;
    prev = next;
  }
  return levels;
}

function makeFlatBc5Block(rVal: number, gVal: number): Uint8Array {
  const b = new Uint8Array(16);
  b[0] = rVal;
  b[1] = rVal;
  b[8] = gVal;
  b[9] = gVal;
  return b;
}

function fillNeutralBc5Texture(
  device: GPUDevice,
  texture: GPUTexture,
  width: number,
  height: number,
  mipCount: number,
  rVal: number,
  gVal: number,
): void {
  const block = makeFlatBc5Block(rVal, gVal);
  for (let lvl = 0; lvl < mipCount; lvl++) {
    const mw = Math.max(1, width >>> lvl);
    const mh = Math.max(1, height >>> lvl);
    const bw = Math.max(1, Math.ceil(mw / 4));
    const bh = Math.max(1, Math.ceil(mh / 4));
    const bytesPerRow = bw * 16;
    const plane = new Uint8Array(bytesPerRow * bh);
    for (let o = 0; o < plane.byteLength; o += 16) plane.set(block, o);
    for (let layer = 0; layer < FAUNA_PLAN_COUNT; layer++) {
      device.queue.writeTexture(
        { texture, mipLevel: lvl, origin: { x: 0, y: 0, z: layer } },
        plane,
        { offset: 0, bytesPerRow, rowsPerImage: bh },
        { width: bw * 4, height: bh * 4, depthOrArrayLayers: 1 },
      );
    }
  }
}

/**
 * Creates a `@group(3)` 5-layer fauna UV detail skin library initialized synchronously on
 * frame 0 to `1x1` neutral placeholders (`normal=(128,128,255)`, `mr=(0,128,0)`).
 */
export function createFaunaSkinLibrary(
  device: GPUDevice,
  opts: FaunaSkinLibraryOptions = {},
): FaunaSkinLibrary {
  const supportsBc5 = Boolean(
    opts.preferBc5 ??
      (typeof device.features?.has === 'function' && device.features.has('texture-compression-bc')),
  );
  const decodePngFn = opts.decodePngFn ?? decodeFaunaSkinPng;
  const texUsage = texSampleCopyDstBits();

  const layout = device.createBindGroupLayout({
    label: 'fauna-skins',
    entries: [
      { binding: 0, visibility: stageFragBit(), buffer: { type: 'uniform' } },
      {
        binding: 1,
        visibility: stageFragBit(),
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      {
        binding: 2,
        visibility: stageFragBit(),
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      { binding: 3, visibility: stageFragBit(), sampler: { type: 'filtering' } },
    ],
  });

  const uniformBuffer = device.createBuffer({
    label: 'fauna-skin-params',
    size: FAUNA_SKIN_UNIFORMS_BYTES,
    usage: bufUniformCopyDstBits(),
  });
  // [plan0..3 residency, plan4 residency, normalScale, albedoScale, roughScale]
  const uniformData = new Float32Array([0, 0, 0, 0, 0, 1, 1, 1]);
  device.queue.writeBuffer(uniformBuffer, 0, uniformData);

  const sampler = device.createSampler({
    label: 'fauna-skins-sampler',
    addressModeU: 'repeat',
    addressModeV: 'repeat',
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    maxAnisotropy: 4,
  });

  const createPlaceholderArray = (
    label: string,
    rgba4: readonly [number, number, number, number],
  ) => {
    const tex = device.createTexture({
      label,
      size: { width: 1, height: 1, depthOrArrayLayers: FAUNA_PLAN_COUNT },
      format: 'rgba8unorm',
      mipLevelCount: 1,
      usage: texUsage,
    });
    const px = new Uint8Array(FAUNA_PLAN_COUNT * 4);
    for (let l = 0; l < FAUNA_PLAN_COUNT; l++) {
      px[l * 4] = rgba4[0];
      px[l * 4 + 1] = rgba4[1];
      px[l * 4 + 2] = rgba4[2];
      px[l * 4 + 3] = rgba4[3];
    }
    device.queue.writeTexture(
      { texture: tex },
      px,
      { bytesPerRow: 4, rowsPerImage: 1 },
      { width: 1, height: 1, depthOrArrayLayers: FAUNA_PLAN_COUNT },
    );
    return tex;
  };

  let normalTex: GPUTexture = createPlaceholderArray(
    'fauna-skins-normal-1x1',
    [128, 128, 255, 255],
  );
  let mrTex: GPUTexture = createPlaceholderArray('fauna-skins-mr-1x1', [0, 128, 0, 255]);
  let activeFormat: 'placeholder' | 'bc5-rg-unorm' | 'rgba8unorm' = 'placeholder';
  let activeWidth = 1;
  let activeHeight = 1;
  let activeMips = 1;
  const retiredTextures: GPUTexture[] = [];
  const resident = new Uint8Array(FAUNA_PLAN_COUNT);
  let destroyed = false;

  const rebuildBindGroup = (): GPUBindGroup =>
    device.createBindGroup({
      label: 'fauna-skins',
      layout,
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        {
          binding: 1,
          resource: normalTex.createView({
            dimension: '2d-array',
            baseArrayLayer: 0,
            arrayLayerCount: FAUNA_PLAN_COUNT,
          }),
        },
        {
          binding: 2,
          resource: mrTex.createView({
            dimension: '2d-array',
            baseArrayLayer: 0,
            arrayLayerCount: FAUNA_PLAN_COUNT,
          }),
        },
        { binding: 3, resource: sampler },
      ],
    });

  let bindGroup: GPUBindGroup = rebuildBindGroup();

  const syncUniforms = (): void => {
    for (let i = 0; i < FAUNA_PLAN_COUNT; i++) uniformData[i] = resident[i] === 1 ? 1 : 0;
    device.queue.writeBuffer(uniformBuffer, 0, uniformData);
  };

  const ensureBackingArray = (
    fmt: 'bc5-rg-unorm' | 'rgba8unorm',
    width: number,
    height: number,
    mipCount: number,
  ): void => {
    if (
      activeFormat === fmt &&
      activeWidth === width &&
      activeHeight === height &&
      activeMips === mipCount
    ) {
      return;
    }
    const nextNormal = device.createTexture({
      label: `fauna-skins-normal-${width}x${height}`,
      size: { width, height, depthOrArrayLayers: FAUNA_PLAN_COUNT },
      format: fmt,
      mipLevelCount: mipCount,
      usage: texUsage,
    });
    const nextMr = device.createTexture({
      label: `fauna-skins-mr-${width}x${height}`,
      size: { width, height, depthOrArrayLayers: FAUNA_PLAN_COUNT },
      format: fmt,
      mipLevelCount: mipCount,
      usage: texUsage,
    });
    if (fmt === 'bc5-rg-unorm') {
      fillNeutralBc5Texture(device, nextNormal, width, height, mipCount, 128, 128);
      fillNeutralBc5Texture(device, nextMr, width, height, mipCount, 0, 128);
    }
    retiredTextures.push(normalTex, mrTex);
    normalTex = nextNormal;
    mrTex = nextMr;
    activeFormat = fmt;
    activeWidth = width;
    activeHeight = height;
    activeMips = mipCount;
    resident.fill(0);
    bindGroup = rebuildBindGroup();
    syncUniforms();
  };

  return {
    layout,
    get bindGroup() {
      return bindGroup;
    },
    supportsBc5,
    get residentCount() {
      let c = 0;
      for (let i = 0; i < FAUNA_PLAN_COUNT; i++) if (resident[i] === 1) c++;
      return c;
    },
    isPlanResident(planId: number) {
      return (
        Number.isInteger(planId) &&
        planId >= 0 &&
        planId < FAUNA_PLAN_COUNT &&
        resident[planId] === 1
      );
    },
    async uploadPlanSkin(planId: number, skin: FaunaSkinUploadInput): Promise<boolean> {
      if (destroyed || !Number.isInteger(planId) || planId < 0 || planId >= FAUNA_PLAN_COUNT) {
        return false;
      }
      if (skin.format === 'bc5') {
        if (!supportsBc5) return false;
        const [nKtx, mKtx] = await Promise.all([
          parseKtx2Bc5(skin.normalBytes),
          parseKtx2Bc5(skin.mrBytes),
        ]);
        if (destroyed) return false;
        if (
          nKtx.width !== mKtx.width ||
          nKtx.height !== mKtx.height ||
          nKtx.levelCount !== mKtx.levelCount ||
          !isPow2(nKtx.width) ||
          !isPow2(nKtx.height)
        ) {
          return false;
        }
        ensureBackingArray('bc5-rg-unorm', nKtx.width, nKtx.height, nKtx.levelCount);
        for (const lvl of nKtx.levels) {
          device.queue.writeTexture(
            { texture: normalTex, mipLevel: lvl.level, origin: { x: 0, y: 0, z: planId } },
            lvl.data,
            { offset: 0, bytesPerRow: lvl.bytesPerRow, rowsPerImage: lvl.blocksHigh },
            { width: lvl.blocksWide * 4, height: lvl.blocksHigh * 4, depthOrArrayLayers: 1 },
          );
        }
        for (const lvl of mKtx.levels) {
          device.queue.writeTexture(
            { texture: mrTex, mipLevel: lvl.level, origin: { x: 0, y: 0, z: planId } },
            lvl.data,
            { offset: 0, bytesPerRow: lvl.bytesPerRow, rowsPerImage: lvl.blocksHigh },
            { width: lvl.blocksWide * 4, height: lvl.blocksHigh * 4, depthOrArrayLayers: 1 },
          );
        }
        resident[planId] = 1;
        syncUniforms();
        return true;
      }

      const decodedNormal: FaunaSkinRgbaPixels =
        skin.format === 'png'
          ? await decodePngFn(skin.normalBytes)
          : {
              width: skin.width,
              height: skin.height ?? skin.width,
              data: toArrayBufferCopy(skin.normalRgba),
            };
      const decodedMr: FaunaSkinRgbaPixels =
        skin.format === 'png'
          ? await decodePngFn(skin.mrBytes)
          : {
              width: skin.width,
              height: skin.height ?? skin.width,
              data: toArrayBufferCopy(skin.mrRgba),
            };
      if (destroyed) return false;
      if (
        decodedNormal.width !== decodedMr.width ||
        decodedNormal.height !== decodedMr.height ||
        !isPow2(decodedNormal.width) ||
        !isPow2(decodedNormal.height)
      ) {
        return false;
      }
      const nMips = buildFaunaRgbaMips(
        decodedNormal.width,
        decodedNormal.height,
        decodedNormal.data,
        true,
      );
      const mMips = buildFaunaRgbaMips(decodedMr.width, decodedMr.height, decodedMr.data, false);
      const mipCount = Math.min(
        nMips.length,
        mMips.length,
        fullMipCount(decodedNormal.width, decodedNormal.height),
      );
      ensureBackingArray('rgba8unorm', decodedNormal.width, decodedNormal.height, mipCount);
      for (let lvl = 0; lvl < mipCount; lvl++) {
        const nm = nMips[lvl] as MipRgba;
        const mm = mMips[lvl] as MipRgba;
        device.queue.writeTexture(
          { texture: normalTex, mipLevel: lvl, origin: { x: 0, y: 0, z: planId } },
          nm.data,
          { offset: 0, bytesPerRow: nm.width * 4, rowsPerImage: nm.height },
          { width: nm.width, height: nm.height, depthOrArrayLayers: 1 },
        );
        device.queue.writeTexture(
          { texture: mrTex, mipLevel: lvl, origin: { x: 0, y: 0, z: planId } },
          mm.data,
          { offset: 0, bytesPerRow: mm.width * 4, rowsPerImage: mm.height },
          { width: mm.width, height: mm.height, depthOrArrayLayers: 1 },
        );
      }
      resident[planId] = 1;
      syncUniforms();
      return true;
    },
    clearPlanSkin(planId: number): void {
      if (destroyed || !Number.isInteger(planId) || planId < 0 || planId >= FAUNA_PLAN_COUNT)
        return;
      if (resident[planId] !== 0) {
        resident[planId] = 0;
        syncUniforms();
      }
    },
    flushRetired(): void {
      while (retiredTextures.length > 0) {
        try {
          retiredTextures.pop()?.destroy();
        } catch {}
      }
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      this.flushRetired();
      try {
        normalTex.destroy();
      } catch {}
      try {
        mrTex.destroy();
      } catch {}
      try {
        uniformBuffer.destroy();
      } catch {}
    },
  };
}
