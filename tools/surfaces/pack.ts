// Surface library packer for Arcward (docs/tasks/assets-surface-library.md).
//
// Converts each curated CC0 scan into colour-free greyscale height, 2-channel OpenGL
// tangent-space normal, and roughness at 1K and 2K, writing:
//   - BC5-compressed Khronos KTX 2.0 (`bc5-rg-unorm`, ZLIB supercompressed, full mip chain)
//   - Uncompressed RGB8 PNG fallback (`normal.png` RGB=(nx,ny,nz), `hr.png` RGB=(h,r,0))
//   - `manifest.json` with colour-free statistics (mean/std height & roughness) for far blends.
//
// Usage:
//   node tools/surfaces/pack.ts --cache <dir> --out assets/surfaces [--download] [--verify]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  BC4_HR_RDO,
  BC4_NORMAL_RDO,
  type Bc4RdoOptions,
  encodeBc5Mip,
  generateNormalMipChain,
  generateScalarMipChain,
  reconstructNormalZByte,
} from './bc5.ts';
import { SURFACE_CATALOG, type SurfaceCatalogEntry } from './catalog.ts';
import { KTX_SS_ZLIB, parseKtx2, VK_FORMAT_BC5_UNORM_BLOCK, writeKtx2 } from './ktx2.ts';
import { verifyPng, writeRgbPng } from './png.ts';

/** Decimal size limits from docs/tasks/assets-surface-library.md (12 MB @ 1K, 40 MB @ 2K). */
export const BUDGET_1K_MAX_BYTES = 12_000_000;
export const BUDGET_2K_MAX_BYTES = 40_000_000;

export interface PackedFileRef {
  path: string;
  width: number;
  height: number;
  mipCount: number;
  bytes: number;
  sha256: string;
}

export interface SurfaceStats {
  meanHeight: number;
  stdHeight: number;
  meanRoughness: number;
  stdRoughness: number;
}

export interface SurfaceQuality {
  normalPsnr1kDb: number;
  normalPsnr2kDb: number;
  hrPsnr1kDb: number;
  hrPsnr2kDb: number;
}

export interface SurfaceManifestEntry {
  id: string;
  title: string;
  category: string;
  provider: string;
  assetId: string;
  sourceName: string;
  authors: readonly string[];
  licence: 'CC0-1.0';
  pageUrl: string;
  originalResolution: readonly [number, number];
  defaultTileSizeM: number;
  provinces: readonly string[];
  stats: SurfaceStats;
  quality: SurfaceQuality;
  tiers: {
    '1k': {
      bc: { normal: PackedFileRef; hr: PackedFileRef };
      fallback: { normal: PackedFileRef; hr: PackedFileRef };
    };
    '2k': {
      bc: { normal: PackedFileRef; hr: PackedFileRef };
      fallback: { normal: PackedFileRef; hr: PackedFileRef };
    };
  };
}

export interface SurfaceManifest {
  version: 1;
  licence: 'CC0-1.0';
  normalConvention: 'opengl-plus-y';
  channels: {
    normal: string;
    hr: string;
  };
  formats: {
    bc: {
      container: 'ktx2';
      vkFormat: 'VK_FORMAT_BC5_UNORM_BLOCK';
      webgpuFormat: 'bc5-rg-unorm';
      supercompression: 'zlib';
    };
    fallback: {
      container: 'png';
      colorType: 'rgb8';
      webgpuFormat: 'rgba8unorm';
      normalChannels: string;
      hrChannels: string;
    };
  };
  budgets: {
    bc1kMaxBytes: number;
    bc2kMaxBytes: number;
    fallback1kMaxBytes: number;
    fallback2kMaxBytes: number;
  };
  totals: {
    bc1kBytes: number;
    bc2kBytes: number;
    fallback1kBytes: number;
    fallback2kBytes: number;
  };
  surfaces: SurfaceManifestEntry[];
}

export interface RawSurfacePlanes {
  size: number;
  height: Uint8Array;
  roughness: Uint8Array;
  normalX: Uint8Array;
  normalY: Uint8Array;
}

export interface PackSurfaceResult {
  stats: SurfaceStats;
  quality: SurfaceQuality;
  files: {
    bc1kNormal: Uint8Array;
    bc1kHr: Uint8Array;
    bc2kNormal: Uint8Array;
    bc2kHr: Uint8Array;
    fb1kNormal: Uint8Array;
    fb1kHr: Uint8Array;
    fb2kNormal: Uint8Array;
    fb2kHr: Uint8Array;
  };
  dims: {
    bc1kNormal: number;
    bc1kHr: number;
    bc2kNormal: number;
    bc2kHr: number;
    fb1kNormal: number;
    fb1kHr: number;
    fb2kNormal: number;
    fb2kHr: number;
    mips1kNormal: number;
    mips1kHr: number;
    mips2kNormal: number;
    mips2kHr: number;
  };
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Compute mean and population standard deviation in `[0, 1]` over uint8 samples. */
export function computeChannelStats(data: Uint8Array): { mean: number; std: number } {
  if (!(data instanceof Uint8Array) || data.length === 0) return { mean: 0, std: 0 };
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    sum += (data[i] ?? 0) / 255;
  }
  const mean = sum / data.length;
  let sq = 0;
  for (let i = 0; i < data.length; i++) {
    const d = (data[i] ?? 0) / 255 - mean;
    sq += d * d;
  }
  const std = Math.sqrt(sq / data.length);
  return { mean: round4(mean), std: round4(std) };
}

function buildNormalFallbackPng(nx: Uint8Array, ny: Uint8Array, size: number): Uint8Array {
  const rgb = new Uint8Array(size * size * 3);
  for (let i = 0; i < size * size; i++) {
    const bx = nx[i] ?? 128;
    const by = ny[i] ?? 128;
    rgb[i * 3] = bx;
    rgb[i * 3 + 1] = by;
    rgb[i * 3 + 2] = reconstructNormalZByte(bx, by);
  }
  return writeRgbPng(rgb, size, size);
}

function buildHrFallbackPng(h: Uint8Array, r: Uint8Array, size: number): Uint8Array {
  const rgb = new Uint8Array(size * size * 3);
  for (let i = 0; i < size * size; i++) {
    rgb[i * 3] = h[i] ?? 0;
    rgb[i * 3 + 1] = r[i] ?? 0;
    rgb[i * 3 + 2] = 0;
  }
  return writeRgbPng(rgb, size, size);
}

/**
 * Pure in-memory surface packer (deterministic, zero I/O).
 * Given a `size x size` surface (e.g. `2048` for production or `64` for fast tests):
 * - 2K BC5 KTX2: normal at `size` (`2048`), height+roughness at `size / 2` (`1024`), full mip chains
 * - 1K BC5 KTX2: normal at `size / 2` (`1024`), height+roughness at `size / 4` (`512`), full mip chains
 * - 2K PNG fallback: normal at `size / 2` (`1024`), height+roughness at `size / 4` (`512`)
 * - 1K PNG fallback: normal at `size / 4` (`512`), height+roughness at `size / 8` (`256`)
 *
 * Pairing full-resolution tangent-space normals with half-resolution height/roughness matches
 * standard PBR terrain pipelines (micro-silhouette lighting comes from the normal map while
 * height-blend weights and roughness are smooth) and keeps both BC5 and fallback tiers well
 * within the 12 MB (1K) and 40 MB (2K) download budgets.
 */
export function packSurfacePlanes(
  id: string,
  planes: RawSurfacePlanes,
  normalRdo: Bc4RdoOptions = BC4_NORMAL_RDO,
  hrRdo: Bc4RdoOptions = BC4_HR_RDO,
): PackSurfaceResult {
  if (typeof id !== 'string' || id.length === 0 || id.includes('\0')) {
    throw new RangeError('packSurfacePlanes: id must be a non-empty string without NUL bytes');
  }
  if (!planes || typeof planes !== 'object') {
    throw new TypeError(`packSurfacePlanes(${id}): planes must be an object`);
  }
  const { size } = planes;
  if (!Number.isSafeInteger(size) || size < 8 || size > 65_536 || (size & (size - 1)) !== 0) {
    throw new RangeError(`packSurfacePlanes(${id}): size (${size}) must be a power of two >= 8`);
  }
  const expectedPixels = size * size;
  for (const [label, buf] of [
    ['height', planes.height],
    ['roughness', planes.roughness],
    ['normalX', planes.normalX],
    ['normalY', planes.normalY],
  ] as const) {
    if (!(buf instanceof Uint8Array) || buf.byteLength < expectedPixels) {
      throw new RangeError(
        `packSurfacePlanes(${id}): ${label} plane needs >= ${expectedPixels} bytes`,
      );
    }
  }

  const hStats = computeChannelStats(planes.height);
  const rStats = computeChannelStats(planes.roughness);

  const normalMips = generateNormalMipChain(planes.normalX, planes.normalY, size);
  const heightMips = generateScalarMipChain(planes.height, size);
  const roughMips = generateScalarMipChain(planes.roughness, size);

  const encNormalMips = normalMips.map((m) =>
    encodeBc5Mip(m.nx, m.ny, m.width, m.height, normalRdo),
  );
  // Height + roughness start at mip 1 (half normal resolution: 1024 at 2K, 512 at 1K).
  const encHrMips = heightMips.slice(1).map((hm, idx) => {
    const rm = roughMips[idx + 1] as { width: number; height: number; data: Uint8Array };
    return encodeBc5Mip(hm.data, rm.data, hm.width, hm.height, hrRdo);
  });

  const mips2kNormal = encNormalMips.map((m) => m.bytes);
  const mips1kNormal = encNormalMips.slice(1).map((m) => m.bytes);
  const mips2kHr = encHrMips.map((m) => m.bytes);
  const mips1kHr = encHrMips.slice(1).map((m) => m.bytes);

  const bc2kNormalDim = size;
  const bc1kNormalDim = size >> 1;
  const bc2kHrDim = size >> 1;
  const bc1kHrDim = size >> 2;
  const fb2kNormalDim = size >> 1;
  const fb1kNormalDim = size >> 2;
  const fb2kHrDim = size >> 2;
  const fb1kHrDim = Math.max(1, size >> 3);

  const bc2kNormal = writeKtx2({
    width: bc2kNormalDim,
    height: bc2kNormalDim,
    vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
    levels: mips2kNormal,
    supercompression: KTX_SS_ZLIB,
    metadata: { ArcwardSurfaceId: id, ArcwardChannels: 'normal.xy' },
  });
  const bc1kNormal = writeKtx2({
    width: bc1kNormalDim,
    height: bc1kNormalDim,
    vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
    levels: mips1kNormal,
    supercompression: KTX_SS_ZLIB,
    metadata: { ArcwardSurfaceId: id, ArcwardChannels: 'normal.xy' },
  });
  const bc2kHr = writeKtx2({
    width: bc2kHrDim,
    height: bc2kHrDim,
    vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
    levels: mips2kHr,
    supercompression: KTX_SS_ZLIB,
    metadata: { ArcwardSurfaceId: id, ArcwardChannels: 'height,roughness' },
  });
  const bc1kHr = writeKtx2({
    width: bc1kHrDim,
    height: bc1kHrDim,
    vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
    levels: mips1kHr,
    supercompression: KTX_SS_ZLIB,
    metadata: { ArcwardSurfaceId: id, ArcwardChannels: 'height,roughness' },
  });

  const fb2kNorMip = normalMips[1] as { width: number; nx: Uint8Array; ny: Uint8Array };
  const fb1kNorMip = normalMips[2] as { width: number; nx: Uint8Array; ny: Uint8Array };
  const fb2kHMip = heightMips[2] as { width: number; data: Uint8Array };
  const fb2kRMip = roughMips[2] as { width: number; data: Uint8Array };
  const fb1kHrIdx = Math.min(3, heightMips.length - 1);
  const fb1kHMip = heightMips[fb1kHrIdx] as { width: number; data: Uint8Array };
  const fb1kRMip = roughMips[fb1kHrIdx] as { width: number; data: Uint8Array };

  const fb2kNormal = buildNormalFallbackPng(fb2kNorMip.nx, fb2kNorMip.ny, fb2kNorMip.width);
  const fb1kNormal = buildNormalFallbackPng(fb1kNorMip.nx, fb1kNorMip.ny, fb1kNorMip.width);
  const fb2kHr = buildHrFallbackPng(fb2kHMip.data, fb2kRMip.data, fb2kHMip.width);
  const fb1kHr = buildHrFallbackPng(fb1kHMip.data, fb1kRMip.data, fb1kHMip.width);

  const n2k = encNormalMips[0] as { psnrR: number; psnrG: number };
  const n1k = encNormalMips[1] as { psnrR: number; psnrG: number };
  const h2k = encHrMips[0] as { psnrR: number; psnrG: number };
  const h1k = encHrMips[1] as { psnrR: number; psnrG: number };

  return {
    stats: {
      meanHeight: hStats.mean,
      stdHeight: hStats.std,
      meanRoughness: rStats.mean,
      stdRoughness: rStats.std,
    },
    quality: {
      normalPsnr2kDb: round2((n2k.psnrR + n2k.psnrG) * 0.5),
      normalPsnr1kDb: round2((n1k.psnrR + n1k.psnrG) * 0.5),
      hrPsnr2kDb: round2((h2k.psnrR + h2k.psnrG) * 0.5),
      hrPsnr1kDb: round2((h1k.psnrR + h1k.psnrG) * 0.5),
    },
    files: {
      bc1kNormal,
      bc1kHr,
      bc2kNormal,
      bc2kHr,
      fb1kNormal,
      fb1kHr,
      fb2kNormal,
      fb2kHr,
    },
    dims: {
      bc1kNormal: bc1kNormalDim,
      bc1kHr: bc1kHrDim,
      bc2kNormal: bc2kNormalDim,
      bc2kHr: bc2kHrDim,
      fb1kNormal: fb1kNormalDim,
      fb1kHr: fb1kHrDim,
      fb2kNormal: fb2kNormalDim,
      fb2kHr: fb2kHrDim,
      mips1kNormal: mips1kNormal.length,
      mips1kHr: mips1kHr.length,
      mips2kNormal: mips2kNormal.length,
      mips2kHr: mips2kHr.length,
    },
  };
}

function decodeGrayViaFfmpeg(filePath: string, size: number): Uint8Array {
  const buf = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      filePath,
      '-vf',
      `scale=${size}:${size}:flags=area`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      '-',
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  if (buf.byteLength !== size * size) {
    throw new Error(`ffmpeg gray decode failed for ${filePath}: got ${buf.byteLength} bytes`);
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function decodeNormalRGViaFfmpeg(
  filePath: string,
  size: number,
): { nx: Uint8Array; ny: Uint8Array } {
  const rgb = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      filePath,
      '-vf',
      `scale=${size}:${size}:flags=area`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-',
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  const total = size * size;
  if (rgb.byteLength !== total * 3) {
    throw new Error(`ffmpeg rgb24 decode failed for ${filePath}: got ${rgb.byteLength} bytes`);
  }
  const nx = new Uint8Array(total);
  const ny = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    nx[i] = rgb[i * 3] ?? 128;
    ny[i] = rgb[i * 3 + 1] ?? 128;
  }
  return { nx, ny };
}

function resolveCachedSourcePaths(
  cacheDir: string,
  entry: SurfaceCatalogEntry,
): { dir: string; heightPath: string; normalPath: string; roughnessPath: string } {
  const dir = join(cacheDir, entry.id);
  if (entry.source.kind === 'polyhaven') {
    return {
      dir,
      heightPath: join(dir, 'disp.png'),
      normalPath: join(dir, 'nor.png'),
      roughnessPath: join(dir, 'rough.png'),
    };
  }
  return {
    dir,
    heightPath: join(dir, entry.source.heightFile),
    normalPath: join(dir, entry.source.normalFile),
    roughnessPath: join(dir, entry.source.roughnessFile),
  };
}

function md5Hex(bytes: Uint8Array): string {
  return createHash('md5').update(bytes).digest('hex');
}

function assertFileDigest(
  filePath: string,
  expected: string,
  algo: 'md5' | 'sha256',
  label: string,
): void {
  const bytes = new Uint8Array(readFileSync(filePath));
  const actual = algo === 'md5' ? md5Hex(bytes) : sha256Hex(bytes);
  const tag = algo === 'md5' ? 'MD5' : 'SHA-256';
  if (actual !== expected) {
    throw new Error(
      `${tag} mismatch for ${label} (${filePath}): got ${actual}, expected ${expected}`,
    );
  }
}

/** Validate all three cached input maps for `entry` against their pinned catalog digests. */
export function verifyCachedSourceInputs(cacheDir: string, entry: SurfaceCatalogEntry): void {
  const paths = resolveCachedSourcePaths(cacheDir, entry);
  for (const p of [paths.heightPath, paths.normalPath, paths.roughnessPath]) {
    if (!existsSync(p)) {
      throw new Error(
        `Missing cached source ${p} for surface "${entry.id}". Re-run with --download.`,
      );
    }
  }
  if (entry.source.kind === 'polyhaven') {
    assertFileDigest(paths.heightPath, entry.source.heightMd5, 'md5', `${entry.id} height`);
    assertFileDigest(paths.normalPath, entry.source.normalMd5, 'md5', `${entry.id} normal`);
    assertFileDigest(
      paths.roughnessPath,
      entry.source.roughnessMd5,
      'md5',
      `${entry.id} roughness`,
    );
  } else {
    assertFileDigest(paths.heightPath, entry.source.heightSha256, 'sha256', `${entry.id} height`);
    assertFileDigest(paths.normalPath, entry.source.normalSha256, 'sha256', `${entry.id} normal`);
    assertFileDigest(
      paths.roughnessPath,
      entry.source.roughnessSha256,
      'sha256',
      `${entry.id} roughness`,
    );
  }
}

async function ensureSourceDownloaded(cacheDir: string, entry: SurfaceCatalogEntry): Promise<void> {
  const paths = resolveCachedSourcePaths(cacheDir, entry);
  if (
    existsSync(paths.heightPath) &&
    existsSync(paths.normalPath) &&
    existsSync(paths.roughnessPath)
  ) {
    verifyCachedSourceInputs(cacheDir, entry);
    return;
  }
  mkdirSync(paths.dir, { recursive: true });

  if (entry.source.kind === 'polyhaven') {
    const jobs: readonly [string, string, string][] = [
      [entry.source.heightUrl, paths.heightPath, entry.source.heightMd5],
      [entry.source.normalUrl, paths.normalPath, entry.source.normalMd5],
      [entry.source.roughnessUrl, paths.roughnessPath, entry.source.roughnessMd5],
    ];
    for (const [url, dest, expectedMd5] of jobs) {
      if (existsSync(dest)) {
        assertFileDigest(dest, expectedMd5, 'md5', url);
        continue;
      }
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      const md5 = md5Hex(buf);
      if (md5 !== expectedMd5) {
        throw new Error(`MD5 mismatch for ${url}: got ${md5}, expected ${expectedMd5}`);
      }
      writeFileSync(dest, buf);
    }
  } else {
    const zipPath = join(paths.dir, 'source.zip');
    if (existsSync(zipPath)) {
      assertFileDigest(zipPath, entry.source.zipSha256, 'sha256', entry.source.zipUrl);
    } else {
      const res = await fetch(entry.source.zipUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${entry.source.zipUrl}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      const hash = sha256Hex(buf);
      if (hash !== entry.source.zipSha256) {
        throw new Error(
          `SHA-256 mismatch for ${entry.source.zipUrl}: got ${hash}, expected ${entry.source.zipSha256}`,
        );
      }
      writeFileSync(zipPath, buf);
    }
    execFileSync('unzip', ['-o', '-q', zipPath, '-d', paths.dir]);
    verifyCachedSourceInputs(cacheDir, entry);
  }
}

function writeAndRef(
  outDir: string,
  relPath: string,
  bytes: Uint8Array,
  width: number,
  height: number,
  mipCount: number,
): PackedFileRef {
  const full = join(outDir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, bytes);
  return {
    path: relPath,
    width,
    height,
    mipCount,
    bytes: bytes.byteLength,
    sha256: sha256Hex(bytes),
  };
}

/** Pack every surface in `SURFACE_CATALOG` into `outDir` and write `manifest.json`. */
export async function packLibrary(opts: {
  cacheDir: string;
  outDir: string;
  download: boolean;
  size?: number;
}): Promise<SurfaceManifest> {
  const size = opts.size ?? 2048;
  const entries: SurfaceManifestEntry[] = [];
  let bc1kBytes = 0;
  let bc2kBytes = 0;
  let fallback1kBytes = 0;
  let fallback2kBytes = 0;

  for (const item of SURFACE_CATALOG) {
    if (opts.download) {
      await ensureSourceDownloaded(opts.cacheDir, item);
    } else {
      verifyCachedSourceInputs(opts.cacheDir, item);
    }
    const paths = resolveCachedSourcePaths(opts.cacheDir, item);

    const height = decodeGrayViaFfmpeg(paths.heightPath, size);
    const roughness = decodeGrayViaFfmpeg(paths.roughnessPath, size);
    const { nx, ny } = decodeNormalRGViaFfmpeg(paths.normalPath, size);
    const packed = packSurfacePlanes(item.id, {
      size,
      height,
      roughness,
      normalX: nx,
      normalY: ny,
    });

    const bc1kNormalRef = writeAndRef(
      opts.outDir,
      `1k/bc/${item.id}.normal.ktx2`,
      packed.files.bc1kNormal,
      packed.dims.bc1kNormal,
      packed.dims.bc1kNormal,
      packed.dims.mips1kNormal,
    );
    const bc1kHrRef = writeAndRef(
      opts.outDir,
      `1k/bc/${item.id}.hr.ktx2`,
      packed.files.bc1kHr,
      packed.dims.bc1kHr,
      packed.dims.bc1kHr,
      packed.dims.mips1kHr,
    );
    const bc2kNormalRef = writeAndRef(
      opts.outDir,
      `2k/bc/${item.id}.normal.ktx2`,
      packed.files.bc2kNormal,
      packed.dims.bc2kNormal,
      packed.dims.bc2kNormal,
      packed.dims.mips2kNormal,
    );
    const bc2kHrRef = writeAndRef(
      opts.outDir,
      `2k/bc/${item.id}.hr.ktx2`,
      packed.files.bc2kHr,
      packed.dims.bc2kHr,
      packed.dims.bc2kHr,
      packed.dims.mips2kHr,
    );
    const fb1kNormalRef = writeAndRef(
      opts.outDir,
      `1k/fallback/${item.id}.normal.png`,
      packed.files.fb1kNormal,
      packed.dims.fb1kNormal,
      packed.dims.fb1kNormal,
      1,
    );
    const fb1kHrRef = writeAndRef(
      opts.outDir,
      `1k/fallback/${item.id}.hr.png`,
      packed.files.fb1kHr,
      packed.dims.fb1kHr,
      packed.dims.fb1kHr,
      1,
    );
    const fb2kNormalRef = writeAndRef(
      opts.outDir,
      `2k/fallback/${item.id}.normal.png`,
      packed.files.fb2kNormal,
      packed.dims.fb2kNormal,
      packed.dims.fb2kNormal,
      1,
    );
    const fb2kHrRef = writeAndRef(
      opts.outDir,
      `2k/fallback/${item.id}.hr.png`,
      packed.files.fb2kHr,
      packed.dims.fb2kHr,
      packed.dims.fb2kHr,
      1,
    );

    bc1kBytes += bc1kNormalRef.bytes + bc1kHrRef.bytes;
    bc2kBytes += bc2kNormalRef.bytes + bc2kHrRef.bytes;
    fallback1kBytes += fb1kNormalRef.bytes + fb1kHrRef.bytes;
    fallback2kBytes += fb2kNormalRef.bytes + fb2kHrRef.bytes;

    console.log(
      `[pack] ${item.id.padEnd(14)} 1K-BC=${((bc1kNormalRef.bytes + bc1kHrRef.bytes) / 1024).toFixed(0).padStart(4)} KB | 2K-BC=${((bc2kNormalRef.bytes + bc2kHrRef.bytes) / 1024).toFixed(0).padStart(4)} KB | 1K-FB=${((fb1kNormalRef.bytes + fb1kHrRef.bytes) / 1024).toFixed(0).padStart(4)} KB | 2K-FB=${((fb2kNormalRef.bytes + fb2kHrRef.bytes) / 1024).toFixed(0).padStart(4)} KB | meanH=${packed.stats.meanHeight.toFixed(3)} meanR=${packed.stats.meanRoughness.toFixed(3)} | PSNR(N=${packed.quality.normalPsnr2kDb.toFixed(1)},HR=${packed.quality.hrPsnr2kDb.toFixed(1)})dB`,
    );

    entries.push({
      id: item.id,
      title: item.title,
      category: item.category,
      provider: item.provider,
      assetId: item.assetId,
      sourceName: item.sourceName,
      authors: item.authors,
      licence: item.licence,
      pageUrl: item.pageUrl,
      originalResolution: item.originalResolution,
      defaultTileSizeM: item.defaultTileSizeM,
      provinces: item.provinces,
      stats: packed.stats,
      quality: packed.quality,
      tiers: {
        '1k': {
          bc: { normal: bc1kNormalRef, hr: bc1kHrRef },
          fallback: { normal: fb1kNormalRef, hr: fb1kHrRef },
        },
        '2k': {
          bc: { normal: bc2kNormalRef, hr: bc2kHrRef },
          fallback: { normal: fb2kNormalRef, hr: fb2kHrRef },
        },
      },
    });
  }

  const manifest: SurfaceManifest = {
    version: 1,
    licence: 'CC0-1.0',
    normalConvention: 'opengl-plus-y',
    channels: {
      normal:
        'RG = tangent-space normal (nx, ny) mapped [-1, 1] -> [0, 1]; nz = sqrt(max(0, 1 - nx*nx - ny*ny))',
      hr: 'R = linear height [0, 1], G = linear roughness [0, 1]',
    },
    formats: {
      bc: {
        container: 'ktx2',
        vkFormat: 'VK_FORMAT_BC5_UNORM_BLOCK',
        webgpuFormat: 'bc5-rg-unorm',
        supercompression: 'zlib',
      },
      fallback: {
        container: 'png',
        colorType: 'rgb8',
        webgpuFormat: 'rgba8unorm',
        normalChannels: 'RGB = (nx, ny, nz)',
        hrChannels: 'RGB = (height, roughness, 0)',
      },
    },
    budgets: {
      bc1kMaxBytes: BUDGET_1K_MAX_BYTES,
      bc2kMaxBytes: BUDGET_2K_MAX_BYTES,
      fallback1kMaxBytes: BUDGET_1K_MAX_BYTES,
      fallback2kMaxBytes: BUDGET_2K_MAX_BYTES,
    },
    totals: {
      bc1kBytes,
      bc2kBytes,
      fallback1kBytes,
      fallback2kBytes,
    },
    surfaces: entries,
  };

  mkdirSync(opts.outDir, { recursive: true });
  writeFileSync(join(opts.outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(
    `[pack] TOTALS: 1K-BC=${(bc1kBytes / 1e6).toFixed(2)} MB (limit 12.00 MB) | 2K-BC=${(bc2kBytes / 1e6).toFixed(2)} MB (limit 40.00 MB) | 1K-FB=${(fallback1kBytes / 1e6).toFixed(2)} MB | 2K-FB=${(fallback2kBytes / 1e6).toFixed(2)} MB`,
  );

  return manifest;
}

function resolveContainedPath(rootDir: string, relPath: unknown): string | null {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.includes('\0')) return null;
  if (isAbsolute(relPath)) return null;
  const resolvedRoot = resolve(rootDir);
  const full = resolve(resolvedRoot, relPath);
  const rel = relative(resolvedRoot, full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  return full;
}

/** Verify every committed output file referenced by `manifest.json` on disk. */
export function verifyPackedLibrary(outDir: string): string[] {
  if (typeof outDir !== 'string' || outDir.trim() === '') {
    return ['Invalid output directory'];
  }
  const errors: string[] = [];
  const manifestPath = join(outDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    return [`Missing manifest: ${manifestPath}`];
  }
  let manifest: SurfaceManifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as SurfaceManifest;
  } catch (err) {
    return [
      `Invalid manifest JSON (${manifestPath}): ${err instanceof Error ? err.message : String(err)}`,
    ];
  }
  if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.surfaces)) {
    return [`Invalid manifest structure (${manifestPath}): missing surfaces array`];
  }
  const expectedIds = new Set(SURFACE_CATALOG.map((c) => c.id));
  const seenIds = new Set<string>();
  if (manifest.surfaces.length !== SURFACE_CATALOG.length) {
    errors.push(
      `Expected ${SURFACE_CATALOG.length} surfaces in manifest, found ${manifest.surfaces.length}`,
    );
  }

  let bc1kSum = 0;
  let bc2kSum = 0;
  let fb1kSum = 0;
  let fb2kSum = 0;

  for (const s of manifest.surfaces) {
    if (!s || typeof s !== 'object' || typeof s.id !== 'string') {
      errors.push('Invalid surface entry in manifest');
      continue;
    }
    if (seenIds.has(s.id)) errors.push(`Duplicate surface id in manifest: ${s.id}`);
    seenIds.add(s.id);
    if (!expectedIds.has(s.id)) errors.push(`Unexpected surface id in manifest: ${s.id}`);
    if (s.licence !== 'CC0-1.0') {
      errors.push(`${s.id}: non-CC0 licence ${s.licence}`);
    }
    const bcRefs: readonly [PackedFileRef | undefined, '1k' | '2k', string][] = [
      [s.tiers?.['1k']?.bc?.normal, '1k', '1k.bc.normal'],
      [s.tiers?.['1k']?.bc?.hr, '1k', '1k.bc.hr'],
      [s.tiers?.['2k']?.bc?.normal, '2k', '2k.bc.normal'],
      [s.tiers?.['2k']?.bc?.hr, '2k', '2k.bc.hr'],
    ];
    for (const [ref, tier, slot] of bcRefs) {
      if (!ref || typeof ref !== 'object') {
        errors.push(`${s.id}: missing manifest ref ${slot}`);
        continue;
      }
      const full = resolveContainedPath(outDir, ref.path);
      if (!full) {
        errors.push(`${s.id}: unsafe or invalid path for ${slot}: ${String(ref.path)}`);
        continue;
      }
      if (!existsSync(full)) {
        errors.push(`Missing file: ${ref.path}`);
        continue;
      }
      const bytes = new Uint8Array(readFileSync(full));
      if (bytes.byteLength !== ref.bytes) {
        errors.push(`${ref.path}: size ${bytes.byteLength} != manifest ${ref.bytes}`);
      }
      const hash = sha256Hex(bytes);
      if (hash !== ref.sha256) {
        errors.push(`${ref.path}: sha256 mismatch`);
      }
      let parsed: ReturnType<typeof parseKtx2>;
      try {
        parsed = parseKtx2(bytes);
      } catch (err) {
        errors.push(
          `${ref.path}: invalid KTX2 (${err instanceof Error ? err.message : String(err)})`,
        );
        continue;
      }
      if (parsed.vkFormat !== VK_FORMAT_BC5_UNORM_BLOCK) {
        errors.push(`${ref.path}: vkFormat ${parsed.vkFormat} != BC5`);
      }
      if (parsed.pixelWidth !== ref.width || parsed.pixelHeight !== ref.height) {
        errors.push(`${ref.path}: dims ${parsed.pixelWidth}x${parsed.pixelHeight} != manifest`);
      }
      if (parsed.levelCount !== ref.mipCount) {
        errors.push(`${ref.path}: mipCount ${parsed.levelCount} != manifest ${ref.mipCount}`);
      }
      if (parsed.supercompressionScheme === KTX_SS_ZLIB) {
        for (let i = 1; i < parsed.levels.length; i++) {
          const smaller = parsed.levels[i];
          const larger = parsed.levels[i - 1];
          if (smaller && larger && larger.byteOffset !== smaller.byteOffset + smaller.byteLength) {
            errors.push(`${ref.path}: non-contiguous ZLIB mip levels ${i} -> ${i - 1}`);
          }
        }
      }
      if (tier === '1k') bc1kSum += bytes.byteLength;
      else bc2kSum += bytes.byteLength;
    }

    const fbRefs: readonly [PackedFileRef | undefined, '1k' | '2k', string][] = [
      [s.tiers?.['1k']?.fallback?.normal, '1k', '1k.fallback.normal'],
      [s.tiers?.['1k']?.fallback?.hr, '1k', '1k.fallback.hr'],
      [s.tiers?.['2k']?.fallback?.normal, '2k', '2k.fallback.normal'],
      [s.tiers?.['2k']?.fallback?.hr, '2k', '2k.fallback.hr'],
    ];
    for (const [ref, tier, slot] of fbRefs) {
      if (!ref || typeof ref !== 'object') {
        errors.push(`${s.id}: missing manifest ref ${slot}`);
        continue;
      }
      const full = resolveContainedPath(outDir, ref.path);
      if (!full) {
        errors.push(`${s.id}: unsafe or invalid path for ${slot}: ${String(ref.path)}`);
        continue;
      }
      if (!existsSync(full)) {
        errors.push(`Missing file: ${ref.path}`);
        continue;
      }
      const bytes = new Uint8Array(readFileSync(full));
      if (bytes.byteLength !== ref.bytes) {
        errors.push(`${ref.path}: size ${bytes.byteLength} != manifest ${ref.bytes}`);
      }
      const hash = sha256Hex(bytes);
      if (hash !== ref.sha256) {
        errors.push(`${ref.path}: sha256 mismatch`);
      }
      let hdr: ReturnType<typeof verifyPng>;
      try {
        hdr = verifyPng(bytes);
      } catch (err) {
        errors.push(
          `${ref.path}: invalid PNG (${err instanceof Error ? err.message : String(err)})`,
        );
        continue;
      }
      if (hdr.width !== ref.width || hdr.height !== ref.height || hdr.colorType !== 2) {
        errors.push(
          `${ref.path}: PNG header mismatch (${hdr.width}x${hdr.height}, ct=${hdr.colorType})`,
        );
      }
      if (tier === '1k') fb1kSum += bytes.byteLength;
      else fb2kSum += bytes.byteLength;
    }
  }

  if (!manifest.totals || typeof manifest.totals !== 'object') {
    errors.push('Invalid manifest: missing totals');
  } else {
    if (bc1kSum !== manifest.totals.bc1kBytes) errors.push('totals.bc1kBytes mismatch');
    if (bc2kSum !== manifest.totals.bc2kBytes) errors.push('totals.bc2kBytes mismatch');
    if (fb1kSum !== manifest.totals.fallback1kBytes) errors.push('totals.fallback1kBytes mismatch');
    if (fb2kSum !== manifest.totals.fallback2kBytes) errors.push('totals.fallback2kBytes mismatch');
  }

  if (bc1kSum >= BUDGET_1K_MAX_BYTES) {
    errors.push(`1K BC total ${bc1kSum} bytes exceeds 12 MB budget (${BUDGET_1K_MAX_BYTES})`);
  }
  if (bc2kSum >= BUDGET_2K_MAX_BYTES) {
    errors.push(`2K BC total ${bc2kSum} bytes exceeds 40 MB budget (${BUDGET_2K_MAX_BYTES})`);
  }
  if (fb1kSum >= BUDGET_1K_MAX_BYTES) {
    errors.push(`1K fallback total ${fb1kSum} bytes exceeds 12 MB budget (${BUDGET_1K_MAX_BYTES})`);
  }
  if (fb2kSum >= BUDGET_2K_MAX_BYTES) {
    errors.push(`2K fallback total ${fb2kSum} bytes exceeds 40 MB budget (${BUDGET_2K_MAX_BYTES})`);
  }

  return errors;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const repoRoot = resolve(import.meta.dirname, '../..');
  const flagVal = (name: string, fallback: string): string => {
    const idx = args.indexOf(name);
    return idx >= 0 && args[idx + 1] ? (args[idx + 1] as string) : fallback;
  };
  const cacheDir = resolve(flagVal('--cache', join(repoRoot, '.cache/surfaces')));
  const outDir = resolve(flagVal('--out', join(repoRoot, 'assets/surfaces')));
  const download = args.includes('--download');
  const verifyOnly = args.includes('--verify');

  if (verifyOnly) {
    const errs = verifyPackedLibrary(outDir);
    if (errs.length > 0) {
      console.error(`verify failed (${errs.length}):`);
      for (const e of errs) console.error(`  ${e}`);
      process.exit(1);
    }
    console.log(
      `verify passed: all ${SURFACE_CATALOG.length} CC0 surfaces valid and within budgets.`,
    );
  } else {
    await packLibrary({ cacheDir, outDir, download });
    const errs = verifyPackedLibrary(outDir);
    if (errs.length > 0) {
      console.error(`post-pack verification failed (${errs.length}):`);
      for (const e of errs) console.error(`  ${e}`);
      process.exit(1);
    }
    console.log('pack + verify complete.');
  }
}
