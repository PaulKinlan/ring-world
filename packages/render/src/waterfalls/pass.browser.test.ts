// Browser WebGPU integration tests for WaterfallsPass (order 305, `?flags=render-waterfalls`):
// - pass discovery behind `?flags=render-waterfalls` strictly after atmosphere (300) and before clouds (310)
// - optional WaterPass rapids hook wiring (`connectWaterPass`)
// - laptop billboard mist + hero ray-marched mist volume without WebGPU errors
// - 200 km rim cascade visibility above background rim wall with aerial perspective fade
// - depth occlusion against foreground terrain slab
// - 128x72 golden comparison with SkyPass + TerrainPass + AtmospherePass + WaterfallsPass
import { waterLookFor } from '@arcward/content';
import {
  FRAME_BUDGET_MS,
  type OverviewData,
  PASS_ORDER,
  type RingSpec,
  VIEW_MODE,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterAll, describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { createAtmospherePass } from '../atmosphere/pass.ts';
import { HIFI_FLAG } from '../frame/hifi-hooks.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { SceneCopyPass } from '../scene-copy/pass.ts';
import { skyLightFill } from '../sky/light-compat.ts';
import { createSkyPass, type SkyPass } from '../sky/pass.ts';
import { skyPresetById } from '../sky/presets.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { WaterPass, flag as waterFlag } from '../water/pass.ts';
import {
  buildWaterfallPreset,
  type RapidsTuning,
  WATERFALL_FEATURE_KIND,
  WATERFALL_RAPIDS_TUNING,
} from './features.ts';
import {
  createWaterfallsPass,
  WATERFALLS_PASS_ORDER,
  WaterfallsPass,
  flag as waterfallsFlag,
} from './pass.ts';
import { createSyntheticWaterfallScene, type SyntheticWaterfallScene } from './synthetic.ts';

const W = 128;
const H = 72;
const HW_RIM_W = 256;
const HW_RIM_H = 144;
const GOLDEN_PATH = 'src/waterfalls/__golden__/waterfalls-128x72.json';

interface WaterfallTestHarness {
  readonly isSoftware: boolean;
  readonly r: Renderer;
  readonly view: FakeView;
  readonly terrainPass: TerrainPass;
  readonly waterPass: WaterPass;
  readonly wfPass: WaterfallsPass;
  readonly fatals: string[];
}

interface CachedWaterfallScenes {
  readonly ring: RingSpec;
  readonly overview: OverviewData;
  readonly cataract: SyntheticWaterfallScene;
  readonly rim: ReturnType<typeof buildWaterfallPreset>;
  readonly cascade10: SyntheticWaterfallScene;
  readonly cataractTiles: ReturnType<SyntheticWaterfallScene['buildTiles']>;
  readonly cascade10Tiles: ReturnType<SyntheticWaterfallScene['buildTiles']>;
  readonly ridge10Tiles: ReturnType<SyntheticWaterfallScene['buildTiles']>;
}

let cachedScenes: CachedWaterfallScenes | null = null;
let sharedHarnessPromise: Promise<WaterfallTestHarness | null> | null = null;

function getScenes(): CachedWaterfallScenes {
  if (!cachedScenes) {
    const ring = skyPresetById('tuned').spec;
    const overview = buildOverview(ring);
    const cataract = createSyntheticWaterfallScene('cataract-300m', ring);
    const rim = buildWaterfallPreset('rim-cascade-5km', ring);
    const cascade10 = createSyntheticWaterfallScene('cascade-10m', ring);
    const cataractTiles = cataract.buildTiles();
    const cascade10Tiles = cascade10.buildTiles();
    const ceilingH = cascade10.features[0]?.lipH ? cascade10.features[0].lipH + 80 : 120;
    const ridge10Tiles = cascade10Tiles.map((tile) => {
      // Raise foreground terrain ceiling well above lipH + 80 m everywhere so the fall is hidden
      // behind uniform rock (updating bounds & clearing stale material/water fields so adjacent
      // tile edges do not trigger a 1-LSB Metal rasterization tie; #1804).
      const heights = new Float32Array(tile.heights.length).fill(ceilingH);
      const material = new Uint8Array(tile.material.length).fill(3);
      const waterSurface = tile.waterSurface
        ? new Float32Array(tile.waterSurface.length).fill(Number.NaN)
        : undefined;
      const waterKind = tile.waterKind ? new Uint8Array(tile.waterKind.length) : undefined;
      const waterFlow = tile.waterFlow ? new Int8Array(tile.waterFlow.length) : undefined;
      return {
        ...tile,
        heights,
        material,
        minH: ceilingH,
        maxH: ceilingH,
        waterSurface,
        waterKind,
        waterFlow,
      };
    });
    cachedScenes = {
      ring,
      overview,
      cataract,
      rim,
      cascade10,
      cataractTiles,
      cascade10Tiles,
      ridge10Tiles,
    };
  }
  return cachedScenes;
}

async function getSharedHarness(): Promise<WaterfallTestHarness | null> {
  if (!sharedHarnessPromise) {
    sharedHarnessPromise = (async () => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) return null;
      const isSoftware = isSoftwareWebGpuAdapter(adapter);
      const scenes = getScenes();
      const view = new FakeView();
      let skyPass!: SkyPass;
      const terrainPass = new TerrainPass({ initialQuality: 'low', detail: false });
      const sceneCopyPass = new SceneCopyPass();
      const waterPass = new WaterPass({ initialQuality: 'low' });
      const atmosPass = createAtmospherePass();
      const wfPass = createWaterfallsPass({
        look: waterLookFor('clear-teal'),
        initialFeatures: [],
      });
      const fatals: string[] = [];

      const r = new Renderer({
        size: { width: W, height: H },
        flags: new Set([
          'render-sky',
          'render-terrain',
          HIFI_FLAG,
          waterFlag,
          'render-atmosphere',
          waterfallsFlag,
        ]),
        quality: 'low',
        passes: [
          {
            id: 'sky',
            module: {
              default: () => {
                skyPass = createSkyPass();
                return skyPass;
              },
            },
          },
          { id: 'terrain', module: { default: () => terrainPass } },
          { id: 'scene-copy', module: { default: () => sceneCopyPass } },
          { id: 'water', module: { default: () => waterPass } },
          { id: 'atmosphere', module: { default: () => atmosPass } },
          { id: 'waterfalls', module: { default: () => wfPass } },
        ],
        view,
        input: null,
        onFatal: (reason) => fatals.push(reason),
      });
      r.uniforms.lightFill = skyLightFill;

      await r.start();
      r.setRing(scenes.ring);
      await waitFor(() => r.stats.passes.length === 6);
      skyPass.uploadOverview(scenes.overview);

      return { isSoftware, r, view, terrainPass, waterPass, wfPass, fatals };
    })();
  }
  return sharedHarnessPromise;
}

afterAll(async () => {
  if (!sharedHarnessPromise) return;
  const harness = await sharedHarnessPromise.catch(() => null);
  sharedHarnessPromise = null;
  harness?.r.destroy();
});

async function waitFor(cond: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for passes');
    await new Promise((r) => setTimeout(r, 2));
  }
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i] ?? 0);
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function diffFraction(a: Uint8Array, b: Uint8Array, tolerance: number): number {
  let bad = 0;
  const total = a.length / 4;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      if (Math.abs((a[i + c] ?? 0) - (b[i + c] ?? 0)) > tolerance) {
        bad++;
        break;
      }
    }
  }
  return bad / total;
}

async function verifyOrWriteGolden(path: string, actual: Uint8Array): Promise<void> {
  const stored = await commands.readFile(path).catch(() => null);
  if (stored === null) {
    await commands.writeFile(path, JSON.stringify({ width: W, height: H, rgba: toBase64(actual) }));
    console.warn(`wrote ${path}; inspect and check it in`);
    return;
  }
  const want = fromBase64((JSON.parse(stored) as { rgba: string }).rgba);
  const diff = diffFraction(want, actual, 14);
  console.log(`golden ${path}: ${(diff * 100).toFixed(2)}% pixels differ`);
  expect(diff).toBeLessThan(0.02);
}

function buildOverview(r: RingSpec, width = 128, height = 16): OverviewData {
  const albedo = new Uint8Array(width * height * 4);
  const heights = new Float32Array(width * height);
  const ringKey = computeRingKey(r);
  for (let y = 0; y < height; y++) {
    const uAbs = Math.abs(((y + 0.5) / height) * 2 - 1);
    const rim = uAbs > 0.78 ? 2600 * ((uAbs - 0.78) / 0.22) ** 2 : 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      heights[i] = rim;
      albedo[i * 4] = rim > 700 ? 115 : 58;
      albedo[i * 4 + 1] = rim > 700 ? 108 : 102;
      albedo[i * 4 + 2] = rim > 700 ? 102 : 48;
      albedo[i * 4 + 3] = 0;
    }
  }
  return { ringKey, rows: [0, height], width, height, albedo, heights };
}

function meanRgb(rgba: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    sum += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return sum / ((rgba.length / 4) * 3);
}

function maxPixelDiff(a: Uint8Array, b: Uint8Array): number {
  let best = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d =
      Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
      Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
      Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
    if (d > best) best = d;
  }
  return best;
}

describe('WaterfallsPass WebGPU integration', () => {
  it('discovers behind ?flags=render-waterfalls at order 305 and skips unflagged', () => {
    const discovered = discoverPasses();
    const unflagged = enabledPasses(discovered, new Set());
    expect(unflagged.some((p) => p.id === 'waterfalls')).toBe(false);

    const flagged = enabledPasses(discovered, new Set([waterfallsFlag]));
    const entry = flagged.find((p) => p.id === 'waterfalls');
    expect(entry).toBeDefined();
    const pass = entry?.module.default();
    expect(pass?.order).toBe(WATERFALLS_PASS_ORDER);
    expect(pass?.order).toBeGreaterThan(PASS_ORDER.atmosphere);
    expect(pass?.order).toBeLessThan(PASS_ORDER.clouds);
    pass?.destroy();
  });

  it('connects to WaterPass optional rapids tuning hook and ingests worldgen province features', () => {
    const pass = new WaterfallsPass();
    let applied: Partial<RapidsTuning> | null = null;
    pass.connectWaterPass({
      setRapidsTuning(t) {
        applied = t;
      },
    });
    expect(applied).toEqual(WATERFALL_RAPIDS_TUNING);

    const ring = skyPresetById('tuned').spec;
    pass.setRing(ring);
    const added = pass.upsertProvinceFeatures({
      provinceId: 4,
      originS: 1000,
      originU: 0,
      ringCircumferenceM: ring.circumferenceM,
      halfWidthM: ring.widthM * 0.5,
      features: [
        {
          kind: WATERFALL_FEATURE_KIND.waterfall,
          cell: 12,
          sRelM: 250,
          uRelM: 120,
          dropM: 80,
          dischargeM3s: 60,
        },
        {
          kind: WATERFALL_FEATURE_KIND.rapids,
          cell: 13,
          sRelM: 320,
          uRelM: 150,
          dropM: 14,
          dischargeM3s: 60,
        },
      ],
    });
    expect(added).toBe(2);
    expect(pass.stats.registeredFeatures).toBe(2);
    expect(pass.rapidsBoostAt(1320, 150)).toBeGreaterThan(0.5);
    pass.destroy();
  });

  it('renders 300 m cataract golden shot with laptop billboards and hero ray-marched mist volume', async (t) => {
    const harness = await getSharedHarness();
    if (!harness) {
      t.skip('No WebGPU adapter in browser environment');
      return;
    }

    const { isSoftware, r, view, terrainPass, wfPass, fatals } = harness;
    const { ring, cataract, cataractTiles } = getScenes();
    fatals.length = 0;
    r.setQuality('low');
    r.resize(W, H, 1);
    terrainPass.setSuppressFlatWaterBeforeM(0);
    for (const tile of cataractTiles) {
      terrainPass.preloadTile(tile);
    }
    wfPass.setFeatures(cataract.features);

    const cam = cataract.defaultCamera;
    const ts0 = Math.floor(cam.s / 64);
    view.set(
      {
        ts0,
        s: cam.s - ts0 * 64,
        u: cam.u,
        h: cam.h,
        yaw: cam.yaw,
        pitch: cam.pitch,
        fovRad: (cam.fovDeg * Math.PI) / 180,
        timeS: timeForDayFraction(ring, cam.s, 0.46),
        mode: VIEW_MODE.fly,
      },
      true,
    );

    // Warm up on hardware GPU; skip redundant warmup frames on software rasterizers.
    wfPass.setAnimationTime(2.0);
    if (!isSoftware) {
      for (let i = 0; i < 3; i++) r.frame(1000 + i * 16.6);
      await r.device?.queue.onSubmittedWorkDone();
    }

    const laptopRgba = (await captureFrame(r)).rgba;
    expect(wfPass.stats.drawnRibbons).toBe(1);
    expect(wfPass.stats.drawnBillboards).toBeGreaterThanOrEqual(8);
    expect(wfPass.stats.drawnVolumes).toBe(0);
    expect(wfPass.stats.lastEncodeCpuMs).toBeLessThan(FRAME_BUDGET_MS.renderCpu * 10);
    expect(fatals).toEqual([]);

    await verifyOrWriteGolden(GOLDEN_PATH, laptopRgba);

    // Switch to hero tier -> ray-marched mist volume activates cleanly with zero errors.
    r.setQuality('high');
    wfPass.setAnimationTime(2.5);
    const heroRgba = (await captureFrame(r)).rgba;
    expect(wfPass.stats.drawnRibbons).toBe(1);
    expect(wfPass.stats.drawnVolumes).toBe(1);
    expect(maxPixelDiff(laptopRgba, heroRgba)).toBeGreaterThan(2);
    expect(fatals).toEqual([]);
  }, 90_000);

  it('draws visible sunlit 5 km rim cascade at 200 km distance and respects terrain depth occlusion', async (t) => {
    const harness = await getSharedHarness();
    if (!harness) {
      t.skip('No WebGPU adapter in browser environment');
      return;
    }

    const { isSoftware, r, view, terrainPass, wfPass, fatals } = harness;
    const { ring, rim: presetRim, cascade10, ridge10Tiles } = getScenes();
    fatals.length = 0;
    r.setQuality('low');
    r.resize(isSoftware ? W : HW_RIM_W, isSoftware ? H : HW_RIM_H, 1);

    try {
      const rim = presetRim.features[0];
      if (!rim) throw new Error('missing rim cascade');
      const lipS = rim.ts0 * 64 + rim.s;
      const camS = lipS - 28_000;
      const camTs0 = Math.floor(camS / 64);
      const camU = rim.u - 198_030;
      view.set(
        {
          ts0: camTs0,
          s: camS - camTs0 * 64,
          u: camU,
          h: 1100,
          yaw: Math.atan2(rim.u - camU, 28_000),
          pitch: 0.012,
          fovRad: (50 * Math.PI) / 180,
          timeS: timeForDayFraction(ring, lipS, 0.42),
          mode: VIEW_MODE.fly,
        },
        true,
      );

      // Baseline without cascade features vs with 5 km rim cascade at 200 km.
      wfPass.setFeatures([]);
      const bgOnly = (await captureFrame(r)).rgba;
      expect(wfPass.stats.drawnRibbons).toBe(0);

      wfPass.setFeatures(presetRim.features);
      wfPass.setAnimationTime(4.0);
      const withCascade = (await captureFrame(r)).rgba;
      expect(wfPass.stats.drawnRibbons).toBe(1);
      expect(wfPass.stats.drawnBillboards).toBeGreaterThanOrEqual(8);
      expect(maxPixelDiff(bgOnly, withCascade)).toBeGreaterThan(8);
      expect(meanRgb(withCascade)).toBeGreaterThan(meanRgb(bgOnly));

      // Depth occlusion check: a tall foreground ridge between camera and waterfall hides it cleanly.
      r.resize(W, H, 1);
      terrainPass.setSuppressFlatWaterBeforeM(0);
      for (const tile of ridge10Tiles) {
        terrainPass.preloadTile(tile);
      }
      const cam10 = cascade10.defaultCamera;
      const cam10Ts0 = Math.floor(cam10.s / 64);
      view.set(
        {
          ts0: cam10Ts0,
          s: cam10.s - cam10Ts0 * 64,
          u: cam10.u,
          h: (cascade10.features[0]?.lipH ?? 12) + 84,
          yaw: cam10.yaw,
          pitch: -0.05,
          fovRad: 1.0,
          timeS: timeForDayFraction(ring, cam10.s, 0.46),
          mode: VIEW_MODE.fly,
        },
        true,
      );
      wfPass.setFeatures([]);
      const occBg = (await captureFrame(r)).rgba;
      // Place waterfall directly underneath/behind the elevated ceiling slab.
      wfPass.setFeatures(cascade10.features);
      const occWithFall = (await captureFrame(r)).rgba;
      expect(wfPass.stats.drawnRibbons).toBeGreaterThanOrEqual(1);
      expect(maxPixelDiff(occBg, occWithFall)).toBe(0);
      expect(fatals).toEqual([]);
    } finally {
      r.resize(W, H, 1);
    }
  }, 90_000);

  it('wires live WaterPass setRapidsTuning and rapidsBoostAt along a 10 m waterfall and rapids reach', async (t) => {
    const harness = await getSharedHarness();
    if (!harness) {
      t.skip('No WebGPU adapter in browser environment');
      return;
    }

    const { r, view, terrainPass, waterPass, wfPass, fatals } = harness;
    const { ring, cascade10, cascade10Tiles } = getScenes();
    fatals.length = 0;
    r.setQuality('low');
    r.resize(W, H, 1);
    terrainPass.setSuppressFlatWaterBeforeM(3600);
    wfPass.setFeatures(cascade10.features);
    wfPass.connectWaterPass(waterPass);

    for (const tile of cascade10Tiles) {
      terrainPass.preloadTile(tile);
      if (tile.key.level === 0) {
        waterPass.upsertTile(tile, { rapidsBoostAt: wfPass.rapidsBoostAt });
      }
    }
    expect(waterPass.stats.residentTiles).toBeGreaterThan(0);

    const rap = cascade10.features.find((f) => f.kind === 'rapids');
    if (!rap) throw new Error('missing rapids feature in cascade-10m');
    expect(wfPass.rapidsBoostAt(rap.ts0 * 64 + rap.s + 24, rap.u)).toBeGreaterThan(0.5);
    expect(wfPass.rapidsBoostAt(rap.ts0 * 64 + rap.s, rap.u + 200)).toBe(0);

    const cam = cascade10.defaultCamera;
    const camTs0 = Math.floor(cam.s / 64);
    view.set(
      {
        ts0: camTs0,
        s: cam.s - camTs0 * 64,
        u: cam.u,
        h: cam.h,
        yaw: cam.yaw,
        pitch: cam.pitch,
        fovRad: (cam.fovDeg * Math.PI) / 180,
        timeS: timeForDayFraction(ring, cam.s, 0.46),
        mode: VIEW_MODE.fly,
      },
      true,
    );

    wfPass.setAnimationTime(1.5);
    await captureFrame(r);
    expect(waterPass.stats.drawnTiles).toBeGreaterThan(0);
    expect(wfPass.stats.drawnRibbons).toBe(1);
    expect(fatals).toEqual([]);
  }, 90_000);
});
