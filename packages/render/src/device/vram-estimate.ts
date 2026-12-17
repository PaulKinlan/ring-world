// Deterministic GPU VRAM byte estimation & subsystem classification (#190, mem.gpu.est).
import { memMetric, type Quality } from '@arcward/core';
import { isTransientTextureUsage } from './capabilities.ts';

export type VramSubsystem = 'targets' | 'terrain' | 'shadows' | 'assets' | 'atmosphere' | 'other';

export const VRAM_SUBSYSTEMS: readonly VramSubsystem[] = [
  'targets',
  'terrain',
  'shadows',
  'assets',
  'atmosphere',
  'other',
] as const;

/** Shared `@arcward/obs` byte counter name (`mem.gpu.est`). */
export const VRAM_METRIC = memMetric('gpu.est');

/** Default per-tier VRAM ceilings in bytes (`low`: 512 MiB, `high`: 1200 MiB). */
export const VRAM_CEILING_BYTES: Readonly<Record<Quality, number>> = {
  low: 512 * 1024 * 1024,
  high: 1200 * 1024 * 1024,
};

export type VramPressure = 'nominal' | 'elevated' | 'high' | 'critical';

export interface VramFormatBlock {
  readonly blockWidth: number;
  readonly blockHeight: number;
  readonly bytesPerBlock: number;
}

const UNCOMPRESSED_BYTES: Readonly<Record<string, number>> = {
  // 8-bit formats
  r8unorm: 1,
  r8snorm: 1,
  r8uint: 1,
  r8sint: 1,
  stencil8: 1,
  // 16-bit formats
  r16unorm: 2,
  r16snorm: 2,
  r16uint: 2,
  r16sint: 2,
  r16float: 2,
  rg8unorm: 2,
  rg8snorm: 2,
  rg8uint: 2,
  rg8sint: 2,
  depth16unorm: 2,
  // 32-bit formats
  r32uint: 4,
  r32sint: 4,
  r32float: 4,
  rg16unorm: 4,
  rg16snorm: 4,
  rg16uint: 4,
  rg16sint: 4,
  rg16float: 4,
  rgba8unorm: 4,
  'rgba8unorm-srgb': 4,
  rgba8snorm: 4,
  rgba8uint: 4,
  rgba8sint: 4,
  bgra8unorm: 4,
  'bgra8unorm-srgb': 4,
  rgb9e5ufloat: 4,
  rgb10a2uint: 4,
  rgb10a2unorm: 4,
  rg11b10ufloat: 4,
  depth24plus: 4,
  'depth24plus-stencil8': 4,
  depth32float: 4,
  // 64-bit formats
  rg32uint: 8,
  rg32sint: 8,
  rg32float: 8,
  rgba16unorm: 8,
  rgba16snorm: 8,
  rgba16uint: 8,
  rgba16sint: 8,
  rgba16float: 8,
  'depth32float-stencil8': 8,
  // 128-bit formats
  rgba32uint: 16,
  rgba32sint: 16,
  rgba32float: 16,
};

const BLOCK_1X1_1: VramFormatBlock = { blockWidth: 1, blockHeight: 1, bytesPerBlock: 1 };
const BLOCK_1X1_2: VramFormatBlock = { blockWidth: 1, blockHeight: 1, bytesPerBlock: 2 };
const BLOCK_1X1_4: VramFormatBlock = { blockWidth: 1, blockHeight: 1, bytesPerBlock: 4 };
const BLOCK_1X1_8: VramFormatBlock = { blockWidth: 1, blockHeight: 1, bytesPerBlock: 8 };
const BLOCK_1X1_16: VramFormatBlock = { blockWidth: 1, blockHeight: 1, bytesPerBlock: 16 };
const BLOCK_4X4_8: VramFormatBlock = { blockWidth: 4, blockHeight: 4, bytesPerBlock: 8 };
const BLOCK_4X4_16: VramFormatBlock = { blockWidth: 4, blockHeight: 4, bytesPerBlock: 16 };

const ASTC_BLOCKS: Readonly<Record<string, VramFormatBlock>> = {
  '4x4': BLOCK_4X4_16,
  '5x4': { blockWidth: 5, blockHeight: 4, bytesPerBlock: 16 },
  '5x5': { blockWidth: 5, blockHeight: 5, bytesPerBlock: 16 },
  '6x5': { blockWidth: 6, blockHeight: 5, bytesPerBlock: 16 },
  '6x6': { blockWidth: 6, blockHeight: 6, bytesPerBlock: 16 },
  '8x5': { blockWidth: 8, blockHeight: 5, bytesPerBlock: 16 },
  '8x6': { blockWidth: 8, blockHeight: 6, bytesPerBlock: 16 },
  '8x8': { blockWidth: 8, blockHeight: 8, bytesPerBlock: 16 },
  '10x5': { blockWidth: 10, blockHeight: 5, bytesPerBlock: 16 },
  '10x6': { blockWidth: 10, blockHeight: 6, bytesPerBlock: 16 },
  '10x8': { blockWidth: 10, blockHeight: 8, bytesPerBlock: 16 },
  '10x10': { blockWidth: 10, blockHeight: 10, bytesPerBlock: 16 },
  '12x10': { blockWidth: 12, blockHeight: 10, bytesPerBlock: 16 },
  '12x12': { blockWidth: 12, blockHeight: 12, bytesPerBlock: 16 },
};

/** Returns the texel/block footprint for any standard WebGPU texture format. */
export function formatBlockLayout(format: GPUTextureFormat | string): VramFormatBlock {
  if (typeof format !== 'string') return BLOCK_1X1_4;
  const bpp = Object.hasOwn(UNCOMPRESSED_BYTES, format) ? UNCOMPRESSED_BYTES[format] : undefined;
  if (bpp === 1) return BLOCK_1X1_1;
  if (bpp === 2) return BLOCK_1X1_2;
  if (bpp === 4) return BLOCK_1X1_4;
  if (bpp === 8) return BLOCK_1X1_8;
  if (bpp === 16) return BLOCK_1X1_16;

  if (
    format.startsWith('bc1-') ||
    format.startsWith('bc4-') ||
    format.startsWith('etc2-rgb8') ||
    format.startsWith('eac-r11')
  ) {
    return BLOCK_4X4_8;
  }
  if (
    format.startsWith('bc2-') ||
    format.startsWith('bc3-') ||
    format.startsWith('bc5-') ||
    format.startsWith('bc6h-') ||
    format.startsWith('bc7-') ||
    format.startsWith('etc2-rgba8') ||
    format.startsWith('eac-rg11')
  ) {
    return BLOCK_4X4_16;
  }
  if (format.startsWith('astc-')) {
    const rest = format.slice(5);
    const dash = rest.indexOf('-');
    const dim = dash > 0 ? rest.slice(0, dash) : rest;
    return Object.hasOwn(ASTC_BLOCKS, dim) ? (ASTC_BLOCKS[dim] ?? BLOCK_4X4_16) : BLOCK_4X4_16;
  }
  return BLOCK_1X1_4;
}

function positiveInt(raw: unknown, fallback = 1): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

function readExtent3D(size: GPUExtent3D): [number, number, number] {
  if (!size || typeof size !== 'object') {
    return [1, 1, 1];
  }
  if (Array.isArray(size)) {
    return [positiveInt(size[0]), positiveInt(size[1]), positiveInt(size[2])];
  }
  const dict = size as GPUExtent3DDict;
  return [
    positiveInt(dict.width),
    positiveInt(dict.height ?? 1),
    positiveInt(dict.depthOrArrayLayers ?? 1),
  ];
}

function mipExtent(base: number, level: number): number {
  if (level <= 0) return Math.max(1, base);
  if (base <= 0xffff_ffff) {
    if (level >= 32) return 1;
    return Math.max(1, base >>> level);
  }
  if (level >= 53) return 1;
  return Math.max(1, Math.floor(base / 2 ** level));
}

/** Estimates exact GPU VRAM bytes for a WebGPU texture descriptor (including mips, arrays, and MSAA). */
export function estimateTextureBytes(desc: GPUTextureDescriptor): number {
  if (!desc || typeof desc !== 'object' || !desc.size || typeof desc.size !== 'object') {
    return 0;
  }
  // Memoryless TBDR transient attachments (`GPUTextureUsage.TRANSIENT_ATTACHMENT`, #4798)
  // live strictly in on-chip tile memory and consume zero backing VRAM.
  if (isTransientTextureUsage(desc.usage)) {
    return 0;
  }
  const [rawW, rawH, rawD] = readExtent3D(desc.size);
  const dim = desc.dimension ?? '2d';
  const is1D = dim === '1d';
  const is3D = dim === '3d';
  const baseH = is1D ? 1 : rawH;
  const baseD = is1D ? 1 : rawD;
  const maxMips = Math.floor(Math.log2(Math.max(rawW, baseH, is3D ? baseD : 1))) + 1;
  const mips = Math.min(maxMips, positiveInt(desc.mipLevelCount ?? 1));
  const samples = positiveInt(desc.sampleCount ?? 1);
  const block = formatBlockLayout(desc.format);

  let total = 0;
  for (let level = 0; level < mips; level++) {
    const w = mipExtent(rawW, level);
    const h = is1D ? 1 : mipExtent(baseH, level);
    const d = is3D ? mipExtent(baseD, level) : baseD;
    const bx = Math.ceil(w / block.blockWidth);
    const by = Math.ceil(h / block.blockHeight);
    total += bx * by * block.bytesPerBlock * d;
  }
  const result = total * samples;
  return Number.isFinite(result) ? result : 0;
}

/** Estimates exact GPU VRAM bytes for a WebGPU buffer descriptor (4-byte aligned). */
export function estimateBufferBytes(desc: GPUBufferDescriptor): number {
  if (!desc || typeof desc !== 'object') return 0;
  const raw = Number.isFinite(desc.size) && desc.size > 0 ? desc.size : 0;
  const aligned = Math.ceil(raw / 4) * 4;
  return Number.isFinite(aligned) ? aligned : 0;
}

/** Maps a WebGPU resource label to its VRAM accounting subsystem. */
export function classifyVramSubsystem(label: string | undefined): VramSubsystem {
  if (typeof label !== 'string' || !label) return 'other';
  const s = label.toLowerCase();

  if (s.includes('shadow') || s.includes('csm')) return 'shadows';

  if (
    s.includes('hifi') ||
    s.includes('target') ||
    s.includes('scene') ||
    s.includes('tonemap') ||
    s.includes('resolve') ||
    s === 'taa' ||
    s.startsWith('taa.') ||
    s.startsWith('taa-') ||
    s.includes('.taa') ||
    s === 'post' ||
    s.startsWith('post.') ||
    s.startsWith('post-') ||
    s.includes('.post') ||
    s === 'ssr' ||
    s.startsWith('ssr.') ||
    s.startsWith('ssr-') ||
    s.includes('.ssr') ||
    s.includes('reflection') ||
    s.includes('bloom') ||
    s.includes('waterdepth') ||
    s.includes('watersurface') ||
    s.includes('depthcopy') ||
    s.includes('history') ||
    s.includes('motion') ||
    s.includes('prepass')
  ) {
    return 'targets';
  }

  if (
    s.includes('sky') ||
    s.includes('atmo') ||
    s.includes('froxel') ||
    s.includes('cloud') ||
    s.includes('ambient') ||
    s.includes('gtao') ||
    s.includes('probe')
  ) {
    return 'atmosphere';
  }

  if (
    s.includes('surfaces') ||
    s.includes('tree') ||
    s.includes('impostor') ||
    s.includes('gltf') ||
    s.includes('asset') ||
    s.includes('atlas') ||
    s.includes('material') ||
    s.includes('canopy') ||
    s.includes('foliage')
  ) {
    return 'assets';
  }

  if (
    s.includes('terrain') ||
    s.includes('water') ||
    s.includes('groundcover') ||
    s.includes('grass') ||
    s.includes('digging') ||
    s.includes('tile') ||
    s.includes('height') ||
    s.includes('river') ||
    s.includes('waterfall')
  ) {
    return 'terrain';
  }

  return 'other';
}
