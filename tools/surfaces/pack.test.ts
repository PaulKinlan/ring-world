// Automated tests for tools/surfaces (BC5 encoder/decoder, KTX2 writer/parser,
// PNG fallback writer/verifier, deterministic packing, and committed library verification).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';
import {
  BC4_EXACT,
  BC4_HR_RDO,
  BC4_NORMAL_RDO,
  type Bc4RdoOptions,
  decodeBc4Block,
  decodeBc5Mip,
  encodeBc4Block,
  encodeBc5Mip,
  generateNormalMipChain,
  generateScalarMipChain,
  reconstructNormalZByte,
} from './bc5.ts';
import { loadSurfaceCatalog, SURFACE_CATALOG, type SurfaceCatalogEntry } from './catalog.ts';
import { DEFAULT_ROUGHNESS_PROFILE } from './from-height.ts';
import './from-height.test.ts';
import {
  KHR_DF_MODEL_BC5,
  KTX_SS_NONE,
  KTX_SS_ZLIB,
  KTX_SS_ZSTANDARD,
  parseKtx2,
  VK_FORMAT_BC5_UNORM_BLOCK,
  writeKtx2,
} from './ktx2.ts';
import {
  BUDGET_1K_EXTENDED_MAX_BYTES,
  BUDGET_1K_MAX_BYTES,
  BUDGET_1K_PER_SURFACE_MAX_BYTES,
  BUDGET_2K_EXTENDED_MAX_BYTES,
  BUDGET_2K_MAX_BYTES,
  BUDGET_2K_PER_SURFACE_MAX_BYTES,
  computeChannelStats,
  downloadBoundedBytes,
  libraryBudgetsForCount,
  packLibrary,
  packSurfacePlanes,
  parsePackCliArgs,
  type RawSurfacePlanes,
  type SurfaceManifest,
  sha256Hex,
  verifyCachedSourceInputs,
  verifyPackedLibrary,
} from './pack.ts';
import { verifyPng, writeRgbPng } from './png.ts';

function makeSyntheticSurface(size: number): RawSurfacePlanes {
  const n = size * size;
  const height = new Uint8Array(n);
  const roughness = new Uint8Array(n);
  const normalX = new Uint8Array(n);
  const normalY = new Uint8Array(n);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const u = (x / size) * Math.PI * 2;
      const v = (y / size) * Math.PI * 2;
      const h = 0.5 + 0.35 * Math.sin(u * 3) * Math.cos(v * 2) + 0.1 * Math.sin(u * 7 + v * 5);
      const r = 0.6 + 0.25 * Math.cos(u * 2 - v * 3);
      const nx = 0.45 * Math.cos(u * 3) * Math.cos(v * 2);
      const ny = -0.35 * Math.sin(u * 3) * Math.sin(v * 2);
      height[i] = Math.max(0, Math.min(255, Math.round(h * 255)));
      roughness[i] = Math.max(0, Math.min(255, Math.round(r * 255)));
      normalX[i] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      normalY[i] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
    }
  }
  return { size, height, roughness, normalX, normalY };
}

describe('BC4/BC5 codec and mipmap generation', () => {
  it('round-trips constant and gradient BC4 blocks with high accuracy', () => {
    const flat = new Uint8Array(16).fill(173);
    const enc = new Uint8Array(8);
    const dec = new Uint8Array(16);
    const sseFlat = encodeBc4Block(flat, enc, 0, BC4_EXACT);
    assert.equal(sseFlat, 0);
    decodeBc4Block(enc, 0, dec);
    assert.deepEqual(dec, flat);

    const grad = new Uint8Array(16);
    for (let i = 0; i < 16; i++) grad[i] = 20 + i * 14;
    encodeBc4Block(grad, enc, 0, BC4_EXACT);
    decodeBc4Block(enc, 0, dec);
    for (let i = 0; i < 16; i++) {
      assert.ok(Math.abs((dec[i] ?? 0) - (grad[i] ?? 0)) <= 18, `pixel ${i} error too large`);
    }
  });

  it('encodes and decodes BC5 planes within expected PSNR bounds under exact and RDO presets', () => {
    const s = makeSyntheticSurface(64);
    const encExact = encodeBc5Mip(s.height, s.roughness, 64, 64, BC4_EXACT);
    assert.equal(encExact.bytes.byteLength, 16 * 16 * 16);
    assert.ok(encExact.psnrR >= 38, `exact height PSNR ${encExact.psnrR}`);
    assert.ok(encExact.psnrG >= 38, `exact roughness PSNR ${encExact.psnrG}`);

    const encHr = encodeBc5Mip(s.height, s.roughness, 64, 64, BC4_HR_RDO);
    assert.equal(encHr.bytes.byteLength, 16 * 16 * 16);
    // quadRmse = 8 guarantees >= 30.0 dB floor on synthetic steep waves (33-44 dB on real scans).
    assert.ok(encHr.psnrR >= 30, `RDO height PSNR ${encHr.psnrR}`);
    assert.ok(encHr.psnrG >= 30, `RDO roughness PSNR ${encHr.psnrG}`);

    const decExact = decodeBc5Mip(encExact.bytes, 64, 64);
    let maxExactDiff = 0;
    for (let i = 0; i < 64 * 64; i++) {
      maxExactDiff = Math.max(maxExactDiff, Math.abs((decExact.r[i] ?? 0) - (s.height[i] ?? 0)));
    }
    assert.ok(maxExactDiff <= 12, `unexpected exact max height diff ${maxExactDiff}`);

    const decHr = decodeBc5Mip(encHr.bytes, 64, 64);
    let sseHr = 0;
    for (let i = 0; i < 64 * 64; i++) {
      const d = (decHr.r[i] ?? 0) - (s.height[i] ?? 0);
      sseHr += d * d;
    }
    const decodedRmse = Math.sqrt(sseHr / (64 * 64));
    assert.ok(decodedRmse <= 8.0, `decoded RDO RMSE ${decodedRmse} exceeds quadRmse bound`);

    const encNor = encodeBc5Mip(s.normalX, s.normalY, 64, 64, BC4_NORMAL_RDO);
    assert.ok(encNor.psnrR >= 25 && encNor.psnrG >= 25);
  });

  it('renormalizes 3D tangent-space normals across the full mip chain', () => {
    const s = makeSyntheticSurface(32);
    const mips = generateNormalMipChain(s.normalX, s.normalY, 32);
    assert.equal(mips.length, 6); // 32, 16, 8, 4, 2, 1
    assert.equal(mips[mips.length - 1]?.width, 1);

    for (const mip of mips) {
      for (let i = 0; i < mip.nx.length; i++) {
        const nx = ((mip.nx[i] ?? 128) / 255) * 2 - 1;
        const ny = ((mip.ny[i] ?? 128) / 255) * 2 - 1;
        assert.ok(nx * nx + ny * ny <= 1.02, `normal length^2 > 1 at mip ${mip.width}`);
        const nzByte = reconstructNormalZByte(mip.nx[i] ?? 128, mip.ny[i] ?? 128);
        assert.ok(nzByte >= 128 && nzByte <= 255);
      }
    }

    const sMips = generateScalarMipChain(s.height, 32);
    assert.equal(sMips.length, 6);
    assert.equal(sMips[sMips.length - 1]?.width, 1);
  });

  it('guards invalid dims, offsets, buffer sizes, NaN options, and non-finite normals in bc5.ts', () => {
    assert.equal(reconstructNormalZByte(Number.NaN, 128), 255);
    assert.equal(reconstructNormalZByte(128, Number.POSITIVE_INFINITY), 255);

    const blk16 = new Uint8Array(16).fill(120);
    const out8 = new Uint8Array(8);
    assert.throws(() => encodeBc4Block(new Uint8Array(8), out8, 0, BC4_EXACT), /px16 needs >= 16/);
    assert.throws(() => encodeBc4Block(blk16, out8, -1, BC4_EXACT), /out of bounds/);
    assert.throws(() => encodeBc4Block(blk16, out8, 4, BC4_EXACT), /out of bounds/);
    assert.throws(() => decodeBc4Block(out8, 1, new Uint8Array(16)), /out of bounds/);
    assert.throws(() => decodeBc4Block(out8, 0, new Uint8Array(8)), /dst needs >= 16/);

    // Nullish or NaN/negative RDO options sanitize safely instead of producing NaN bytes or SSE.
    const nanOpts: Bc4RdoOptions = {
      flatEps: Number.NaN,
      endStep: Number.NaN,
      binRmse: -5,
      quadRmse: Number.NaN,
      pixBinRmse: Number.POSITIVE_INFINITY,
      fullEndStep: 0,
    };
    const grad = new Uint8Array(16);
    for (let i = 0; i < 16; i++) grad[i] = i * 16;
    const sse1 = encodeBc4Block(grad, out8, 0, nanOpts);
    const sse2 = encodeBc4Block(grad, out8, 0, null as unknown as Bc4RdoOptions);
    assert.ok(Number.isFinite(sse1) && sse1 >= 0);
    assert.ok(Number.isFinite(sse2) && sse2 >= 0);

    const p4 = new Uint8Array(16);
    assert.throws(() => encodeBc5Mip(p4, p4, 0, 4, BC4_EXACT), /invalid dimensions/);
    assert.throws(() => encodeBc5Mip(p4, p4, -4, 4, BC4_EXACT), /invalid dimensions/);
    assert.throws(() => encodeBc5Mip(p4, p4, 1.5, 4, BC4_EXACT), /invalid dimensions/);
    assert.throws(() => encodeBc5Mip(p4, p4, Number.NaN, 4, BC4_EXACT), /invalid dimensions/);
    assert.throws(() => encodeBc5Mip(new Uint8Array(8), p4, 4, 4, BC4_EXACT), /planes need >= 16/);
    assert.throws(() => decodeBc5Mip(new Uint8Array(8), 4, 4), /buffer needs >= 16/);
    assert.throws(() => decodeBc5Mip(new Uint8Array(16), 0, 4), /invalid dimensions/);

    assert.throws(() => generateScalarMipChain(p4, 0), /power of two/);
    assert.throws(() => generateScalarMipChain(p4, 3), /power of two/);
    assert.throws(() => generateScalarMipChain(p4, 4.5), /power of two/);
    assert.throws(() => generateScalarMipChain(p4, 2 ** 31), /power of two/);
    assert.throws(() => generateScalarMipChain(new Uint8Array(4), 4), /base needs >= 16/);
    assert.throws(() => generateNormalMipChain(p4, p4, 3), /power of two/);
    assert.throws(() => generateNormalMipChain(new Uint8Array(4), p4, 4), /planes need >= 16/);
  });
});

describe('KTX 2.0 and RGB8 PNG containers', () => {
  it('round-trips BC5 KTX2 with ZLIB and NONE supercompression and spec-valid DFD', () => {
    const s = makeSyntheticSurface(32);
    const mips = generateScalarMipChain(s.height, 32).map(
      (m) => encodeBc5Mip(m.data, m.data, m.width, m.height, BC4_EXACT).bytes,
    );

    for (const scheme of [KTX_SS_ZLIB, KTX_SS_NONE] as const) {
      const ktx = writeKtx2({
        width: 32,
        height: 32,
        vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
        levels: mips,
        supercompression: scheme,
        metadata: { ArcwardSurfaceId: 'test-rock' },
      });
      const parsed = parseKtx2(ktx);
      assert.equal(parsed.vkFormat, VK_FORMAT_BC5_UNORM_BLOCK);
      assert.equal(parsed.typeSize, 1);
      assert.equal(parsed.pixelWidth, 32);
      assert.equal(parsed.pixelHeight, 32);
      assert.equal(parsed.levelCount, mips.length);
      assert.equal(parsed.supercompressionScheme, scheme);
      assert.equal(parsed.dfdColorModel, KHR_DF_MODEL_BC5);
      assert.equal(parsed.dfdTransferFunction, 1);
      assert.equal(parsed.dfdBytesPlane0, 16);
      assert.equal(parsed.metadata.KTXorientation, 'rd');
      assert.equal(parsed.metadata.ArcwardSurfaceId, 'test-rock');

      // Per KTX2 spec §3.10, smallest mip sits at lowest byteOffset and largest at highest.
      // Supercompressed levels MUST be tightly packed (alignment 1, zero gaps); uncompressed
      // BC5 levels align to 16 bytes (lcm(texelBlockSize=16, 4)).
      for (let i = 0; i < parsed.levels.length; i++) {
        const cur = parsed.levels[i];
        assert.ok(cur);
        assert.deepEqual(cur.data, mips[i]);
        if (scheme === KTX_SS_NONE) {
          assert.equal(cur.byteOffset % 16, 0, `uncompressed level ${i} not 16-byte aligned`);
        }
        if (i > 0) {
          const prev = parsed.levels[i - 1];
          assert.ok(prev);
          assert.ok(
            cur.byteOffset < prev.byteOffset,
            'levels must be laid out smallest-to-largest in file',
          );
          if (scheme === KTX_SS_ZLIB) {
            assert.equal(
              prev.byteOffset,
              cur.byteOffset + cur.byteLength,
              `ZLIB levels ${i} and ${i - 1} must be contiguous with alignment 1`,
            );
          }
        }
      }
    }
  });

  it('writes valid CRC-checked RGB8 PNGs deterministically', () => {
    const rgb = new Uint8Array(16 * 16 * 3);
    for (let i = 0; i < rgb.length; i++) rgb[i] = (i * 37) & 0xff;
    const png1 = writeRgbPng(rgb, 16, 16);
    const png2 = writeRgbPng(rgb, 16, 16);
    assert.deepEqual(png1, png2);
    const hdr = verifyPng(png1);
    assert.deepEqual(hdr, { width: 16, height: 16, bitDepth: 8, colorType: 2 });
  });

  it('rejects KTX2 KVD overruns, header-aliasing offsets, and unsafe 64-bit level bounds (#627)', () => {
    const s = makeSyntheticSurface(16);
    const mip = encodeBc5Mip(s.height, s.height, 16, 16, BC4_EXACT).bytes;
    const base = writeKtx2({
      width: 16,
      height: 16,
      vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
      levels: [mip],
      supercompression: KTX_SS_NONE,
      metadata: { ArcwardSurfaceId: 'test-bounds' },
    });

    // 1. KVD entry length exceeding kvdByteLength must throw instead of reading into mip payloads.
    const kvdOverrun = new Uint8Array(base);
    const v1 = new DataView(kvdOverrun.buffer);
    const kvdOff = v1.getUint32(56, true);
    v1.setUint32(kvdOff, 9999, true);
    assert.throws(() => parseKtx2(kvdOverrun), /KVD entry length.*exceeds KVD bounds/);

    // 2. KVD offset overlapping the 80-byte KTX2 header must throw.
    const kvdHeaderOverlap = new Uint8Array(base);
    const v2 = new DataView(kvdHeaderOverlap.buffer);
    v2.setUint32(56, 16, true);
    assert.throws(() => parseKtx2(kvdHeaderOverlap), /KVD overlaps header/);

    // 3. Level index with huge 64-bit byteOffset or header-overlapping byteOffset must throw.
    const badLevel64 = new Uint8Array(base);
    const v3 = new DataView(badLevel64.buffer);
    v3.setBigUint64(80, 0xffff_ffff_ffff_ffffn, true);
    assert.throws(() => parseKtx2(badLevel64), /level 0 out of bounds/);

    const badLevelHeader = new Uint8Array(base);
    const v4 = new DataView(badLevelHeader.buffer);
    v4.setBigUint64(80, 12n, true);
    assert.throws(() => parseKtx2(badLevelHeader), /level 0 out of bounds/);
  });

  it('rejects zero/invalid PNG dimensions in writeRgbPng and truncated/0x0 IHDR in verifyPng (#627)', () => {
    assert.throws(() => writeRgbPng(new Uint8Array(0), 0, 0), /invalid dimensions/);
    assert.throws(() => writeRgbPng(new Uint8Array(0), -4, 0), /invalid dimensions/);
    assert.throws(() => writeRgbPng(new Uint8Array(0), 1.5, 2), /invalid dimensions/);

    // Construct a PNG whose IHDR chunk has valid CRC but truncated 4-byte payload.
    const pngSig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const valid = writeRgbPng(new Uint8Array(4 * 4 * 3), 4, 4);
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
    const crcOf = (type: string, data: Uint8Array): number => {
      const tb = new TextEncoder().encode(type);
      let c = 0xffffffff;
      for (const b of tb) c = (crcTable[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
      for (const b of data) c = (crcTable[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const makeChunk = (type: string, data: Uint8Array): Uint8Array => {
      const out = new Uint8Array(12 + data.byteLength);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, data.byteLength, false);
      out.set(new TextEncoder().encode(type), 4);
      out.set(data, 8);
      dv.setUint32(8 + data.byteLength, crcOf(type, data), false);
      return out;
    };
    const restAfterIhdr = valid.subarray(8 + 25);
    const shortIhdr = makeChunk('IHDR', new Uint8Array(4));
    const truncatedPng = new Uint8Array(
      pngSig.byteLength + shortIhdr.byteLength + restAfterIhdr.byteLength,
    );
    truncatedPng.set(pngSig, 0);
    truncatedPng.set(shortIhdr, 8);
    truncatedPng.set(restAfterIhdr, 8 + shortIhdr.byteLength);
    assert.throws(() => verifyPng(truncatedPng), /invalid IHDR length/);

    // Construct a PNG whose IHDR chunk has valid 13-byte length and CRC but 0x0 dimensions.
    const zeroIhdrData = new Uint8Array(13);
    zeroIhdrData[8] = 8;
    zeroIhdrData[9] = 2;
    const zeroIhdr = makeChunk('IHDR', zeroIhdrData);
    const zeroPng = new Uint8Array(
      pngSig.byteLength + zeroIhdr.byteLength + restAfterIhdr.byteLength,
    );
    zeroPng.set(pngSig, 0);
    zeroPng.set(zeroIhdr, 8);
    zeroPng.set(restAfterIhdr, 8 + zeroIhdr.byteLength);
    assert.throws(() => verifyPng(zeroPng), /invalid IHDR dimensions/);
  });

  it('guards KTX2 writer/parser overlaps, __proto__ KVD pollution, ZLIB zip bombs, and PNG chunk ordering', () => {
    const s = makeSyntheticSurface(16);
    const mip = encodeBc5Mip(s.height, s.height, 16, 16, BC4_EXACT).bytes;

    // writeKtx2 option/bounds/scheme/metadata validation.
    assert.throws(() => writeKtx2(null as unknown as Parameters<typeof writeKtx2>[0]), /options/);
    assert.throws(
      () =>
        writeKtx2({
          width: 0x1_0000_0000,
          height: 16,
          vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
          levels: [mip],
        }),
      /invalid width/,
    );
    assert.throws(
      () =>
        writeKtx2({
          width: 16,
          height: 16,
          vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
          levels: [mip],
          supercompression: KTX_SS_ZSTANDARD as unknown as typeof KTX_SS_ZLIB,
        }),
      /unsupported supercompression/,
    );
    assert.throws(
      () =>
        writeKtx2({
          width: 16,
          height: 16,
          vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
          levels: [mip],
          metadata: { 'bad\0key': 'v' },
        }),
      /NUL bytes/,
    );
    assert.throws(
      () =>
        writeKtx2({
          width: 16,
          height: 16,
          vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
          levels: [mip],
          metadata: { ok: 'bad\0val' },
        }),
      /NUL bytes/,
    );

    // parseKtx2: non-Uint8Array, DFD/KVD/level overlapping level index, __proto__ KVD safety, zip-bomb cap.
    assert.throws(() => parseKtx2(null as unknown as Uint8Array), /expected Uint8Array/);

    const withProto = writeKtx2({
      width: 16,
      height: 16,
      vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
      levels: [mip],
      supercompression: KTX_SS_NONE,
      metadata: Object.defineProperty({}, '__proto__', {
        value: 'polluted',
        enumerable: true,
        configurable: true,
      }) as Record<string, string>,
    });
    const parsedProto = parseKtx2(withProto);
    assert.equal(Object.getPrototypeOf(parsedProto.metadata), Object.prototype);
    assert.equal(Object.hasOwn(parsedProto.metadata, '__proto__'), true);
    assert.equal(
      Object.getOwnPropertyDescriptor(parsedProto.metadata, '__proto__')?.value,
      'polluted',
    );

    const dfdInIndex = new Uint8Array(withProto);
    new DataView(dfdInIndex.buffer).setUint32(48, 84, true);
    assert.throws(() => parseKtx2(dfdInIndex), /DFD out of bounds/);

    const kvdInIndex = new Uint8Array(withProto);
    new DataView(kvdInIndex.buffer).setUint32(56, 84, true);
    assert.throws(() => parseKtx2(kvdInIndex), /KVD overlaps level index/);

    const levelInIndex = new Uint8Array(withProto);
    new DataView(levelInIndex.buffer).setBigUint64(80, 84n, true);
    assert.throws(() => parseKtx2(levelInIndex), /level 0 out of bounds/);

    // Craft a ZLIB zip-bomb KTX2 where compressed 256 KiB of zeros claims uncompressedByteLength = 64.
    const bigZeroCompressed = new Uint8Array(deflateSync(new Uint8Array(256 * 1024), { level: 9 }));
    const bombBase = writeKtx2({
      width: 16,
      height: 16,
      vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
      levels: [bigZeroCompressed],
      supercompression: KTX_SS_NONE,
    });
    const bombView = new DataView(bombBase.buffer, bombBase.byteOffset, bombBase.byteLength);
    bombView.setUint32(44, KTX_SS_ZLIB, true);
    bombView.setBigUint64(80 + 16, 64n, true);
    assert.throws(() => parseKtx2(bombBase));

    // PNG spec structural checks: > 2^31-1 dims, non-Uint8Array, chunk order, duplicate IHDR, trailing bytes, non-empty IEND.
    assert.throws(() => writeRgbPng(null as unknown as Uint8Array, 1, 1), /expected Uint8Array/);
    assert.throws(() => writeRgbPng(new Uint8Array(0), 0x8000_0000, 1), /invalid dimensions/);
    assert.throws(() => verifyPng(null as unknown as Uint8Array), /expected Uint8Array/);

    const validPng = writeRgbPng(new Uint8Array(4 * 4 * 3), 4, 4);
    const trailing = new Uint8Array(validPng.byteLength + 4);
    trailing.set(validPng, 0);
    assert.throws(() => verifyPng(trailing), /trailing 4 bytes after IEND/);

    // Swap chunks so IDAT precedes IHDR.
    const sig = validPng.subarray(0, 8);
    const ihdrChunk = validPng.subarray(8, 8 + 25);
    const restChunks = validPng.subarray(8 + 25);
    const idatFirst = new Uint8Array(validPng.byteLength);
    idatFirst.set(sig, 0);
    idatFirst.set(restChunks, 8);
    idatFirst.set(ihdrChunk, 8 + restChunks.byteLength);
    assert.throws(() => verifyPng(idatFirst), /first chunk must be IHDR/);

    // Duplicate IHDR chunk.
    const dupIhdr = new Uint8Array(validPng.byteLength + ihdrChunk.byteLength);
    dupIhdr.set(sig, 0);
    dupIhdr.set(ihdrChunk, 8);
    dupIhdr.set(ihdrChunk, 8 + ihdrChunk.byteLength);
    dupIhdr.set(restChunks, 8 + ihdrChunk.byteLength * 2);
    assert.throws(() => verifyPng(dupIhdr), /duplicate IHDR/);
  });
});

describe('Deterministic end-to-end surface packing', () => {
  it('reproduces byte-for-byte identical KTX2 and PNG outputs across runs', () => {
    const planes = makeSyntheticSurface(64);
    const a = packSurfacePlanes('synth-rock', planes);
    const b = packSurfacePlanes('synth-rock', planes);

    assert.deepEqual(a.stats, b.stats);
    assert.equal(sha256Hex(a.files.bc2kNormal), sha256Hex(b.files.bc2kNormal));
    assert.equal(sha256Hex(a.files.bc2kHr), sha256Hex(b.files.bc2kHr));
    assert.equal(sha256Hex(a.files.bc1kNormal), sha256Hex(b.files.bc1kNormal));
    assert.equal(sha256Hex(a.files.bc1kHr), sha256Hex(b.files.bc1kHr));
    assert.equal(sha256Hex(a.files.fb2kNormal), sha256Hex(b.files.fb2kNormal));
    assert.equal(sha256Hex(a.files.fb1kHr), sha256Hex(b.files.fb1kHr));

    const stats = computeChannelStats(planes.height);
    assert.ok(stats.mean > 0.45 && stats.mean < 0.55);
    assert.ok(stats.std > 0.1);
  });

  it('rejects tampered cached Poly Haven and ambientCG inputs via pinned digests', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-surface-digest-'));
    try {
      const phEntry = SURFACE_CATALOG.find((e) => e.source.kind === 'polyhaven');
      const acgEntry = SURFACE_CATALOG.find((e) => e.source.kind === 'ambientcg');
      assert.ok(phEntry && acgEntry);
      assert.equal(acgEntry.source.kind, 'ambientcg');

      const phDir = join(tmp, phEntry.id);
      mkdirSync(phDir, { recursive: true });
      writeFileSync(join(phDir, 'disp.png'), 'tampered');
      writeFileSync(join(phDir, 'nor.png'), 'tampered');
      writeFileSync(join(phDir, 'rough.png'), 'tampered');
      assert.throws(() => verifyCachedSourceInputs(tmp, phEntry), /MD5 mismatch/);

      const acgDir = join(tmp, acgEntry.id);
      mkdirSync(acgDir, { recursive: true });
      writeFileSync(join(acgDir, acgEntry.source.heightFile), 'tampered');
      writeFileSync(join(acgDir, acgEntry.source.normalFile), 'tampered');
      writeFileSync(join(acgDir, acgEntry.source.roughnessFile), 'tampered');
      assert.throws(() => verifyCachedSourceInputs(tmp, acgEntry), /SHA-256 mismatch/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('guards packSurfacePlanes fractional/short inputs and verifyPackedLibrary traversal/corrupt files', () => {
    assert.deepEqual(computeChannelStats(null as unknown as Uint8Array), { mean: 0, std: 0 });

    const valid = makeSyntheticSurface(16);
    // 8.5 & 7.5 === 0 in 32-bit JS bitwise ops; must be rejected by Number.isSafeInteger.
    assert.throws(
      () => packSurfacePlanes('float-size', { ...valid, size: 8.5 }),
      /power of two >= 8/,
    );
    assert.throws(
      () => packSurfacePlanes('huge-pow2', { ...valid, size: 2 ** 32 }),
      /power of two >= 8/,
    );
    assert.throws(() => packSurfacePlanes('bad\0id', valid), /NUL bytes/);
    assert.throws(
      () => packSurfacePlanes('short-plane', { ...valid, height: new Uint8Array(10) }),
      /height plane needs >= 256/,
    );

    // verifyPackedLibrary: corrupt JSON, path traversal, and corrupt binary payloads report structured errors.
    assert.ok(verifyPackedLibrary('').length > 0);
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-surface-verify-'));
    try {
      writeFileSync(join(tmp, 'manifest.json'), '{not-json');
      const jsonErrs = verifyPackedLibrary(tmp);
      assert.ok(jsonErrs.some((e) => /Invalid manifest JSON/.test(e)));

      writeFileSync(join(tmp, 'outside.ktx2'), 'secret');
      const fakeDir = join(tmp, 'sub');
      mkdirSync(fakeDir, { recursive: true });
      const badKtx = new Uint8Array([1, 2, 3, 4]);
      const badPng = new Uint8Array([9, 8, 7, 6]);
      writeFileSync(join(fakeDir, 'bad.ktx2'), badKtx);
      writeFileSync(join(fakeDir, 'bad.png'), badPng);
      const fakeManifest = {
        version: 1,
        surfaces: [
          {
            id: SURFACE_CATALOG[0]?.id ?? 'rock-layered',
            licence: 'CC0-1.0',
            tiers: {
              '1k': {
                bc: {
                  normal: {
                    path: '../outside.ktx2',
                    width: 16,
                    height: 16,
                    mipCount: 1,
                    bytes: 6,
                    sha256: sha256Hex(new Uint8Array(Buffer.from('secret'))),
                  },
                  hr: {
                    path: 'bad.ktx2',
                    width: 16,
                    height: 16,
                    mipCount: 1,
                    bytes: badKtx.byteLength,
                    sha256: sha256Hex(badKtx),
                  },
                },
                fallback: {
                  normal: {
                    path: 'bad.png',
                    width: 16,
                    height: 16,
                    mipCount: 1,
                    bytes: badPng.byteLength,
                    sha256: sha256Hex(badPng),
                  },
                  hr: {
                    path: '/etc/passwd',
                    width: 16,
                    height: 16,
                    mipCount: 1,
                    bytes: 0,
                    sha256: '',
                  },
                },
              },
            },
          },
        ],
      };
      writeFileSync(join(fakeDir, 'manifest.json'), JSON.stringify(fakeManifest));
      const errs = verifyPackedLibrary(fakeDir);
      assert.ok(errs.some((e) => /unsafe or invalid path.*1k\.bc\.normal/.test(e)));
      assert.ok(errs.some((e) => /unsafe or invalid path.*1k\.fallback\.hr/.test(e)));
      assert.ok(errs.some((e) => /invalid KTX2/.test(e)));
      assert.ok(errs.some((e) => /invalid PNG/.test(e)));
      assert.ok(errs.some((e) => /missing manifest ref 2k\.bc\.normal/.test(e)));
      assert.ok(errs.some((e) => /missing totals/.test(e)));

      // Unreadable directory target reports an error string rather than crashing with EISDIR.
      mkdirSync(join(fakeDir, 'dir-as-file.ktx2'), { recursive: true });
      mkdirSync(join(fakeDir, 'dir-as-file.png'), { recursive: true });
      const dirManifest = {
        version: 1,
        surfaces: [
          {
            id: SURFACE_CATALOG[0]?.id ?? 'rock-layered',
            licence: 'CC0-1.0',
            tiers: {
              '1k': {
                bc: {
                  normal: {
                    path: 'dir-as-file.ktx2',
                    width: 16,
                    height: 16,
                    mipCount: 1,
                    bytes: 0,
                    sha256: '',
                  },
                },
                fallback: {
                  normal: {
                    path: 'dir-as-file.png',
                    width: 16,
                    height: 16,
                    mipCount: 1,
                    bytes: 0,
                    sha256: '',
                  },
                },
              },
            },
          },
        ],
      };
      writeFileSync(join(fakeDir, 'manifest.json'), JSON.stringify(dirManifest));
      const dirErrs = verifyPackedLibrary(fakeDir);
      assert.ok(dirErrs.some((e) => /dir-as-file\.ktx2: unreadable file/.test(e)));
      assert.ok(dirErrs.some((e) => /dir-as-file\.png: unreadable file/.test(e)));

      // Array manifest rejected cleanly.
      writeFileSync(join(fakeDir, 'manifest.json'), '[]');
      const arrErrs = verifyPackedLibrary(fakeDir);
      assert.ok(arrErrs.some((e) => /missing surfaces array/.test(e)));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('bounds source downloads, cancels error/oversized streams, and validates CLI flags & packLibrary inputs', async () => {
    await assert.rejects(() => downloadBoundedBytes('ftp://example.com/a.png'), RangeError);
    await assert.rejects(() => downloadBoundedBytes('https://example.com/a\r\n.png'), RangeError);

    // Non-OK response cancels stream before throwing.
    let errCancelled = false;
    await assert.rejects(
      () =>
        downloadBoundedBytes(
          'https://example.com/a.png',
          async () =>
            new Response(
              new ReadableStream<Uint8Array>({
                cancel() {
                  errCancelled = true;
                },
              }),
              { status: 502 },
            ),
        ),
      /HTTP 502/,
    );
    assert.equal(errCancelled, true);

    // Oversized Content-Length cancels stream immediately.
    let clCancelled = false;
    await assert.rejects(
      () =>
        downloadBoundedBytes(
          'https://example.com/big.zip',
          async () =>
            new Response(
              new ReadableStream<Uint8Array>({
                cancel() {
                  clCancelled = true;
                },
              }),
              { status: 200, headers: { 'Content-Length': '1024' } },
            ),
          64,
        ),
      /exceeds max size/,
    );
    assert.equal(clCancelled, true);

    // Streaming overflow without Content-Length cancels reader immediately.
    let streamCancelled = false;
    let pulled = 0;
    await assert.rejects(
      () =>
        downloadBoundedBytes(
          'https://example.com/stream.zip',
          async () =>
            new Response(
              new ReadableStream<Uint8Array>({
                pull(controller) {
                  pulled += 1;
                  controller.enqueue(new Uint8Array(32));
                },
                cancel() {
                  streamCancelled = true;
                },
              }),
              { status: 200 },
            ),
          48,
        ),
      /exceeded max size/,
    );
    assert.equal(streamCancelled, true);
    assert.ok(pulled <= 3);

    // packLibrary & CLI argument validation.
    await assert.rejects(
      () => packLibrary(null as unknown as { cacheDir: string; outDir: string; download: boolean }),
      TypeError,
    );
    await assert.rejects(
      () => packLibrary({ cacheDir: '   ', outDir: '/tmp/out', download: false }),
      RangeError,
    );
    assert.throws(() => parsePackCliArgs(['--cache', '--verify'], '/repo'), RangeError);
    assert.throws(() => parsePackCliArgs(['--unknown'], '/repo'), RangeError);
    const parsed = parsePackCliArgs(['--cache', 'cdir', '--out', 'odir', '--verify'], '/repo');
    assert.equal(parsed.verifyOnly, true);
    assert.equal(parsed.download, false);
  });
});

describe('Committed assets/surfaces library', () => {
  const repoRoot = resolve(import.meta.dirname, '../..');
  const outDir = resolve(repoRoot, 'assets/surfaces');

  it('has all 19 curated CC0 surfaces packed, checksum-verified, provenance-documented, and within size budgets', async () => {
    const catalog = await loadSurfaceCatalog();
    const errors = verifyPackedLibrary(outDir, catalog);
    assert.deepEqual(errors, []);

    const manifest = JSON.parse(
      readFileSync(resolve(outDir, 'manifest.json'), 'utf8'),
    ) as SurfaceManifest;
    assert.equal(manifest.surfaces.length, 19);
    assert.equal(manifest.surfaces.length, catalog.length);
    const budgets = libraryBudgetsForCount(catalog.length);
    assert.ok(manifest.totals.bc1kBytes < budgets.max1kBytes);
    assert.ok(manifest.totals.bc2kBytes < budgets.max2kBytes);
    assert.ok(manifest.totals.fallback1kBytes < budgets.max1kBytes);
    assert.ok(manifest.totals.fallback2kBytes < budgets.max2kBytes);

    // Every catalog surface is documented with CC0 licence in assets/surfaces/README.md,
    // and every local-height surface carries Rule 5 prompt.json + SOURCE.md provenance.
    const readmePath = resolve(outDir, 'README.md');
    assert.ok(existsSync(readmePath), 'assets/surfaces/README.md must exist');
    const readme = readFileSync(readmePath, 'utf8');
    for (const s of catalog) {
      assert.ok(readme.includes(s.id), `README missing surface id ${s.id}`);
      assert.ok(readme.includes(s.assetId), `README missing assetId ${s.assetId}`);
      assert.ok(readme.includes('CC0'), 'README must record CC0 licence');
      if (s.source.kind === 'local-height') {
        const promptFull = resolve(repoRoot, s.source.promptFile);
        assert.ok(existsSync(promptFull), `Missing prompt provenance: ${s.source.promptFile}`);
        const promptJson = JSON.parse(readFileSync(promptFull, 'utf8')) as {
          sourceSha256?: string;
          seamlessMetrics?: { passed?: boolean };
        };
        assert.equal(promptJson.sourceSha256, s.source.sourceSha256);
        assert.equal(promptJson.seamlessMetrics?.passed, true);
        const sourceMd = resolve(repoRoot, s.pageUrl);
        assert.ok(existsSync(sourceMd), `Missing SOURCE.md provenance: ${s.pageUrl}`);
      }
    }
  });
});

describe('Local-height catalog composition, packing, and per-surface budgets', () => {
  it('scales library budgets cleanly and composes optional alien-catalog.ts via loadSurfaceCatalog', async () => {
    assert.deepEqual(libraryBudgetsForCount(13), {
      max1kBytes: BUDGET_1K_MAX_BYTES,
      max2kBytes: BUDGET_2K_MAX_BYTES,
    });
    assert.deepEqual(libraryBudgetsForCount(19), {
      max1kBytes: BUDGET_1K_EXTENDED_MAX_BYTES,
      max2kBytes: BUDGET_2K_EXTENDED_MAX_BYTES,
    });
    assert.equal(BUDGET_1K_PER_SURFACE_MAX_BYTES, 850_000);
    assert.equal(BUDGET_2K_PER_SURFACE_MAX_BYTES, 3_200_000);

    const defaultCatalog = await loadSurfaceCatalog();
    assert.equal(defaultCatalog.length, SURFACE_CATALOG.length + 6);

    const tmp = mkdtempSync(join(tmpdir(), 'arcward-alien-cat-'));
    try {
      const missing = await loadSurfaceCatalog(join(tmp, 'does-not-exist.ts'));
      assert.equal(missing.length, SURFACE_CATALOG.length);

      const customMod = join(tmp, 'alien-catalog.mjs');
      writeFileSync(
        customMod,
        `export const ALIEN_SURFACE_CATALOG = [{ id: 'test-xenomoss', title: 'Test', category: 'moss', provider: 'Arcward Nano Banana 3', assetId: 'test-xenomoss', sourceName: 'Test', authors: ['Arcward'], licence: 'CC0-1.0', licenceUrl: 'https://creativecommons.org/publicdomain/zero/1.0/', pageUrl: 'https://arcward.app', originalResolution: [64, 64], defaultTileSizeM: 1.8, provinces: ['Redwold'], whyChosen: 'Test', source: { kind: 'local-height', sourcePath: 'a.png', sourceSha256: '${'a'.repeat(64)}', promptFile: 'p.json', generatorModel: 'nano-banana-3', normalStrength: 3.2, roughnessProfile: ${JSON.stringify(DEFAULT_ROUGHNESS_PROFILE)} } }];\n`,
      );
      const composed = await loadSurfaceCatalog(customMod);
      assert.equal(composed.length, SURFACE_CATALOG.length + 1);
      assert.equal(composed[composed.length - 1]?.id, 'test-xenomoss');

      const dupMod = join(tmp, 'dup-catalog.mjs');
      writeFileSync(dupMod, `export const ALIEN_SURFACE_CATALOG = [{ id: 'rock-layered' }];\n`);
      await assert.rejects(() => loadSurfaceCatalog(dupMod), /Duplicate surface id/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('packs and verifies a local-height catalog entry end-to-end and enforces per-surface byte caps', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-local-height-pack-'));
    try {
      const size = 64;
      const rgb = new Uint8Array(size * size * 3);
      const roughRgb = new Uint8Array(size * size * 3);
      for (let y = 0; y < size; y++) {
        const v = (y / size) * Math.PI * 2;
        for (let x = 0; x < size; x++) {
          const u = (x / size) * Math.PI * 2;
          const h =
            0.5 +
            0.18 * Math.sin(u * 3 + 0.4) * Math.cos(v * 2 + 0.3) +
            0.1 * Math.cos(u * 5 - v * 4 + 0.7);
          const b = Math.max(8, Math.min(247, Math.round(h * 255)));
          const i = (y * size + x) * 3;
          rgb[i] = b;
          rgb[i + 1] = b;
          rgb[i + 2] = b;
          roughRgb[i] = 140;
          roughRgb[i + 1] = 140;
          roughRgb[i + 2] = 140;
        }
      }
      const platePng = writeRgbPng(rgb, size, size);
      const roughPng = writeRgbPng(roughRgb, size, size);
      const srcDir = join(tmp, 'assets/surfaces/sources/builder-alloy-test');
      mkdirSync(srcDir, { recursive: true });
      writeFileSync(join(srcDir, 'plate.png'), platePng);
      writeFileSync(join(srcDir, 'rough.png'), roughPng);
      writeFileSync(
        join(srcDir, 'prompt.json'),
        JSON.stringify({ id: 'builder-alloy-test', generatorModel: 'nano-banana-3' }),
      );

      const entry: SurfaceCatalogEntry = {
        id: 'builder-alloy-test',
        title: 'Builder alloy test',
        category: 'alloy',
        provider: 'Arcward Nano Banana 3',
        assetId: 'builder-alloy-test',
        sourceName: 'Builder Alloy Test',
        authors: ['Arcward'],
        licence: 'CC0-1.0',
        licenceUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        pageUrl: 'https://arcward.app',
        originalResolution: [size, size],
        defaultTileSizeM: 3.0,
        provinces: ['Machine coast'],
        whyChosen: 'End-to-end local-height packer test.',
        source: {
          kind: 'local-height',
          sourcePath: 'assets/surfaces/sources/builder-alloy-test/plate.png',
          sourceSha256: sha256Hex(platePng),
          roughnessPath: 'assets/surfaces/sources/builder-alloy-test/rough.png',
          roughnessSha256: sha256Hex(roughPng),
          promptFile: 'assets/surfaces/sources/builder-alloy-test/prompt.json',
          generatorModel: 'nano-banana-3',
          normalStrength: 3.2,
          roughnessProfile: DEFAULT_ROUGHNESS_PROFILE,
        },
      };

      const outDir = join(tmp, 'out');
      const manifest = await packLibrary({
        cacheDir: join(tmp, 'cache'),
        outDir,
        download: true,
        size,
        catalog: [entry],
        repoRoot: tmp,
      });
      assert.equal(manifest.surfaces.length, 1);
      assert.deepEqual(verifyPackedLibrary(outDir, [entry]), []);

      // Oversized 1K BC file triggers per-surface byte budget error for Arcward Nano Banana 3 entries.
      const bigNormalPath = join(outDir, '1k/bc/builder-alloy-test.normal.ktx2');
      const origNormal = new Uint8Array(readFileSync(bigNormalPath));
      const padManifest = JSON.parse(
        readFileSync(join(outDir, 'manifest.json'), 'utf8'),
      ) as SurfaceManifest;
      // Inflate 1K normal with huge KVD metadata payload (> 850 KB) to keep KTX2 valid while exceeding per-surface cap.
      const parsed = parseKtx2(origNormal);
      const hugeKtx = writeKtx2({
        width: parsed.pixelWidth,
        height: parsed.pixelHeight,
        vkFormat: VK_FORMAT_BC5_UNORM_BLOCK,
        levels: parsed.levels.map((l) => l.data),
        supercompression: KTX_SS_ZLIB,
        metadata: { Pad: 'x'.repeat(BUDGET_1K_PER_SURFACE_MAX_BYTES + 1024) },
      });
      writeFileSync(bigNormalPath, hugeKtx);
      const s0 = padManifest.surfaces[0];
      assert.ok(s0);
      const delta = hugeKtx.byteLength - s0.tiers['1k'].bc.normal.bytes;
      s0.tiers['1k'].bc.normal.bytes = hugeKtx.byteLength;
      s0.tiers['1k'].bc.normal.sha256 = sha256Hex(hugeKtx);
      padManifest.totals.bc1kBytes += delta;
      writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(padManifest, null, 2));
      const budgetErrs = verifyPackedLibrary(outDir, [entry]);
      assert.ok(
        budgetErrs.some((e) => /1K BC .* exceeds per-surface budget/.test(e)),
        `expected per-surface budget error, got: ${JSON.stringify(budgetErrs)}`,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
