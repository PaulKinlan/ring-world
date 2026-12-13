import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deriveFrondCardPlanes, packFrondCard } from './flora-fronds.ts';
import {
  FROND_AT_KTX2_MAX_BYTES,
  FROND_BC5_SIZE,
  FROND_CARD_CATALOG,
  FROND_CARD_IDS,
  FROND_CARD_TOTAL_MAX_BYTES,
  FROND_FALLBACK_SIZE,
  FROND_LIBRARY_TOTAL_MAX_BYTES,
  FROND_NORMAL_KTX2_MAX_BYTES,
  type FrondManifest,
  frondSha256Hex,
  writeFrondCardArtifacts,
  writeFrondManifest,
} from './flora-fronds-catalog.ts';
import { KTX_SS_ZLIB, parseKtx2, VK_FORMAT_BC5_UNORM_BLOCK } from './ktx2.ts';
import { verifyPng } from './png.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const COMMITTED_FRONDS_DIR = resolve(HERE, '../../assets/flora/fronds');

/** Generates a synthetic grey-on-black frond plate with raised central midrib & branching veins. */
function makeSyntheticFrondPlate(
  size: number,
  colorTint: readonly [number, number, number] = [1, 1, 1],
): Uint8Array {
  const rgb = new Uint8Array(size * size * 3);
  const half = size * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5 - half) / half;
      const v = (y + 0.5 - half) / half;
      // Elliptical scalloped alien frond inside clean black margin.
      const angle = Math.atan2(v, u);
      const radius = Math.hypot(u * 1.15, v * 0.95);
      const lobe = 0.68 + 0.08 * Math.cos(angle * 7);
      if (radius < lobe) {
        const midrib = Math.exp(-Math.abs(u) * 24) * 0.45;
        const vein = Math.exp(-Math.abs(Math.sin((v * 5 + Math.abs(u) * 3) * Math.PI)) * 12) * 0.18;
        const base = 0.35 + midrib + vein;
        const srgb = Math.max(0, Math.min(255, Math.round(base * 255)));
        const idx = (y * size + x) * 3;
        rgb[idx] = Math.min(255, Math.round(srgb * colorTint[0]));
        rgb[idx + 1] = Math.min(255, Math.round(srgb * colorTint[1]));
        rgb[idx + 2] = Math.min(255, Math.round(srgb * colorTint[2]));
      }
    }
  }
  return rgb;
}

describe('flora-fronds offline colour-free alpha-relief packer (#5677)', () => {
  it('derives deterministic colour-free vein normals, monotonic SDF alpha, and vein-modulated transmission', () => {
    const size = 64;
    const grey = makeSyntheticFrondPlate(size);
    const planesA = deriveFrondCardPlanes(grey, size, {
      normalStrength: 3.4,
      alphaThreshold: 0.08,
      sdfRadiusPx: 8,
      transmissionBase: 0.8,
    });
    const planesB = deriveFrondCardPlanes(grey, size, {
      normalStrength: 3.4,
      alphaThreshold: 0.08,
      sdfRadiusPx: 8,
      transmissionBase: 0.8,
    });

    assert.deepEqual(planesA.normalX, planesB.normalX);
    assert.deepEqual(planesA.normalY, planesB.normalY);
    assert.deepEqual(planesA.sdfAlpha, planesB.sdfAlpha);
    assert.deepEqual(planesA.transmission, planesB.transmission);

    // Coverage sits cleanly between 20% and 70% (black margins preserved).
    assert.ok(planesA.coverageFraction > 0.2 && planesA.coverageFraction < 0.7);
    assert.ok(planesA.meanTransmission > 0.2 && planesA.meanTransmission < 0.85);

    const center = (size / 2) * size + size / 2;
    const lamina = (size / 2) * size + Math.floor(size * 0.62);
    const corner = 0;

    // SDF alpha: well above 0.5 in interior, well below 0.5 in outer black border.
    assert.ok((planesA.sdfAlpha[center] ?? 0) > 210, 'interior SDF alpha should be > 210');
    assert.ok((planesA.sdfAlpha[corner] ?? 255) < 40, 'border SDF alpha should be < 40');

    // Backlit transmission: zero outside frond; thin lamina transmits more than thick raised midrib.
    assert.equal(planesA.transmission[corner], 0);
    assert.ok(
      (planesA.transmission[lamina] ?? 0) > (planesA.transmission[center] ?? 255),
      'thin lamina should transmit more backlit light than thick raised central midrib',
    );

    // Normals: neutral (128, 128) in outer background, non-trivial slope near raised midrib.
    assert.equal(planesA.normalX[corner], 128);
    assert.equal(planesA.normalY[corner], 128);
    let nonNeutralNormals = 0;
    for (let i = 0; i < planesA.normalX.length; i++) {
      if (
        Math.abs((planesA.normalX[i] ?? 128) - 128) > 8 ||
        Math.abs((planesA.normalY[i] ?? 128) - 128) > 8
      ) {
        nonNeutralNormals++;
      }
    }
    assert.ok(
      nonNeutralNormals > 100,
      'frond veins should produce crisp tangent-space normal relief',
    );
  });

  it('packs valid BC5 ZLIB KTX2 full mip chains and RGB8 PNG fallbacks within quality and size budgets', () => {
    const plate = makeSyntheticFrondPlate(128);
    const packed = packFrondCard(plate, {
      id: 'crimson-dome-frond',
      size: 128,
      fallbackSize: 64,
    });

    assert.equal(packed.size, 128);
    assert.equal(packed.fallbackSize, 64);
    assert.equal(packed.mipCount, 8);
    assert.ok(packed.normalPsnrDb >= 28, `normal PSNR ${packed.normalPsnrDb} dB too low`);
    assert.ok(packed.atPsnrDb >= 30, `at PSNR ${packed.atPsnrDb} dB too low`);

    const parsedNorm = parseKtx2(packed.normalKtx2);
    assert.equal(parsedNorm.vkFormat, VK_FORMAT_BC5_UNORM_BLOCK);
    assert.equal(parsedNorm.supercompressionScheme, KTX_SS_ZLIB);
    assert.equal(parsedNorm.pixelWidth, 128);
    assert.equal(parsedNorm.pixelHeight, 128);
    assert.equal(parsedNorm.levelCount, 8);

    const parsedAt = parseKtx2(packed.atKtx2);
    assert.equal(parsedAt.vkFormat, VK_FORMAT_BC5_UNORM_BLOCK);
    assert.equal(parsedAt.supercompressionScheme, KTX_SS_ZLIB);
    assert.equal(parsedAt.levelCount, 8);

    const pngN = verifyPng(packed.normalPng);
    assert.equal(pngN.width, 64);
    assert.equal(pngN.height, 64);
    assert.equal(pngN.colorType, 2); // RGB8

    const pngAt = verifyPng(packed.atPng);
    assert.equal(pngAt.width, 64);
    assert.equal(pngAt.height, 64);
    assert.equal(pngAt.colorType, 2);
  });

  it('writes Rule 5 provenance artifacts and rejects manifest budgets that exceed limits', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arcward-frond-test-'));
    try {
      const plate = makeSyntheticFrondPlate(64);
      const packed = packFrondCard(plate, { id: 'orchid-spire-petal', size: 64, fallbackSize: 32 });
      const meta = FROND_CARD_CATALOG.find((c) => c.id === 'orchid-spire-petal');
      assert.ok(meta);
      const entry = writeFrondCardArtifacts(dir, packed, {
        generatorModel: 'nano-banana-3',
        generatedDate: '2026-12-13',
        sourceSha256: frondSha256Hex(plate),
        prompt: meta.prompt,
        targetSpecies: meta.targetSpecies,
        normalStrength: meta.normalStrength,
        alphaThreshold: meta.alphaThreshold,
        sdfRadiusPx: meta.sdfRadiusPx,
        transmissionBase: meta.transmissionBase,
      });
      const manifest = writeFrondManifest(dir, [entry]);
      assert.equal(manifest.version, 1);
      assert.equal(manifest.cards.length, 1);
      assert.ok(existsSync(join(dir, 'orchid-spire-petal/prompt.json')));
      assert.ok(existsSync(join(dir, 'orchid-spire-petal/SOURCE.md')));
      assert.ok(existsSync(join(dir, 'manifest.json')));

      // Reject card over 300 KB budget.
      assert.throws(
        () =>
          writeFrondManifest(dir, [
            {
              ...entry,
              bc: {
                ...entry.bc,
                normal: { ...entry.bc.normal, bytes: FROND_CARD_TOTAL_MAX_BYTES + 1 },
              },
            },
          ]),
        /per-card budget/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('verifies all 4 committed Nano Banana 3 frond cards under assets/flora/fronds/ (SHA-256, KTX2/PNG, budgets, Rule 5)', () => {
    const manifestPath = join(COMMITTED_FRONDS_DIR, 'manifest.json');
    assert.ok(existsSync(manifestPath), 'assets/flora/fronds/manifest.json must be committed');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as FrondManifest;

    assert.equal(manifest.version, 1);
    assert.equal(manifest.normalConvention, 'opengl-plus-y');
    assert.equal(manifest.cards.length, FROND_CARD_IDS.length);
    assert.ok(
      manifest.totalBytes <= FROND_LIBRARY_TOTAL_MAX_BYTES,
      `combined frond size ${manifest.totalBytes} exceeds ${FROND_LIBRARY_TOTAL_MAX_BYTES} B`,
    );

    let summedTotal = 0;
    for (const id of FROND_CARD_IDS) {
      const card = manifest.cards.find((c) => c.id === id);
      assert.ok(card, `missing card ${id} in manifest.json`);
      assert.ok(card.coverageFraction > 0.1 && card.coverageFraction < 0.85);
      assert.ok(card.meanTransmission > 0.25 && card.meanTransmission < 0.9);

      const files = [
        {
          info: card.bc.normal,
          kind: 'ktx2' as const,
          maxBytes: FROND_NORMAL_KTX2_MAX_BYTES,
          dim: FROND_BC5_SIZE,
        },
        {
          info: card.bc.at,
          kind: 'ktx2' as const,
          maxBytes: FROND_AT_KTX2_MAX_BYTES,
          dim: FROND_BC5_SIZE,
        },
        {
          info: card.fallback.normal,
          kind: 'png' as const,
          maxBytes: 120_000,
          dim: FROND_FALLBACK_SIZE,
        },
        {
          info: card.fallback.at,
          kind: 'png' as const,
          maxBytes: 120_000,
          dim: FROND_FALLBACK_SIZE,
        },
      ];

      let cardTotal = 0;
      for (const f of files) {
        const abs = join(COMMITTED_FRONDS_DIR, f.info.path);
        assert.ok(existsSync(abs), `missing committed frond file ${f.info.path}`);
        const raw = readFileSync(abs);
        assert.equal(raw.byteLength, f.info.bytes, `byte length mismatch for ${f.info.path}`);
        assert.equal(frondSha256Hex(raw), f.info.sha256, `SHA-256 mismatch for ${f.info.path}`);
        assert.ok(
          raw.byteLength <= f.maxBytes,
          `${f.info.path} exceeded budget (${raw.byteLength} > ${f.maxBytes})`,
        );
        if (f.kind === 'ktx2') {
          const parsed = parseKtx2(raw);
          assert.equal(parsed.vkFormat, VK_FORMAT_BC5_UNORM_BLOCK);
          assert.equal(parsed.supercompressionScheme, KTX_SS_ZLIB);
          assert.equal(parsed.pixelWidth, f.dim);
          assert.equal(parsed.pixelHeight, f.dim);
          assert.equal(parsed.levelCount, f.info.mipCount);
        } else {
          const png = verifyPng(raw);
          assert.equal(png.width, f.dim);
          assert.equal(png.height, f.dim);
          assert.equal(png.colorType, 2);
        }
        cardTotal += raw.byteLength;
      }

      assert.ok(
        cardTotal <= FROND_CARD_TOTAL_MAX_BYTES,
        `card ${id} total ${cardTotal} exceeds 300 KB`,
      );
      summedTotal += cardTotal;

      // Verify Rule 5 provenance files and zero local filesystem paths.
      const promptPath = join(COMMITTED_FRONDS_DIR, id, 'prompt.json');
      const sourcePath = join(COMMITTED_FRONDS_DIR, id, 'SOURCE.md');
      assert.ok(existsSync(promptPath), `missing ${id}/prompt.json`);
      assert.ok(existsSync(sourcePath), `missing ${id}/SOURCE.md`);
      const promptText = readFileSync(promptPath, 'utf8');
      const sourceText = readFileSync(sourcePath, 'utf8');
      const absPathRe = /\/(?:Users|home)\/|[A-Za-z]:\\/i;
      assert.equal(absPathRe.test(promptText), false, `absolute path leaked in ${id}/prompt.json`);
      assert.equal(absPathRe.test(sourceText), false, `absolute path leaked in ${id}/SOURCE.md`);
      const parsedPrompt = JSON.parse(promptText) as Record<string, unknown>;
      assert.equal(parsedPrompt.id, id);
      assert.equal(parsedPrompt.licence, 'CC0-1.0');
      assert.equal(parsedPrompt.generatorModel, 'nano-banana-3');
    }
    assert.equal(summedTotal, manifest.totalBytes);
  });
});
