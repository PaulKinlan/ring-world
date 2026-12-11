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
import { createLightSample, lightAtInto, timeForDayFraction } from '@arcward/light';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { createAtmospherePass } from '../atmosphere/pass.ts';
import { HIFI_FLAG } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { SceneCopyPass } from '../scene-copy/pass.ts';
import { skyLightFill } from '../sky/light-compat.ts';
import { createSkyPass } from '../sky/pass.ts';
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
import * as localPassModule from './pass.ts';
import {
  createWaterfallsPass,
  WATERFALLS_PASS_ORDER,
  WaterfallsPass,
  flag as waterfallsFlag,
} from './pass.ts';
import { createSyntheticWaterfallScene } from './synthetic.ts';

const W = 128;
const H = 72;
const GOLDEN_PATH = 'src/waterfalls/__golden__/waterfalls-128x72.json';

const created: Renderer[] = [];
afterEach(() => {
  for (const r of created.splice(0)) r.destroy();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

let cachedSw: boolean | undefined;
async function isSoftwareGpu(): Promise<boolean> {
  if (cachedSw === undefined) {
    cachedSw = isSoftwareWebGpuAdapter((await navigator.gpu?.requestAdapter()) ?? null);
  }
  return cachedSw;
}

async function waitFor(cond: () => boolean, ms = 45_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for passes');
    await new Promise((r) => setTimeout(r, 15));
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
    const discovered = [{ id: 'waterfalls', module: localPassModule }] satisfies PassEntry[];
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
    if (!(await hasWebGpu())) {
      t.skip('No WebGPU adapter in browser environment');
      return;
    }

    const ring = skyPresetById('tuned').spec;
    const synth = createSyntheticWaterfallScene('cataract-300m', ring);
    const view = new FakeView();
    const skyPass = createSkyPass();
    const terrainPass = new TerrainPass({ initialQuality: 'low', detail: false });
    const atmosPass = createAtmospherePass();
    const wfPass = createWaterfallsPass({
      look: waterLookFor('clear-teal'),
      initialFeatures: synth.features,
    });

    const passes: PassEntry[] = [
      { id: 'sky', module: { default: () => skyPass } },
      { id: 'terrain', module: { default: () => terrainPass } },
      { id: 'atmosphere', module: { default: () => atmosPass } },
      { id: 'waterfalls', module: { default: () => wfPass } },
    ];
    const fatals: string[] = [];
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set(['render-sky', 'render-terrain', 'render-atmosphere', waterfallsFlag]),
      quality: 'low',
      passes,
      view,
      input: null,
      onFatal: (reason) => fatals.push(reason),
    });
    r.uniforms.lightFill = skyLightFill;
    created.push(r);

    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.length === 4);
    skyPass.uploadOverview(buildOverview(ring));
    for (const tile of synth.buildTiles()) {
      terrainPass.preloadTile(tile);
    }

    const cam = synth.defaultCamera;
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

    // Render empty warmup + verify golden frame on laptop tier (billboards).
    const sw = await isSoftwareGpu();
    wfPass.setAnimationTime(2.0);
    const warmupFrames = sw ? 1 : 3;
    for (let i = 0; i < warmupFrames; i++) r.frame(1000 + i * 16.6);
    await r.device?.queue.onSubmittedWorkDone();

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
    if (!(await hasWebGpu())) {
      t.skip('No WebGPU adapter in browser environment');
      return;
    }

    const ring = skyPresetById('tuned').spec;
    const presetRim = buildWaterfallPreset('rim-cascade-5km', ring);
    const view = new FakeView();
    const skyPass = createSkyPass();
    const atmosPass = createAtmospherePass();
    const wfPass = createWaterfallsPass({ initialFeatures: presetRim.features });

    const sw = await isSoftwareGpu();
    const r = new Renderer({
      // Preserve 256x144 for the 200 km sub-pixel rim cascade check (3 lightweight non-terrain
      // passes for 2 frames stays < 100 ms on SwiftShader, whereas 128x72 halves pixel coverage).
      size: { width: 256, height: 144 },
      flags: new Set(['render-sky', 'render-atmosphere', waterfallsFlag]),
      quality: 'low',
      passes: [
        { id: 'sky', module: { default: () => skyPass } },
        { id: 'atmosphere', module: { default: () => atmosPass } },
        { id: 'waterfalls', module: { default: () => wfPass } },
      ],
      view,
      input: null,
    });
    r.uniforms.lightFill = skyLightFill;
    created.push(r);

    try {
      await r.start();
      r.setRing(ring);
      await waitFor(() => r.stats.passes.length === 3);
      skyPass.uploadOverview(buildOverview(ring));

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
    } finally {
      r.destroy();
    }

    // Depth occlusion check: a tall foreground ridge between camera and waterfall hides it cleanly.
    const synth10 = createSyntheticWaterfallScene('cascade-10m', ring);
    const cam10 = synth10.defaultCamera;
    const ridgePass = new TerrainPass({ initialQuality: 'low', detail: false });
    const occWf = createWaterfallsPass({ initialFeatures: [] });
    const occR = new Renderer({
      size: sw ? { width: 80, height: 45 } : { width: W, height: H },
      flags: new Set(['render-sky', 'render-terrain', waterfallsFlag]),
      quality: 'low',
      passes: [
        { id: 'sky', module: { default: () => createSkyPass() } },
        { id: 'terrain', module: { default: () => ridgePass } },
        { id: 'waterfalls', module: { default: () => occWf } },
      ],
      view,
      input: null,
    });
    occR.uniforms.lightFill = skyLightFill;
    created.push(occR);
    await occR.start();
    occR.setRing(ring);
    await waitFor(() => occR.stats.passes.length === 3);
    const ceilingH = synth10.features[0]?.lipH ? synth10.features[0].lipH + 80 : 120;
    const ridgeTiles = synth10.buildTiles();
    for (const tile of ridgeTiles) {
      // Raise foreground terrain ceiling well above lipH + 80 m everywhere so the fall is hidden
      // behind uniform rock (updating bounds & clearing stale material/water fields so adjacent
      // tile edges do not trigger a 1-LSB Metal rasterization tie; #1804).
      tile.heights.fill(ceilingH);
      tile.material.fill(3);
      tile.waterSurface?.fill(Number.NaN);
      tile.waterKind?.fill(0);
      tile.waterFlow?.fill(0);
      ridgePass.preloadTile({ ...tile, minH: ceilingH, maxH: ceilingH });
    }
    const cam10Ts0 = Math.floor(cam10.s / 64);
    view.set(
      {
        ts0: cam10Ts0,
        s: cam10.s - cam10Ts0 * 64,
        u: cam10.u,
        h: (synth10.features[0]?.lipH ?? 12) + 84,
        yaw: cam10.yaw,
        pitch: -0.05,
        fovRad: 1.0,
        timeS: timeForDayFraction(ring, cam10.s, 0.46),
        mode: VIEW_MODE.fly,
      },
      true,
    );
    // Warm TerrainPass's async specialized pipeline (#3066) so background and occluded frames
    // compare against the exact same terrain pipeline without a 1-LSB specialization shift.
    await captureFrame(occR);
    await ridgePass.waitForPendingPipelines();
    await occWf.waitForPendingPipelines();
    const occBg = (await captureFrame(occR)).rgba;
    // Place waterfall directly underneath/behind the elevated ceiling slab.
    occWf.setFeatures(synth10.features);
    const occWithFall = (await captureFrame(occR)).rgba;
    expect(occWf.stats.drawnRibbons).toBeGreaterThanOrEqual(1);
    expect(maxPixelDiff(occBg, occWithFall)).toBe(0);
    // Also verify steady-state read-only-depth (`WF_HW_DEPTH=1`) occlusion after async pipeline warm.
    await occWf.waitForPendingPipelines();
    await ridgePass.waitForPendingPipelines();
    const occWithFallRo = (await captureFrame(occR)).rgba;
    expect(maxPixelDiff(occBg, occWithFallRo)).toBe(0);
  }, 90_000);

  it('wires live WaterPass setRapidsTuning and rapidsBoostAt along a 10 m waterfall and rapids reach', async (t) => {
    if (!(await hasWebGpu())) {
      t.skip('No WebGPU adapter in browser environment');
      return;
    }

    const ring = skyPresetById('tuned').spec;
    const synth10 = createSyntheticWaterfallScene('cascade-10m', ring);
    const view = new FakeView();
    const skyPass = createSkyPass();
    const terrainPass = new TerrainPass({ initialQuality: 'low', detail: false });
    terrainPass.setSuppressFlatWaterBeforeM(3600);
    const sceneCopyPass = new SceneCopyPass();
    const waterPass = new WaterPass({ initialQuality: 'low' });
    const atmosPass = createAtmospherePass();
    const wfPass = createWaterfallsPass({
      look: waterLookFor('clear-teal'),
      initialFeatures: synth10.features,
    });
    wfPass.connectWaterPass(waterPass);

    const sw = await isSoftwareGpu();
    const fatals: string[] = [];
    const r = new Renderer({
      size: sw ? { width: 80, height: 45 } : { width: W, height: H },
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
        { id: 'sky', module: { default: () => skyPass } },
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
    created.push(r);

    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.length === 6);
    skyPass.uploadOverview(buildOverview(ring));

    for (const tile of synth10.buildTiles()) {
      terrainPass.preloadTile(tile);
      if (tile.key.level === 0) {
        waterPass.upsertTile(tile, { rapidsBoostAt: wfPass.rapidsBoostAt });
      }
    }
    expect(waterPass.stats.residentTiles).toBeGreaterThan(0);

    const rap = synth10.features.find((f) => f.kind === 'rapids');
    if (!rap) throw new Error('missing rapids feature in cascade-10m');
    expect(wfPass.rapidsBoostAt(rap.ts0 * 64 + rap.s + 24, rap.u)).toBeGreaterThan(0.5);
    expect(wfPass.rapidsBoostAt(rap.ts0 * 64 + rap.s, rap.u + 200)).toBe(0);

    const cam = synth10.defaultCamera;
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

  it('renders physical 42° antisolar mist rainbow in sunlit spray and freezes exact 0-byte frames under reducedMotion', async (t) => {
    if (!(await hasWebGpu())) {
      t.skip('No WebGPU adapter in browser environment');
      return;
    }

    const ring = skyPresetById('tuned').spec;
    const synth = createSyntheticWaterfallScene('cataract-300m', ring);
    const feat = synth.features[0];
    if (!feat) throw new Error('missing cataract feature');
    const view = new FakeView();
    const skyPass = createSkyPass();
    const atmosPass = createAtmospherePass();
    const wfPass = createWaterfallsPass({
      look: waterLookFor('clear-teal'),
      initialFeatures: synth.features,
    });
    const sw = await isSoftwareGpu();
    const fatals: string[] = [];
    const r = new Renderer({
      size: sw ? { width: 96, height: 54 } : { width: 160, height: 90 },
      flags: new Set(['render-sky', 'render-atmosphere', waterfallsFlag]),
      quality: 'high',
      passes: [
        { id: 'sky', module: { default: () => skyPass } },
        { id: 'atmosphere', module: { default: () => atmosPass } },
        { id: 'waterfalls', module: { default: () => wfPass } },
      ],
      view,
      input: null,
      onFatal: (reason) => fatals.push(reason),
    });
    r.uniforms.lightFill = skyLightFill;
    created.push(r);

    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.length === 3);
    skyPass.uploadOverview(buildOverview(ring));

    // Place camera looking at the sunlit waterfall base mist at ~42° from the antisolar vector
    // so the physical 42° antisolar rainbow arc cuts straight across the hero mist volume.
    const lipS = feat.ts0 * 64 + feat.s;
    const baseS = lipS + feat.flowDirS * feat.chuteRunM;
    const baseU = feat.u + feat.flowDirU * feat.chuteRunM;
    const baseH = feat.lipH - feat.dropM * 0.82;
    const dayTimeS = timeForDayFraction(ring, baseS, 0.34);
    const light = lightAtInto(ring, baseS, baseU, dayTimeS, createLightSample());
    expect(light.sunVisible).toBeGreaterThan(0.8);
    // Construct a horizontal/slight-down view ray at ~42° from -sunDir.
    const sunLen = Math.hypot(light.sunDirLocal[0], light.sunDirLocal[1], light.sunDirLocal[2]);
    const sx = light.sunDirLocal[0] / sunLen;
    const sy = light.sunDirLocal[1] / sunLen;
    const sz = light.sunDirLocal[2] / sunLen;
    const antiX = -sx;
    const antiY = -sy;
    const antiZ = -sz;
    // Orthogonal basis around antisolar direction to sweep a 42° viewing ray.
    let perpX = -antiY;
    let perpY = antiX;
    let perpZ = 0;
    const pLen = Math.hypot(perpX, perpY);
    if (pLen < 1e-3) {
      perpX = 1;
      perpY = 0;
      perpZ = 0;
    } else {
      perpX /= pLen;
      perpY /= pLen;
    }
    const bowRad = (42 * Math.PI) / 180;
    const rdX = antiX * Math.cos(bowRad) + perpX * Math.sin(bowRad);
    const rdY = antiY * Math.cos(bowRad) + perpY * Math.sin(bowRad);
    const rdZ = antiZ * Math.cos(bowRad) + perpZ * Math.sin(bowRad);
    const distM = 210;
    const camS = baseS - rdX * distM;
    const camU = baseU - rdY * distM;
    const camH = Math.max(8, baseH - rdZ * distM);
    const camTs0 = Math.floor(camS / 64);
    const yaw = Math.atan2(rdY, rdX);
    const pitch = Math.asin(Math.max(-0.9, Math.min(0.9, rdZ)));

    view.set(
      {
        ts0: camTs0,
        s: camS - camTs0 * 64,
        u: camU,
        h: camH,
        yaw,
        pitch,
        fovRad: 1.05,
        timeS: dayTimeS,
        mode: VIEW_MODE.fly,
      },
      true,
    );

    // 1. Reduced-motion exact 0-byte pixel freeze across a 45 s animation time delta.
    wfPass.setReducedMotion(true);
    wfPass.setAnimationTime(2.0);
    const frozenA = (await captureFrame(r)).rgba;
    wfPass.setAnimationTime(47.0);
    const frozenB = (await captureFrame(r)).rgba;
    expect(wfPass.stats.drawnRibbons).toBe(1);
    expect(wfPass.stats.drawnVolumes).toBe(1);
    expect(maxPixelDiff(frozenA, frozenB)).toBe(0);

    // 2. Live motion resumes flowing ribbons & billowing spray plumes cleanly.
    wfPass.setReducedMotion(false);
    wfPass.setAnimationTime(2.0);
    const liveA = (await captureFrame(r)).rgba;
    wfPass.setAnimationTime(47.0);
    const liveB = (await captureFrame(r)).rgba;
    expect(maxPixelDiff(liveA, liveB)).toBeGreaterThan(4);

    // 3. Compare sunlit 42° antisolar waterfall spray vs background-only sky to verify visible mist & dispersion.
    wfPass.setFeatures([]);
    const bgOnly = (await captureFrame(r)).rgba;
    wfPass.setFeatures(synth.features);
    wfPass.setAnimationTime(2.0);
    const withRainbow = (await captureFrame(r)).rgba;
    let maxChromaDelta = 0;
    for (let i = 0; i < withRainbow.length; i += 4) {
      const dr = (withRainbow[i] ?? 0) - (bgOnly[i] ?? 0);
      const dg = (withRainbow[i + 1] ?? 0) - (bgOnly[i + 1] ?? 0);
      const db = (withRainbow[i + 2] ?? 0) - (bgOnly[i + 2] ?? 0);
      const chroma = Math.max(dr, dg, db) - Math.min(dr, dg, db);
      if (chroma > maxChromaDelta) maxChromaDelta = chroma;
    }
    console.log(
      `waterfalls hero 42° rainbow chromaDelta=${maxChromaDelta} encodeCpuMs=${wfPass.stats.lastEncodeCpuMs.toFixed(3)}`,
    );
    expect(maxChromaDelta).toBeGreaterThan(8);
    expect(fatals).toEqual([]);
  }, 90_000);

  it('reports usingF16 parity, settles waitForPendingPipelines, skips Option B glass bays, and clamps extreme HDR with zero GPU errors', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const expectedF16 = adapter.features.has('shader-f16');
    const baseSmall = skyPresetById('small').spec;
    const optionB: RingSpec = {
      ...baseSmall,
      ends: 'caps',
      bands: 6,
      star: { ...baseSmall.star, colorRGB: [1e6, 2e5, 5e3] },
    };
    const C = optionB.circumferenceM;
    const landAbsS = C * (0.5 / 6);
    const winAbsS = C * (1.5 / 6);
    const landTs0 = Math.floor(landAbsS / 64);
    const winTs0 = Math.floor(winAbsS / 64);
    const baseFeat = buildWaterfallPreset('cataract-300m', optionB).features[0];
    if (!baseFeat) throw new Error('missing cataract-300m preset feature');
    const landFeat = {
      ...baseFeat,
      id: 'wf-optb-land',
      ts0: landTs0,
      s: landAbsS - landTs0 * 64,
      u: 0,
      lipH: 180,
      dropM: 90,
      widthM: 32,
      flowDirS: -1,
      flowDirU: 0,
    };
    const winFeat = {
      ...landFeat,
      id: 'wf-optb-win',
      ts0: winTs0,
      s: winAbsS - winTs0 * 64,
    };

    const wfPass = createWaterfallsPass({ initialFeatures: [winFeat] });
    const view = new FakeView();
    const fatals: string[] = [];
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set([waterfallsFlag]),
      quality: 'high',
      view,
      readable: true,
      passes: [
        { id: 'sky', module: { default: () => createSkyPass() } },
        { id: 'waterfalls', module: { default: () => wfPass } },
      ],
      onFatal: (m) => fatals.push(m),
    });
    created.push(r);
    await r.start();
    r.setRing(optionB);
    await waitFor(() => r.stats.passes.length === 2);

    expect(wfPass.usingF16).toBe(expectedF16);
    const dev = r.device;
    expect(dev).not.toBeNull();
    dev?.pushErrorScope('validation');

    // 1. Waterfall on Option B glass window strip is excluded (0 ribbons drawn).
    view.set(
      {
        ts0: winTs0,
        s: winAbsS - winTs0 * 64 - 220,
        u: 0,
        h: 135,
        yaw: 0,
        pitch: 0,
        fovRad: 1.05,
        timeS: timeForDayFraction(optionB, 0, 0.5),
        mode: VIEW_MODE.fly,
      },
      true,
    );
    await captureFrame(r);
    expect(wfPass.stats.drawnRibbons).toBe(0);
    expect(wfPass.stats.excludedOptionB).toBe(1);

    // 2. Waterfall on Option B land strip draws cleanly under 1e6 star radiance (wfClampHdr keeps output finite).
    wfPass.setFeatures([landFeat]);
    view.set(
      {
        ts0: landTs0,
        s: landAbsS - landTs0 * 64 - 220,
        u: 0,
        h: 135,
        yaw: 0,
        pitch: 0,
        fovRad: 1.05,
        timeS: timeForDayFraction(optionB, 0, 0.5),
        mode: VIEW_MODE.fly,
      },
      true,
    );
    const frame = (await captureFrame(r)).rgba;
    await wfPass.waitForPendingPipelines();
    expect(wfPass.pendingSpecializedPipelineCount).toBe(0);
    expect(wfPass.stats.drawnRibbons).toBe(1);
    expect(wfPass.stats.excludedOptionB).toBe(0);
    let anyBright = false;
    for (let i = 0; i < frame.length; i += 4) {
      if ((frame[i] ?? 0) > 40) {
        anyBright = true;
        break;
      }
    }
    expect(anyBright).toBe(true);

    const gpuErr = await dev?.popErrorScope();
    expect(gpuErr).toBeNull();
    expect(fatals).toEqual([]);

    wfPass.destroy();
    expect(wfPass.usingF16).toBe(false);
    expect(wfPass.pendingSpecializedPipelineCount).toBe(0);
  }, 60_000);
});
