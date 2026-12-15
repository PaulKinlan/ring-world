// Node unit tests for terrain surface layer weights, triplanar continuity, height blending,
// province palette packing, manifest validation, and committed KTX 2.0 BC5 decoding (#161).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { provinceStyles } from '@arcward/content';
import { NEUTRAL_SEASON_LOOK, QUALITY_TIERS, type SeasonLook } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  ACTIVE_PROVINCE_1K_MAX_BYTES,
  ACTIVE_PROVINCE_2K_MAX_BYTES,
  ALIEN_SURFACE_IDS,
  activeProvinceSurfaceIds,
  applySeasonDryGrass,
  buildProvinceSurfaceSet,
  computeDetailFade,
  computeEffectiveSnowLineM,
  computeLayerWeights,
  computeSnowFactor,
  computeSurfaceTransferBytes,
  computeTerrainSnowAltitudeThresholdM,
  computeTriplanarFactor,
  computeTriplanarWeights,
  createSurfaceLibrary,
  evaluateStrataTint,
  FOUNDATION_SURFACE_ID,
  generateRgbaMipChain,
  hasSeasonLyingSnow,
  heightBlendWeights,
  isSurfacesEnabled,
  KTX_SS_NONE,
  KTX_SS_ZLIB,
  ktx2Bc5MipLayout,
  packSurfaceUniforms,
  parseKtx2Bc5,
  parseKtx2Bc5Header,
  parseSurfaceManifest,
  prioritizedSurfaceIds,
  resolveProvinceSurfaceSet,
  SURFACE_CANOPY_A_WORD,
  SURFACE_CANOPY_B_WORD,
  SURFACE_COUNT,
  SURFACE_DEFAULTS,
  SURFACE_FOG_HUE_SHIFT_WORD,
  SURFACE_IDS,
  SURFACE_INDEX,
  SURFACE_META_SLOTS,
  SURFACE_UNIFORMS_BYTES,
  selectSurfaceFormat,
  surfaceMaxLayersForQuality,
  surfaceTierForQuality,
  TERRAIN_MATERIAL_WGSL,
  terrainMaterialWgsl,
  VK_FORMAT_BC5_UNORM_BLOCK,
} from './index.ts';

const repoRoot = resolve(fileURLToPath(import.meta.url), '../../../../../..');
const surfacesDir = resolve(repoRoot, 'assets/surfaces');

describe('terrain surface material weight mirror (#161)', () => {
  it('produces non-negative triplanar weights summing strictly to 1 across the sphere', () => {
    const samples = 500;
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < samples; i++) {
      const z = 1 - (2 * (i + 0.5)) / samples;
      const r = Math.sqrt(Math.max(0, 1 - z * z));
      const a = golden * i;
      const w = computeTriplanarWeights(r * Math.cos(a), r * Math.sin(a), z);
      expect(w[0]).toBeGreaterThanOrEqual(0);
      expect(w[1]).toBeGreaterThanOrEqual(0);
      expect(w[2]).toBeGreaterThanOrEqual(0);
      expect(w[0] + w[1] + w[2]).toBeCloseTo(1, 10);
    }
    // Cardinals, diagonals, and degenerate zero fallback.
    expect(computeTriplanarWeights(0, 0, 1)[2]).toBeGreaterThan(0.999);
    expect(computeTriplanarWeights(1, 0, 0)[0]).toBeGreaterThan(0.999);
    const diag = computeTriplanarWeights(1, 1, 1);
    expect(diag[0]).toBeCloseTo(1 / 3, 10);
    expect(diag[1]).toBeCloseTo(1 / 3, 10);
    expect(diag[2]).toBeCloseTo(1 / 3, 10);
    expect(computeTriplanarWeights(0, 0, 0)[2]).toBeGreaterThan(0.999);
  });

  it('keeps triplanar axis weights and cliff factor continuous across axis planes and diagonals', () => {
    const eps = 1e-4;
    const probes: readonly [number, number, number][] = [
      [1, 1, 1],
      [1, 1, 0],
      [0, 0, 1],
      [0, 0, -1],
      [0.7, 0.7, 0.14],
      [-0.6, 0.56, 0.57],
      [0.35, -0.52, 0.78],
      [0.58, -0.59, 0.56],
    ];
    for (const [nx, ny, nz] of probes) {
      const base = computeTriplanarWeights(nx, ny, nz);
      const deltas: readonly [number, number, number][] = [
        [eps, 0, 0],
        [0, eps, 0],
        [0, 0, eps],
        [-eps, eps, -eps],
      ];
      for (const [dx, dy, dz] of deltas) {
        const next = computeTriplanarWeights(nx + dx, ny + dy, nz + dz);
        const maxJump = Math.max(
          Math.abs(next[0] - base[0]),
          Math.abs(next[1] - base[1]),
          Math.abs(next[2] - base[2]),
        );
        expect(maxJump).toBeLessThan(2e-3);
      }
    }
    // Triplanar factor is 0 on flat ground, 1 on vertical cliffs, and monotone without jumps.
    expect(computeTriplanarFactor(1.0)).toBe(0);
    expect(computeTriplanarFactor(0.8)).toBe(0);
    expect(computeTriplanarFactor(0.5)).toBe(1);
    expect(computeTriplanarFactor(0.0)).toBe(1);
    let prev = computeTriplanarFactor(1.0);
    for (let i = 1; i <= 200; i++) {
      const nz = 1.0 - i / 200;
      const cur = computeTriplanarFactor(nz);
      expect(cur).toBeGreaterThanOrEqual(prev - 1e-12);
      expect(cur - prev).toBeLessThan(0.06);
      prev = cur;
    }
  });

  it('returns layer weights summing to 1 across both laptop (<= 2 layers) and hero (4 layers)', () => {
    const slopes = [0, 0.05, 0.12, 0.25, 0.4, 0.65, 1.0];
    const heights = [-5, 0, 80, 450, 900, 1800];
    const moistures = [0, 0.25, 0.6, 1.0];
    const matIds = [0, 1, 2, 3, 4, 5];

    for (const maxLayers of [2, 4] as const) {
      for (const slope of slopes) {
        for (const heightM of heights) {
          for (const moisture of moistures) {
            for (const materialId of matIds) {
              const w = computeLayerWeights({ slope, heightM, moisture, materialId, maxLayers });
              let sum = 0;
              let nonZero = 0;
              for (const v of w) {
                expect(v).toBeGreaterThanOrEqual(0);
                expect(Number.isFinite(v)).toBe(true);
                sum += v;
                if (v > 0) nonZero++;
              }
              expect(sum).toBeCloseTo(1, 10);
              expect(nonZero).toBeLessThanOrEqual(maxLayers);
            }
          }
        }
      }
    }

    // Flat dry grass prefers flat slot; steep rock prefers cliff slot; flat wet sand elevates wet slot.
    expect(
      computeLayerWeights({
        slope: 0.02,
        heightM: 20,
        moisture: 0,
        materialId: 2,
        maxLayers: 4,
      })[0],
    ).toBeGreaterThan(0.75);
    expect(
      computeLayerWeights({
        slope: 0.7,
        heightM: 300,
        moisture: 0,
        materialId: 3,
        maxLayers: 4,
      })[2],
    ).toBeGreaterThan(0.7);
    expect(
      computeLayerWeights({
        slope: 0.01,
        heightM: 0.5,
        moisture: 1,
        materialId: 1,
        maxLayers: 4,
      })[3],
    ).toBeGreaterThan(0.6);
  });

  it('height-blends continuously, keeps zero weights zero, favors higher relief, and sums to 1', () => {
    const equalBase = [0.5, 0.5, 0, 0] as const;
    const raised = heightBlendWeights(equalBase, [0.85, 0.25, 0.99, 0.99], 0.18);
    expect(raised[0]).toBeGreaterThan(0.95);
    expect(raised[2]).toBe(0);
    expect(raised[3]).toBe(0);
    expect(raised[0] + raised[1] + raised[2] + raised[3]).toBeCloseTo(1, 10);

    // Entering layer from weight 0 transitions smoothly without jumping even with height = 1.0.
    let prev = heightBlendWeights([1, 0, 0, 0], [0.2, 1.0, 0, 0], 0.18);
    expect(prev[1]).toBe(0);
    for (let i = 1; i <= 400; i++) {
      const t = i / 400;
      const cur = heightBlendWeights([1 - t, t, 0, 0], [0.2, 1.0, 0, 0], 0.18);
      expect(cur[0] + cur[1] + cur[2] + cur[3]).toBeCloseTo(1, 10);
      expect(Math.abs(cur[1] - prev[1])).toBeLessThan(0.08);
      prev = cur;
    }
  });

  it('fades detail monotonically to 0 at far distances and computes snow & strata cleanly', () => {
    expect(computeDetailFade(0)).toBe(1);
    expect(computeDetailFade(20)).toBe(1);
    expect(computeDetailFade(120)).toBeGreaterThan(0);
    expect(computeDetailFade(120)).toBeLessThan(1);
    expect(computeDetailFade(240)).toBe(0);
    expect(computeDetailFade(1000)).toBe(0);

    expect(computeSnowFactor(50, 0.05, 2, 700)).toBe(0);
    expect(computeSnowFactor(900, 0.05, 2, 700)).toBe(1);
    expect(computeSnowFactor(50, 0.05, 4, 700)).toBeGreaterThan(0.9);

    expect(evaluateStrataTint(10, 20, 100, 0, 1 / 80, [0.9, 0.7, 0.5], [0.4, 0.25, 0.2])).toEqual([
      1, 1, 1,
    ]);
    const bandA = evaluateStrataTint(0, 0, 20, 0.45, 1 / 80, [0.9, 0.7, 0.5], [0.35, 0.2, 0.18]);
    const bandB = evaluateStrataTint(0, 0, 60, 0.45, 1 / 80, [0.9, 0.7, 0.5], [0.35, 0.2, 0.18]);
    expect(
      Math.hypot(bandA[0] - bandB[0], bandA[1] - bandB[1], bandA[2] - bandB[2]),
    ).toBeGreaterThan(0.15);
  });
});

describe('surface manifest, KTX 2.0 BC5 decoder, and province packing (#161)', () => {
  it('validates committed assets/surfaces/manifest.json against SURFACE_IDS and defaults', () => {
    const raw = JSON.parse(readFileSync(resolve(surfacesDir, 'manifest.json'), 'utf8')) as unknown;
    const manifest = parseSurfaceManifest(raw);
    expect(manifest.surfaces).toHaveLength(SURFACE_COUNT);
    for (let i = 0; i < SURFACE_COUNT; i++) {
      const entry = manifest.surfaces[i];
      if (!entry) throw new Error(`missing surface entry at ${i}`);
      expect(entry.id).toBe(SURFACE_IDS[i]);
      const def = SURFACE_DEFAULTS[entry.id];
      expect(entry.defaultTileSizeM).toBeCloseTo(def.defaultTileSizeM, 4);
      expect(entry.stats.meanHeight).toBeCloseTo(def.meanHeight, 4);
      expect(entry.stats.meanRoughness).toBeCloseTo(def.meanRoughness, 4);
    }
    expect(() => parseSurfaceManifest({ version: 2 })).toThrow();
  });

  it('decodes committed ZLIB-supercompressed BC5 KTX 2.0 normal and hr assets via Web streams', async () => {
    const normalBytes = new Uint8Array(
      readFileSync(resolve(surfacesDir, '1k/bc/rock-layered.normal.ktx2')),
    );
    const parsedNormal = await parseKtx2Bc5(normalBytes);
    expect(parsedNormal.vkFormat).toBe(VK_FORMAT_BC5_UNORM_BLOCK);
    expect(parsedNormal.supercompressionScheme).toBe(KTX_SS_ZLIB);
    expect(parsedNormal.width).toBe(1024);
    expect(parsedNormal.height).toBe(1024);
    expect(parsedNormal.levelCount).toBe(11);
    expect(parsedNormal.levels[0]?.data.byteLength).toBe(
      ktx2Bc5MipLayout(1024, 1024, 0).byteLength,
    );
    expect(parsedNormal.levels[10]?.width).toBe(1);
    expect(parsedNormal.levels[10]?.data.byteLength).toBe(16);

    const hrBytes = new Uint8Array(
      readFileSync(resolve(surfacesDir, '1k/bc/rock-layered.hr.ktx2')),
    );
    const parsedHr = await parseKtx2Bc5(hrBytes);
    expect(parsedHr.width).toBe(512);
    expect(parsedHr.height).toBe(512);
    expect(parsedHr.levelCount).toBe(10);

    expect(() => parseKtx2Bc5Header(new Uint8Array(12))).toThrow();
    expect(() => parseKtx2Bc5Header(new Uint8Array(120))).toThrow();
    expect(() => parseKtx2Bc5Header(normalBytes.subarray(0, 96))).toThrow();
  });

  it('maps every authored province style to distinct tints, quality tiers, and valid uniforms', () => {
    expect(surfaceTierForQuality('low')).toBe(
      QUALITY_TIERS.laptop.surfaceDetailMapSize <= 1024 ? '1k' : '2k',
    );
    expect(surfaceTierForQuality('high')).toBe(
      QUALITY_TIERS.hero.surfaceDetailMapSize <= 1024 ? '1k' : '2k',
    );
    // Fallback PNG format caps cleanly at '1k' even on high quality (#6476).
    expect(surfaceTierForQuality('high', 'fallback')).toBe('1k');
    expect(surfaceMaxLayersForQuality('low')).toBe(2);
    expect(surfaceMaxLayersForQuality('high')).toBe(4);
    expect(selectSurfaceFormat(new Set(['texture-compression-bc']))).toBe('bc');
    expect(selectSurfaceFormat(new Set())).toBe('fallback');
    expect(isSurfacesEnabled(new Set(['surfaces']))).toBe(true);
    expect(isSurfacesEnabled(new Set(['shadows']))).toBe(false);

    for (const style of provinceStyles) {
      const set = buildProvinceSurfaceSet(style);
      expect(resolveProvinceSurfaceSet(style.id)).toEqual(set);
      const prio = prioritizedSurfaceIds(set);
      expect(prio).toHaveLength(SURFACE_COUNT);
      expect(new Set(prio).size).toBe(SURFACE_COUNT);
      for (const id of set.layers) {
        expect(SURFACE_INDEX[id]).toBeGreaterThanOrEqual(0);
        expect(SURFACE_INDEX[id]).toBeLessThan(SURFACE_COUNT);
      }
    }

    const banded = resolveProvinceSurfaceSet('banded-reach');
    const redwold = resolveProvinceSurfaceSet('redwold');
    const blue = resolveProvinceSurfaceSet('blue-shelf');
    const bloom = resolveProvinceSurfaceSet('bloom-downs');
    expect(banded.strataStepM).toBe(80);
    expect(banded.strataStrength).toBeGreaterThan(0.35);
    expect(bloom.strataStrength).toBeGreaterThan(0.15);
    expect(bloom.snowLineM).toBeGreaterThanOrEqual(1400);
    expect(banded.tints[0]).not.toEqual(redwold.tints[0]);
    expect(redwold.tints[0]).not.toEqual(blue.tints[0]);

    const buf = packSurfaceUniforms({
      enabled: true,
      quality: 'low',
      province: banded,
      residentMask: { [SURFACE_INDEX['rock-layered']]: true },
    });
    expect(buf.byteLength).toBe(SURFACE_UNIFORMS_BYTES);
    const f32 = new Float32Array(buf);
    const u32 = new Uint32Array(buf);
    expect(f32[0]).toBe(1);
    expect(f32[1]).toBe(2);
    expect(f32[2]).toBeCloseTo(0.86, 4);
    expect(f32[3]).toBeCloseTo(0.64, 4);
    expect(f32[5]).toBeGreaterThanOrEqual(320);
    expect(f32[7]).toBeGreaterThanOrEqual(1400);
    expect(u32[26]).toBe(SURFACE_INDEX['rock-layered']);
    expect(f32[44 + SURFACE_INDEX['rock-layered'] * 4 + 3]).toBe(1);
    expect(f32[44 + SURFACE_INDEX.moss * 4 + 3]).toBe(0);

    // Province-matched far-forest canopy uniforms packed at vec4 43..44 (words 172..179).
    const bloomBuf = packSurfaceUniforms({ enabled: true, quality: 'high', province: bloom });
    const bloomF32 = new Float32Array(bloomBuf);
    expect(bloom.canopyStrength).toBeGreaterThan(0.7);
    expect(bloom.canopyColorA?.[0]).toBeGreaterThan(bloom.canopyColorA?.[1] ?? 1);
    expect(bloomF32[SURFACE_CANOPY_A_WORD]).toBeCloseTo(bloom.canopyColorA?.[0] ?? 0, 5);
    expect(bloomF32[SURFACE_CANOPY_A_WORD + 3]).toBeCloseTo(bloom.canopyStrength ?? 0, 5);
    expect(bloomF32[SURFACE_CANOPY_B_WORD + 3]).toBeGreaterThanOrEqual(220);
    expect(bloom.canopyColorA).not.toEqual(blue.canopyColorA);
  });

  it('rebinds terrain-material.wgsl across bind groups 0..3 and rejects invalid groups', () => {
    expect(TERRAIN_MATERIAL_WGSL).toContain('fn evaluateTerrainSurface(');
    expect(TERRAIN_MATERIAL_WGSL).toContain('fn evaluateTerrainSurfaceGrad(');
    expect(terrainMaterialWgsl(3)).toBe(TERRAIN_MATERIAL_WGSL);
    const g1 = terrainMaterialWgsl(1);
    expect(g1.match(/@group\(1\) @binding\(/g)).toHaveLength(4);
    expect(g1).not.toMatch(/@group\(3\)\s+@binding\(/);
    expect(() => terrainMaterialWgsl(-1)).toThrow();
    expect(() => terrainMaterialWgsl(4)).toThrow();
  });

  it('rejects malformed ZLIB payloads without unhandled rejections and rejects mismatched KTX_SS_NONE lengths', async () => {
    const sample = new Uint8Array(
      readFileSync(resolve(surfacesDir, '1k/bc/rock-layered.normal.ktx2')),
    );
    const sampleView = new DataView(sample.buffer, sample.byteOffset, sample.byteLength);
    const sampleDfdOff = sampleView.getUint32(48, true);
    const sampleDfdLen = sampleView.getUint32(52, true);
    const dfd = sample.subarray(sampleDfdOff, sampleDfdOff + sampleDfdLen);

    const makeSingleMipKtx2 = (
      scheme: typeof KTX_SS_NONE | typeof KTX_SS_ZLIB,
      payload: Uint8Array,
      uncompressedByteLength: number,
    ): Uint8Array => {
      const dfdOffset = 80 + 24;
      const dataOffset = dfdOffset + dfd.byteLength;
      const buf = new Uint8Array(dataOffset + payload.byteLength);
      buf.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a], 0);
      const view = new DataView(buf.buffer);
      view.setUint32(12, VK_FORMAT_BC5_UNORM_BLOCK, true);
      view.setUint32(16, 1, true);
      view.setUint32(20, 4, true);
      view.setUint32(24, 4, true);
      view.setUint32(28, 0, true);
      view.setUint32(32, 0, true);
      view.setUint32(36, 1, true);
      view.setUint32(40, 1, true);
      view.setUint32(44, scheme, true);
      view.setUint32(48, dfdOffset, true);
      view.setUint32(52, dfd.byteLength, true);
      view.setBigUint64(80, BigInt(dataOffset), true);
      view.setBigUint64(88, BigInt(payload.byteLength), true);
      view.setBigUint64(96, BigInt(uncompressedByteLength), true);
      buf.set(dfd, dfdOffset);
      buf.set(payload, dataOffset);
      return buf;
    };

    const shortRaw = makeSingleMipKtx2(KTX_SS_NONE, new Uint8Array(8), 16);
    await expect(parseKtx2Bc5(shortRaw)).rejects.toThrow(/does not match expected 16 bytes/);

    const validRaw = makeSingleMipKtx2(KTX_SS_NONE, new Uint8Array(16).fill(7), 16);
    const parsedRaw = await parseKtx2Bc5(validRaw);
    expect(parsedRaw.levels[0]?.data.byteLength).toBe(16);

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const badZlib = makeSingleMipKtx2(KTX_SS_ZLIB, new Uint8Array([0xff, 0x00, 0xde, 0xad]), 16);
      await expect(parseKtx2Bc5(badZlib)).rejects.toThrow();
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('honors caller overrides when resolving an explicit ProvinceStyleData object while caching string lookups', () => {
    const base = provinceStyles.find((s) => s.id === 'banded-reach');
    if (!base) throw new Error('missing banded-reach fixture');
    const cachedA = resolveProvinceSurfaceSet('banded-reach');
    const cachedB = resolveProvinceSurfaceSet('banded-reach');
    expect(cachedA).toBe(cachedB);

    const override = resolveProvinceSurfaceSet({
      ...base,
      paletteOffsets: {
        ...base.paletteOffsets,
        rock: [0.2, -0.15, 0.25],
      },
    });
    expect(override).not.toBe(cachedA);
    expect(override.tints[2]).not.toEqual(cachedA.tints[2]);
    // Must not poison the string-keyed cache.
    expect(resolveProvinceSurfaceSet('banded-reach')).toBe(cachedA);
  });

  it('guards ktx2 shift wrap, mip bounds, non-finite weights, and SurfaceLibrary lifecycle (#691)', async () => {
    // level >= 32 must clamp to 1x1 rather than wrapping shift mod 32 back to baseWidth.
    expect(ktx2Bc5MipLayout(1024, 1024, 32)).toMatchObject({ width: 1, height: 1 });
    expect(ktx2Bc5MipLayout(1024, 1024, 64)).toMatchObject({ width: 1, height: 1 });

    // parseKtx2Bc5Header rejects levelCount exceeding floor(log2(max(w, h))) + 1.
    const badHeader = new Uint8Array(80 + 24 * 10 + 28);
    badHeader.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const dv = new DataView(badHeader.buffer);
    dv.setUint32(12, VK_FORMAT_BC5_UNORM_BLOCK, true);
    dv.setUint32(16, 1, true);
    dv.setUint32(20, 4, true);
    dv.setUint32(24, 4, true);
    dv.setUint32(36, 1, true);
    dv.setUint32(40, 10, true); // max for 4x4 is 3
    dv.setUint32(44, KTX_SS_NONE, true);
    expect(() => parseKtx2Bc5Header(badHeader)).toThrow(/exceeds max mip chain/);

    // generateRgbaMipChain rejects invalid dimensions.
    expect(() =>
      generateRgbaMipChain({ width: 0, height: 4, data: new Uint8Array(0) }, false),
    ).toThrow(RangeError);

    // Non-finite weight/strata inputs stay finite.
    expect(computeTriplanarWeights(Number.NaN, 0, 1)).toEqual([0, 0, 1]);
    expect(computeTriplanarFactor(Number.NaN)).toBe(0);
    const lw = computeLayerWeights({
      slope: Number.NaN,
      heightM: Number.NaN,
      moisture: Number.NaN,
      materialId: 2,
      maxLayers: 4,
    });
    expect(lw.every((v) => Number.isFinite(v))).toBe(true);
    const hb = heightBlendWeights([Number.NaN, 1, 0, 0], [Number.NaN, 0.5, 0, 0], Number.NaN);
    expect(hb.every((v) => Number.isFinite(v))).toBe(true);
    expect(computeDetailFade(Number.NaN)).toBe(1);
    expect(computeSnowFactor(Number.NaN, Number.NaN, 2, 900)).toBe(0);
    expect(evaluateStrataTint(Number.NaN, 0, 10, 0.5, 0.02, [1, 1, 1], [0.5, 0.5, 0.5])).toEqual([
      1, 1, 1,
    ]);

    // SurfaceLibrary ignores setQuality() after destroy() and sanitizes NaN maxConcurrency.
    const origStage = (globalThis as { GPUShaderStage?: { FRAGMENT: number; COMPUTE: number } })
      .GPUShaderStage;
    const origBuf = (globalThis as { GPUBufferUsage?: { UNIFORM: number; COPY_DST: number } })
      .GPUBufferUsage;
    const origTex = (
      globalThis as { GPUTextureUsage?: { TEXTURE_BINDING: number; COPY_DST: number } }
    ).GPUTextureUsage;
    (globalThis as { GPUShaderStage?: { FRAGMENT: number; COMPUTE: number } }).GPUShaderStage = {
      FRAGMENT: 2,
      COMPUTE: 4,
    };
    (globalThis as { GPUBufferUsage?: { UNIFORM: number; COPY_DST: number } }).GPUBufferUsage = {
      UNIFORM: 1,
      COPY_DST: 2,
    };
    (
      globalThis as { GPUTextureUsage?: { TEXTURE_BINDING: number; COPY_DST: number } }
    ).GPUTextureUsage = { TEXTURE_BINDING: 4, COPY_DST: 2 };
    try {
      let samplerCreates = 0;
      let bindGroupCreates = 0;
      let cancelledManifest = false;
      const mockDevice = {
        features: new Set<string>(),
        queue: { writeTexture() {}, writeBuffer() {} },
        createBindGroupLayout: () => ({}),
        createBuffer: () => ({ destroy() {} }),
        createTexture: () => ({ createView: () => ({}), destroy() {} }),
        createSampler: () => {
          samplerCreates++;
          return {};
        },
        createBindGroup: () => {
          bindGroupCreates++;
          return {};
        },
      } as unknown as GPUDevice;

      const lib = createSurfaceLibrary(mockDevice, {
        quality: 'low',
        maxConcurrency: Number.NaN,
        fetchFn: async () =>
          new Response(
            new ReadableStream({
              cancel() {
                cancelledManifest = true;
              },
            }),
            { status: 500 },
          ),
      });
      const report = await lib.startStreaming();
      expect(report.failed.length).toBe(activeProvinceSurfaceIds(lib.province).length);
      expect(cancelledManifest).toBe(true);
      const samplersBefore = samplerCreates;
      const bgsBefore = bindGroupCreates;
      lib.destroy();
      lib.setQuality('high');
      expect(samplerCreates).toBe(samplersBefore);
      expect(bindGroupCreates).toBe(bgsBefore);
    } finally {
      (globalThis as { GPUShaderStage?: { FRAGMENT: number; COMPUTE: number } }).GPUShaderStage =
        origStage;
      (globalThis as { GPUBufferUsage?: { UNIFORM: number; COPY_DST: number } }).GPUBufferUsage =
        origBuf;
      (
        globalThis as { GPUTextureUsage?: { TEXTURE_BINDING: number; COPY_DST: number } }
      ).GPUTextureUsage = origTex;
    }
  });

  it('destroys partial GPU resources on OOM and caches quality samplers across setQuality toggles (#829)', async () => {
    const withMockWebGpu = async (fn: () => Promise<void> | void) => {
      const g = globalThis as {
        GPUShaderStage?: { FRAGMENT: number; COMPUTE: number };
        GPUBufferUsage?: { UNIFORM: number; COPY_DST: number };
        GPUTextureUsage?: { TEXTURE_BINDING: number; COPY_DST: number };
      };
      const origStage = g.GPUShaderStage;
      const origBuf = g.GPUBufferUsage;
      const origTex = g.GPUTextureUsage;
      g.GPUShaderStage = { FRAGMENT: 2, COMPUTE: 4 };
      g.GPUBufferUsage = { UNIFORM: 1, COPY_DST: 2 };
      g.GPUTextureUsage = { TEXTURE_BINDING: 4, COPY_DST: 2 };
      try {
        await fn();
      } finally {
        g.GPUShaderStage = origStage;
        g.GPUBufferUsage = origBuf;
        g.GPUTextureUsage = origTex;
      }
    };

    const makeMockDevice = (opts?: {
      failTextureOnCall?: number;
      failSamplerOnCall?: number;
      failBindGroupOnCall?: number;
    }) => {
      let textureCall = 0;
      let samplerCall = 0;
      let bindGroupCall = 0;
      const liveTextures = new Set<number>();
      const liveBuffers = new Set<number>();
      const destroyedTextures: number[] = [];
      const destroyedBuffers: number[] = [];
      const createdSamplers: Array<{ id: number; maxAnisotropy?: number }> = [];
      const createdBindGroups: Array<{ id: number; samplerId: number }> = [];

      const device = {
        features: new Set<string>(),
        queue: { writeTexture() {}, writeBuffer() {} },
        createBindGroupLayout: () => ({}),
        createBuffer: () => {
          const id = liveBuffers.size + destroyedBuffers.length + 1;
          liveBuffers.add(id);
          return {
            destroy() {
              if (liveBuffers.delete(id)) destroyedBuffers.push(id);
            },
          };
        },
        createTexture: () => {
          textureCall++;
          if (opts?.failTextureOnCall === textureCall) {
            throw new Error(`mock OOM createTexture #${textureCall}`);
          }
          const id = textureCall;
          liveTextures.add(id);
          return {
            createView: () => ({ textureId: id }),
            destroy() {
              if (liveTextures.delete(id)) destroyedTextures.push(id);
            },
          };
        },
        createSampler: (desc?: GPUSamplerDescriptor) => {
          samplerCall++;
          if (opts?.failSamplerOnCall === samplerCall) {
            throw new Error(`mock OOM createSampler #${samplerCall}`);
          }
          const samplerObj = { id: samplerCall, maxAnisotropy: desc?.maxAnisotropy };
          createdSamplers.push(samplerObj);
          return samplerObj;
        },
        createBindGroup: (desc: GPUBindGroupDescriptor) => {
          bindGroupCall++;
          if (opts?.failBindGroupOnCall === bindGroupCall) {
            throw new Error(`mock OOM createBindGroup #${bindGroupCall}`);
          }
          const entries = [...desc.entries];
          const samplerEntry = entries.find((e) => e.binding === 3);
          const bgObj = {
            id: bindGroupCall,
            samplerId: (samplerEntry?.resource as { id?: number } | undefined)?.id ?? -1,
          };
          createdBindGroups.push(bgObj);
          return bgObj;
        },
      } as unknown as GPUDevice;

      return {
        device,
        liveTextures,
        liveBuffers,
        destroyedTextures,
        destroyedBuffers,
        createdSamplers,
        createdBindGroups,
      };
    };

    const manifestJson = JSON.parse(readFileSync(resolve(surfacesDir, 'manifest.json'), 'utf8'));

    await withMockWebGpu(async () => {
      // 1a. Init OOM on hr placeholder texture (#2) destroys normal placeholder (#1) + uniformBuffer.
      const mockHrOom = makeMockDevice({ failTextureOnCall: 2 });
      expect(() => createSurfaceLibrary(mockHrOom.device, { quality: 'low' })).toThrow(
        /createTexture #2/,
      );
      expect(mockHrOom.liveTextures.size).toBe(0);
      expect(mockHrOom.liveBuffers.size).toBe(0);
      expect(mockHrOom.destroyedTextures).toEqual([1]);
      expect(mockHrOom.destroyedBuffers).toEqual([1]);

      // 1b. Init OOM on createBindGroup destroys both placeholder textures + uniformBuffer.
      const mockBgInitOom = makeMockDevice({ failBindGroupOnCall: 1 });
      expect(() => createSurfaceLibrary(mockBgInitOom.device, { quality: 'low' })).toThrow(
        /createBindGroup #1/,
      );
      expect(mockBgInitOom.liveTextures.size).toBe(0);
      expect(mockBgInitOom.liveBuffers.size).toBe(0);
      expect(mockBgInitOom.destroyedTextures).toEqual([1, 2]);
      expect(mockBgInitOom.destroyedBuffers).toEqual([1]);

      // 2. allocateTierArrays OOM on createBindGroup destroys both nextNormal (#3) + nextHr (#4),
      //    preserves fallback bindGroup & live fallback textures, and cleans everything on destroy().
      const mockTierBgOom = makeMockDevice({ failBindGroupOnCall: 2 });
      const libOom = createSurfaceLibrary(mockTierBgOom.device, {
        quality: 'low',
        formatOverride: 'fallback',
        fetchFn: async () => new Response(JSON.stringify(manifestJson), { status: 200 }),
      });
      const initialBg = libOom.bindGroup;
      const report = await libOom.startStreaming();
      expect(libOom.state).toBe('error');
      expect(report.failed.length).toBe(activeProvinceSurfaceIds(libOom.province).length);
      expect(libOom.bindGroup).toBe(initialBg);
      expect(mockTierBgOom.liveTextures).toEqual(new Set([1, 2]));
      expect(mockTierBgOom.destroyedTextures).toEqual([4, 3]);
      libOom.destroy();
      expect(mockTierBgOom.liveTextures.size).toBe(0);
      expect(mockTierBgOom.liveBuffers.size).toBe(0);

      // 3. Repeated setQuality('low' <-> 'high') toggles reuse cached samplers (at most 2 created).
      const mockCache = makeMockDevice();
      const libCache = createSurfaceLibrary(mockCache.device, { quality: 'low' });
      expect(mockCache.createdSamplers.length).toBe(1);
      expect(mockCache.createdSamplers[0]?.maxAnisotropy).toBe(4);
      libCache.setQuality('high');
      libCache.setQuality('low');
      libCache.setQuality('high');
      libCache.setQuality('low');
      libCache.setQuality('high');
      expect(mockCache.createdSamplers.length).toBe(2);
      expect(mockCache.createdSamplers[1]?.maxAnisotropy).toBe(8);
      const lastBg = libCache.bindGroup as unknown as { samplerId: number };
      expect(lastBg.samplerId).toBe(2);
      libCache.destroy();
      expect(mockCache.liveTextures.size).toBe(0);
      expect(mockCache.liveBuffers.size).toBe(0);

      // 4. setQuality OOM on createBindGroup preserves previous tier and bindGroup without leaking.
      const mockQualityOom = makeMockDevice({ failBindGroupOnCall: 2 });
      const libQualityOom = createSurfaceLibrary(mockQualityOom.device, { quality: 'low' });
      const prevQualityBg = libQualityOom.bindGroup;
      expect(() => libQualityOom.setQuality('high')).toThrow(/createBindGroup #2/);
      expect(libQualityOom.tier).toBe('1k');
      expect(libQualityOom.bindGroup).toBe(prevQualityBg);
      libQualityOom.destroy();
      expect(mockQualityOom.liveTextures.size).toBe(0);
      expect(mockQualityOom.liveBuffers.size).toBe(0);

      // 5. Tier texture-array swaps defer previous normal/hr destruction across 2 frames and drain on destroy (#1469).
      const realBcNormal = readFileSync(resolve(surfacesDir, '1k/bc/rock-layered.normal.ktx2'));
      const realBcHr = readFileSync(resolve(surfacesDir, '1k/bc/rock-layered.hr.ktx2'));
      const mockRetire = makeMockDevice();
      const libRetire = createSurfaceLibrary(mockRetire.device, {
        quality: 'low',
        formatOverride: 'bc',
        fetchFn: async (url) => {
          if (url.endsWith('manifest.json')) {
            return new Response(JSON.stringify(manifestJson), { status: 200 });
          }
          const body = url.endsWith('.hr.ktx2') ? realBcHr : realBcNormal;
          return new Response(body, { status: 200 });
        },
      });
      // Placeholder pair: textures #1, #2.
      expect(mockRetire.liveTextures).toEqual(new Set([1, 2]));
      // Initial 1k stream allocates pair #3, #4 and defers placeholders #1, #2 (NOT destroyed synchronously).
      await libRetire.startStreaming();
      expect(mockRetire.liveTextures).toEqual(new Set([1, 2, 3, 4]));
      expect(mockRetire.destroyedTextures).toEqual([]);

      // 1st flushRetired shifts #1, #2 to prev (still alive for in-flight GPU work).
      libRetire.flushRetired();
      expect(mockRetire.destroyedTextures).toEqual([]);
      // 2nd flushRetired destroys #1, #2 while active 1k pair #3, #4 stays live.
      libRetire.flushRetired();
      expect(mockRetire.destroyedTextures).toEqual([1, 2]);
      expect(mockRetire.liveTextures).toEqual(new Set([3, 4]));

      // Live toggle low -> high with cached manifest allocates 2k pair #5, #6 and defers 1k pair #3, #4.
      libRetire.setQuality('high');
      await libRetire.startStreaming();
      expect(mockRetire.liveTextures).toEqual(new Set([3, 4, 5, 6]));
      expect(mockRetire.destroyedTextures).toEqual([1, 2]);

      // Immediate destroy() reclaims both retired #3, #4 and active #5, #6 with zero leaks.
      libRetire.destroy();
      expect(mockRetire.liveTextures.size).toBe(0);
      expect(mockRetire.liveBuffers.size).toBe(0);

      // Even at high quality, fallback PNG format stays capped at 1K and never fetches 2k/fallback (#6476).
      const mockFbCap = makeMockDevice();
      const fetchedFbUrls: string[] = [];
      const libFbCap = createSurfaceLibrary(mockFbCap.device, {
        quality: 'high',
        formatOverride: 'fallback',
        fetchFn: async (url) => {
          fetchedFbUrls.push(url);
          if (url.endsWith('manifest.json')) {
            return new Response(JSON.stringify(manifestJson), { status: 200 });
          }
          return new Response(new Uint8Array(4), { status: 200 });
        },
        decodePngFn: async () => ({ width: 4, height: 4, data: new Uint8Array(4 * 4 * 4) }),
      });
      expect(libFbCap.tier).toBe('1k');
      libFbCap.setQuality('low');
      expect(libFbCap.tier).toBe('1k');
      libFbCap.setQuality('high');
      expect(libFbCap.tier).toBe('1k');
      const fbReport = await libFbCap.startStreaming();
      expect(fbReport.tier).toBe('1k');
      expect(fbReport.failed).toEqual([]);
      expect(fetchedFbUrls.some((u) => u.includes('/1k/fallback/'))).toBe(true);
      expect(fetchedFbUrls.some((u) => u.includes('/2k/fallback/'))).toBe(false);
      libFbCap.destroy();
      expect(mockFbCap.liveTextures.size).toBe(0);
      expect(mockFbCap.liveBuffers.size).toBe(0);
    });
  });

  it('keeps steep-wall triplanar, lean 2-slot sampler, and tighter distance-taper guards intact in terrain-material.wgsl (#1579, #4722)', () => {
    expect(TERRAIN_MATERIAL_WGSL).toContain('sampleMacroHr: bool');
    expect(TERRAIN_MATERIAL_WGSL).toContain('if (useMacro && (sampleMacroHr || !useFine))');
    expect(TERRAIN_MATERIAL_WGSL).toContain('triWeights.x > 0.06');
    expect(TERRAIN_MATERIAL_WGSL).toContain('min(surfaceMat.distances.y, 160.0)');
    expect(TERRAIN_MATERIAL_WGSL).toContain('min(surfaceMat.distances.w, 360.0)');
    expect(TERRAIN_MATERIAL_WGSL).toContain('if (TER_MAX_2_LAYERS) {');
    expect(TERRAIN_MATERIAL_WGSL).toContain('let domCutoff = maxTop - 1e-6;');
  });

  it('breaks up close-up organic meadow stipple with zero extra texture taps in terrain-material.wgsl', () => {
    expect(TERRAIN_MATERIAL_WGSL).toContain(
      'let isOrganicMeadow = materialId == 2u && !sandOverride;',
    );
    expect(TERRAIN_MATERIAL_WGSL).toContain('surfaceMat.layerIds.x != 11u');
    expect(TERRAIN_MATERIAL_WGSL).toContain('var flatDetailPos = detailPosM;');
    expect(TERRAIN_MATERIAL_WGSL).toContain(
      'let cavFlat = select(2.0, 0.92, isOrganicMeadow) * detailVis;',
    );
    expect(TERRAIN_MATERIAL_WGSL).toContain('let meadowHueShift =');
    // Zero extra textureSampleGrad calls added by the analytical close-up breakup.
    const gradSamples = TERRAIN_MATERIAL_WGSL.match(/textureSampleGrad\(/g) ?? [];
    expect(gradSamples.length).toBeLessThanOrEqual(8);
  });

  it('mirrors seasonal snow line shift, flat lying snow, and dry grassland tint with neutral invariance (#5210)', () => {
    const winter: SeasonLook = {
      ...NEUTRAL_SEASON_LOOK,
      leaf: 0.1,
      snow: 0.9,
      snowLineShiftM: -350,
    };
    const drySummer: SeasonLook = {
      ...NEUTRAL_SEASON_LOOK,
      dry: 1.0,
      snowLineShiftM: 250,
    };

    // Neutral season look matches the unseasoned 4-arg call bit-for-bit.
    for (const h of [10, 400, 650, 900]) {
      for (const slope of [0.02, 0.25, 0.45, 0.7]) {
        for (const mat of [0, 1, 2, 3, 4]) {
          expect(computeSnowFactor(h, slope, mat, 700, NEUTRAL_SEASON_LOOK)).toBe(
            computeSnowFactor(h, slope, mat, 700),
          );
        }
      }
    }

    // Effective snow line and pass altitude threshold shift by snowLineShiftM.
    expect(computeEffectiveSnowLineM(700, NEUTRAL_SEASON_LOOK)).toBe(700);
    expect(computeTerrainSnowAltitudeThresholdM(700, NEUTRAL_SEASON_LOOK)).toBe(610);
    expect(computeEffectiveSnowLineM(700, winter)).toBe(350);
    expect(computeTerrainSnowAltitudeThresholdM(700, winter)).toBe(260);
    expect(computeEffectiveSnowLineM(700, drySummer)).toBe(950);
    expect(hasSeasonLyingSnow(NEUTRAL_SEASON_LOOK)).toBe(false);
    expect(hasSeasonLyingSnow(winter)).toBe(true);
    expect(hasSeasonLyingSnow(drySummer)).toBe(false);

    // Winter lying snow whitens low flat meadows while cliffs and water stay clear.
    expect(computeSnowFactor(20, 0.04, 2, 700, winter)).toBeCloseTo(0.9, 6);
    expect(computeSnowFactor(20, 0.48, 3, 700, winter)).toBe(0);
    expect(computeSnowFactor(20, 0.0, 0, 700, winter)).toBe(0);

    // Moving snow line drops mountain snow down to 400 m in winter and lifts it above 700 m in summer.
    const winterNoFlat: SeasonLook = { ...NEUTRAL_SEASON_LOOK, snowLineShiftM: -350 };
    expect(computeSnowFactor(400, 0.05, 2, 700, NEUTRAL_SEASON_LOOK)).toBe(0);
    expect(computeSnowFactor(400, 0.05, 2, 700, winterNoFlat)).toBeGreaterThan(0.5);
    expect(computeSnowFactor(720, 0.05, 2, 700, NEUTRAL_SEASON_LOOK)).toBeGreaterThan(0.4);
    expect(computeSnowFactor(720, 0.05, 2, 700, drySummer)).toBe(0);

    // Dry summer tints flat grass toward luma-matched straw, leaving cliffs and non-grass untouched.
    const grass: [number, number, number] = [0.14, 0.34, 0.1];
    expect(applySeasonDryGrass(grass, 0.05, 2, NEUTRAL_SEASON_LOOK)).toEqual(grass);
    const dried = applySeasonDryGrass(grass, 0.05, 2, drySummer);
    expect(dried[0]).toBeGreaterThan(grass[0] + 0.12);
    expect(dried[0]).toBeGreaterThan(dried[1]);
    const lumaOrig = 0.2126 * grass[0] + 0.7152 * grass[1] + 0.0722 * grass[2];
    const lumaDry = 0.2126 * dried[0] + 0.7152 * dried[1] + 0.0722 * dried[2];
    expect(lumaDry).toBeCloseTo(lumaOrig, 5);
    // Steep cliff or non-grass material stays untouched even when dry = 1.
    expect(applySeasonDryGrass(grass, 0.5, 2, drySummer)).toEqual(grass);
    expect(applySeasonDryGrass(grass, 0.05, 3, drySummer)).toEqual(grass);
    expect(applySeasonDryGrass(grass, 0.05, 1, drySummer)).toEqual(grass);
    const nanSafe = applySeasonDryGrass([Number.NaN, 0.2, 0.1], 0.05, 2, drySummer);
    expect(nanSafe.every((c) => Number.isFinite(c))).toBe(true);
  });

  it('maps 6 colour-free Nano Banana 3 alien surfaces, keeps active-province downloads <= 4.5 MB 1K / <= 16 MB 2K, and streams lazily on setProvince (#5647)', async () => {
    expect(SURFACE_COUNT).toBe(19);
    expect(SURFACE_META_SLOTS).toBe(32);
    expect(SURFACE_UNIFORMS_BYTES).toBe(736);
    expect(SURFACE_INDEX[FOUNDATION_SURFACE_ID]).toBe(13);

    // WGSL layout & clamps match 32-slot surface metadata and foundation alloy override with zero extra taps.
    expect(TERRAIN_MATERIAL_WGSL).toContain('layerStats: array<vec4<f32>, 32>');
    expect(TERRAIN_MATERIAL_WGSL).not.toMatch(/min\([^)]*,\s*15u\)/);
    expect(TERRAIN_MATERIAL_WGSL).not.toMatch(/clamp\(surfaceMat\.snowColor\.a,\s*0\.0,\s*15\.0\)/);
    expect(TERRAIN_MATERIAL_WGSL).toContain(
      'let foundationOverride = materialId == 5u && surfaceMat.layerStats[13].w > 0.5;',
    );

    // Every alien surface decodes cleanly from committed BC5 KTX 2.0 files.
    const manifest = parseSurfaceManifest(
      JSON.parse(readFileSync(resolve(surfacesDir, 'manifest.json'), 'utf8')) as unknown,
    );
    for (const id of ALIEN_SURFACE_IDS) {
      const nBytes = new Uint8Array(readFileSync(resolve(surfacesDir, `1k/bc/${id}.normal.ktx2`)));
      const parsed = await parseKtx2Bc5(nBytes);
      expect(parsed.width).toBe(1024);
      expect(parsed.height).toBe(1024);
      expect(parsed.levelCount).toBe(11);
    }

    // Province biome wiring uses alien surfaces by default and supports terrestrial fallback for A/B comparison.
    expect(resolveProvinceSurfaceSet('redwold').layers[0]).toBe('xenomoss-lattice');
    expect(resolveProvinceSurfaceSet('redwold').layers[1]).toBe('alien-bark-plated');
    expect(resolveProvinceSurfaceSet('redwold', { alienSurfaces: false }).layers[0]).toBe('moss');
    expect(resolveProvinceSurfaceSet('needle-sea').layers[2]).toBe('columnar-basalt');
    expect(resolveProvinceSurfaceSet('stillwater-pans').layers[2]).toBe('monolith-relief');
    expect(resolveProvinceSurfaceSet('banded-reach').layers[1]).toBe('chitin-strata');

    // Every authored province stays strictly within <= 4.5 MB (1K) and <= 16.0 MB (2K) active transfer budgets.
    for (const style of provinceStyles) {
      const set = buildProvinceSurfaceSet(style);
      const ids = activeProvinceSurfaceIds(set, true);
      expect(ids).toContain(FOUNDATION_SURFACE_ID);
      expect(ids.length).toBeLessThanOrEqual(6);
      const bc1k = computeSurfaceTransferBytes(manifest, ids, '1k', 'bc');
      const bc2k = computeSurfaceTransferBytes(manifest, ids, '2k', 'bc');
      const fb1k = computeSurfaceTransferBytes(manifest, ids, '1k', 'fallback');
      const fb2k = computeSurfaceTransferBytes(manifest, ids, '2k', 'fallback');
      expect(bc1k).toBeLessThanOrEqual(ACTIVE_PROVINCE_1K_MAX_BYTES);
      expect(bc2k).toBeLessThanOrEqual(ACTIVE_PROVINCE_2K_MAX_BYTES);
      expect(fb1k).toBeLessThanOrEqual(ACTIVE_PROVINCE_1K_MAX_BYTES);
      expect(fb2k).toBeLessThanOrEqual(ACTIVE_PROVINCE_2K_MAX_BYTES);
    }

    // Incremental province-scoped streaming fetches only active province layers initially and
    // lazily fetches only newly needed unresident layers on setProvince().
    const g = globalThis as {
      GPUShaderStage?: { FRAGMENT: number; COMPUTE: number };
      GPUBufferUsage?: { UNIFORM: number; COPY_DST: number };
      GPUTextureUsage?: { TEXTURE_BINDING: number; COPY_DST: number };
    };
    const [origStage, origBuf, origTex] = [g.GPUShaderStage, g.GPUBufferUsage, g.GPUTextureUsage];
    g.GPUShaderStage = { FRAGMENT: 2, COMPUTE: 4 };
    g.GPUBufferUsage = { UNIFORM: 1, COPY_DST: 2 };
    g.GPUTextureUsage = { TEXTURE_BINDING: 4, COPY_DST: 2 };
    try {
      const manifestRaw = readFileSync(resolve(surfacesDir, 'manifest.json'), 'utf8');
      const fetchedUrls: string[] = [];
      const mockDevice = {
        features: new Set<string>(),
        queue: { writeTexture() {}, writeBuffer() {} },
        createBindGroupLayout: () => ({}),
        createBuffer: () => ({ destroy() {} }),
        createTexture: () => ({ createView: () => ({}), destroy() {} }),
        createSampler: () => ({}),
        createBindGroup: () => ({}),
      } as unknown as GPUDevice;

      const lib = createSurfaceLibrary(mockDevice, {
        quality: 'low',
        province: 'stillwater-pans',
        formatOverride: 'fallback',
        fetchFn: async (url) => {
          fetchedUrls.push(url);
          if (url.endsWith('manifest.json')) return new Response(manifestRaw, { status: 200 });
          return new Response(new Uint8Array(4), { status: 200 });
        },
        decodePngFn: async () => ({ width: 4, height: 4, data: new Uint8Array(4 * 4 * 4) }),
      });

      const initialIds = activeProvinceSurfaceIds(lib.province, true);
      const r1 = await lib.startStreaming();
      expect(r1.failed).toEqual([]);
      expect(lib.state).toBe('ready');
      expect(lib.readyCount).toBe(initialIds.length);
      expect(lib.readyCount).toBeLessThan(SURFACE_COUNT);
      // 1 manifest + 2 files (normal + hr) per active province surface.
      expect(fetchedUrls.length).toBe(1 + initialIds.length * 2);

      // Transitioning to redwold fetches only the newly required unresident surfaces.
      const beforeRedwoldFetches = fetchedUrls.length;
      lib.setProvince('redwold');
      const r2 = await lib.startStreaming();
      expect(r2.failed).toEqual([]);
      expect(lib.state).toBe('ready');
      const unionIds = new Set([...initialIds, ...activeProvinceSurfaceIds(lib.province, true)]);
      expect(lib.readyCount).toBe(unionIds.size);
      const newlyFetchedPairs = (fetchedUrls.length - beforeRedwoldFetches) / 2;
      expect(newlyFetchedPairs).toBeGreaterThanOrEqual(unionIds.size - initialIds.length);
      expect(lib.readyCount).toBeLessThan(SURFACE_COUNT);
      lib.destroy();

      // Explicit streamScope: 'all' streams all 19 surfaces.
      const libAll = createSurfaceLibrary(mockDevice, {
        quality: 'low',
        province: 'stillwater-pans',
        streamScope: 'all',
        formatOverride: 'fallback',
        fetchFn: async (url) =>
          url.endsWith('manifest.json')
            ? new Response(manifestRaw, { status: 200 })
            : new Response(new Uint8Array(4), { status: 200 }),
        decodePngFn: async () => ({ width: 4, height: 4, data: new Uint8Array(4 * 4 * 4) }),
      });
      const rAll = await libAll.startStreaming();
      expect(rAll.failed).toEqual([]);
      expect(libAll.readyCount).toBe(SURFACE_COUNT);
      expect(libAll.state).toBe('ready');
      libAll.destroy();

      // Auto-healing manifest retry (#5759): when an initial cached manifest returns an older
      // 13-surface schema missing `builder-alloy-plate`, startStreaming retries once with
      // `?s=${SURFACE_COUNT}` and `{ cache: 'reload' }` and streams cleanly to `ready`.
      const parsedFull = JSON.parse(manifestRaw) as {
        version: number;
        normalConvention: string;
        surfaces: Array<{ id: string }>;
      };
      const stale13Raw = JSON.stringify({
        ...parsedFull,
        surfaces: parsedFull.surfaces.slice(0, 13),
      });
      const retryCalls: Array<{ url: string; cache?: RequestCache }> = [];
      const libHeal = createSurfaceLibrary(mockDevice, {
        quality: 'low',
        province: 'stillwater-pans',
        formatOverride: 'fallback',
        fetchFn: async (url, init) => {
          if (url.includes('manifest.json')) {
            retryCalls.push({ url, cache: init?.cache });
            if (url.endsWith('manifest.json')) {
              return new Response(stale13Raw, { status: 200 });
            }
            return new Response(manifestRaw, { status: 200 });
          }
          return new Response(new Uint8Array(4), { status: 200 });
        },
        decodePngFn: async () => ({ width: 4, height: 4, data: new Uint8Array(4 * 4 * 4) }),
      });
      const rHeal = await libHeal.startStreaming();
      expect(rHeal.failed).toEqual([]);
      expect(libHeal.state).toBe('ready');
      expect(retryCalls).toEqual([
        { url: '/assets/surfaces/manifest.json', cache: undefined },
        { url: `/assets/surfaces/manifest.json?s=${SURFACE_COUNT}`, cache: 'reload' },
      ]);
      libHeal.destroy();

      // SurfaceLibrary constructor provinceOptions + setProvince(id, opts) apply and clear RingProvinceMutation (#6342).
      const mut = {
        styleId: 'redwold',
        layerIndices: [13, 14, 15, 16] as const,
        strataStepMul: 1.5,
        strataStrengthDelta: 0.2,
        wetnessBias: 0.2,
        roughnessOffset: -0.05,
        tileScaleMul: 1.1,
        fogHueShiftRgb: [0.05, 0, -0.04] as const,
      };
      const libMut = createSurfaceLibrary(mockDevice, {
        quality: 'low',
        province: 'redwold',
        provinceOptions: { mutation: mut },
        formatOverride: 'fallback',
      });
      expect(libMut.province.layers).toEqual([
        'builder-alloy-plate',
        'xenomoss-lattice',
        'columnar-basalt',
        'monolith-relief',
      ]);
      libMut.setProvince('redwold', { mutation: mut, provinceMutations: false });
      expect(libMut.province.layers[0]).not.toBe('builder-alloy-plate');
      libMut.setProvince('redwold', { mutation: mut, provinceMutations: true });
      expect(libMut.province.layers[0]).toBe('builder-alloy-plate');
      libMut.setProvince(undefined, { mutation: null });
      expect(libMut.province.id).toBe('bloom-downs');
      libMut.destroy();
    } finally {
      g.GPUShaderStage = origStage;
      g.GPUBufferUsage = origBuf;
      g.GPUTextureUsage = origTex;
    }
  });

  it('packs RingProvinceMutation.fogHueShiftRgb into SurfaceMaterialUniforms with exact zero passthrough on canonical provinces (#6620)', () => {
    expect(TERRAIN_MATERIAL_WGSL).toContain('fogHueShift: vec4<f32>');
    expect(TERRAIN_MATERIAL_WGSL).toContain('fn surfaceApplyFogHueShift(');

    // Canonical unmutated province packs exact [0, 0, 0, 0] for bit-exact zero-op on ref-* / amber-hollow.
    const canonical = resolveProvinceSurfaceSet('bloom-downs');
    const canonicalF32 = new Float32Array(
      packSurfaceUniforms({ enabled: true, quality: 'high', province: canonical }),
    );
    expect(canonicalF32[SURFACE_FOG_HUE_SHIFT_WORD]).toBe(0);
    expect(canonicalF32[SURFACE_FOG_HUE_SHIFT_WORD + 1]).toBe(0);
    expect(canonicalF32[SURFACE_FOG_HUE_SHIFT_WORD + 2]).toBe(0);
    expect(canonicalF32[SURFACE_FOG_HUE_SHIFT_WORD + 3]).toBe(0);

    // Mutated alien provinces (both signed delta and worldgen 0.5-centered tint formats) pack distinct bounded shifts.
    const redDwarf = resolveProvinceSurfaceSet('redwold', {
      mutation: {
        styleId: 'redwold',
        layerIndices: [14, 15, 16, 13],
        strataStepMul: 1.1,
        strataStrengthDelta: 0.1,
        wetnessBias: 0,
        roughnessOffset: 0,
        tileScaleMul: 1,
        fogHueShiftRgb: [0.68, 0.32, 0.44], // worldgen 0.5-centered warm crimson-rose tint
      },
    });
    const whiteStar = resolveProvinceSurfaceSet('redwold', {
      mutation: {
        styleId: 'redwold',
        layerIndices: [14, 15, 16, 13],
        strataStepMul: 1.1,
        strataStrengthDelta: 0.1,
        wetnessBias: 0,
        roughnessOffset: 0,
        tileScaleMul: 1,
        fogHueShiftRgb: [0.3, 0.48, 0.72], // worldgen 0.5-centered cool sapphire-teal tint
      },
    });
    const redF32 = new Float32Array(
      packSurfaceUniforms({ enabled: true, quality: 'high', province: redDwarf }),
    );
    const whiteF32 = new Float32Array(
      packSurfaceUniforms({ enabled: true, quality: 'high', province: whiteStar }),
    );
    expect(redF32[SURFACE_FOG_HUE_SHIFT_WORD]).toBeCloseTo(0.09, 5);
    expect(redF32[SURFACE_FOG_HUE_SHIFT_WORD + 1]).toBeCloseTo(-0.09, 5);
    expect(redF32[SURFACE_FOG_HUE_SHIFT_WORD + 2]).toBeCloseTo(-0.03, 5);
    expect(whiteF32[SURFACE_FOG_HUE_SHIFT_WORD]).toBeCloseTo(-0.1, 5);
    expect(whiteF32[SURFACE_FOG_HUE_SHIFT_WORD + 2]).toBeCloseTo(0.11, 5);
    expect(redF32[SURFACE_FOG_HUE_SHIFT_WORD]).toBeGreaterThan(
      whiteF32[SURFACE_FOG_HUE_SHIFT_WORD] ?? 1,
    );
    expect(whiteF32[SURFACE_FOG_HUE_SHIFT_WORD + 2]).toBeGreaterThan(
      redF32[SURFACE_FOG_HUE_SHIFT_WORD + 2] ?? 1,
    );

    // Extreme / non-finite shifts clamp strictly into [-0.18, 0.18].
    const clampedF32 = new Float32Array(
      packSurfaceUniforms({
        enabled: true,
        quality: 'high',
        province: { ...canonical, fogHueShiftRgb: [9, -9, Number.NaN] },
      }),
    );
    expect(clampedF32[SURFACE_FOG_HUE_SHIFT_WORD]).toBeCloseTo(0.18, 5);
    expect(clampedF32[SURFACE_FOG_HUE_SHIFT_WORD + 1]).toBeCloseTo(-0.18, 5);
    expect(clampedF32[SURFACE_FOG_HUE_SHIFT_WORD + 2]).toBe(0);
  });
});
