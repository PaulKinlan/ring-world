import { emptyViewState, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  blossomDriftSkipReason,
  createBlossomDriftScratch,
  packBlossomDriftInto,
} from '../blossom-drift/placement.ts';
import { BrashIceCellCache, packBrashIceInto } from '../brash-ice/placement.ts';
import { createCliffSprayScratch, packCliffSprayInto } from '../cliff-spray/placement.ts';
import { createDuneSaltationScratch, packDuneSaltationInto } from '../dune-saltation/placement.ts';
import { GlacierCalvingCellCache, packGlacierCalvingInto } from '../glacier-calving/placement.ts';
import { GorgeSpraybowsCellCache, packGorgeSpraybowsInto } from '../gorge-spraybows/placement.ts';
import {
  IcebergDriftCellCache,
  icebergDriftSkipReason,
  packIcebergDriftInto,
} from '../iceberg-drift/placement.ts';
import { LangmuirFoamCellCache, packLangmuirFoamInto } from '../langmuir-foam/placement.ts';
import { packRiverRapidsInto, RiverRapidsCellCache } from '../river-rapids/placement.ts';
import { packSaltMirageInto, SaltMirageCellCache } from '../salt-mirage/placement.ts';
import { createSeaPhosphorScratch, packSeaPhosphorInto } from '../sea-phosphor/placement.ts';
import { packSeaSmokeInto, SeaSmokeCellCache } from '../sea-smoke/placement.ts';
import {
  createVolcanicEmbersScratch,
  packVolcanicEmbersInto,
} from '../volcanic-embers/placement.ts';
import { createWaterCausticsScratch, packWaterCausticsInto } from '../water-caustics/placement.ts';
import {
  BoundedCellCache,
  SCENERY_MAX_LOCAL_CELL_OFFSET,
  SCENERY_ORIGIN_REBASE_OFFSET,
} from './cell-cache.ts';

function testRing(generator: string): RingSpec {
  const base = ringSpecFromName(`cell-cache-${generator}`, {
    ...presets.great,
    oceanFraction: 0.3,
    generator,
  }).spec;
  return {
    ...base,
    condition: 'pristine',
    atmosphere: { ...base.atmosphere, density: 1 },
  };
}

describe('BoundedCellCache', () => {
  it('packs local-origin keys bijectively at 1 AU Great Ring scales and across s = 0 / C seams', () => {
    const greatTotalS = 39_166_666_667;
    const seamOriginS = greatTotalS - 2;
    const cache = new BoundedCellCache<{ h: number }>();
    cache.ensureScope({}, 1n, 9.4e11, 1e6, 'rim', 0, 'great', () => 0, 24, 0, 0, seamOriginS, 5);

    const keys = new Set<number>();
    for (let du = -3; du <= 3; du++) {
      for (let ds = -3; ds <= 3; ds++) {
        const cellS = (seamOriginS + ds + greatTotalS) % greatTotalS;
        const key = cache.keyFor(cellS, 5 + du, greatTotalS);
        expect(key).not.toBeNull();
        expect(Number.isSafeInteger(key)).toBe(true);
        keys.add(key as number);
      }
    }
    expect(keys.size).toBe(49);
    expect(Object.is(cache.keyFor(seamOriginS, 5, greatTotalS), 0)).toBe(true);

    expect(cache.keyFor(-1, 5, greatTotalS)).toBeNull();
    expect(cache.keyFor(greatTotalS, 5, greatTotalS)).toBeNull();
    expect(cache.keyFor(seamOriginS, 5 + SCENERY_MAX_LOCAL_CELL_OFFSET, greatTotalS)).toBeNull();
    expect(cache.keyFor(seamOriginS, Number.NaN, greatTotalS)).toBeNull();
  });

  it('invalidates on scope change, rebases after large teleports, and enforces hard cap', () => {
    const cache = new BoundedCellCache<{ h: number }>(24);
    const ringA = { id: 'a' };
    const ringB = { id: 'b' };
    const samplerA = () => 1;
    const samplerB = () => 2;

    cache.ensureScope(
      ringA,
      1n,
      4096,
      1000,
      'rim',
      0,
      'gen',
      samplerA,
      36,
      18,
      0.5,
      10,
      0,
      100_000,
    );
    const k1 = cache.keyFor(10, 0, 100_000) as number;
    const k2 = cache.keyFor(11, 0, 100_000) as number;
    cache.set(k1, { h: 12 });
    cache.set(k2, null);
    expect(cache.get(k1)).toEqual({ h: 12 });
    expect(cache.get(k2)).toBeNull();

    cache.ensureScope(
      ringA,
      1n,
      4096,
      1000,
      'rim',
      0,
      'gen',
      samplerA,
      36,
      18,
      0.5,
      12,
      1,
      100_000,
    );
    expect(cache.size).toBe(2);

    cache.ensureScope(
      ringA,
      1n,
      4096,
      1000,
      'rim',
      0,
      'gen',
      samplerA,
      36,
      18,
      0.5,
      10,
      SCENERY_ORIGIN_REBASE_OFFSET + 5,
      100_000,
    );
    expect(cache.size).toBe(0);

    cache.set(1, { h: 5 });
    cache.ensureScope(
      ringA,
      1n,
      4096,
      1000,
      'rim',
      0,
      'gen',
      samplerB,
      36,
      18,
      0.5,
      10,
      0,
      100_000,
    );
    expect(cache.size).toBe(0);

    cache.set(2, { h: 5 });
    cache.ensureScope(
      ringB,
      1n,
      4096,
      1000,
      'rim',
      0,
      'gen',
      samplerB,
      36,
      18,
      0.5,
      10,
      0,
      100_000,
    );
    expect(cache.size).toBe(0);

    for (let i = 0; i < 40; i++) {
      cache.set(i, null);
    }
    expect(cache.size).toBeLessThanOrEqual(24);
  });

  it('skips barren woodland and warm/arid iceberg generators with zero probes', () => {
    const desert = testRing('desert-dunes-v1');
    const glacial = testRing('glacial-icecap-v1');
    const coral = testRing('coral-atoll-v1');
    expect(blossomDriftSkipReason(desert, 10, true)).toBe('no-woodland');
    expect(blossomDriftSkipReason(glacial, 10, true)).toBe('no-woodland');
    expect(blossomDriftSkipReason(coral, 10, true)).toBe('no-woodland');

    const bScratch = createBlossomDriftScratch();
    let probes = 0;
    const n = packBlossomDriftInto(
      desert,
      1200,
      0,
      () => {
        probes++;
        return 40;
      },
      bScratch,
    );
    expect(n).toBe(0);
    expect(probes).toBe(0);

    expect(icebergDriftSkipReason(desert, true)).toBe('no-icebergs');
    expect(icebergDriftSkipReason(coral, true)).toBe('no-icebergs');
  });

  it('preserves exact 0-ULP output while eliminating >75% of cross-cell probes across all 14 scenery passes', () => {
    const great = testRing('great-archipelago-v1');
    const karst = testRing('karst-towers-v1');
    const fjord = testRing('alpine-fjord-v1');
    const desert = testRing('desert-dunes-v1');
    const caldera = testRing('volcanic-caldera-v1');

    const waveH = (_r: RingSpec, s: number, u: number): number =>
      Math.sin(s * 0.025) * 20 + Math.cos(u * 0.03) * 15;
    const channelH = (_r: RingSpec, s: number, u: number): number =>
      Math.abs(u - 10) < 18 ? -1.5 : 4.5 + Math.sin(s * 0.01);
    const flatH = () => 3.5;
    const deepWaterH = () => -12;
    const shallowH = () => -2.2;
    const woodlandH = () => 45;
    const cliffH = (_r: RingSpec, s: number, u: number): number =>
      (Math.floor(s / 64) & 1) === 0 ? (u >= 0 ? 12 : -4) : 12;
    const duneTsH = (_r: RingSpec, ts0: number, sOff: number, u: number): number => {
      const x = ts0 * TILE_BASE_M + sOff;
      return 30 + Math.sin(x * 0.09) * 12 + Math.cos(u * 0.07) * 8;
    };

    // 1. RiverRapids
    {
      let probes = 0;
      const sampler = (r: RingSpec, s: number, u: number): number => {
        probes++;
        return channelH(r, s, u);
      };
      const cache = new RiverRapidsCellCache();
      const outSlide = new Float32Array(128 * 12);
      const outCold = new Float32Array(128 * 12);
      packRiverRapidsInto(great, 1200, 0, 40, true, sampler, cache, outSlide);
      probes = 0;
      const resSlide = packRiverRapidsInto(great, 1236, 0, 40, true, sampler, cache, outSlide);
      const slideProbes = probes;
      probes = 0;
      const resCold = packRiverRapidsInto(
        great,
        1236,
        0,
        40,
        true,
        sampler,
        new RiverRapidsCellCache(),
        outCold,
      );
      const coldProbes = probes;
      expect(resSlide.visibleCount).toBeGreaterThan(0);
      expect(resSlide.visibleCount).toBe(resCold.visibleCount);
      expect(outSlide.subarray(0, resSlide.visibleCount * 12)).toEqual(
        outCold.subarray(0, resCold.visibleCount * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 2. GorgeSpraybows
    {
      let probes = 0;
      const sampler = (r: RingSpec, s: number, u: number): number => {
        probes++;
        return waveH(r, s, u);
      };
      const cache = new GorgeSpraybowsCellCache();
      const outSlide = new Float32Array(48 * 12);
      const outCold = new Float32Array(48 * 12);
      packGorgeSpraybowsInto(outSlide, cache, karst, 1200, 0, 40, 0.5, 1, sampler, true);
      probes = 0;
      const resSlide = packGorgeSpraybowsInto(
        outSlide,
        cache,
        karst,
        1272,
        0,
        40,
        0.5,
        1,
        sampler,
        true,
      );
      const slideProbes = probes;
      probes = 0;
      const resCold = packGorgeSpraybowsInto(
        outCold,
        new GorgeSpraybowsCellCache(),
        karst,
        1272,
        0,
        40,
        0.5,
        1,
        sampler,
        true,
      );
      const coldProbes = probes;
      expect(resSlide.visibleCount).toBe(resCold.visibleCount);
      expect(outSlide.subarray(0, resSlide.visibleCount * 12)).toEqual(
        outCold.subarray(0, resCold.visibleCount * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 3. GlacierCalving
    {
      let probes = 0;
      const sampler = (r: RingSpec, s: number, u: number): number => {
        probes++;
        return cliffH(r, s, u);
      };
      const cache = new GlacierCalvingCellCache();
      const outSlide = new Float32Array(128 * 12);
      const outCold = new Float32Array(128 * 12);
      packGlacierCalvingInto(fjord, 1200, 0, 40, true, sampler, cache, outSlide);
      probes = 0;
      const resSlide = packGlacierCalvingInto(fjord, 1236, 0, 40, true, sampler, cache, outSlide);
      const slideProbes = probes;
      probes = 0;
      const resCold = packGlacierCalvingInto(
        fjord,
        1236,
        0,
        40,
        true,
        sampler,
        new GlacierCalvingCellCache(),
        outCold,
      );
      const coldProbes = probes;
      expect(resSlide.visibleCount).toBe(resCold.visibleCount);
      expect(outSlide.subarray(0, resSlide.visibleCount * 12)).toEqual(
        outCold.subarray(0, resCold.visibleCount * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 4. SaltMirage
    {
      let probes = 0;
      const sampler = (): number => {
        probes++;
        return flatH();
      };
      const cache = new SaltMirageCellCache();
      const outSlide = new Float32Array(64 * 12);
      const outCold = new Float32Array(64 * 12);
      packSaltMirageInto(desert, 1200, 0, 30, 0.5, 1, true, sampler, cache, outSlide);
      probes = 0;
      const resSlide = packSaltMirageInto(
        desert,
        1290,
        0,
        30,
        0.5,
        1,
        true,
        sampler,
        cache,
        outSlide,
      );
      const slideProbes = probes;
      probes = 0;
      const resCold = packSaltMirageInto(
        desert,
        1290,
        0,
        30,
        0.5,
        1,
        true,
        sampler,
        new SaltMirageCellCache(),
        outCold,
      );
      const coldProbes = probes;
      expect(resSlide.visibleCount).toBeGreaterThan(0);
      expect(resSlide.visibleCount).toBe(resCold.visibleCount);
      expect(outSlide.subarray(0, resSlide.visibleCount * 12)).toEqual(
        outCold.subarray(0, resCold.visibleCount * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 5. LangmuirFoam
    {
      let probes = 0;
      const sampler = (): number => {
        probes++;
        return deepWaterH();
      };
      const cache = new LangmuirFoamCellCache();
      const outSlide = new Float32Array(96 * 12);
      const outCold = new Float32Array(96 * 12);
      const wind = { dirS: 1, dirU: 0, speedMps: 10 };
      packLangmuirFoamInto(outSlide, cache, great, 1200, 0, 50, wind, sampler, true);
      probes = 0;
      const resSlide = packLangmuirFoamInto(
        outSlide,
        cache,
        great,
        1284,
        0,
        50,
        wind,
        sampler,
        true,
      );
      const slideProbes = probes;
      probes = 0;
      const resCold = packLangmuirFoamInto(
        outCold,
        new LangmuirFoamCellCache(),
        great,
        1284,
        0,
        50,
        wind,
        sampler,
        true,
      );
      const coldProbes = probes;
      expect(resSlide.visibleCount).toBeGreaterThan(0);
      expect(resSlide.visibleCount).toBe(resCold.visibleCount);
      expect(outSlide.subarray(0, resSlide.visibleCount * 12)).toEqual(
        outCold.subarray(0, resCold.visibleCount * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 6. BrashIce
    {
      let probes = 0;
      const sampler = (): number => {
        probes++;
        return deepWaterH();
      };
      const cache = new BrashIceCellCache();
      const outSlide = new Float32Array(80 * 12);
      const outCold = new Float32Array(80 * 12);
      packBrashIceInto(outSlide, cache, fjord, 1200, 0, 50, sampler, true);
      probes = 0;
      const resSlide = packBrashIceInto(outSlide, cache, fjord, 1264, 0, 50, sampler, true);
      const slideProbes = probes;
      probes = 0;
      const resCold = packBrashIceInto(
        outCold,
        new BrashIceCellCache(),
        fjord,
        1264,
        0,
        50,
        sampler,
        true,
      );
      const coldProbes = probes;
      expect(resSlide.visibleCount).toBeGreaterThan(0);
      expect(resSlide.visibleCount).toBe(resCold.visibleCount);
      expect(outSlide.subarray(0, resSlide.visibleCount * 12)).toEqual(
        outCold.subarray(0, resCold.visibleCount * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 7. SeaSmoke
    {
      let probes = 0;
      const sampler = (): number => {
        probes++;
        return deepWaterH();
      };
      const cache = new SeaSmokeCellCache();
      const outSlide = new Float32Array(64 * 12);
      const outCold = new Float32Array(64 * 12);
      packSeaSmokeInto(outSlide, cache, fjord, 1200, 0, 50, sampler, true);
      probes = 0;
      const resSlide = packSeaSmokeInto(outSlide, cache, fjord, 1264, 0, 50, sampler, true);
      const slideProbes = probes;
      probes = 0;
      const resCold = packSeaSmokeInto(
        outCold,
        new SeaSmokeCellCache(),
        fjord,
        1264,
        0,
        50,
        sampler,
        true,
      );
      const coldProbes = probes;
      expect(resSlide.visibleCount).toBeGreaterThan(0);
      expect(resSlide.visibleCount).toBe(resCold.visibleCount);
      expect(outSlide.subarray(0, resSlide.visibleCount * 12)).toEqual(
        outCold.subarray(0, resCold.visibleCount * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 8. CliffSpray
    {
      let probes = 0;
      const sampler = (r: RingSpec, s: number, u: number): number => {
        probes++;
        return cliffH(r, s, u);
      };
      const sSlide = createCliffSprayScratch();
      const sCold = createCliffSprayScratch();
      packCliffSprayInto(great, 1200, 0, 128, sampler, sSlide);
      probes = 0;
      const resSlide = packCliffSprayInto(great, 1264, 0, 128, sampler, sSlide);
      const slideProbes = probes;
      probes = 0;
      const resCold = packCliffSprayInto(great, 1264, 0, 128, sampler, sCold);
      const coldProbes = probes;
      expect(resSlide.visibleCount).toBe(resCold.visibleCount);
      expect(sSlide.packed.subarray(0, resSlide.visibleCount * 12)).toEqual(
        sCold.packed.subarray(0, resCold.visibleCount * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 9. SeaPhosphor
    {
      let probes = 0;
      const sampler = (): number => {
        probes++;
        return shallowH();
      };
      const sSlide = createSeaPhosphorScratch();
      const sCold = createSeaPhosphorScratch();
      packSeaPhosphorInto(great, 1200, 0, 40, 160, sampler, sSlide);
      probes = 0;
      const resSlide = packSeaPhosphorInto(great, 1248, 0, 40, 160, sampler, sSlide);
      const slideProbes = probes;
      probes = 0;
      const resCold = packSeaPhosphorInto(great, 1248, 0, 40, 160, sampler, sCold);
      const coldProbes = probes;
      expect(resSlide.visibleCount).toBeGreaterThan(0);
      expect(resSlide.visibleCount).toBe(resCold.visibleCount);
      expect(sSlide.packed.subarray(0, resSlide.visibleCount * 12)).toEqual(
        sCold.packed.subarray(0, resCold.visibleCount * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 10. IcebergDrift
    {
      let probes = 0;
      const sampler = (): number => {
        probes++;
        return deepWaterH();
      };
      const cache = new IcebergDriftCellCache();
      const outSlide = new Float32Array(64 * 12);
      const outCold = new Float32Array(64 * 12);
      const resSlide = { count: 0, cacheHit: false, probes: 0 };
      const resCold = { count: 0, cacheHit: false, probes: 0 };
      const v0 = { ...emptyViewState(), s: 1200, u: 0, h: 40, yaw: 0, pitch: 0, fovRad: 1.15 };
      const v1 = { ...v0, s: 1392 };
      packIcebergDriftInto(fjord, v0, sampler, cache, outSlide, resSlide);
      probes = 0;
      const nSlide = packIcebergDriftInto(fjord, v1, sampler, cache, outSlide, resSlide);
      const slideProbes = probes;
      probes = 0;
      const nCold = packIcebergDriftInto(
        fjord,
        v1,
        sampler,
        new IcebergDriftCellCache(),
        outCold,
        resCold,
      );
      const coldProbes = probes;
      expect(nSlide).toBeGreaterThan(0);
      expect(nSlide).toBe(nCold);
      expect(outSlide.subarray(0, nSlide * 12)).toEqual(outCold.subarray(0, nCold * 12));
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 11. BlossomDrift
    {
      let probes = 0;
      const sampler = (): number => {
        probes++;
        return woodlandH();
      };
      const sSlide = createBlossomDriftScratch();
      const sCold = createBlossomDriftScratch();
      packBlossomDriftInto(great, 1200, 0, sampler, sSlide);
      probes = 0;
      const nSlide = packBlossomDriftInto(great, 1218, 0, sampler, sSlide);
      const slideProbes = probes;
      probes = 0;
      const nCold = packBlossomDriftInto(great, 1218, 0, sampler, sCold);
      const coldProbes = probes;
      expect(nSlide).toBeGreaterThan(0);
      expect(nSlide).toBe(nCold);
      expect(sSlide.instances.subarray(0, nSlide * 12)).toEqual(
        sCold.instances.subarray(0, nCold * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 12. WaterCaustics
    {
      let probes = 0;
      const sampler = (): number => {
        probes++;
        return shallowH();
      };
      const sSlide = createWaterCausticsScratch();
      const sCold = createWaterCausticsScratch();
      const override = { sunDir: [0, 0, 1] as const, sunVisible: 1, strength: 1 };
      const v0 = { ts0: 0, s: 1200, u: 0, h: 40, yaw: 0, pitch: 0, fovRad: 1.15 };
      const v1 = { ...v0, s: 1224 };
      const resSlide = {
        skip: true,
        reason: 'uninitialized' as const,
        patchCount: 0,
        strength: 0,
        cacheHit: false,
        probes: 0,
      };
      const resCold = { ...resSlide };
      packWaterCausticsInto(sSlide, great, v0, 10, false, sampler, override, resSlide);
      probes = 0;
      packWaterCausticsInto(sSlide, great, v1, 10, false, sampler, override, resSlide);
      const slideProbes = probes;
      probes = 0;
      packWaterCausticsInto(sCold, great, v1, 10, false, sampler, override, resCold);
      const coldProbes = probes;
      expect(resSlide.patchCount).toBeGreaterThan(0);
      expect(resSlide.patchCount).toBe(resCold.patchCount);
      expect(sSlide.instances.subarray(0, resSlide.patchCount * 8)).toEqual(
        sCold.instances.subarray(0, resCold.patchCount * 8),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 13. VolcanicEmbers
    {
      const vH = (ts0: number, sOff: number, u: number) => {
        const s = ts0 * TILE_BASE_M + sOff;
        return 80 + Math.sin(s * 0.04) * 35 + Math.cos(u * 0.04) * 35;
      };
      let probes = 0;
      const sampler = (_r: RingSpec, ts0: number, sOff: number, u: number): number => {
        probes++;
        return vH(ts0, sOff, u);
      };
      const sSlide = createVolcanicEmbersScratch();
      const sCold = createVolcanicEmbersScratch();
      const override = { sunDir: [0, 0, 1] as const, sunVisible: 1, glowGain: 1 };
      const v0 = { ts0: 0, s: 1200, u: 0, h: 120, yaw: 0, pitch: 0, fovRad: 1.15 };
      const v1 = { ...v0, s: 1264 };
      const resSlide = {
        skip: true,
        reason: 'uninitialized' as const,
        emberCount: 0,
        glowGain: 0,
        cacheHit: false,
        probes: 0,
      };
      const resCold = { ...resSlide };
      packVolcanicEmbersInto(sSlide, caldera, v0, 10, false, sampler, override, resSlide);
      probes = 0;
      packVolcanicEmbersInto(sSlide, caldera, v1, 10, false, sampler, override, resSlide);
      const slideProbes = probes;
      probes = 0;
      packVolcanicEmbersInto(sCold, caldera, v1, 10, false, sampler, override, resCold);
      const coldProbes = probes;
      expect(resSlide.emberCount).toBe(resCold.emberCount);
      expect(sSlide.instances.subarray(0, resSlide.emberCount * 8)).toEqual(
        sCold.instances.subarray(0, resCold.emberCount * 8),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 14. DuneSaltation
    {
      let probes = 0;
      const sampler = (r: RingSpec, ts0: number, sOff: number, u: number): number => {
        probes++;
        return duneTsH(r, ts0, sOff, u);
      };
      const sSlide = createDuneSaltationScratch();
      const sCold = createDuneSaltationScratch();
      const override = { sunDir: [0, 0, 1] as const, sunVisible: 1, skyLight: 1 };
      const v0 = { ts0: 0, s: 1200, u: 0, h: 60, yaw: 0, pitch: 0, fovRad: 1.15 };
      const v1 = { ts0: 0, s: 1248, u: 0, h: 60, yaw: 0, pitch: 0, fovRad: 1.15 };
      const resSlide = {
        skip: true,
        reason: 'uninitialized' as const,
        streamerCount: 0,
        cacheHit: false,
        probes: 0,
        generatorMode: 'arid-rich' as const,
        camAglM: 0,
      };
      const resCold = { ...resSlide };
      packDuneSaltationInto(
        sSlide,
        desert,
        v0,
        10,
        1280,
        720,
        true,
        false,
        'high',
        sampler,
        override,
        resSlide,
      );
      probes = 0;
      packDuneSaltationInto(
        sSlide,
        desert,
        v1,
        10,
        1280,
        720,
        true,
        false,
        'high',
        sampler,
        override,
        resSlide,
      );
      const slideProbes = probes;
      probes = 0;
      packDuneSaltationInto(
        sCold,
        desert,
        v1,
        10,
        1280,
        720,
        true,
        false,
        'high',
        sampler,
        override,
        resCold,
      );
      const coldProbes = probes;
      expect(resSlide.streamerCount).toBeGreaterThan(0);
      expect(resSlide.streamerCount).toBe(resCold.streamerCount);
      expect(sSlide.instances.subarray(0, resSlide.streamerCount * 12)).toEqual(
        sCold.instances.subarray(0, resCold.streamerCount * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }
  });
});
