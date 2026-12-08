// Automated tests for tools/surfaces (BC5 encoder/decoder, KTX2 writer/parser,
// PNG fallback writer/verifier, deterministic packing, and committed library verification).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  BC4_EXACT,
  BC4_HR_RDO,
  BC4_NORMAL_RDO,
  decodeBc4Block,
  decodeBc5Mip,
  encodeBc4Block,
  encodeBc5Mip,
  generateNormalMipChain,
  generateScalarMipChain,
  reconstructNormalZByte,
} from './bc5.ts';
import { SURFACE_CATALOG } from './catalog.ts';
import {
  KHR_DF_MODEL_BC5,
  KTX_SS_NONE,
  KTX_SS_ZLIB,
  parseKtx2,
  VK_FORMAT_BC5_UNORM_BLOCK,
  writeKtx2,
} from './ktx2.ts';
import {
  BUDGET_1K_MAX_BYTES,
  BUDGET_2K_MAX_BYTES,
  computeChannelStats,
  packSurfacePlanes,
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
});

describe('Committed assets/surfaces library', () => {
  const repoRoot = resolve(import.meta.dirname, '../..');
  const outDir = resolve(repoRoot, 'assets/surfaces');

  it('has all 13 curated CC0 surfaces packed, checksum-verified, and within size budgets', () => {
    const errors = verifyPackedLibrary(outDir);
    assert.deepEqual(errors, []);

    const manifest = JSON.parse(
      readFileSync(resolve(outDir, 'manifest.json'), 'utf8'),
    ) as SurfaceManifest;
    assert.equal(manifest.surfaces.length, 13);
    assert.equal(manifest.surfaces.length, SURFACE_CATALOG.length);
    assert.ok(manifest.totals.bc1kBytes < BUDGET_1K_MAX_BYTES);
    assert.ok(manifest.totals.bc2kBytes < BUDGET_2K_MAX_BYTES);
    assert.ok(manifest.totals.fallback1kBytes < BUDGET_1K_MAX_BYTES);
    assert.ok(manifest.totals.fallback2kBytes < BUDGET_2K_MAX_BYTES);

    // Every catalog surface is documented with CC0 licence in assets/surfaces/README.md.
    const readmePath = resolve(outDir, 'README.md');
    assert.ok(existsSync(readmePath), 'assets/surfaces/README.md must exist');
    const readme = readFileSync(readmePath, 'utf8');
    for (const s of SURFACE_CATALOG) {
      assert.ok(readme.includes(s.id), `README missing surface id ${s.id}`);
      assert.ok(readme.includes(s.assetId), `README missing assetId ${s.assetId}`);
      assert.ok(readme.includes('CC0'), 'README must record CC0 licence');
    }
  });
});
