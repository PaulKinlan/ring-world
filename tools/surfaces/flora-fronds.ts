// Offline Nano Banana 3 -> colour-free alien flora frond alpha-relief BC5 KTX2 + PNG packer
// (Design 71 §3.3 & Design 72 §4.3, Wave 40 Pillar 2B #5677; zero external npm dependencies).
// Emits per frond card: `<id>.normal.ktx2` + `<id>.at.ktx2` (`512x512` BC5 ZLIB, 10 mips),
// `<id>.normal.png` + `<id>.at.png` (`256x256` RGB8 fallbacks), Rule 5 `prompt.json` + `SOURCE.md`,
// and `assets/flora/fronds/manifest.json` (`<= 1.20 MB` combined across all 4 cards).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  BC4_HR_RDO,
  BC4_NORMAL_RDO,
  encodeBc5Mip,
  generateNormalMipChain,
  generateScalarMipChain,
  reconstructNormalZByte,
} from './bc5.ts';
import {
  FROND_BC5_SIZE,
  FROND_CARD_CATALOG,
  FROND_FALLBACK_SIZE,
  type FrondCardId,
  type FrondManifest,
  type FrondManifestEntry,
  frondSha256Hex,
  type PackedFrondCard,
  writeFrondCardArtifacts,
  writeFrondManifest,
} from './flora-fronds-catalog.ts';
import { decodeRgb24ViaFfmpeg, stripColorToLinearLuminance } from './from-height.ts';
import { KTX_SS_ZLIB, VK_FORMAT_BC5_UNORM_BLOCK, writeKtx2 } from './ktx2.ts';
import { writeRgbPng } from './png.ts';

export interface PackFrondCardOptions {
  readonly id: FrondCardId;
  readonly size?: number;
  readonly fallbackSize?: number;
  readonly normalStrength?: number;
  readonly alphaThreshold?: number;
  readonly sdfRadiusPx?: number;
  readonly transmissionBase?: number;
}

export interface FrondCardPlanes {
  readonly size: number;
  readonly normalX: Uint8Array;
  readonly normalY: Uint8Array;
  readonly sdfAlpha: Uint8Array;
  readonly transmission: Uint8Array;
  readonly coverageFraction: number;
  readonly meanTransmission: number;
}

const INF_DIST = 1e20;
const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));
const round4 = (x: number): number => Math.round(x * 10_000) / 10_000 || 0;

function assertPow2(n: number, label: string, min = 16): void {
  if (!Number.isSafeInteger(n) || n < min || n > 4096 || (n & (n - 1)) !== 0) {
    throw new RangeError(`${label}: expected power-of-two dimension in [${min}, 4096], got ${n}`);
  }
}

/** Exact O(n) 1D squared Euclidean distance transform (Felzenszwalb-Huttenlocher parabola envelope). */
function edt1d(
  f: Float64Array,
  n: number,
  v: Int32Array,
  z: Float64Array,
  out: Float64Array,
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -INF_DIST;
  z[1] = INF_DIST;
  for (let q = 1; q < n; q++) {
    let s = 0;
    while (k >= 0) {
      const vk = v[k] ?? 0;
      s = ((f[q] ?? INF_DIST) + q * q - ((f[vk] ?? INF_DIST) + vk * vk)) / (2 * q - 2 * vk);
      if (s <= (z[k] ?? -INF_DIST)) k--;
      else break;
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF_DIST;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while ((z[k + 1] ?? INF_DIST) < q) k++;
    const vk = v[k] ?? 0;
    const d = q - vk;
    out[q] = d * d + (f[vk] ?? INF_DIST);
  }
}

/** Exact O(N^2) 2D Euclidean distance transform from binary seed mask (`seed[i] === 1` => dist 0). */
function computeEdt2d(seed: Uint8Array, size: number): Float32Array {
  const n = size * size;
  const grid = new Float64Array(n);
  for (let i = 0; i < n; i++) grid[i] = seed[i] ? 0 : INF_DIST;
  const v = new Int32Array(size);
  const z = new Float64Array(size + 1);
  const line = new Float64Array(size);
  const res = new Float64Array(size);
  for (let x = 0; x < size; x++) {
    for (let y = 0; y < size; y++) line[y] = grid[y * size + x] ?? INF_DIST;
    edt1d(line, size, v, z, res);
    for (let y = 0; y < size; y++) grid[y * size + x] = res[y] ?? INF_DIST;
  }
  const out = new Float32Array(n);
  for (let y = 0; y < size; y++) {
    const off = y * size;
    for (let x = 0; x < size; x++) line[x] = grid[off + x] ?? INF_DIST;
    edt1d(line, size, v, z, res);
    for (let x = 0; x < size; x++) out[off + x] = Math.sqrt(Math.max(0, res[x] ?? 0));
  }
  return out;
}

function downsample2xRgbPlanes(
  r: Uint8Array,
  g: Uint8Array,
  b: Uint8Array,
  size: number,
  targetSize: number,
): Uint8Array {
  let curR = r;
  let curG = g;
  let curB = b;
  let w = size;
  while (w > targetSize) {
    const nw = w >> 1;
    const nr = new Uint8Array(nw * nw);
    const ng = new Uint8Array(nw * nw);
    const nb = new Uint8Array(nw * nw);
    for (let y = 0; y < nw; y++) {
      for (let x = 0; x < nw; x++) {
        const i00 = y * 2 * w + x * 2;
        const i01 = i00 + w;
        const di = y * nw + x;
        nr[di] =
          ((curR[i00] ?? 0) + (curR[i00 + 1] ?? 0) + (curR[i01] ?? 0) + (curR[i01 + 1] ?? 0) + 2) >>
          2;
        ng[di] =
          ((curG[i00] ?? 0) + (curG[i00 + 1] ?? 0) + (curG[i01] ?? 0) + (curG[i01 + 1] ?? 0) + 2) >>
          2;
        nb[di] =
          ((curB[i00] ?? 0) + (curB[i00 + 1] ?? 0) + (curB[i01] ?? 0) + (curB[i01 + 1] ?? 0) + 2) >>
          2;
      }
    }
    curR = nr;
    curG = ng;
    curB = nb;
    w = nw;
  }
  const rgb = new Uint8Array(w * w * 3);
  for (let i = 0; i < w * w; i++) {
    rgb[i * 3] = curR[i] ?? 0;
    rgb[i * 3 + 1] = curG[i] ?? 0;
    rgb[i * 3 + 2] = curB[i] ?? 0;
  }
  return rgb;
}

function scharrGrad(
  sampleH: (x: number, y: number) => number,
  x: number,
  y: number,
  step: number,
): readonly [number, number] {
  const inv = 1 / (32 * step);
  const tl = sampleH(x - step, y - step);
  const tc = sampleH(x, y - step);
  const tr = sampleH(x + step, y - step);
  const ml = sampleH(x - step, y);
  const mr = sampleH(x + step, y);
  const bl = sampleH(x - step, y + step);
  const bc = sampleH(x, y + step);
  const br = sampleH(x + step, y + step);
  return [
    (-3 * tl + 3 * tr - 10 * ml + 10 * mr - 3 * bl + 3 * br) * inv,
    (-3 * tl - 10 * tc - 3 * tr + 3 * bl + 10 * bc + 3 * br) * inv,
  ];
}

/**
 * Extracts strictly colour-free OpenGL `+Y` vein normals, mip-stable SDF alpha cutout (`at.r`),
 * and backlit subsurface transmission thickness (`at.g`) from a neutral grey-on-black frond plate.
 */
export function deriveFrondCardPlanes(
  rgb24: Uint8Array,
  size: number,
  opts: {
    readonly normalStrength?: number;
    readonly alphaThreshold?: number;
    readonly sdfRadiusPx?: number;
    readonly transmissionBase?: number;
  } = {},
): FrondCardPlanes {
  assertPow2(size, 'deriveFrondCardPlanes', 16);
  const normalStrength = opts.normalStrength ?? 3.4;
  const alphaThresh = clamp01(opts.alphaThreshold ?? 0.08);
  const sdfRadiusPx = Math.max(2, opts.sdfRadiusPx ?? 14);
  const transBase = clamp01(opts.transmissionBase ?? 0.76);
  const lum = stripColorToLinearLuminance(rgb24, size);
  const n = size * size;

  let borderSum = 0;
  for (let i = 0; i < size; i++) {
    borderSum +=
      (lum[i] ?? 0) +
      (lum[(size - 1) * size + i] ?? 0) +
      (lum[i * size] ?? 0) +
      (lum[i * size + size - 1] ?? 0);
  }
  const bgFloor = Math.min(0.12, borderSum / (4 * size));
  let maxLum = bgFloor + 1e-4;
  for (let i = 0; i < n; i++) {
    const v = lum[i] ?? 0;
    if (v > maxLum) maxLum = v;
  }
  const invSpan = 1 / Math.max(1e-4, maxLum - bgFloor);

  const height = new Float32Array(n);
  const fgSeed = new Uint8Array(n);
  const bgSeed = new Uint8Array(n);
  let fgCount = 0;
  for (let i = 0; i < n; i++) {
    const norm = clamp01(((lum[i] ?? 0) - bgFloor) * invSpan);
    height[i] = norm;
    if (norm >= alphaThresh) {
      fgSeed[i] = 1;
      fgCount++;
    } else {
      bgSeed[i] = 1;
    }
  }

  const distToBg = computeEdt2d(bgSeed, size);
  const distToFg = computeEdt2d(fgSeed, size);
  const sdfAlpha = new Uint8Array(n);
  const transmission = new Uint8Array(n);
  let transSum = 0;
  for (let i = 0; i < n; i++) {
    const signedDist = fgSeed[i] ? (distToBg[i] ?? 0) - 0.5 : -((distToFg[i] ?? 0) - 0.5);
    sdfAlpha[i] = Math.round(clamp01(0.5 + signedDist / (2 * sdfRadiusPx)) * 255);
    if (fgSeed[i]) {
      const h = height[i] ?? 0;
      const edgeSoft = clamp01((distToBg[i] ?? 0) / 3);
      const tVal = clamp01(transBase * (1 - 0.52 * h) * (0.65 + 0.35 * edgeSoft));
      transmission[i] = Math.round(tVal * 255);
      transSum += tVal;
    }
  }

  const normalX = new Uint8Array(n);
  const normalY = new Uint8Array(n);
  const sampleH = (x: number, y: number): number => {
    const cx = Math.max(0, Math.min(size - 1, x));
    const cy = Math.max(0, Math.min(size - 1, y));
    return height[cy * size + cx] ?? 0;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (!fgSeed[i] && (distToFg[i] ?? 99) > 2.2) {
        normalX[i] = 128;
        normalY[i] = 128;
        continue;
      }
      const [gx1, gy1] = scharrGrad(sampleH, x, y, 1);
      const [gx2, gy2] = scharrGrad(sampleH, x, y, 2);
      const nx = -(gx1 * 0.65 + gx2 * 0.35) * normalStrength;
      const ny = (gy1 * 0.65 + gy2 * 0.35) * normalStrength;
      const invLen = 1 / Math.hypot(nx, ny, 1);
      normalX[i] = Math.max(0, Math.min(255, Math.round((nx * invLen * 0.5 + 0.5) * 255)));
      normalY[i] = Math.max(0, Math.min(255, Math.round((ny * invLen * 0.5 + 0.5) * 255)));
    }
  }

  return {
    size,
    normalX,
    normalY,
    sdfAlpha,
    transmission,
    coverageFraction: round4(fgCount / n),
    meanTransmission: fgCount > 0 ? round4(transSum / fgCount) : 0,
  };
}

/** Packs a colour-free frond plate into BC5 KTX2 (ZLIB, full mip chain) + RGB8 PNG fallbacks. */
export function packFrondCard(rgb24: Uint8Array, opts: PackFrondCardOptions): PackedFrondCard {
  const size = opts.size ?? FROND_BC5_SIZE;
  const fallbackSize = Math.min(size, opts.fallbackSize ?? FROND_FALLBACK_SIZE);
  assertPow2(size, 'packFrondCard.size', 16);
  assertPow2(fallbackSize, 'packFrondCard.fallbackSize', 16);

  const planes = deriveFrondCardPlanes(rgb24, size, opts);
  const normMips = generateNormalMipChain(planes.normalX, planes.normalY, size);
  const alphaMips = generateScalarMipChain(planes.sdfAlpha, size);
  const transMips = generateScalarMipChain(planes.transmission, size);

  const normLevels: Uint8Array[] = [];
  const atLevels: Uint8Array[] = [];
  let normalPsnrDb = 99.9;
  let atPsnrDb = 99.9;
  for (let m = 0; m < normMips.length; m++) {
    const nm = normMips[m];
    const am = alphaMips[m];
    const tm = transMips[m];
    if (!nm || !am || !tm) continue;
    const encN = encodeBc5Mip(nm.nx, nm.ny, nm.width, nm.height, BC4_NORMAL_RDO);
    const encAt = encodeBc5Mip(am.data, tm.data, am.width, am.height, BC4_HR_RDO);
    normLevels.push(encN.bytes);
    atLevels.push(encAt.bytes);
    if (m === 0) {
      normalPsnrDb = round4(Math.min(encN.psnrR, encN.psnrG));
      atPsnrDb = round4(Math.min(encAt.psnrR, encAt.psnrG));
    }
  }

  const normalKtx2 = writeKtx2({
    width: size,
    height: size,
    vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
    levels: normLevels,
    supercompression: KTX_SS_ZLIB,
    metadata: {
      arcwardFrondId: opts.id,
      arcwardNormalConvention: 'opengl-plus-y',
      arcwardChannels: 'normal.xy',
    },
  });
  const atKtx2 = writeKtx2({
    width: size,
    height: size,
    vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
    levels: atLevels,
    supercompression: KTX_SS_ZLIB,
    metadata: { arcwardFrondId: opts.id, arcwardChannels: 'sdfAlpha.r,transmission.g' },
  });

  const nzBase = new Uint8Array(size * size);
  const zeros = new Uint8Array(size * size);
  for (let i = 0; i < size * size; i++) {
    nzBase[i] = reconstructNormalZByte(planes.normalX[i] ?? 128, planes.normalY[i] ?? 128);
  }
  const normalPng = writeRgbPng(
    downsample2xRgbPlanes(planes.normalX, planes.normalY, nzBase, size, fallbackSize),
    fallbackSize,
    fallbackSize,
  );
  const atPng = writeRgbPng(
    downsample2xRgbPlanes(planes.sdfAlpha, planes.transmission, zeros, size, fallbackSize),
    fallbackSize,
    fallbackSize,
  );
  const totalBytes =
    normalKtx2.byteLength + atKtx2.byteLength + normalPng.byteLength + atPng.byteLength;

  return {
    id: opts.id,
    size,
    fallbackSize,
    mipCount: normLevels.length,
    normalKtx2,
    atKtx2,
    normalPng,
    atPng,
    totalBytes,
    normalPsnrDb,
    atPsnrDb,
    coverageFraction: planes.coverageFraction,
    meanTransmission: planes.meanTransmission,
  };
}

/** CLI helper: pack one or more `(id, inputPath)` plates into `outDir` and emit `manifest.json`. */
export function packFrondPlatesFromDisk(
  inputs: readonly { readonly id: FrondCardId; readonly inputPath: string }[],
  outDir: string,
  opts: { readonly generatorModel?: string; readonly generatedDate?: string } = {},
): FrondManifest {
  const entries: FrondManifestEntry[] = [];
  const model = opts.generatorModel ?? 'nano-banana-3';
  const date = opts.generatedDate ?? '2026-12-13';
  for (const item of inputs) {
    const meta = FROND_CARD_CATALOG.find((c) => c.id === item.id);
    if (!meta) throw new RangeError(`unknown frond card id: ${item.id}`);
    const sourceSha256 = frondSha256Hex(readFileSync(item.inputPath));
    const rgb24 = decodeRgb24ViaFfmpeg(item.inputPath, FROND_BC5_SIZE);
    const packed = packFrondCard(rgb24, {
      id: item.id,
      size: FROND_BC5_SIZE,
      fallbackSize: FROND_FALLBACK_SIZE,
      normalStrength: meta.normalStrength,
      alphaThreshold: meta.alphaThreshold,
      sdfRadiusPx: meta.sdfRadiusPx,
      transmissionBase: meta.transmissionBase,
    });
    entries.push(
      writeFrondCardArtifacts(outDir, packed, {
        generatorModel: model,
        generatedDate: date,
        sourceSha256,
        prompt: meta.prompt,
        targetSpecies: meta.targetSpecies,
        normalStrength: meta.normalStrength,
        alphaThreshold: meta.alphaThreshold,
        sdfRadiusPx: meta.sdfRadiusPx,
        transmissionBase: meta.transmissionBase,
      }),
    );
  }
  return writeFrondManifest(outDir, entries);
}

if (
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const args = process.argv.slice(2);
  let outDir = resolve('assets/flora/fronds');
  const pairs: { id: FrondCardId; inputPath: string }[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) outDir = resolve(args[++i] as string);
    else if (args[i] === '--card' && args[i + 1]) {
      const spec = args[++i] as string;
      const eq = spec.indexOf('=');
      if (eq > 0) {
        pairs.push({
          id: spec.slice(0, eq) as FrondCardId,
          inputPath: resolve(spec.slice(eq + 1)),
        });
      }
    }
  }
  if (pairs.length === 0) {
    console.error(
      'Usage: node tools/surfaces/flora-fronds.ts --out assets/flora/fronds --card <id>=<plate.png> [...]',
    );
    process.exit(1);
  }
  const manifest = packFrondPlatesFromDisk(pairs, outDir);
  console.log(
    `Packed ${manifest.cards.length} frond cards into ${outDir} (${manifest.totalBytes} / ${manifest.budgetMaxBytes} B)`,
  );
}
