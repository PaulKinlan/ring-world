import { emptyViewState, type FrameContext, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createAirglowLimbPass } from '../airglow-limb/pass.ts';
import {
  createAlpineSpindriftScratch,
  packAlpineSpindriftInto,
} from '../alpine-spindrift/placement.ts';
import { createAnticrepuscularRaysPass } from '../anticrepuscular-rays/pass.ts';
import { createArchEarthshinePass } from '../arch-earthshine/pass.ts';
import { createAxialBeamsPass } from '../axial-beams/pass.ts';
import {
  blossomDriftSkipReason,
  createBlossomDriftScratch,
  packBlossomDriftInto,
} from '../blossom-drift/placement.ts';
import { createBrashIcePass } from '../brash-ice/pass.ts';
import { BrashIceCellCache, packBrashIceInto } from '../brash-ice/placement.ts';
import { createCalderaGlowPass } from '../caldera-glow/pass.ts';
import { createCalderaGlowScratch, packCalderaGlowInto } from '../caldera-glow/placement.ts';
import { CanopyMistCellCache, packCanopyMistInto } from '../canopy-mist/placement.ts';
import { createCanyonShimmerPass } from '../canyon-shimmer/pass.ts';
import { createCliffSprayScratch, packCliffSprayInto } from '../cliff-spray/placement.ts';
import { type CloudGloriesPass, createCloudGloriesPass } from '../cloud-glories/pass.ts';
import { createCoastalSurfScratch, packCoastalSurfInto } from '../coastal-surf/placement.ts';
import { DiamondDustPass } from '../diamond-dust/pass.ts';
import { createDiamondDustScratch, packDiamondDustInto } from '../diamond-dust/placement.ts';
import { createDuneSaltationScratch, packDuneSaltationInto } from '../dune-saltation/placement.ts';
import { createEndcapVeilPass } from '../endcap-veil/pass.ts';
import { createGalacticBandPass } from '../galactic-band/pass.ts';
import { createGegenscheinPass } from '../gegenschein/pass.ts';
import { createGlacierCalvingPass } from '../glacier-calving/pass.ts';
import { GlacierCalvingCellCache, packGlacierCalvingInto } from '../glacier-calving/placement.ts';
import { GorgeSpraybowsCellCache, packGorgeSpraybowsInto } from '../gorge-spraybows/placement.ts';
import { createGreenFlashPass } from '../green-flash/pass.ts';
import { createHaloSundogsPass } from '../halo-sundogs/pass.ts';
import { createIcebergDriftPass } from '../iceberg-drift/pass.ts';
import {
  IcebergDriftCellCache,
  icebergDriftSkipReason,
  packIcebergDriftInto,
} from '../iceberg-drift/placement.ts';
import { LangmuirFoamCellCache, packLangmuirFoamInto } from '../langmuir-foam/placement.ts';
import {
  createLenticularCapsScratch,
  packLenticularCapsInto,
} from '../lenticular-caps/placement.ts';
import { createLunarMoonbowPass } from '../lunar-moonbow/pass.ts';
import { createNacreousCloudsPass } from '../nacreous-clouds/pass.ts';
import { createNoctilucentCloudsPass } from '../noctilucent-clouds/pass.ts';
import { createOneillMirrorGlintPass } from '../oneill-mirror-glint/pass.ts';
import { ParhelicCirclePass } from '../parhelic-circle/pass.ts';
import { packRiverRapidsInto, RiverRapidsCellCache } from '../river-rapids/placement.ts';
import { packSaltMirageInto, SaltMirageCellCache } from '../salt-mirage/placement.ts';
import { createSandDevilsScratch, packSandDevilsInto } from '../sand-devils/placement.ts';
import { createSeaPhosphorPass } from '../sea-phosphor/pass.ts';
import { createSeaPhosphorScratch, packSeaPhosphorInto } from '../sea-phosphor/placement.ts';
import { createSeaSmokePass } from '../sea-smoke/pass.ts';
import { packSeaSmokeInto, SeaSmokeCellCache } from '../sea-smoke/placement.ts';
import { SkyRainbowPass } from '../sky-rainbow/pass.ts';
import { SummitAlpenglowPass } from '../summit-alpenglow/pass.ts';
import {
  createSummitAlpenglowScratch,
  packSummitAlpenglowInto,
} from '../summit-alpenglow/placement.ts';
import { SunGlitterPass } from '../sun-glitter/pass.ts';
import { createSunPillarsPass } from '../sun-pillars/pass.ts';
import { createTwilightArchPass } from '../twilight-arch/pass.ts';
import { createUpperSpritesPass } from '../upper-sprites/pass.ts';
import { createValleyMistPass } from '../valley-mist/pass.ts';
import { VolcanicEmbersPass } from '../volcanic-embers/pass.ts';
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
      packWaterCausticsInto(sSlide, great, v0, 10, false, sampler, override, resSlide, false);
      probes = 0;
      packWaterCausticsInto(sSlide, great, v1, 10, false, sampler, override, resSlide, false);
      const slideProbes = probes;
      probes = 0;
      packWaterCausticsInto(sCold, great, v1, 10, false, sampler, override, resCold, false);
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
      packVolcanicEmbersInto(sSlide, caldera, v0, 10, false, sampler, override, resSlide, false);
      probes = 0;
      packVolcanicEmbersInto(sSlide, caldera, v1, 10, false, sampler, override, resSlide, false);
      const slideProbes = probes;
      probes = 0;
      packVolcanicEmbersInto(sCold, caldera, v1, 10, false, sampler, override, resCold, false);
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
        false,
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
        false,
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
        false,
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

  it('preserves 0-ULP output parity and cuts cross-cell probes across all 8 Wave 3 cached passes (#5009)', () => {
    const alpine = testRing('alpine-fjord-v1');
    const volcanic = testRing('volcanic-caldera-v1');
    const desert = testRing('desert-dunes-v1');

    const peakH = (_r: RingSpec, ts0: number, sOff: number, u: number): number => {
      const s = ts0 * TILE_BASE_M + sOff;
      return 380 + 240 * Math.sin(s * 0.0045) * Math.cos(u * 0.0045);
    };
    const shoreH = (_r: RingSpec, ts0: number, sOff: number, u: number): number => {
      const s = ts0 * TILE_BASE_M + sOff;
      return 18 * Math.sin(s * 0.015) * Math.cos(u * 0.015);
    };
    const canopyH = (_r: RingSpec, absS: number, u: number): number =>
      95 + 45 * Math.sin(absS * 0.007) * Math.cos(u * 0.007);
    const basinH = (_r: RingSpec, absS: number, u: number): number =>
      45 + 20 * Math.sin(absS * 0.006) * Math.cos(u * 0.006);

    // 15. LenticularCaps
    {
      let probes = 0;
      const sampler = (r: RingSpec, ts0: number, sOff: number, u: number): number => {
        probes++;
        return peakH(r, ts0, sOff, u);
      };
      const sSlide = createLenticularCapsScratch();
      const sCold = createLenticularCapsScratch();
      const v0 = { ts0: 0, s: 1200, u: 0, h: 300, yaw: 0, pitch: 0, fovRad: 1.15 };
      const v1 = { ts0: 0, s: 1840, u: 0, h: 300, yaw: 0, pitch: 0, fovRad: 1.15 };
      const resSlide = {
        skip: true,
        reason: 'uninitialized' as const,
        peakCount: 0,
        tierCount: 0,
        cacheHit: false,
        probes: 0,
      };
      const resCold = { ...resSlide };
      const override = { sunDir: [0, 0, 1] as const, sunVisible: 1, skyLight: 1 };
      packLenticularCapsInto(sSlide, alpine, v0, 10, false, sampler, override, resSlide, false);
      probes = 0;
      packLenticularCapsInto(sSlide, alpine, v1, 10, false, sampler, override, resSlide, false);
      const slideProbes = probes;
      probes = 0;
      packLenticularCapsInto(sCold, alpine, v1, 10, false, sampler, override, resCold, false);
      const coldProbes = probes;
      expect(resSlide.tierCount).toBeGreaterThan(0);
      expect(resSlide.tierCount).toBe(resCold.tierCount);
      expect(sSlide.instances.subarray(0, resSlide.tierCount * 12)).toEqual(
        sCold.instances.subarray(0, resCold.tierCount * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.15);
    }

    // 16. CoastalSurf
    {
      let probes = 0;
      const sampler = (r: RingSpec, ts0: number, sOff: number, u: number): number => {
        probes++;
        return shoreH(r, ts0, sOff, u);
      };
      const sSlide = createCoastalSurfScratch();
      const sCold = createCoastalSurfScratch();
      const v0 = { ts0: 0, s: 1000, u: 0, h: 80, yaw: 0, pitch: 0, fovRad: 1.15 };
      const v1 = { ts0: 0, s: 1048, u: 0, h: 80, yaw: 0, pitch: 0, fovRad: 1.15 };
      const resSlide = {
        skip: true,
        reason: 'uninitialized' as const,
        instanceCount: 0,
        anchorCount: 0,
        cacheHit: false,
      };
      const resCold = { ...resSlide };
      packCoastalSurfInto(alpine, v0, 10, false, sampler, null, sSlide, resSlide, false);
      probes = 0;
      packCoastalSurfInto(alpine, v1, 10, false, sampler, null, sSlide, resSlide, false);
      const slideProbes = probes;
      probes = 0;
      packCoastalSurfInto(alpine, v1, 10, false, sampler, null, sCold, resCold, false);
      const coldProbes = probes;
      expect(resSlide.instanceCount).toBeGreaterThan(0);
      expect(resSlide.instanceCount).toBe(resCold.instanceCount);
      expect(sSlide.instances.subarray(0, resSlide.instanceCount * 12)).toEqual(
        sCold.instances.subarray(0, resCold.instanceCount * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 17. AlpineSpindrift
    {
      let probes = 0;
      const sampler = (r: RingSpec, ts0: number, sOff: number, u: number): number => {
        probes++;
        return peakH(r, ts0, sOff, u);
      };
      const sSlide = createAlpineSpindriftScratch();
      const sCold = createAlpineSpindriftScratch();
      const v0 = { ts0: 0, s: 1000, u: 0, h: 420, yaw: 0, pitch: 0, fovRad: 1.15 };
      const v1 = { ts0: 0, s: 1160, u: 0, h: 420, yaw: 0, pitch: 0, fovRad: 1.15 };
      const resSlide = {
        skip: true,
        reason: 'uninitialized' as const,
        bannerCount: 0,
        cacheHit: false,
        snowlineM: 0,
      };
      const resCold = { ...resSlide };
      packAlpineSpindriftInto(alpine, v0, 10, false, sampler, null, sSlide, resSlide, false);
      probes = 0;
      packAlpineSpindriftInto(alpine, v1, 10, false, sampler, null, sSlide, resSlide, false);
      const slideProbes = probes;
      probes = 0;
      packAlpineSpindriftInto(alpine, v1, 10, false, sampler, null, sCold, resCold, false);
      const coldProbes = probes;
      expect(resSlide.bannerCount).toBeGreaterThan(0);
      expect(resSlide.bannerCount).toBe(resCold.bannerCount);
      expect(sSlide.instances.subarray(0, resSlide.bannerCount * 12)).toEqual(
        sCold.instances.subarray(0, resCold.bannerCount * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 18. CanopyMist
    {
      let probes = 0;
      const sampler = (r: RingSpec, absS: number, u: number): number => {
        probes++;
        return canopyH(r, absS, u);
      };
      const cSlide = new CanopyMistCellCache();
      const cCold = new CanopyMistCellCache();
      const outSlide = new Float32Array(64 * 12);
      const outCold = new Float32Array(64 * 12);
      const rSlide = { count: 0, cacheHit: false, probes: 0 };
      const rCold = { count: 0, cacheHit: false, probes: 0 };
      const v0 = { ...emptyViewState(), ts0: 0, s: 1000, u: 0, h: 120 };
      const v1 = { ...emptyViewState(), ts0: 0, s: 1144, u: 0, h: 120 };
      packCanopyMistInto(alpine, v0, sampler, cSlide, outSlide, rSlide);
      probes = 0;
      const nSlide = packCanopyMistInto(alpine, v1, sampler, cSlide, outSlide, rSlide);
      const slideProbes = probes;
      probes = 0;
      const nCold = packCanopyMistInto(alpine, v1, sampler, cCold, outCold, rCold);
      const coldProbes = probes;
      expect(nSlide).toBeGreaterThan(0);
      expect(nSlide).toBe(nCold);
      expect(outSlide.subarray(0, nSlide * 12)).toEqual(outCold.subarray(0, nCold * 12));
      expect(slideProbes).toBeLessThan(coldProbes * 0.35);
    }

    // 19. CalderaGlow
    {
      let probes = 0;
      const sampler = (r: RingSpec, ts0: number, sOff: number, u: number): number => {
        probes++;
        return peakH(r, ts0, sOff, u);
      };
      const sSlide = createCalderaGlowScratch();
      const sCold = createCalderaGlowScratch();
      const v0 = { ts0: 0, s: 1000, u: 0, h: 200, yaw: 0, pitch: 0, fovRad: 1.15 };
      const v1 = { ts0: 0, s: 1072, u: 0, h: 200, yaw: 0, pitch: 0, fovRad: 1.15 };
      const override = { sunElevRad: -0.05 };
      packCalderaGlowInto(
        volcanic,
        v0,
        10,
        1280,
        720,
        true,
        false,
        true,
        sampler,
        override,
        sSlide,
        false,
      );
      probes = 0;
      const resSlide = packCalderaGlowInto(
        volcanic,
        v1,
        10,
        1280,
        720,
        true,
        false,
        true,
        sampler,
        override,
        sSlide,
        false,
      );
      const slideProbes = probes;
      probes = 0;
      const resCold = packCalderaGlowInto(
        volcanic,
        v1,
        10,
        1280,
        720,
        true,
        false,
        true,
        sampler,
        override,
        sCold,
        false,
      );
      const coldProbes = probes;
      expect(resSlide.ventCount).toBeGreaterThan(0);
      expect(resSlide.ventCount).toBe(resCold.ventCount);
      expect(sSlide.instances.subarray(0, resSlide.ventCount * 8)).toEqual(
        sCold.instances.subarray(0, resCold.ventCount * 8),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.3);
    }

    // 20. SummitAlpenglow
    {
      let probes = 0;
      const sampler = (r: RingSpec, ts0: number, sOff: number, u: number): number => {
        probes++;
        return peakH(r, ts0, sOff, u);
      };
      const sSlide = createSummitAlpenglowScratch();
      const sCold = createSummitAlpenglowScratch();
      const v0 = { ts0: 0, s: 1000, u: 0, h: 420, yaw: 0, pitch: 0, fovRad: 1.15 };
      const v1 = { ts0: 0, s: 1120, u: 0, h: 420, yaw: 0, pitch: 0, fovRad: 1.15 };
      const override = { sunDir: [1, 0, 0.04] as const, sunVisible: 1 };
      const resSlide = {
        skip: true,
        reason: 'uninitialized' as const,
        summitCount: 0,
        cacheHit: false,
        probes: 0,
        sunElevRad: 0,
        twilightWeight: 0,
      };
      const resCold = { ...resSlide };
      packSummitAlpenglowInto(
        sSlide,
        alpine,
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
        false,
      );
      probes = 0;
      packSummitAlpenglowInto(
        sSlide,
        alpine,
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
        false,
      );
      const slideProbes = probes;
      probes = 0;
      packSummitAlpenglowInto(
        sCold,
        alpine,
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
        false,
      );
      const coldProbes = probes;
      expect(resSlide.summitCount).toBeGreaterThan(0);
      expect(resSlide.summitCount).toBe(resCold.summitCount);
      expect(sSlide.instances.subarray(0, resSlide.summitCount * 12)).toEqual(
        sCold.instances.subarray(0, resCold.summitCount * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.25);
    }

    // 21. SandDevils
    {
      let probes = 0;
      const sampler = (r: RingSpec, absS: number, u: number): number => {
        probes++;
        return basinH(r, absS, u);
      };
      const sSlide = createSandDevilsScratch();
      const sCold = createSandDevilsScratch();
      packSandDevilsInto(desert, 1000, 0, sampler, sSlide, 80);
      probes = 0;
      const nSlide = packSandDevilsInto(desert, 1180, 0, sampler, sSlide, 80);
      const slideProbes = probes;
      probes = 0;
      const nCold = packSandDevilsInto(desert, 1180, 0, sampler, sCold, 80);
      const coldProbes = probes;
      expect(nSlide).toBeGreaterThan(0);
      expect(nSlide).toBe(nCold);
      expect(sSlide.instances.subarray(0, nSlide * 12)).toEqual(
        sCold.instances.subarray(0, nCold * 12),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.35);
    }

    // 22. DiamondDust
    {
      let probes = 0;
      const sampler = (_r: RingSpec, ts0: number, sOff: number, u: number): number => {
        probes++;
        const s = ts0 * TILE_BASE_M + sOff;
        return 440 + 45 * Math.sin(s * 0.02) * Math.cos(u * 0.02);
      };
      const sSlide = createDiamondDustScratch();
      const sCold = createDiamondDustScratch();
      const v0 = { ts0: 0, s: 1000, u: 0, h: 465, yaw: 0, pitch: 0, fovRad: 1.15 };
      const v1 = { ts0: 0, s: 1016, u: 0, h: 465, yaw: 0, pitch: 0, fovRad: 1.15 };
      const override = { sunDir: [0, 0, 1] as const, sunVisible: 1, strength: 1 };
      const resSlide = {
        skip: true,
        reason: 'uninitialized' as const,
        crystalCount: 0,
        strength: 0,
        snowlineM: 0,
        cacheHit: false,
        probes: 0,
      };
      const resCold = { ...resSlide };
      packDiamondDustInto(sSlide, alpine, v0, 10, false, sampler, override, resSlide, false);
      probes = 0;
      packDiamondDustInto(sSlide, alpine, v1, 10, false, sampler, override, resSlide, false);
      const slideProbes = probes;
      probes = 0;
      packDiamondDustInto(sCold, alpine, v1, 10, false, sampler, override, resCold, false);
      const coldProbes = probes;
      expect(resSlide.crystalCount).toBeGreaterThan(0);
      expect(resSlide.crystalCount).toBe(resCold.crystalCount);
      expect(sSlide.instances.subarray(0, resSlide.crystalCount * 8)).toEqual(
        sCold.instances.subarray(0, resCold.crystalCount * 8),
      );
      expect(slideProbes).toBeLessThan(coldProbes * 0.35);
    }
  });

  it('skips eager boot GPU pipeline compilation on ring-incompatible passes and compiles lazily on activation (#5009)', async () => {
    const openArch = testRing('great-archipelago-v1');
    const dryDesert: RingSpec = { ...testRing('desert-dunes-v1'), oceanFraction: 0 };
    const volcanic = testRing('volcanic-caldera-v1');
    const oneill: RingSpec = {
      ...ringSpecFromName('lazy-oneill', {
        ...presets.oneill,
        ends: 'caps',
        bands: 6,
      }).spec,
      condition: 'pristine',
      atmosphere: { ...openArch.atmosphere, density: 1 },
    };

    const makeMockGpu = () => {
      let shaders = 0;
      let pipelines = 0;
      let buffersCreated = 0;
      let buffersDestroyed = 0;
      const noopRp = {
        setPipeline() {},
        setBindGroup() {},
        setViewport() {},
        setScissorRect() {},
        draw() {},
        end() {},
      };
      const device = {
        features: new Set<string>(),
        createShaderModule: () => {
          shaders++;
          return {} as unknown as GPUShaderModule;
        },
        createBindGroupLayout: () => ({}) as unknown as GPUBindGroupLayout,
        createPipelineLayout: () => ({}) as unknown as GPUPipelineLayout,
        createRenderPipeline: () => {
          pipelines++;
          return {} as unknown as GPURenderPipeline;
        },
        createRenderPipelineAsync: async () => {
          pipelines++;
          return {} as unknown as GPURenderPipeline;
        },
        createBuffer: () => {
          buffersCreated++;
          return {
            destroy() {
              buffersDestroyed++;
            },
          } as unknown as GPUBuffer;
        },
        createBindGroup: () => ({}) as unknown as GPUBindGroup,
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;
      const makeCtx = (ring: RingSpec): FrameContext =>
        ({
          device,
          encoder: { beginRenderPass: () => noopRp } as unknown as GPUCommandEncoder,
          colorView: {} as unknown as GPUTextureView,
          depthView: {} as unknown as GPUTextureView,
          frameUniforms: {} as unknown as GPUBuffer,
          ring,
          view: { ...emptyViewState(), ts0: 0, s: 500, u: 0, h: 60, pitch: 0.1, yaw: 0.4 },
          width: 1280,
          height: 720,
          timeS: 43_200,
          dtS: 0.016,
          quality: 'high',
          sharedColorPass: { encoder: noopRp, hasDepth: true, hasReadOnlyDepth: true },
        }) as unknown as FrameContext;
      return {
        device,
        makeCtx,
        stats: () => ({ shaders, pipelines, buffersCreated, buffersDestroyed }),
      };
    };

    // 1. O'Neill Mirror Glint: 0 pipelines on open ring -> lazy compile on capped cylinder
    {
      const gpu = makeMockGpu();
      const pass = createOneillMirrorGlintPass();
      await pass.init(gpu.device, openArch);
      expect(gpu.stats()).toEqual({
        shaders: 0,
        pipelines: 0,
        buffersCreated: 0,
        buffersDestroyed: 0,
      });
      pass.encode(gpu.makeCtx(openArch));
      expect(pass.lastDrawCalls).toBe(0);
      expect(pass.lastSkipReason).toBe('open-ring');
      expect(gpu.stats().pipelines).toBe(0);

      pass.setDebugOverride({ sunElevRad: 0.45 });
      pass.encode(gpu.makeCtx(oneill));
      expect(gpu.stats().pipelines).toBe(2);
      expect(pass.lastDrawCalls).toBe(1);
      pass.destroy();
      expect(gpu.stats().buffersDestroyed).toBe(gpu.stats().buffersCreated);
    }

    // 2. Endcap Veil: 0 pipelines on open ring -> lazy compile on capped cylinder
    {
      const gpu = makeMockGpu();
      const pass = createEndcapVeilPass();
      await pass.init(gpu.device, openArch);
      expect(gpu.stats()).toEqual({
        shaders: 0,
        pipelines: 0,
        buffersCreated: 0,
        buffersDestroyed: 0,
      });
      pass.encode(gpu.makeCtx(openArch));
      expect(pass.lastDrawCalls).toBe(0);
      expect(pass.lastSkipReason).toBe('open-ring');
      expect(gpu.stats().pipelines).toBe(0);

      pass.setDebugOverride({ daylight: 0.9 });
      const endcapCtx = gpu.makeCtx(oneill);
      endcapCtx.view.yaw = Math.PI / 2;
      pass.encode(endcapCtx);
      expect(gpu.stats().pipelines).toBe(2);
      expect(pass.lastDrawCalls).toBe(1);
      pass.destroy();
      expect(gpu.stats().buffersDestroyed).toBe(gpu.stats().buffersCreated);
    }

    // 3. Axial Beams: 0 of 4 pipelines on open ring -> lazy compile on capped cylinder
    {
      const gpu = makeMockGpu();
      const pass = createAxialBeamsPass();
      await pass.init(gpu.device, openArch);
      expect(gpu.stats()).toEqual({
        shaders: 0,
        pipelines: 0,
        buffersCreated: 0,
        buffersDestroyed: 0,
      });
      pass.encode(gpu.makeCtx(openArch));
      expect(pass.lastDrawCalls).toBe(0);
      expect(pass.lastSkipReason).toBe('open-ring');
      expect(gpu.stats().pipelines).toBe(0);

      pass.setDebugOverride({ daylight: 0.9, strength: 1 });
      pass.encode(gpu.makeCtx(oneill));
      expect(gpu.stats().pipelines).toBe(4);
      expect(pass.lastDrawCalls).toBe(1);
      pass.destroy();
      expect(gpu.stats().buffersDestroyed).toBe(gpu.stats().buffersCreated);
    }

    // 4. Caldera Glow: 0 pipelines on non-volcanic ring -> lazy compile on volcanic ring
    {
      const gpu = makeMockGpu();
      const pass = createCalderaGlowPass({
        heightSampler: (_r, ts0, sOff, u) =>
          220 + 60 * Math.sin((ts0 * TILE_BASE_M + sOff) * 0.02) * Math.cos(u * 0.02),
      });
      await pass.init(gpu.device, openArch);
      expect(gpu.stats()).toEqual({
        shaders: 0,
        pipelines: 0,
        buffersCreated: 0,
        buffersDestroyed: 0,
      });
      pass.encode(gpu.makeCtx(openArch));
      expect(pass.lastDrawCalls).toBe(0);
      expect(pass.lastSkipReason).toBe('non-volcanic');
      expect(gpu.stats().pipelines).toBe(0);

      pass.setDebugOverride({ sunElevRad: -0.05 });
      pass.encode(gpu.makeCtx(volcanic));
      expect(gpu.stats().pipelines).toBe(1);
      expect(pass.lastDrawCalls).toBe(1);
      pass.destroy();
      expect(gpu.stats().buffersDestroyed).toBe(gpu.stats().buffersCreated);
    }

    // 5. Canyon Shimmer: 0 pipelines on non-arid ring -> lazy compile on desert ring
    {
      const gpu = makeMockGpu();
      const pass = createCanyonShimmerPass({ heightSampler: () => 40 });
      await pass.init(gpu.device, openArch);
      expect(gpu.stats()).toEqual({
        shaders: 0,
        pipelines: 0,
        buffersCreated: 0,
        buffersDestroyed: 0,
      });
      pass.encode(gpu.makeCtx(openArch));
      expect(pass.lastDrawCalls).toBe(0);
      expect(pass.lastSkipReason).toBe('non-arid');
      expect(gpu.stats().pipelines).toBe(0);

      pass.setDebugOverride({ sunElevRad: 0.65 });
      pass.encode(gpu.makeCtx(dryDesert));
      expect(gpu.stats().pipelines).toBe(1);
      expect(pass.lastDrawCalls).toBe(1);
      pass.destroy();
      expect(gpu.stats().buffersDestroyed).toBe(gpu.stats().buffersCreated);
    }

    // 6. Sun Glitter: 0 pipelines on dry ring -> lazy compile after setRing(oceanRing)
    {
      const gpu = makeMockGpu();
      const pass = new SunGlitterPass({ heightSampler: () => -20 });
      await pass.init(gpu.device, dryDesert);
      expect(gpu.stats()).toEqual({
        shaders: 0,
        pipelines: 0,
        buffersCreated: 0,
        buffersDestroyed: 0,
      });
      pass.encode(gpu.makeCtx(dryDesert));
      expect(pass.lastDrawCalls).toBe(0);
      expect(pass.lastSkipReason).toBe('dry-world');
      expect(gpu.stats().pipelines).toBe(0);

      pass.setRing(openArch);
      pass.setDebugOverride({ sunDir: [1, 0, 0.3], sunVisible: 1, strength: 1 });
      const oceanCtx = gpu.makeCtx(openArch);
      oceanCtx.view.yaw = 0;
      pass.encode(oceanCtx);
      expect(gpu.stats().pipelines).toBeGreaterThanOrEqual(1);
      expect(pass.lastDrawCalls).toBe(1);
      pass.destroy();
      expect(gpu.stats().buffersDestroyed).toBe(gpu.stats().buffersCreated);
    }

    // 7. Regression (#5275): setRing() async compile racing with sync encode() fallback leaks 0 GPUBuffers
    {
      const makeDeferredGpu = () => {
        const pending: Array<(p: GPURenderPipeline) => void> = [];
        let buffersCreated = 0;
        let buffersDestroyed = 0;
        const noopRp = {
          setPipeline() {},
          setBindGroup() {},
          setViewport() {},
          setScissorRect() {},
          draw() {},
          end() {},
        };
        const device = {
          features: new Set<string>(),
          createShaderModule: () => ({}) as unknown as GPUShaderModule,
          createBindGroupLayout: () => ({}) as unknown as GPUBindGroupLayout,
          createPipelineLayout: () => ({}) as unknown as GPUPipelineLayout,
          createRenderPipeline: () => ({}) as unknown as GPURenderPipeline,
          createRenderPipelineAsync: () =>
            new Promise<GPURenderPipeline>((res) => {
              pending.push(res);
            }),
          createBuffer: () => {
            buffersCreated++;
            return {
              destroy() {
                buffersDestroyed++;
              },
            } as unknown as GPUBuffer;
          },
          createBindGroup: () => ({}) as unknown as GPUBindGroup,
          queue: { writeBuffer() {} },
        } as unknown as GPUDevice;
        const makeCtx = (ring: RingSpec, yaw = 0.4): FrameContext =>
          ({
            device,
            encoder: { beginRenderPass: () => noopRp } as unknown as GPUCommandEncoder,
            colorView: {} as unknown as GPUTextureView,
            depthView: {} as unknown as GPUTextureView,
            frameUniforms: {} as unknown as GPUBuffer,
            ring,
            view: { ...emptyViewState(), ts0: 0, s: 500, u: 0, h: 60, pitch: 0.1, yaw },
            width: 1280,
            height: 720,
            timeS: 43_200,
            dtS: 0.016,
            quality: 'high',
            sharedColorPass: { encoder: noopRp, hasDepth: true, hasReadOnlyDepth: true },
          }) as unknown as FrameContext;
        const resolveAll = async () => {
          for (const res of pending.splice(0)) res({} as unknown as GPURenderPipeline);
          await Promise.resolve();
          await Promise.resolve();
        };
        return {
          device,
          makeCtx,
          resolveAll,
          stats: () => ({ buffersCreated, buffersDestroyed, pendingCount: pending.length }),
        };
      };

      const cases: Array<{
        name: string;
        run: (gpu: ReturnType<typeof makeDeferredGpu>) => Promise<{ destroy(): void }>;
      }> = [
        {
          name: 'oneill-mirror-glint',
          run: async (gpu) => {
            const p = createOneillMirrorGlintPass();
            await p.init(gpu.device, openArch);
            p.setRing(oneill);
            p.setDebugOverride({ sunElevRad: 0.45 });
            p.encode(gpu.makeCtx(oneill));
            expect(p.lastDrawCalls).toBe(1);
            return p;
          },
        },
        {
          name: 'endcap-veil',
          run: async (gpu) => {
            const p = createEndcapVeilPass();
            await p.init(gpu.device, openArch);
            p.setRing(oneill);
            p.setDebugOverride({ daylight: 0.9 });
            p.encode(gpu.makeCtx(oneill, Math.PI / 2));
            expect(p.lastDrawCalls).toBe(1);
            return p;
          },
        },
        {
          name: 'axial-beams',
          run: async (gpu) => {
            const p = createAxialBeamsPass();
            await p.init(gpu.device, openArch);
            p.setRing(oneill);
            p.setDebugOverride({ daylight: 0.9, strength: 1 });
            p.encode(gpu.makeCtx(oneill));
            expect(p.lastDrawCalls).toBe(1);
            return p;
          },
        },
        {
          name: 'caldera-glow',
          run: async (gpu) => {
            const p = createCalderaGlowPass({
              heightSampler: (_r, ts0, sOff, u) =>
                220 + 60 * Math.sin((ts0 * TILE_BASE_M + sOff) * 0.02) * Math.cos(u * 0.02),
            });
            await p.init(gpu.device, openArch);
            p.setRing(volcanic);
            p.setDebugOverride({ sunElevRad: -0.05 });
            p.encode(gpu.makeCtx(volcanic));
            expect(p.lastDrawCalls).toBe(1);
            return p;
          },
        },
        {
          name: 'canyon-shimmer',
          run: async (gpu) => {
            const p = createCanyonShimmerPass({ heightSampler: () => 40 });
            await p.init(gpu.device, openArch);
            p.setRing(dryDesert);
            p.setDebugOverride({ sunElevRad: 0.65 });
            p.encode(gpu.makeCtx(dryDesert));
            expect(p.lastDrawCalls).toBe(1);
            return p;
          },
        },
        {
          name: 'sun-glitter',
          run: async (gpu) => {
            const p = new SunGlitterPass({ heightSampler: () => -20 });
            await p.init(gpu.device, dryDesert);
            p.setRing(openArch);
            p.setDebugOverride({ sunDir: [1, 0, 0.3], sunVisible: 1, strength: 1 });
            p.encode(gpu.makeCtx(openArch, 0));
            expect(p.lastDrawCalls).toBe(1);
            return p;
          },
        },
      ];

      for (const tc of cases) {
        const gpu = makeDeferredGpu();
        const pass = await tc.run(gpu);
        const createdBeforeResolve = gpu.stats().buffersCreated;
        expect(createdBeforeResolve).toBeGreaterThan(0);
        expect(gpu.stats().pendingCount).toBeGreaterThan(0);
        await gpu.resolveAll();
        expect(gpu.stats().buffersCreated).toBe(createdBeforeResolve);
        pass.destroy();
        expect(gpu.stats().buffersDestroyed).toBe(gpu.stats().buffersCreated);
      }
    }
  });

  it('Wave 4 (#5009): all 25 dormant-at-spawn scenery passes compile 0 boot pipelines on daytime great-arch and leak 0 buffers under warmupGpu()/encode()/destroy() races', async () => {
    const greatArchBase = ringSpecFromName('audit-great-arch', {
      ...presets.great,
      oceanFraction: 0.35,
      generator: 'great-archipelago-v1',
    }).spec;
    const greatArch: RingSpec = {
      ...greatArchBase,
      condition: 'pristine',
      atmosphere: { ...greatArchBase.atmosphere, density: 1 },
    };
    const glacialLagoon = testRing('glacial-lagoons-v1');
    const glacialIcecap = testRing('glacial-icecap-v1');
    const alpineFjord = testRing('alpine-fjord-v1');
    const volcanicCaldera = testRing('volcanic-caldera-v1');

    const makeDeferredGpu = () => {
      const pending: Array<(p: GPURenderPipeline) => void> = [];
      let shaders = 0;
      let syncPipelines = 0;
      let asyncPipelines = 0;
      let buffersCreated = 0;
      let buffersDestroyed = 0;
      let draws = 0;
      const noopRp = {
        setPipeline() {},
        setBindGroup() {},
        setViewport() {},
        setScissorRect() {},
        draw() {
          draws++;
        },
        end() {},
      };
      const device = {
        features: new Set<string>(),
        createShaderModule: () => {
          shaders++;
          return {} as unknown as GPUShaderModule;
        },
        createBindGroupLayout: () => ({}) as unknown as GPUBindGroupLayout,
        createPipelineLayout: () => ({}) as unknown as GPUPipelineLayout,
        createRenderPipeline: () => {
          syncPipelines++;
          return {} as unknown as GPURenderPipeline;
        },
        createRenderPipelineAsync: () =>
          new Promise<GPURenderPipeline>((res) => {
            asyncPipelines++;
            pending.push(res);
          }),
        createBuffer: () => {
          buffersCreated++;
          return {
            destroy() {
              buffersDestroyed++;
            },
          } as unknown as GPUBuffer;
        },
        createBindGroup: () => ({}) as unknown as GPUBindGroup,
        queue: { writeBuffer() {} },
      } as unknown as GPUDevice;
      const makeCtx = (
        ring: RingSpec,
        opts?: { h?: number; timeS?: number; yaw?: number; pitch?: number },
      ): FrameContext =>
        ({
          device,
          encoder: { beginRenderPass: () => noopRp } as unknown as GPUCommandEncoder,
          colorView: {} as unknown as GPUTextureView,
          depthView: {} as unknown as GPUTextureView,
          frameUniforms: {} as unknown as GPUBuffer,
          ring,
          view: {
            ...emptyViewState(),
            ts0: 10,
            s: 200,
            u: 500,
            h: opts?.h ?? 120,
            pitch: opts?.pitch ?? -0.1,
            yaw: opts?.yaw ?? 0.4,
            timeS: opts?.timeS ?? 36_000,
          },
          width: 1280,
          height: 720,
          timeS: opts?.timeS ?? 36_000,
          dtS: 0.016,
          quality: 'high',
          sharedColorPass: { encoder: noopRp, hasDepth: true, hasReadOnlyDepth: true },
        }) as unknown as FrameContext;
      const resolveAll = async () => {
        for (const res of pending.splice(0)) res({} as unknown as GPURenderPipeline);
        await Promise.resolve();
        await Promise.resolve();
      };
      return {
        device,
        makeCtx,
        resolveAll,
        resetDraws: () => {
          draws = 0;
        },
        stats: () => ({
          shaders,
          syncPipelines,
          asyncPipelines,
          buffersCreated,
          buffersDestroyed,
          draws,
          pendingCount: pending.length,
        }),
      };
    };

    interface LazyPassLike {
      init(device: GPUDevice, ring: RingSpec): Promise<void>;
      warmupGpu(): Promise<void>;
      encode(ctx: FrameContext): void;
      destroy(): void;
    }

    const shallowCoast = () => -2.0;
    const deepWater = () => -14.0;
    const alpinePeaks = (_r: RingSpec, s: number, u: number) =>
      240 + 180 * Math.sin(s * 0.012) * Math.cos(u * 0.012);
    const fjordCliff = (r: RingSpec, _s: number, u: number) =>
      r.generator === 'glacial-icecap-v1' ? Math.max(-22, Math.min(40, (u - 500) * 0.75)) : 12;
    const calderaRidge = (r: RingSpec, ts0: number, sOff: number, u: number) =>
      r.generator === 'volcanic-caldera-v1'
        ? 220 + 70 * Math.sin((ts0 * TILE_BASE_M + sOff) * 0.025) * Math.cos(u * 0.025)
        : 12;

    const wave4Passes: Array<{
      name: string;
      create: () => LazyPassLike;
      activate: (pass: LazyPassLike, gpu: ReturnType<typeof makeDeferredGpu>) => FrameContext;
    }> = [
      // Batch 1: Night / Deep-Sky / Eclipse (6)
      {
        name: 'airglow-limb',
        create: () => createAirglowLimbPass(),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createAirglowLimbPass>).setDebugOverride({
            sunElevRad: -0.25,
            strength: 1,
          });
          return gpu.makeCtx(greatArch);
        },
      },
      {
        name: 'arch-earthshine',
        create: () => createArchEarthshinePass(),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createArchEarthshinePass>).setDebugOverride({
            sunElevRad: -0.2,
            sunVisible: 0,
            oppArchIllum: 1,
          });
          return gpu.makeCtx(greatArch);
        },
      },
      {
        name: 'galactic-band',
        create: () => createGalacticBandPass(),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createGalacticBandPass>).setDebugOverride({ visibility: 1 });
          return gpu.makeCtx(greatArch);
        },
      },
      {
        name: 'gegenschein',
        create: () => createGegenscheinPass(),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createGegenscheinPass>).setDebugOverride({
            sunElevRad: -0.35,
            sunVisible: 0,
            skyLight: 0.02,
            antiSunDir: [Math.cos(0.4) * 0.95, Math.sin(0.4) * 0.95, 0.312],
            strength: 1,
          });
          return gpu.makeCtx(greatArch, { pitch: 0.25, yaw: 0.4 });
        },
      },
      {
        name: 'lunar-moonbow',
        create: () => createLunarMoonbowPass(),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createLunarMoonbowPass>).setDebugOverride({
            sunElevRad: -0.25,
            archLightDir: [-Math.cos(0.4) * 0.9, -Math.sin(0.4) * 0.9, 0.4359],
            humidity: 0.9,
            strength: 1,
          });
          return gpu.makeCtx(greatArch, { pitch: 0.15, yaw: 0.4 });
        },
      },
      {
        name: 'sea-phosphor',
        create: () => createSeaPhosphorPass({ heightSampler: shallowCoast }),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createSeaPhosphorPass>).setDebugOverride({
            sunVisible: 0,
            sunDirZ: -0.3,
            archlight: 0.1,
          });
          return gpu.makeCtx(greatArch, { h: 25 });
        },
      },
      // Batch 2: Twilight / Dawn / Dusk (7)
      {
        name: 'anticrepuscular-rays',
        create: () => createAnticrepuscularRaysPass(),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createAnticrepuscularRaysPass>).setDebugOverride({
            sunElevRad: 0.05,
            sunAzRad: 0.4 + Math.PI,
            strength: 1,
          });
          return gpu.makeCtx(greatArch, { pitch: 0.1, yaw: 0.4 });
        },
      },
      {
        name: 'green-flash',
        create: () => createGreenFlashPass(),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createGreenFlashPass>).setDebugOverride({
            sunElevRad: 0.005,
            sunAzimuthRad: 0.4,
            sunVisible: 1,
            strength: 1,
          });
          return gpu.makeCtx(greatArch, { pitch: 0.0, yaw: 0.4 });
        },
      },
      {
        name: 'nacreous-clouds',
        create: () => createNacreousCloudsPass(),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createNacreousCloudsPass>).setDebugOverride({
            sunElevRad: 0.04,
            sunAzRad: 0.4,
            strength: 1,
          });
          return gpu.makeCtx(greatArch, { pitch: 0.15, yaw: 0.4 });
        },
      },
      {
        name: 'noctilucent-clouds',
        create: () => createNoctilucentCloudsPass(),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createNoctilucentCloudsPass>).setDebugOverride({
            sunDir: [Math.cos(0.4) * 0.99, Math.sin(0.4) * 0.99, -0.14],
          });
          return gpu.makeCtx(greatArch, { pitch: 0.15, yaw: 0.4 });
        },
      },
      {
        name: 'summit-alpenglow',
        create: () => new SummitAlpenglowPass({ heightSampler: alpinePeaks }),
        activate: (p, gpu) => {
          (p as SummitAlpenglowPass).setDebugOverride({
            sunDir: [0.995, 0, 0.06],
            sunVisible: 1,
            strengthBoost: 1,
          });
          return gpu.makeCtx(greatArch, { h: 80 });
        },
      },
      {
        name: 'twilight-arch',
        create: () => createTwilightArchPass(),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createTwilightArchPass>).setDebugOverride({
            sunElevRad: -0.05,
            antiAzimuthRad: 0.4,
            strength: 1,
          });
          return gpu.makeCtx(greatArch, { pitch: 0.1, yaw: 0.4 });
        },
      },
      {
        name: 'valley-mist',
        create: () => createValleyMistPass(),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createValleyMistPass>).setDebugOverride({
            mistStrength: 1,
            sunDirZ: 0.05,
          });
          return gpu.makeCtx(greatArch);
        },
      },
      // Batch 3: Weather / Storm / Rare Optical (6)
      {
        name: 'cloud-glories',
        create: () => createCloudGloriesPass(),
        activate: (p, gpu) => {
          (p as CloudGloriesPass).setDebugOverride({
            sunDir: [-Math.cos(0.4) * 0.6, -Math.sin(0.4) * 0.6, 0.8],
            sunVisible: 1,
            strength: 1,
          });
          return gpu.makeCtx(greatArch, { h: 260, pitch: -0.9, yaw: 0.4 });
        },
      },
      {
        name: 'halo-sundogs',
        create: () => createHaloSundogsPass(),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createHaloSundogsPass>).setDebugOverride({
            sunDir: [Math.cos(0.4) * 0.94, Math.sin(0.4) * 0.94, 0.34],
            sunVisible: 1,
            overcast: 0,
          });
          return gpu.makeCtx(greatArch, { pitch: 0.3, yaw: 0.4 });
        },
      },
      {
        name: 'parhelic-circle',
        create: () => new ParhelicCirclePass(),
        activate: (p, gpu) => {
          (p as ParhelicCirclePass).setDebugOverride({
            sunDir: [Math.cos(0.4) * 0.85, Math.sin(0.4) * 0.85, 0.52],
            sunVisible: 1,
            strengthBoost: 1,
          });
          return gpu.makeCtx(greatArch, { pitch: 0.35, yaw: 0.4 });
        },
      },
      {
        name: 'sky-rainbow',
        create: () => new SkyRainbowPass(),
        activate: (p, gpu) => {
          (p as SkyRainbowPass).setDebugOverride({
            sunDir: [-Math.cos(0.4) * 0.95, -Math.sin(0.4) * 0.95, 0.31],
            sunVisible: 1,
            strength: 1,
          });
          return gpu.makeCtx(greatArch, { pitch: 0.2, yaw: 0.4 });
        },
      },
      {
        name: 'sun-pillars',
        create: () => createSunPillarsPass(),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createSunPillarsPass>).setDebugOverride({
            sunElevRad: 0.04,
            sunAzimuthRad: 0.4,
            aglM: 120,
          });
          return gpu.makeCtx(greatArch, { pitch: 0.05, yaw: 0.4 });
        },
      },
      {
        name: 'upper-sprites',
        create: () => createUpperSpritesPass(),
        activate: (p, gpu) => {
          (p as ReturnType<typeof createUpperSpritesPass>).setDebugOverride({
            sunElevRad: -0.25,
            strength: 1,
            timeS: 42,
          });
          return gpu.makeCtx(greatArch);
        },
      },
      // Batch 4: Volcanic & Polar / Glacial (6)
      {
        name: 'brash-ice',
        create: () => createBrashIcePass({ heightSampler: deepWater }),
        activate: (_p, gpu) => gpu.makeCtx(glacialLagoon, { h: 45 }),
      },
      {
        name: 'diamond-dust',
        create: () =>
          new DiamondDustPass({
            heightSampler: (r) => (r.generator === 'glacial-icecap-v1' ? 420 : 20),
          }),
        activate: (p, gpu) => {
          (p as DiamondDustPass).setDebugOverride({
            sunDir: [0.4, 0.2, 0.89],
            sunVisible: 1,
            strength: 1,
          });
          return gpu.makeCtx(glacialIcecap, { h: 450 });
        },
      },
      {
        name: 'glacier-calving',
        create: () =>
          createGlacierCalvingPass({ heightSampler: fjordCliff, packOptions: { spawnChance: 1 } }),
        activate: (_p, gpu) => gpu.makeCtx(glacialIcecap, { h: 40 }),
      },
      {
        name: 'iceberg-drift',
        create: () =>
          createIcebergDriftPass({
            heightSampler: (r) => (r.generator === 'alpine-fjord-v1' ? -14 : 12),
          }),
        activate: (_p, gpu) => gpu.makeCtx(alpineFjord, { h: 40 }),
      },
      {
        name: 'sea-smoke',
        create: () => createSeaSmokePass({ heightSampler: deepWater }),
        activate: (_p, gpu) => gpu.makeCtx(alpineFjord, { h: 30 }),
      },
      {
        name: 'volcanic-embers',
        create: () => new VolcanicEmbersPass({ heightSampler: calderaRidge }),
        activate: (p, gpu) => {
          (p as VolcanicEmbersPass).setDebugOverride({
            sunDir: [0.99, 0, -0.1],
            sunVisible: 0,
            glowGain: 1,
          });
          return gpu.makeCtx(volcanicCaldera, { h: 260 });
        },
      },
    ];

    expect(wave4Passes).toHaveLength(25);

    for (const entry of wave4Passes) {
      // 1. Dormant daytime great-arch spawn: 0 boot shaders/pipelines/buffers on init() AND dormant encode().
      {
        const gpu = makeDeferredGpu();
        const pass = entry.create();
        await pass.init(gpu.device, greatArch);
        expect(gpu.stats(), `${entry.name}: init() must compile 0 GPU resources`).toEqual({
          shaders: 0,
          syncPipelines: 0,
          asyncPipelines: 0,
          buffersCreated: 0,
          buffersDestroyed: 0,
          draws: 0,
          pendingCount: 0,
        });

        pass.encode(gpu.makeCtx(greatArch));
        expect(
          gpu.stats(),
          `${entry.name}: daytime clear spawn encode() must skip before compiling`,
        ).toEqual({
          shaders: 0,
          syncPipelines: 0,
          asyncPipelines: 0,
          buffersCreated: 0,
          buffersDestroyed: 0,
          draws: 0,
          pendingCount: 0,
        });

        // 2. Concurrent warmupGpu() + sync active encode() race: compiles once synchronously,
        //    draws immediately, and stale warmupGpu() resolution leaks 0 GPUBuffers!
        const warmupPromise = pass.warmupGpu();
        expect(
          gpu.stats().pendingCount,
          `${entry.name}: warmupGpu queued async pipeline`,
        ).toBeGreaterThan(0);

        const activeCtx = entry.activate(pass, gpu);
        pass.encode(activeCtx);
        const afterSync = gpu.stats();
        expect(
          afterSync.syncPipelines,
          `${entry.name}: sync fallback compiled pipeline`,
        ).toBeGreaterThan(0);
        expect(afterSync.draws, `${entry.name}: active frame drew`).toBe(1);

        await gpu.resolveAll();
        await warmupPromise;
        expect(
          gpu.stats().buffersCreated,
          `${entry.name}: stale warmupGpu() must not create duplicate buffers`,
        ).toBe(afterSync.buffersCreated);

        pass.destroy();
        expect(
          gpu.stats().buffersDestroyed,
          `${entry.name}: destroy() must free every allocated buffer`,
        ).toBe(gpu.stats().buffersCreated);
      }

      // 3. Mid-warmup destroy() cancellation: 0 leaked buffers when async pipeline resolves after destroy().
      {
        const gpu = makeDeferredGpu();
        const pass = entry.create();
        await pass.init(gpu.device, greatArch);
        const warmupPromise = pass.warmupGpu();
        expect(
          gpu.stats().pendingCount,
          `${entry.name}: warmup pending before destroy`,
        ).toBeGreaterThan(0);
        pass.destroy();
        await gpu.resolveAll();
        await warmupPromise;
        expect(
          gpu.stats().buffersDestroyed,
          `${entry.name}: mid-warmup destroy() must leak 0 buffers`,
        ).toBe(gpu.stats().buffersCreated);
      }
    }
  });
});
