// Synchronous frame-0 neutral fallback and post-first-view async streamer for the colour-free
// terrain surface library (`assets/surfaces/`, task `render-surface-materials`, #161).
import type { ProvinceStyleData } from '@arcward/content';
import type { Quality } from '@arcward/core';
import { obs } from '@arcward/obs';
import { parseKtx2Bc5 } from './ktx2.ts';
import {
  fetchSurfaceManifest,
  resolveSurfaceUrl,
  SURFACE_COUNT,
  SURFACE_DEFAULTS,
  SURFACE_IDS,
  SURFACE_INDEX,
  type SurfaceFormat,
  type SurfaceId,
  type SurfaceManifest,
  type SurfaceManifestEntry,
  type SurfaceStats,
  type SurfaceTier,
  selectSurfaceFormat,
  surfaceTierForQuality,
} from './manifest.ts';
import {
  type BuildProvinceSurfaceOptions,
  type ProvinceSurfaceSet,
  packSurfaceUniforms,
  resolveProvinceSurfaceSet,
  SURFACE_META_BYTE_OFFSET,
  SURFACE_UNIFORMS_BYTES,
} from './provinces.ts';
import {
  hasUnresidentProvinceSurfaces,
  isScopeResident,
  type SurfaceStreamScope,
  selectStreamQueue,
  targetSurfaceIdsForScope,
} from './streaming.ts';

export type SurfaceLibraryState = 'idle' | 'streaming' | 'ready' | 'error';

export interface SurfacePngPixels {
  readonly width: number;
  readonly height: number;
  /** Tightly packed RGBA8 bytes (`width * height * 4`). */
  readonly data: Uint8Array<ArrayBuffer>;
}

export interface SurfaceStreamReport {
  readonly tier: SurfaceTier;
  readonly format: SurfaceFormat;
  readonly loaded: number;
  readonly failed: readonly SurfaceId[];
  readonly aborted: boolean;
  readonly elapsedMs: number;
}

type SurfaceProvinceArg = string | ProvinceStyleData | ProvinceSurfaceSet;

export interface SurfaceLibraryOptions {
  /** Initial M1 quality (`low` -> 1K / 2 layers, `high` -> 2K / 4 layers). */
  readonly quality: Quality;
  /** Whether `?flags=surfaces` is active (`false` returns M1 flat albedo/normal cleanly). */
  readonly enabled?: boolean;
  /** Initial province style or id driving colour-free surface tinting and priority order. */
  readonly province?: SurfaceProvinceArg;
  /** Optional mutation overrides applied when resolving `province` (#6342). */
  readonly provinceOptions?: BuildProvinceSurfaceOptions;
  /** Streaming scope (`'province'` lazy-loads active province layers first; `'all'` streams every layer). */
  readonly streamScope?: SurfaceStreamScope;
  /** Whether to resolve ring-native alien surface slots (default `true`; `false` for `?flags=no-alien-surfaces`). */
  readonly alienSurfaces?: boolean;
  /** Base URL serving `manifest.json` and `1k/` / `2k/` subtrees (default `/assets/surfaces/`). */
  readonly baseUrl?: string;
  /** Maximum concurrent surface pair fetches during streaming (default `3`). */
  readonly maxConcurrency?: number;
  /** Explicit format override for tests (`bc` or `fallback`). */
  readonly formatOverride?: SurfaceFormat;
  /** Optional `fetch` override for tests or worker bridges. */
  readonly fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Optional PNG pixel decoder override for headless tests without raster encoding. */
  readonly decodePngFn?: (bytes: Uint8Array) => Promise<SurfacePngPixels>;
  /** Invoked whenever one or more surface layers transition to resident on the GPU. */
  readonly onUpdate?: (readyCount: number, total: number) => void;
}

export interface SurfaceLibrary {
  readonly bindGroupLayout: GPUBindGroupLayout;
  readonly bindGroup: GPUBindGroup;
  readonly uniformBuffer: GPUBuffer;
  readonly tier: SurfaceTier;
  readonly format: SurfaceFormat;
  readonly state: SurfaceLibraryState;
  readonly readyCount: number;
  readonly totalCount: number;
  readonly province: ProvinceSurfaceSet;
  setEnabled(enabled: boolean): void;
  setQuality(quality: Quality): void;
  setProvince(styleOrId?: SurfaceProvinceArg, opts?: BuildProvinceSurfaceOptions): void;
  startStreaming(priorityIds?: readonly SurfaceId[]): Promise<SurfaceStreamReport>;
  flushRetired(): void;
  abort(): void;
  destroy(): void;
}

interface MipLevelRgba {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array<ArrayBuffer>;
}

function fullMipCount(width: number, height: number): number {
  return Math.floor(Math.log2(Math.max(1, width, height))) + 1;
}

/**
 * Generates a complete RGBA8 mip chain from mip 0. When `isNormal` is true, 2x2 tangent-space
 * OpenGL `+Y` normals are unpacked to `[-1, 1]`, averaged in 3D, and renormalized to preserve
 * crisp ridge lighting without flattening unevenly across mip levels.
 */
export function generateRgbaMipChain(
  base: SurfacePngPixels,
  isNormal: boolean,
  maxLevels = fullMipCount(base.width, base.height),
): MipLevelRgba[] {
  if (
    !Number.isInteger(base.width) ||
    base.width < 1 ||
    !Number.isInteger(base.height) ||
    base.height < 1
  ) {
    throw new RangeError(`generateRgbaMipChain: invalid dimensions ${base.width}x${base.height}`);
  }
  const safeMaxLevels = Number.isFinite(maxLevels)
    ? Math.max(1, Math.floor(maxLevels))
    : fullMipCount(base.width, base.height);
  const levels: MipLevelRgba[] = [{ width: base.width, height: base.height, data: base.data }];
  let prevW = base.width;
  let prevH = base.height;
  let prev = base.data;
  while (levels.length < safeMaxLevels && (prevW > 1 || prevH > 1)) {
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
        const p00 = prev[i00] ?? 0;
        const p10 = prev[i10] ?? 0;
        const p01 = prev[i01] ?? 0;
        const p11 = prev[i11] ?? 0;
        const q00 = prev[i00 + 1] ?? 0;
        const q10 = prev[i10 + 1] ?? 0;
        const q01 = prev[i01 + 1] ?? 0;
        const q11 = prev[i11 + 1] ?? 0;
        const r00 = prev[i00 + 2] ?? 0;
        const r10 = prev[i10 + 2] ?? 0;
        const r01 = prev[i01 + 2] ?? 0;
        const r11 = prev[i11 + 2] ?? 0;
        if (isNormal) {
          const sx = ((p00 + p10 + p01 + p11) * 0.25) / 127.5 - 1.0;
          const sy = ((q00 + q10 + q01 + q11) * 0.25) / 127.5 - 1.0;
          const sz = ((r00 + r10 + r01 + r11) * 0.25) / 127.5 - 1.0;
          const invLen = 1 / Math.max(Math.hypot(sx, sy, sz), 1e-6);
          next[dst] = Math.max(0, Math.min(255, Math.round((sx * invLen * 0.5 + 0.5) * 255)));
          next[dst + 1] = Math.max(0, Math.min(255, Math.round((sy * invLen * 0.5 + 0.5) * 255)));
          next[dst + 2] = Math.max(0, Math.min(255, Math.round((sz * invLen * 0.5 + 0.5) * 255)));
          next[dst + 3] = 255;
        } else {
          next[dst] = (p00 + p10 + p01 + p11 + 2) >>> 2;
          next[dst + 1] = (q00 + q10 + q01 + q11 + 2) >>> 2;
          next[dst + 2] = (r00 + r10 + r01 + r11 + 2) >>> 2;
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

async function defaultDecodePng(bytes: Uint8Array): Promise<SurfacePngPixels> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const bitmap = await createImageBitmap(new Blob([copy], { type: 'image/png' }), {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  try {
    const { width, height } = bitmap;
    const canvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(width, height)
        : Object.assign(document.createElement('canvas'), { width, height });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('surface library: 2d canvas context unavailable');
    ctx.drawImage(bitmap, 0, 0);
    const img = ctx.getImageData(0, 0, width, height);
    const out = new Uint8Array(img.data.byteLength);
    out.set(img.data);
    return { width, height, data: out };
  } finally {
    bitmap.close();
  }
}

function createPlaceholderTextures(device: GPUDevice): {
  normalTex: GPUTexture;
  hrTex: GPUTexture;
} {
  const texBindingCopyDst =
    typeof GPUTextureUsage !== 'undefined'
      ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
      : 0x04 | 0x02;
  const normalTex = device.createTexture({
    label: 'terrain-surfaces-normal-fallback-1x1',
    size: { width: 1, height: 1, depthOrArrayLayers: SURFACE_COUNT },
    format: 'rgba8unorm',
    usage: texBindingCopyDst,
  });
  let hrTex: GPUTexture | undefined;
  try {
    hrTex = device.createTexture({
      label: 'terrain-surfaces-hr-fallback-1x1',
      size: { width: 1, height: 1, depthOrArrayLayers: SURFACE_COUNT },
      format: 'rgba8unorm',
      usage: texBindingCopyDst,
    });
    const normalBuf = new Uint8Array(SURFACE_COUNT * 4);
    const hrBuf = new Uint8Array(SURFACE_COUNT * 4);
    for (let i = 0; i < SURFACE_COUNT; i++) {
      const id = SURFACE_IDS[i] as SurfaceId;
      const st = SURFACE_DEFAULTS[id];
      const o = i * 4;
      normalBuf[o] = 128;
      normalBuf[o + 1] = 128;
      normalBuf[o + 2] = 255;
      normalBuf[o + 3] = 255;
      hrBuf[o] = Math.max(0, Math.min(255, Math.round(st.meanHeight * 255)));
      hrBuf[o + 1] = Math.max(0, Math.min(255, Math.round(st.meanRoughness * 255)));
      hrBuf[o + 2] = 0;
      hrBuf[o + 3] = 255;
    }
    device.queue.writeTexture(
      { texture: normalTex },
      normalBuf,
      { bytesPerRow: 4, rowsPerImage: 1 },
      { width: 1, height: 1, depthOrArrayLayers: SURFACE_COUNT },
    );
    device.queue.writeTexture(
      { texture: hrTex },
      hrBuf,
      { bytesPerRow: 4, rowsPerImage: 1 },
      { width: 1, height: 1, depthOrArrayLayers: SURFACE_COUNT },
    );
    return { normalTex, hrTex };
  } catch (err) {
    hrTex?.destroy();
    normalTex.destroy();
    throw err;
  }
}

function createSurfaceSampler(device: GPUDevice, quality: Quality): GPUSampler {
  return device.createSampler({
    label: `terrain-surfaces-sampler-${quality}`,
    addressModeU: 'repeat',
    addressModeV: 'repeat',
    magFilter: 'linear',
    minFilter: 'linear',
    mipmapFilter: 'linear',
    maxAnisotropy: quality === 'high' ? 8 : 4,
  });
}

function uploadBc5Layer(
  device: GPUDevice,
  texture: GPUTexture,
  layer: number,
  parsed: Awaited<ReturnType<typeof parseKtx2Bc5>>,
): void {
  for (const lvl of parsed.levels) {
    device.queue.writeTexture(
      { texture, mipLevel: lvl.level, origin: { x: 0, y: 0, z: layer } },
      lvl.data,
      { offset: 0, bytesPerRow: lvl.bytesPerRow, rowsPerImage: lvl.blocksHigh },
      // WebGPU requires compressed copy extents to be rounded up to the 4x4 BC5 physical block size.
      { width: lvl.blocksWide * 4, height: lvl.blocksHigh * 4, depthOrArrayLayers: 1 },
    );
  }
}

function uploadRgbaLayer(
  device: GPUDevice,
  texture: GPUTexture,
  layer: number,
  mips: readonly MipLevelRgba[],
): void {
  for (let level = 0; level < mips.length; level++) {
    const mip = mips[level] as MipLevelRgba;
    device.queue.writeTexture(
      { texture, mipLevel: level, origin: { x: 0, y: 0, z: layer } },
      mip.data,
      { offset: 0, bytesPerRow: mip.width * 4, rowsPerImage: mip.height },
      { width: mip.width, height: mip.height, depthOrArrayLayers: 1 },
    );
  }
}

/**
 * Creates a bindable terrain surface texture library initialized immediately to `1x1` neutral
 * colour-free fallback textures (zero stall on first view). Call `startStreaming()` after first
 * view renders to fetch the 1K (`laptop`) or 2K (`hero`) detail arrays progressively.
 */
export function createSurfaceLibrary(
  device: GPUDevice,
  options: SurfaceLibraryOptions,
): SurfaceLibrary {
  let quality: Quality = options.quality;
  const format: SurfaceFormat = options.formatOverride ?? selectSurfaceFormat(device.features);
  let tier: SurfaceTier = surfaceTierForQuality(quality, format);
  let enabled = options.enabled ?? false;
  const streamScope: SurfaceStreamScope = options.streamScope ?? 'province';
  const alienSurfaces = options.alienSurfaces ?? true;
  let province: ProvinceSurfaceSet = resolveProvinceSurfaceSet(options.province, {
    alienSurfaces,
    ...options.provinceOptions,
  });
  const baseUrl = options.baseUrl ?? `${import.meta.env.BASE_URL}assets/surfaces/`;
  const rawC = options.maxConcurrency;
  const maxConcurrency =
    rawC !== undefined && Number.isFinite(rawC) ? Math.max(1, Math.min(8, Math.floor(rawC))) : 3;
  const fetchFn = options.fetchFn ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const decodePngFn = options.decodePngFn ?? defaultDecodePng;

  let state: SurfaceLibraryState = 'idle';
  let loadedTier: SurfaceTier | null = null;
  let cachedManifest: SurfaceManifest | null = null;
  let manifestStats: Partial<Record<SurfaceId, SurfaceStats>> | undefined;
  const residentMask: boolean[] = new Array<boolean>(SURFACE_COUNT).fill(false);
  let readyCount = 0;
  let generation = 0;
  let controller: AbortController | null = null;
  let destroyed = false;

  const stageFragCompute =
    typeof GPUShaderStage !== 'undefined'
      ? GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE
      : 0x2 | 0x4;
  const bufUniformCopyDst =
    typeof GPUBufferUsage !== 'undefined'
      ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      : 0x0040 | 0x0008;
  const texBindingCopyDst =
    typeof GPUTextureUsage !== 'undefined'
      ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
      : 0x04 | 0x02;

  const bindGroupLayout = device.createBindGroupLayout({
    label: 'terrain-surfaces-bgl',
    entries: [
      {
        binding: 0,
        visibility: stageFragCompute,
        buffer: { type: 'uniform', minBindingSize: SURFACE_UNIFORMS_BYTES },
      },
      {
        binding: 1,
        visibility: stageFragCompute,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      {
        binding: 2,
        visibility: stageFragCompute,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      {
        binding: 3,
        visibility: stageFragCompute,
        sampler: { type: 'filtering' },
      },
    ],
  });

  const samplerCache: Partial<Record<'low' | 'high', GPUSampler>> = {};
  function getOrCreateSampler(q: Quality): GPUSampler {
    const cacheKey: 'low' | 'high' = q === 'high' ? 'high' : 'low';
    const cached = samplerCache[cacheKey];
    if (cached) return cached;
    const created = createSurfaceSampler(device, cacheKey);
    samplerCache[cacheKey] = created;
    return created;
  }

  function buildBindGroup(
    targetNormal: GPUTexture,
    targetHr: GPUTexture,
    targetSampler: GPUSampler,
    labelTier: SurfaceTier = tier,
  ): GPUBindGroup {
    return device.createBindGroup({
      label: `terrain-surfaces-bg-${labelTier}-${format}`,
      layout: bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        {
          binding: 1,
          resource: targetNormal.createView({
            dimension: '2d-array',
            arrayLayerCount: SURFACE_COUNT,
          }),
        },
        {
          binding: 2,
          resource: targetHr.createView({
            dimension: '2d-array',
            arrayLayerCount: SURFACE_COUNT,
          }),
        },
        { binding: 3, resource: targetSampler },
      ],
    });
  }

  const uniformBuffer = device.createBuffer({
    label: 'terrain-surfaces-uniforms',
    size: SURFACE_UNIFORMS_BYTES,
    usage: bufUniformCopyDst,
  });
  const uniformStaging = new ArrayBuffer(SURFACE_UNIFORMS_BYTES);
  const uniformF32 = new Float32Array(uniformStaging);

  let normalTex: GPUTexture;
  let hrTex: GPUTexture;
  let retirePrevNormal: GPUTexture | null = null;
  let retirePrevHr: GPUTexture | null = null;
  let retireNowNormal: GPUTexture | null = null;
  let retireNowHr: GPUTexture | null = null;
  try {
    const placeholders = createPlaceholderTextures(device);
    normalTex = placeholders.normalTex;
    hrTex = placeholders.hrTex;
  } catch (err) {
    uniformBuffer.destroy();
    throw err;
  }

  let sampler: GPUSampler;
  let bindGroup: GPUBindGroup;
  try {
    sampler = getOrCreateSampler(quality);
    bindGroup = buildBindGroup(normalTex, hrTex, sampler);
    flushUniforms();
  } catch (err) {
    normalTex.destroy();
    hrTex.destroy();
    uniformBuffer.destroy();
    throw err;
  }

  function retirePair(oldNormal: GPUTexture, oldHr: GPUTexture): void {
    if (retireNowNormal || retireNowHr) {
      retirePrevNormal?.destroy();
      retirePrevHr?.destroy();
      retirePrevNormal = retireNowNormal;
      retirePrevHr = retireNowHr;
    }
    retireNowNormal = oldNormal;
    retireNowHr = oldHr;
  }

  function flushRetired(): void {
    retirePrevNormal?.destroy();
    retirePrevHr?.destroy();
    retirePrevNormal = retireNowNormal;
    retirePrevHr = retireNowHr;
    retireNowNormal = null;
    retireNowHr = null;
  }

  function flushUniforms(): void {
    if (destroyed) return;
    packSurfaceUniforms(
      { enabled, quality, province, stats: manifestStats, residentMask },
      uniformStaging,
    );
    device.queue.writeBuffer(uniformBuffer, 0, uniformStaging);
  }

  function markResident(layer: number): void {
    if (destroyed || residentMask[layer]) return;
    residentMask[layer] = true;
    readyCount++;
    const word = 44 + layer * 4;
    uniformF32[word + 3] = 1.0;
    device.queue.writeBuffer(
      uniformBuffer,
      SURFACE_META_BYTE_OFFSET + layer * 16,
      uniformStaging,
      SURFACE_META_BYTE_OFFSET + layer * 16,
      16,
    );
    options.onUpdate?.(readyCount, SURFACE_COUNT);
  }

  async function fetchBytes(url: string, signal: AbortSignal): Promise<Uint8Array> {
    const res = await fetchFn(url, { signal });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`surface fetch failed (${res.status}) for ${url}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  async function loadSurfacePair(
    entry: SurfaceManifestEntry,
    targetTier: SurfaceTier,
    targetNormal: GPUTexture,
    targetHr: GPUTexture,
    gen: number,
    signal: AbortSignal,
  ): Promise<void> {
    const pair =
      format === 'bc'
        ? entry.tiers[targetTier].bc
        : (entry.tiers[targetTier].fallback ?? entry.tiers['1k'].fallback);
    if (!pair) {
      throw new Error(`surface manifest missing ${targetTier}/${format} for "${entry.id}"`);
    }
    const [normalBytes, hrBytes] = await Promise.all([
      fetchBytes(resolveSurfaceUrl(baseUrl, pair.normal.path), signal),
      fetchBytes(resolveSurfaceUrl(baseUrl, pair.hr.path), signal),
    ]);
    if (destroyed || gen !== generation || signal.aborted) return;
    const layer = SURFACE_INDEX[entry.id];
    if (format === 'bc') {
      const [parsedN, parsedHr] = await Promise.all([
        parseKtx2Bc5(normalBytes),
        parseKtx2Bc5(hrBytes),
      ]);
      if (destroyed || gen !== generation || signal.aborted) return;
      uploadBc5Layer(device, targetNormal, layer, parsedN);
      uploadBc5Layer(device, targetHr, layer, parsedHr);
    } else {
      const [pixN, pixHr] = await Promise.all([decodePngFn(normalBytes), decodePngFn(hrBytes)]);
      if (destroyed || gen !== generation || signal.aborted) return;
      const mipsN = generateRgbaMipChain(pixN, true);
      const mipsHr = generateRgbaMipChain(pixHr, false);
      uploadRgbaLayer(device, targetNormal, layer, mipsN);
      uploadRgbaLayer(device, targetHr, layer, mipsHr);
    }
    markResident(layer);
  }

  function allocateTierArrays(manifest: SurfaceManifest, targetTier: SurfaceTier): void {
    const first = manifest.surfaces[0];
    const sample =
      format === 'bc'
        ? first?.tiers[targetTier].bc
        : (first?.tiers[targetTier].fallback ?? first?.tiers['1k'].fallback);
    if (!sample) throw new Error(`surface manifest missing tier ${targetTier}/${format}`);
    const gpuFormat: GPUTextureFormat = format === 'bc' ? 'bc5-rg-unorm' : 'rgba8unorm';
    const nMips =
      format === 'bc'
        ? sample.normal.mipCount
        : fullMipCount(sample.normal.width, sample.normal.height);
    const hrMips =
      format === 'bc' ? sample.hr.mipCount : fullMipCount(sample.hr.width, sample.hr.height);
    const nextNormal = device.createTexture({
      label: `terrain-surfaces-normal-${targetTier}-${format}`,
      size: {
        width: sample.normal.width,
        height: sample.normal.height,
        depthOrArrayLayers: SURFACE_COUNT,
      },
      mipLevelCount: nMips,
      format: gpuFormat,
      usage: texBindingCopyDst,
    });
    let nextHr: GPUTexture | undefined;
    let nextBindGroup: GPUBindGroup;
    try {
      nextHr = device.createTexture({
        label: `terrain-surfaces-hr-${targetTier}-${format}`,
        size: {
          width: sample.hr.width,
          height: sample.hr.height,
          depthOrArrayLayers: SURFACE_COUNT,
        },
        mipLevelCount: hrMips,
        format: gpuFormat,
        usage: texBindingCopyDst,
      });
      nextBindGroup = buildBindGroup(nextNormal, nextHr, sampler, targetTier);
    } catch (err) {
      nextHr?.destroy();
      nextNormal.destroy();
      throw err;
    }
    const prevNormal = normalTex;
    const prevHr = hrTex;
    normalTex = nextNormal;
    hrTex = nextHr;
    bindGroup = nextBindGroup;
    residentMask.fill(false);
    readyCount = 0;
    loadedTier = targetTier;
    try {
      flushUniforms();
    } finally {
      retirePair(prevNormal, prevHr);
    }
  }

  const activeTargets = (priorityIds?: readonly SurfaceId[]) =>
    targetSurfaceIdsForScope(province, streamScope, priorityIds);

  function abort(): void {
    generation++;
    controller?.abort();
    controller = null;
    if (state === 'streaming') {
      state = isScopeResident(activeTargets(), residentMask) ? 'ready' : 'idle';
    }
  }

  async function startStreaming(priorityIds?: readonly SurfaceId[]): Promise<SurfaceStreamReport> {
    const startMs = performance.now();
    if (destroyed) {
      return { tier, format, loaded: 0, failed: [], aborted: true, elapsedMs: 0 };
    }
    const targets = activeTargets(priorityIds);
    if (loadedTier === tier && isScopeResident(targets, residentMask)) {
      state = 'ready';
      return { tier, format, loaded: readyCount, failed: [], aborted: false, elapsedMs: 0 };
    }
    abort();
    const targetTier = tier;
    const gen = generation;
    controller = new AbortController();
    const { signal } = controller;
    state = 'streaming';

    const abortedReport = (): SurfaceStreamReport => ({
      tier: targetTier,
      format,
      loaded: readyCount,
      failed: [],
      aborted: true,
      elapsedMs: performance.now() - startMs,
    });

    try {
      if (!cachedManifest) {
        const manifestUrl = resolveSurfaceUrl(baseUrl, 'manifest.json');
        const parsed = await fetchSurfaceManifest(fetchFn, manifestUrl, signal);
        if (destroyed || gen !== generation || signal.aborted) return abortedReport();
        cachedManifest = parsed;
        const nextStats: Partial<Record<SurfaceId, SurfaceStats>> = {};
        for (const entry of parsed.surfaces) {
          nextStats[entry.id] = {
            defaultTileSizeM: entry.defaultTileSizeM,
            meanHeight: entry.stats.meanHeight,
            meanRoughness: entry.stats.meanRoughness,
          };
        }
        manifestStats = nextStats;
      }
      if (loadedTier !== targetTier) allocateTierArrays(cachedManifest, targetTier);
    } catch (err) {
      if (destroyed || gen !== generation || signal.aborted) return abortedReport();
      state = 'error';
      obs.error(err, { kind: 'render.surface.manifest', tier: targetTier, format });
      return {
        tier: targetTier,
        format,
        loaded: 0,
        failed: [...targets],
        aborted: false,
        elapsedMs: performance.now() - startMs,
      };
    }

    const [targetNormal, targetHr] = [normalTex, hrTex];
    const entryById = new Map(cachedManifest.surfaces.map((e) => [e.id, e]));
    const queue = selectStreamQueue(activeTargets(priorityIds), residentMask);
    const failed: SurfaceId[] = [];
    let cursor = 0;

    const worker = async () => {
      while (cursor < queue.length) {
        if (destroyed || gen !== generation || signal.aborted) return;
        const id = queue[cursor++] as SurfaceId;
        const entry = entryById.get(id);
        if (!entry) continue;
        try {
          await loadSurfacePair(entry, targetTier, targetNormal, targetHr, gen, signal);
        } catch (err) {
          if (destroyed || gen !== generation || signal.aborted) return;
          failed.push(id);
          obs.error(err, { kind: 'render.surface.layer', surfaceId: id, tier: targetTier, format });
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(maxConcurrency, queue.length) }, () => worker()),
    );

    const aborted = destroyed || gen !== generation || signal.aborted;
    if (!aborted) {
      state =
        failed.length === 0 && isScopeResident(activeTargets(priorityIds), residentMask)
          ? 'ready'
          : 'error';
    }
    return {
      tier: targetTier,
      format,
      loaded: readyCount,
      failed,
      aborted,
      elapsedMs: performance.now() - startMs,
    };
  }

  return {
    get bindGroupLayout() {
      return bindGroupLayout;
    },
    get bindGroup() {
      return bindGroup;
    },
    get uniformBuffer() {
      return uniformBuffer;
    },
    get tier() {
      return tier;
    },
    get format() {
      return format;
    },
    get state() {
      return state;
    },
    get readyCount() {
      return readyCount;
    },
    get totalCount() {
      return SURFACE_COUNT;
    },
    get province() {
      return province;
    },
    setEnabled(next: boolean): void {
      if (enabled === next) return;
      enabled = next;
      flushUniforms();
    },
    setQuality(next: Quality): void {
      if (destroyed || quality === next) return;
      const nextTier = surfaceTierForQuality(next, format);
      const nextSampler = getOrCreateSampler(next);
      const nextBindGroup = buildBindGroup(normalTex, hrTex, nextSampler, nextTier);
      quality = next;
      sampler = nextSampler;
      if (nextTier !== tier) {
        abort();
        tier = nextTier;
      }
      bindGroup = nextBindGroup;
      flushUniforms();
    },
    setProvince(styleOrId?: SurfaceProvinceArg, opts?: BuildProvinceSurfaceOptions): void {
      const next = resolveProvinceSurfaceSet(styleOrId, { alienSurfaces, ...opts });
      if (next === province) return;
      province = next;
      flushUniforms();
      if (
        !destroyed &&
        streamScope === 'province' &&
        cachedManifest &&
        loadedTier === tier &&
        hasUnresidentProvinceSurfaces(province, residentMask)
      ) {
        void startStreaming();
      }
    },
    startStreaming,
    flushRetired,
    abort,
    destroy(): void {
      if (destroyed) return;
      abort();
      destroyed = true;
      for (const r of [retirePrevNormal, retirePrevHr, retireNowNormal, retireNowHr]) r?.destroy();
      retirePrevNormal = null;
      retirePrevHr = null;
      retireNowNormal = null;
      retireNowHr = null;
      normalTex.destroy();
      hrTex.destroy();
      uniformBuffer.destroy();
    },
  };
}
