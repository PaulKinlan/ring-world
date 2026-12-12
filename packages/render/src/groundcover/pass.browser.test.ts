// WebGPU browser integration tests for GroundCoverPass (order 240, `?flags=render-ground-cover`).
import {
  FRAME_UNIFORM_OFFSETS,
  floorMod,
  type Quality,
  type SeasonLook,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  type TileData,
  type TileKey,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { obs } from '@arcward/obs';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import { debugRing } from '../debug/ring.ts';
import { HIFI_FLAG } from '../frame/hifi-hooks.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { PrepassPass } from '../prepass/pass.ts';
import { SceneCopyPass } from '../scene-copy/pass.ts';
import { skyLightFill } from '../sky/light-compat.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { generateSyntheticTile, syntheticHeightAt } from '../terrain/synthetic.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import {
  buildGroundCoverShaderWgsl,
  GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL,
  GROUNDCOVER_ROCK_SHADER_F16_WGSL,
  GROUNDCOVER_SCATTER_SHADER_F16_WGSL,
  GROUNDCOVER_SHADER_F16_WGSL,
  GroundCoverPass,
  flag as groundCoverFlag,
} from './pass.ts';
import { GROUNDCOVER_SEASON_PRESETS } from './season.ts';
import { resolveGroundCoverSpecies } from './species.ts';

const W = 128;
const H = 72;
const GOLDEN = 'src/groundcover/__golden__/groundcover-128x72.json';

const made: Renderer[] = [];
afterEach(() => {
  for (const r of made.splice(0)) r.destroy();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

function makeFlatTile(
  ringKey: string,
  key: TileKey,
  heightM: number,
  materialId: number,
  slopeOffset = 0,
): TileData {
  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(materialId);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  for (let y = 0; y < TILE_HEIGHT_SAMPLES; y++) {
    for (let x = 0; x < TILE_HEIGHT_SAMPLES; x++) {
      const h = heightM + (x - 1) * slopeOffset;
      heights[y * TILE_HEIGHT_SAMPLES + x] = h;
      if (x >= 1 && x <= TILE_QUADS + 1 && y >= 1 && y <= TILE_QUADS + 1) {
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
      }
    }
  }
  return { key, ringKey, heights, material, minH, maxH };
}

function createHarness(
  quality: Quality = 'low',
  includeGroundCover = true,
  provinceStyleId?: string,
  size: { width: number; height: number } = { width: W, height: H },
) {
  const view = new FakeView();
  const terrain = new TerrainPass({ initialQuality: quality, detail: false });
  const groundCover = new GroundCoverPass({
    initialQuality: quality,
    ...(provinceStyleId ? { provinceStyleId } : {}),
  });
  const passes: PassEntry[] = [
    { id: 'terrain', module: { default: () => terrain } },
    ...(includeGroundCover ? [{ id: 'groundcover', module: { default: () => groundCover } }] : []),
  ];
  const fatalErrors: string[] = [];
  const r = new Renderer({
    size,
    flags: new Set([groundCoverFlag]),
    quality,
    passes,
    view,
    input: null,
    onFatal: (reason) => fatalErrors.push(reason),
  });
  r.uniforms.lightFill = skyLightFill;
  made.push(r);
  return { r, view, terrain, groundCover, fatalErrors };
}

async function waitFor(cond: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((res) => setTimeout(res, 5));
  }
}

function preloadNeighborhood(
  terrain: TerrainPass,
  groundCover: GroundCoverPass,
  tiles: readonly TileData[],
): void {
  for (const t of tiles) {
    terrain.preloadTile(t);
    groundCover.preloadTile(t);
  }
}

function diffPixels(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) {
    const dr = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    const dg = Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0));
    const db = Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
    if (Math.max(dr, dg, db) > 3) diff++;
  }
  return diff;
}

/** Fraction of pixels with any channel above 40: guards against comparing night frames. */
function litFraction(rgba: Uint8Array): number {
  let lit = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (Math.max(rgba[i] ?? 0, rgba[i + 1] ?? 0, rgba[i + 2] ?? 0) > 40) lit++;
  }
  return lit / (rgba.length / 4);
}

describe('GroundCoverPass (WebGPU)', () => {
  it('discovers behind ?flags=render-ground-cover at order 240 without activating unflagged', () => {
    const all = [{ id: 'groundcover', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((e) => e.id === 'groundcover');
    expect(entry?.module.flag).toBe('render-ground-cover');
    expect(typeof entry?.module.default).toBe('function');
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'groundcover')).toBe(false);
    expect(
      enabledPasses(all, new Set(['render-ground-cover'])).some((e) => e.id === 'groundcover'),
    ).toBe(true);
    const pass = entry?.module.default();
    expect(pass?.name).toBe('groundcover');
    expect(pass?.order).toBe(240);
  });

  it('draws lush grass on gentle grass terrain and suppresses blades on water, sheer cliffs, and above 50 m/s', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const ringKey = computeRingKey(ring);
    // Midday at the camera. A fixed clock time can be night here, when every frame is black
    // and frame comparisons prove nothing.
    const dayS = timeForDayFraction(ring, 1 * 64 + 32, 0.5);

    // 1. Bare TerrainPass baseline on flat grass at h = 25 m
    const bare = createHarness('low', false, 'bloom-downs');
    await bare.r.start();
    bare.r.setRing(ring);
    await waitFor(() => bare.r.stats.passes.includes('terrain'));
    const grassTiles: TileData[] = [];
    for (let tu = -1; tu <= 1; tu++) {
      for (let ts = 0; ts <= 2; ts++) {
        grassTiles.push(makeFlatTile(ringKey, { level: 0, ts, tu }, 25, 2));
      }
    }
    for (const tile of grassTiles) bare.terrain.preloadTile(tile);
    // Same time of day as the covered frame below, so only ground cover can make them differ.
    bare.view.set(
      { ts0: 1, s: 32, u: 32, h: 26.8, yaw: 0.1, pitch: -0.35, fovRad: 1.2, timeS: dayS },
      true,
    );
    const bareShot = (await captureFrame(bare.r)).rgba;

    // 2. TerrainPass + GroundCoverPass on the same flat grass tiles
    const withCover = createHarness('low', true, 'bloom-downs');
    await withCover.r.start();
    withCover.r.setRing(ring);
    await waitFor(() => withCover.r.stats.passes.includes('groundcover'));
    preloadNeighborhood(withCover.terrain, withCover.groundCover, grassTiles);
    withCover.view.set(
      { ts0: 1, s: 32, u: 32, h: 26.8, yaw: 0.1, pitch: -0.35, fovRad: 1.2, timeS: dayS },
      true,
    );
    const grassShot = (await captureFrame(withCover.r)).rgba;

    expect(withCover.groundCover.stats.enabled).toBe(true);
    expect(withCover.groundCover.stats.drawnCells).toBeGreaterThan(100);
    // `drawnCells` counts candidate cells; this is how many clumps the compute pass kept.
    expect(await withCover.groundCover.readClumpCount()).toBeGreaterThan(100);
    // Both frames are daylit, at the same time, so blades are the only difference.
    expect(litFraction(bareShot)).toBeGreaterThan(0.5);
    expect(diffPixels(bareShot, grassShot)).toBeGreaterThan(200);

    // 3. Flying speed > 50 m/s turns ground cover off cleanly (matches bare terrain frame).
    // Two ticks moving 4 m per 50 ms tick (= 80 m/s), spaced by a brief wait so interpolateView advances (alpha > 0).
    withCover.view.set(
      { ts0: 1, s: 36, u: 32, h: 26.8, yaw: 0.1, pitch: -0.35, timeS: dayS },
      false,
    );
    await new Promise((res) => setTimeout(res, 15));
    await captureFrame(withCover.r);
    withCover.view.set(
      { ts0: 1, s: 40, u: 32, h: 26.8, yaw: 0.1, pitch: -0.35, timeS: dayS },
      false,
    );
    await new Promise((res) => setTimeout(res, 15));
    const fastShot = (await captureFrame(withCover.r)).rgba;
    expect(withCover.groundCover.stats.speedMps).toBeGreaterThan(50);
    expect(withCover.groundCover.stats.enabled).toBe(false);
    expect(withCover.groundCover.stats.drawnCells).toBe(0);

    // Capture bare at the same s = 36..40 band and time for parity when ground cover is off.
    bare.view.set({ ts0: 1, s: 36, u: 32, h: 26.8, yaw: 0.1, pitch: -0.35, timeS: dayS }, false);
    bare.view.set({ ts0: 1, s: 40, u: 32, h: 26.8, yaw: 0.1, pitch: -0.35, timeS: dayS }, false);
    await new Promise((res) => setTimeout(res, 15));
    const bareFastShot = (await captureFrame(bare.r)).rgba;
    expect(diffPixels(bareFastShot, fastShot)).toBe(0);

    // 4. Water tiles (materialId = 0, h = 0) emit zero blades when standing slowly.
    // Reuse `withCover` & `bare` in a disjoint tile neighborhood (`ts = 10..12`, > 540 m away)
    // to avoid booting 2 extra full Renderer + TerrainPass pipelines on SwiftShader CI.
    const waterTiles: TileData[] = [];
    for (let tu = -1; tu <= 1; tu++) {
      for (let ts = 10; ts <= 12; ts++) {
        waterTiles.push(makeFlatTile(ringKey, { level: 0, ts, tu }, 0, 0));
      }
    }
    preloadNeighborhood(withCover.terrain, withCover.groundCover, waterTiles);
    withCover.view.set(
      { ts0: 11, s: 32, u: 32, h: 2.0, yaw: 0, pitch: -0.35, fovRad: 1.2, timeS: dayS },
      true,
    );
    const waterShot = (await captureFrame(withCover.r)).rgba;
    expect(await withCover.groundCover.readClumpCount()).toBe(0);
    expect(await withCover.groundCover.readRockCount()).toBe(0);

    for (const tile of waterTiles) bare.terrain.preloadTile(tile);
    bare.view.set(
      { ts0: 11, s: 32, u: 32, h: 2.0, yaw: 0, pitch: -0.35, fovRad: 1.2, timeS: dayS },
      true,
    );
    const bareWaterShot = (await captureFrame(bare.r)).rgba;
    expect(litFraction(bareWaterShot)).toBeGreaterThan(0.5);
    expect(diffPixels(bareWaterShot, waterShot)).toBe(0);

    expect(withCover.fatalErrors).toEqual([]);
  }, 120_000);

  it('matches deterministic golden frame on synthetic terrain at human eye height', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const ringKey = computeRingKey(ring);
    const { r, view, terrain, groundCover, fatalErrors } = createHarness('high', true);
    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.includes('groundcover'));

    const ts0 = 12;
    const s = 24;
    const u = 18;
    const totalTiles0 = ring.circumferenceM / 64;
    const synthTiles: TileData[] = [];
    for (let du = -1; du <= 1; du++) {
      for (let ds = -1; ds <= 1; ds++) {
        const key: TileKey = { level: 0, ts: floorMod(ts0 + ds, totalTiles0), tu: du };
        synthTiles.push(generateSyntheticTile(ring, ringKey, key));
      }
    }
    preloadNeighborhood(terrain, groundCover, synthTiles);

    const groundH = syntheticHeightAt(ring, ts0, s, u);
    view.set(
      {
        ts0,
        s,
        u,
        h: groundH + 1.8,
        yaw: 0.25,
        pitch: -0.25,
        fovRad: 1.2,
        timeS: timeForDayFraction(ring, ts0 * 64 + s, 0.5),
      },
      true,
    );
    const shot = (await captureFrame(r)).rgba;
    expect(fatalErrors).toEqual([]);
    expect(groundCover.stats.drawnCells).toBeGreaterThan(500);
    expect(await groundCover.readClumpCount()).toBeGreaterThan(100);
    expect(litFraction(shot)).toBeGreaterThan(0.5);

    const stored = await commands.readFile(GOLDEN).catch(() => null);
    let b64 = '';
    for (let i = 0; i < shot.length; i++) b64 += String.fromCharCode(shot[i] ?? 0);
    const encoded = btoa(b64);

    if (stored === null) {
      await commands.writeFile(
        GOLDEN,
        JSON.stringify({ width: W, height: H, format: 'rgba8', data: encoded }),
      );
      return;
    }

    const parsed = JSON.parse(stored) as { width: number; height: number; data: string };
    expect(parsed.width).toBe(W);
    expect(parsed.height).toBe(H);
    const raw = atob(parsed.data);
    let maxChDiff = 0;
    let diffCount = 0;
    for (let i = 0; i < shot.length; i += 4) {
      const dr = Math.abs((shot[i] ?? 0) - raw.charCodeAt(i));
      const dg = Math.abs((shot[i + 1] ?? 0) - raw.charCodeAt(i + 1));
      const db = Math.abs((shot[i + 2] ?? 0) - raw.charCodeAt(i + 2));
      const d = Math.max(dr, dg, db);
      if (d > maxChDiff) maxChDiff = d;
      if (d > 6) diffCount++;
    }
    const diffPct = (diffCount / (W * H)) * 100;
    expect(diffPct, `golden diffPct=${diffPct.toFixed(2)}% maxCh=${maxChDiff}`).toBeLessThan(1.5);
  });

  it('gates foliage scattering by sunVis (#535)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const shader = buildGroundCoverShaderWgsl();
    expect(shader).toContain('sunCol * sunVis');

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoft = isSoftwareWebGpuAdapter(adapter);
    const size = isSoft ? { width: 64, height: 36 } : { width: W, height: H };
    const areaScale = (size.width * size.height) / (W * H);

    const ring = debugRing();
    const grassTiles = makeFlatGrassGrid(computeRingKey(ring));
    const sunVisRef = { current: 0 };
    const sunColRef: [number, number, number] = [12, 10, 8];
    const eclipse = createHarness('low', true, 'bloom-downs', size);
    eclipse.groundCover.setWindStrength(0);
    eclipse.r.uniforms.lightFill = (_ring, v, sunDir, sunColor, light, time) => {
      const inv = 1 / Math.hypot(0.6, 0.3, 0.74);
      sunDir[0] = 0.6 * inv;
      sunDir[1] = 0.3 * inv;
      sunDir[2] = 0.74 * inv;
      sunDir[3] = sunVisRef.current;
      sunColor[0] = sunColRef[0];
      sunColor[1] = sunColRef[1];
      sunColor[2] = sunColRef[2];
      sunColor[3] = 0.0046;
      light.fill(0);
      time[0] = v.timeS;
      time[1] = 0.5;
    };
    await eclipse.r.start();
    eclipse.r.setRing(ring);
    await waitFor(() => eclipse.r.stats.passes.includes('groundcover'));
    preloadNeighborhood(eclipse.terrain, eclipse.groundCover, grassTiles);
    eclipse.view.set(
      { ts0: 1, s: 32, u: 32, h: 26.8, yaw: 0.1, pitch: -0.35, fovRad: 1.2, timeS: 0 },
      true,
    );
    const eclipseBrightSun = (await captureFrame(eclipse.r)).rgba;

    sunColRef[0] = 0;
    sunColRef[1] = 0;
    sunColRef[2] = 0;
    const eclipseBlackSun = (await captureFrame(eclipse.r)).rgba;
    expect(diffPixels(eclipseBrightSun, eclipseBlackSun)).toBe(0);

    // Sanity: turning sunVis back to 1 with the bright star visibly lights the grass.
    sunVisRef.current = 1;
    sunColRef[0] = 12;
    sunColRef[1] = 10;
    sunColRef[2] = 8;
    const litGrass = (await captureFrame(eclipse.r)).rgba;
    expect(diffPixels(eclipseBrightSun, litGrass)).toBeGreaterThan(Math.round(200 * areaScale));
  }, 90_000);

  it('locks shared wind across floating-origin rebases (#535)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const shader = buildGroundCoverShaderWgsl();
    expect(shader).toContain('windBladeDisplacement(windWorldSU, bladeHeight');

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoft = isSoftwareWebGpuAdapter(adapter);
    const size = isSoft ? { width: 64, height: 36 } : { width: W, height: H };
    const areaScale = (size.width * size.height) / (W * H);

    const ring = debugRing();
    const grassTiles = makeFlatGrassGrid(computeRingKey(ring));
    const dayS = timeForDayFraction(ring, 1 * 64 + 32, 0.5);
    const windH = createHarness('low', true, 'bloom-downs', size);
    windH.groundCover.setWindStrength(0);
    const rebaseWind: { current: readonly [number, number, number, number] } = {
      current: [12, 5, 0.9, 1.7],
    };
    attachUniformWind(windH.r, rebaseWind);
    await windH.r.start();
    windH.r.setRing(ring);
    await waitFor(() => windH.r.stats.passes.includes('groundcover'));
    preloadNeighborhood(windH.terrain, windH.groundCover, grassTiles);
    // Initial origin is (0, 0, 0) since camera (96, 32) is well within REBASE_M (1000 m).
    windH.view.set(
      { ts0: 1, s: 32, u: 32, h: 26.8, yaw: 0.1, pitch: -0.35, fovRad: 1.2, timeS: dayS },
      true,
    );
    const beforeRebase = (await captureFrame(windH.r)).rgba;
    expect(windH.r.stats.rebases).toBe(0);

    // Sanity: non-zero frame.wind actually moves the blades relative to still air.
    rebaseWind.current = [0, 0, 0, 0];
    const stillBeforeRebase = (await captureFrame(windH.r)).rgba;
    expect(diffPixels(beforeRebase, stillBeforeRebase)).toBeGreaterThan(Math.round(80 * areaScale));
    rebaseWind.current = [12, 5, 0.9, 1.7];

    // Teleport > 1000 m away and back to force floating origin to rebase from (0, 0) to (96, 32).
    windH.view.set(
      { ts0: 30, s: 0, u: 0, h: 26.8, yaw: 0.1, pitch: -0.35, fovRad: 1.2, timeS: dayS },
      true,
    );
    windH.r.frame();
    windH.view.set(
      { ts0: 1, s: 32, u: 32, h: 26.8, yaw: 0.1, pitch: -0.35, fovRad: 1.2, timeS: dayS },
      true,
    );
    const afterRebase = (await captureFrame(windH.r)).rgba;
    expect(windH.r.stats.rebases).toBeGreaterThanOrEqual(2);
    expect(diffPixels(beforeRebase, afterRebase)).toBe(0);
  }, 90_000);

  it('scales wind displacement by bladeHeight without driving short blades below flat terrain (#535)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const adapter = await navigator.gpu?.requestAdapter();
    const isSoft = isSoftwareWebGpuAdapter(adapter);
    const size = isSoft ? { width: 64, height: 36 } : { width: W, height: H };
    const areaScale = (size.width * size.height) / (W * H);

    const ring = debugRing();
    const grassTiles = makeFlatGrassGrid(computeRingKey(ring));
    const dayS = timeForDayFraction(ring, 1 * 64 + 32, 0.5);
    const baseSpecies = resolveGroundCoverSpecies('bloom-downs');
    const shortSpecies = baseSpecies.map((sp) => ({
      ...sp,
      heightM: [0.08, 0.08] as [number, number],
    }));
    const tallSpecies = baseSpecies.map((sp) => ({
      ...sp,
      heightM: [0.9, 0.9] as [number, number],
    }));

    const bareShort = createHarness('low', false, 'bloom-downs', size);
    await bareShort.r.start();
    bareShort.r.setRing(ring);
    await waitFor(() => bareShort.r.stats.passes.includes('terrain'));
    for (const tile of grassTiles) bareShort.terrain.preloadTile(tile);
    bareShort.view.set(
      { ts0: 1, s: 32, u: 32, h: 26.1, yaw: 0.1, pitch: -0.35, fovRad: 1.2, timeS: dayS },
      true,
    );
    const bareLowCam = (await captureFrame(bareShort.r)).rgba;
    bareShort.r.destroy();

    const makeSpeciesHarness = async (species: typeof shortSpecies) => {
      const view = new FakeView();
      const terrain = new TerrainPass({ initialQuality: 'low', detail: false });
      const groundCover = new GroundCoverPass({
        initialQuality: 'low',
        windStrength: 0,
        species,
      });
      const r = new Renderer({
        size,
        flags: new Set([groundCoverFlag]),
        quality: 'low',
        passes: [
          { id: 'terrain', module: { default: () => terrain } },
          { id: 'groundcover', module: { default: () => groundCover } },
        ],
        view,
        input: null,
      });
      const windRef: { current: readonly [number, number, number, number] } = {
        current: [0, 0, 0, 0],
      };
      attachUniformWind(r, windRef);
      r.uniforms.lightFill = skyLightFill;
      made.push(r);
      await r.start();
      r.setRing(ring);
      await waitFor(() => r.stats.passes.includes('groundcover'));
      preloadNeighborhood(terrain, groundCover, grassTiles);
      view.set(
        { ts0: 1, s: 32, u: 32, h: 26.1, yaw: 0.1, pitch: -0.35, fovRad: 1.2, timeS: dayS },
        true,
      );
      return { r, windRef };
    };

    const shortH = await makeSpeciesHarness(shortSpecies);
    shortH.windRef.current = [0, 0, 0, 0];
    const shortStill = (await captureFrame(shortH.r)).rgba;
    shortH.windRef.current = [14, 6, 1.0, 2.3];
    const shortWind = (await captureFrame(shortH.r)).rgba;
    shortH.r.destroy();

    const tallH = await makeSpeciesHarness(tallSpecies);
    tallH.windRef.current = [0, 0, 0, 0];
    const tallStill = (await captureFrame(tallH.r)).rgba;
    tallH.windRef.current = [14, 6, 1.0, 2.3];
    const tallWind = (await captureFrame(tallH.r)).rgba;

    // Short blades stay above the flat terrain under strong wind (not driven underground).
    const shortVisibleStill = diffPixels(bareLowCam, shortStill);
    const shortVisibleWind = diffPixels(bareLowCam, shortWind);
    expect(shortVisibleStill).toBeGreaterThan(Math.round(40 * areaScale));
    expect(shortVisibleWind).toBeGreaterThan(shortVisibleStill * 0.6);
    // And short blades displace much less than tall blades under identical wind.
    const shortDelta = diffPixels(shortStill, shortWind);
    const tallDelta = diffPixels(tallStill, tallWind);
    expect(tallDelta).toBeGreaterThan(Math.round(150 * areaScale));
    expect(shortDelta).toBeLessThan(tallDelta * 0.5);
  }, 90_000);

  it('matches lit-only wind-swayed grass capture with PrepassPass depthCompare equal (#794)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const adapter = await navigator.gpu?.requestAdapter();
    const isSoft = isSoftwareWebGpuAdapter(adapter);
    const size = isSoft ? { width: 64, height: 36 } : { width: W, height: H };
    const areaScale = (size.width * size.height) / (W * H);

    const ring = { ...debugRing(), ringClass: 'orbital' as const, widthM: 100_000 };
    const rk = computeRingKey(ring);
    const tiles = makeFlatGrassGrid(rk);
    const dayS = timeForDayFraction(ring, 0, 0.35);

    const captureRun = async (withHifi: boolean): Promise<Uint8Array> => {
      const view = new FakeView();
      const terrain = new TerrainPass({ initialQuality: 'low', detail: false });
      const groundCover = new GroundCoverPass({ initialQuality: 'low', windStrength: 0 });
      const passes: PassEntry[] = [
        { id: 'terrain', module: { default: () => terrain } },
        { id: 'groundcover', module: { default: () => groundCover } },
      ];
      if (withHifi) {
        passes.push({ id: 'prepass', module: { default: () => new PrepassPass() } });
        passes.push({ id: 'scene-copy', module: { default: () => new SceneCopyPass() } });
      }
      const r = new Renderer({
        size,
        flags: new Set(withHifi ? [HIFI_FLAG, groundCoverFlag] : [groundCoverFlag]),
        quality: 'low',
        passes,
        view,
        input: null,
      });
      const windRef: { current: readonly [number, number, number, number] } = {
        current: [0, 0, 0, 0],
      };
      attachUniformWind(r, windRef);
      r.uniforms.lightFill = skyLightFill;
      made.push(r);
      try {
        await r.start();
        r.setRing(ring);
        await waitFor(() => r.stats.passes.includes('groundcover'));
        preloadNeighborhood(terrain, groundCover, tiles);
        view.set(
          { ts0: 1, s: 32, u: 32, h: 26.2, yaw: 0.1, pitch: -0.35, fovRad: 1.2, timeS: dayS },
          true,
        );
        windRef.current = [0, 0, 0, 0];
        r.frame();
        windRef.current = [14, 6, 1.0, 2.3];
        r.frame();
        return (await captureFrame(r)).rgba;
      } finally {
        r.destroy();
      }
    };

    const m1 = await captureRun(false);
    const hifi = await captureRun(true);
    let nonBlack = 0;
    for (let i = 0; i < m1.length; i += 4) {
      if ((m1[i] ?? 0) + (m1[i + 1] ?? 0) + (m1[i + 2] ?? 0) > 0) nonBlack++;
    }
    expect(nonBlack).toBeGreaterThan(Math.round(1000 * areaScale));
    expect(diffPixels(m1, hifi)).toBeLessThanOrEqual(4);
  }, 90_000);

  it('scatters grounded procedural rocks & boulders on rock/grass slopes and matches PrepassPass depthCompare equal (#1059)', async (t) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return t.skip();
    const rockQuality: Quality = isSoftwareWebGpuAdapter(adapter) ? 'low' : 'high';
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const dayS = timeForDayFraction(ring, 1 * 64 + 32, 0.5);

    // 5x5 rock tiles (materialId = 3 = rock, where meadow grass does not dominate) at h = 45 m.
    const rockTiles: TileData[] = [];
    for (let tu = -2; tu <= 2; tu++) {
      for (let ts = 0; ts <= 4; ts++) {
        rockTiles.push(makeFlatTile(rk, { level: 0, ts, tu }, 45, 3, 0.12));
      }
    }

    const bare = createHarness(rockQuality, false);
    await bare.r.start();
    bare.r.setRing(ring);
    await waitFor(() => bare.r.stats.passes.includes('terrain'));
    for (const tile of rockTiles) bare.terrain.preloadTile(tile);
    bare.view.set(
      { ts0: 2, s: 32, u: 32, h: 52.0, yaw: 0.15, pitch: -0.35, fovRad: 1.2, timeS: dayS },
      true,
    );
    const bareRockShot = (await captureFrame(bare.r)).rgba;
    bare.r.destroy();

    const withRocks = createHarness(rockQuality, true);
    await withRocks.r.start();
    withRocks.r.setRing(ring);
    await waitFor(() => withRocks.r.stats.passes.includes('groundcover'));
    preloadNeighborhood(withRocks.terrain, withRocks.groundCover, rockTiles);
    withRocks.view.set(
      { ts0: 2, s: 32, u: 32, h: 52.0, yaw: 0.15, pitch: -0.35, fovRad: 1.2, timeS: dayS },
      true,
    );
    const rocksShot = (await captureFrame(withRocks.r)).rgba;
    const rockCount = await withRocks.groundCover.readRockCount();
    console.log(`[groundcover-rocks] ${rockQuality} rocky slope rockCount=${rockCount}`);
    expect(rockCount).toBeGreaterThan(20);
    expect(diffPixels(bareRockShot, rocksShot)).toBeGreaterThan(40);
    expect(withRocks.fatalErrors).toEqual([]);
    withRocks.r.destroy();

    // Prepass + depthCompare: 'equal' parity for procedural rock pipelines.
    const viewHifi = new FakeView();
    const terrainHifi = new TerrainPass({ initialQuality: rockQuality, detail: false });
    const coverHifi = new GroundCoverPass({ initialQuality: rockQuality });
    const rHifi = new Renderer({
      size: { width: W, height: H },
      flags: new Set([HIFI_FLAG, groundCoverFlag]),
      quality: rockQuality,
      passes: [
        { id: 'terrain', module: { default: () => terrainHifi } },
        { id: 'groundcover', module: { default: () => coverHifi } },
        { id: 'prepass', module: { default: () => new PrepassPass() } },
        { id: 'scene-copy', module: { default: () => new SceneCopyPass() } },
      ],
      view: viewHifi,
      input: null,
    });
    rHifi.uniforms.lightFill = skyLightFill;
    made.push(rHifi);
    await rHifi.start();
    rHifi.setRing(ring);
    await waitFor(() => rHifi.stats.passes.includes('groundcover'));
    preloadNeighborhood(terrainHifi, coverHifi, rockTiles);
    viewHifi.set(
      { ts0: 2, s: 32, u: 32, h: 52.0, yaw: 0.15, pitch: -0.35, fovRad: 1.2, timeS: dayS },
      true,
    );
    const hifiRocksShot = (await captureFrame(rHifi)).rgba;
    expect(diffPixels(rocksShot, hifiRocksShot)).toBeLessThanOrEqual(4);
  }, 90_000);

  it('keeps high-quality (90 m) grass+rock Prepass depthCompare equal parity with workgroup-batched scatter (#736)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const dayS = timeForDayFraction(ring, 1 * 64 + 32, 0.5);
    const mixedTiles: TileData[] = [];
    for (let tu = -2; tu <= 2; tu++) {
      for (let ts = 0; ts <= 4; ts++) {
        mixedTiles.push(makeFlatTile(rk, { level: 0, ts, tu }, 45, 2, 0.14));
      }
    }

    const standalone = createHarness('high', true);
    await standalone.r.start();
    standalone.r.setRing(ring);
    await waitFor(() => standalone.r.stats.passes.includes('groundcover'));
    preloadNeighborhood(standalone.terrain, standalone.groundCover, mixedTiles);
    standalone.view.set(
      { ts0: 2, s: 32, u: 32, h: 52.0, yaw: 0.2, pitch: -0.22, fovRad: 1.2, timeS: dayS },
      true,
    );
    const standaloneShot = (await captureFrame(standalone.r)).rgba;
    const clumps = await standalone.groundCover.readClumpCount();
    expect(clumps).toBeGreaterThan(200);
    expect(standalone.fatalErrors).toEqual([]);

    const viewHifi = new FakeView();
    const terrainHifi = new TerrainPass({ initialQuality: 'high', detail: false });
    const coverHifi = new GroundCoverPass({ initialQuality: 'high' });
    const rHifi = new Renderer({
      size: { width: W, height: H },
      flags: new Set([HIFI_FLAG, groundCoverFlag]),
      quality: 'high',
      passes: [
        { id: 'terrain', module: { default: () => terrainHifi } },
        { id: 'groundcover', module: { default: () => coverHifi } },
        { id: 'prepass', module: { default: () => new PrepassPass() } },
        { id: 'scene-copy', module: { default: () => new SceneCopyPass() } },
      ],
      view: viewHifi,
      input: null,
    });
    rHifi.uniforms.lightFill = skyLightFill;
    made.push(rHifi);
    await rHifi.start();
    rHifi.setRing(ring);
    await waitFor(() => rHifi.stats.passes.includes('groundcover'));
    preloadNeighborhood(terrainHifi, coverHifi, mixedTiles);
    viewHifi.set(
      { ts0: 2, s: 32, u: 32, h: 52.0, yaw: 0.2, pitch: -0.22, fovRad: 1.2, timeS: dayS },
      true,
    );
    const hifiShot = (await captureFrame(rHifi)).rgba;
    expect(diffPixels(standaloneShot, hifiShot)).toBeLessThanOrEqual(4);
  }, 90_000);

  it('adds biome-aware near-field (< 25 m) shoreline reeds/pebbles, mossy forest litter/stones, and reducedMotion-safe sunlit pollen within GPU budget', async (t) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return t.skip();
    const isSoft = isSoftwareWebGpuAdapter(adapter);
    const quality: Quality = isSoft ? 'low' : 'high';
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const dayS = timeForDayFraction(ring, 1 * 64 + 32, 0.5);

    // 1. Wet/sand shoreline bank (materialId = 1, h = 0.7 m): near-field reeds + shoreline pebbles + sunlit pollen.
    const shoreTiles: TileData[] = [];
    for (let tu = -1; tu <= 1; tu++) {
      for (let ts = 0; ts <= 2; ts++) {
        shoreTiles.push(makeFlatTile(rk, { level: 0, ts, tu }, 0.7, 1));
      }
    }

    const bareShore = createHarness(quality, false);
    await bareShore.r.start();
    bareShore.r.setRing(ring);
    await waitFor(() => bareShore.r.stats.passes.includes('terrain'));
    for (const tile of shoreTiles) bareShore.terrain.preloadTile(tile);
    bareShore.view.set(
      { ts0: 1, s: 32, u: 32, h: 2.5, yaw: 0.12, pitch: -0.28, fovRad: 1.2, timeS: dayS },
      true,
    );
    const bareShoreShot = (await captureFrame(bareShore.r)).rgba;
    bareShore.r.destroy();

    const withShore = createHarness(quality, true);
    await withShore.r.start();
    withShore.r.setRing(ring);
    await waitFor(() => withShore.r.stats.passes.includes('groundcover'));
    preloadNeighborhood(withShore.terrain, withShore.groundCover, shoreTiles);
    withShore.view.set(
      { ts0: 1, s: 32, u: 32, h: 2.5, yaw: 0.12, pitch: -0.28, fovRad: 1.2, timeS: dayS },
      true,
    );
    const shoreShot = (await captureFrame(withShore.r)).rgba;
    const shoreClumps = await withShore.groundCover.readClumpCount();
    const shoreRocks = await withShore.groundCover.readRockCount();
    console.log(
      `[groundcover-micro] shoreline (${quality}) clumps=${shoreClumps} pebbles=${shoreRocks} diffPx=${diffPixels(bareShoreShot, shoreShot)}`,
    );
    expect(shoreClumps).toBeGreaterThan(25);
    expect(shoreRocks).toBeGreaterThan(15);
    expect(diffPixels(bareShoreShot, shoreShot)).toBeGreaterThan(60);
    expect(withShore.fatalErrors).toEqual([]);

    // Prepass depthCompare: 'equal' parity for shoreline reeds + pebbles + pollen.
    const viewShoreHifi = new FakeView();
    const terrainShoreHifi = new TerrainPass({ initialQuality: quality, detail: false });
    const coverShoreHifi = new GroundCoverPass({ initialQuality: quality });
    const rShoreHifi = new Renderer({
      size: { width: W, height: H },
      flags: new Set([HIFI_FLAG, groundCoverFlag]),
      quality,
      passes: [
        { id: 'terrain', module: { default: () => terrainShoreHifi } },
        { id: 'groundcover', module: { default: () => coverShoreHifi } },
        { id: 'prepass', module: { default: () => new PrepassPass() } },
        { id: 'scene-copy', module: { default: () => new SceneCopyPass() } },
      ],
      view: viewShoreHifi,
      input: null,
    });
    rShoreHifi.uniforms.lightFill = skyLightFill;
    made.push(rShoreHifi);
    await rShoreHifi.start();
    rShoreHifi.setRing(ring);
    await waitFor(() => rShoreHifi.stats.passes.includes('groundcover'));
    preloadNeighborhood(terrainShoreHifi, coverShoreHifi, shoreTiles);
    viewShoreHifi.set(
      { ts0: 1, s: 32, u: 32, h: 2.5, yaw: 0.12, pitch: -0.28, fovRad: 1.2, timeS: dayS },
      true,
    );
    const shoreHifiShot = (await captureFrame(rShoreHifi)).rgba;
    expect(diffPixels(shoreShot, shoreHifiShot)).toBeLessThanOrEqual(4);
    rShoreHifi.destroy();
    withShore.r.destroy();

    // 2. Forest floor (grass materialId = 2, h = 25 m) with base grass suppressed (densityPerHa = 0)
    //    isolating fallen botanical litter, mossy forest stones, and floating sunlit pollen + reducedMotion freeze.
    const grassTiles = makeFlatGrassGrid(rk);
    const emptyGrassSpecies = resolveGroundCoverSpecies('bloom-downs').map((sp) => ({
      ...sp,
      densityPerHa: 0,
    }));

    const bareForest = createHarness(quality, false);
    await bareForest.r.start();
    bareForest.r.setRing(ring);
    await waitFor(() => bareForest.r.stats.passes.includes('terrain'));
    for (const tile of grassTiles) bareForest.terrain.preloadTile(tile);
    bareForest.view.set(
      { ts0: 1, s: 32, u: 32, h: 26.7, yaw: 0.15, pitch: -0.32, fovRad: 1.2, timeS: dayS },
      true,
    );
    const bareForestShot = (await captureFrame(bareForest.r)).rgba;
    bareForest.r.destroy();

    const forestView = new FakeView();
    const forestTerrain = new TerrainPass({ initialQuality: quality, detail: false });
    const forestCover = new GroundCoverPass({
      initialQuality: quality,
      species: emptyGrassSpecies,
      windStrength: 1.0,
    });
    const forestErrors: string[] = [];
    const rForest = new Renderer({
      size: { width: W, height: H },
      flags: new Set([groundCoverFlag]),
      quality,
      passes: [
        { id: 'terrain', module: { default: () => forestTerrain } },
        { id: 'groundcover', module: { default: () => forestCover } },
      ],
      view: forestView,
      input: null,
      onFatal: (reason) => forestErrors.push(reason),
    });
    const forestWind: { current: readonly [number, number, number, number] } = {
      current: [10, 4, 0.8, 1.5],
    };
    attachUniformWind(rForest, forestWind);
    rForest.uniforms.lightFill = skyLightFill;
    made.push(rForest);
    await rForest.start();
    rForest.setRing(ring);
    await waitFor(() => rForest.stats.passes.includes('groundcover'));
    preloadNeighborhood(forestTerrain, forestCover, grassTiles);
    forestView.set(
      { ts0: 1, s: 32, u: 32, h: 26.7, yaw: 0.15, pitch: -0.32, fovRad: 1.2, timeS: dayS },
      true,
    );
    const forestShotT0 = (await captureFrame(rForest)).rgba;
    const forestClumps = await forestCover.readClumpCount();
    const forestRocks = await forestCover.readRockCount();
    console.log(
      `[groundcover-micro] forest-floor (${quality}) litter+pollen=${forestClumps} mossyStones=${forestRocks} diffPx=${diffPixels(bareForestShot, forestShotT0)}`,
    );
    expect(forestClumps).toBeGreaterThan(20);
    expect(forestRocks).toBeGreaterThan(10);
    expect(diffPixels(bareForestShot, forestShotT0)).toBeGreaterThan(30);

    // reducedMotion = true freezes pollen drift & wind sway to 0 pixels across time & wind changes.
    forestCover.setReducedMotion(true);
    forestView.set(
      { ts0: 1, s: 32, u: 32, h: 26.7, yaw: 0.15, pitch: -0.32, fovRad: 1.2, timeS: dayS },
      true,
    );
    const frozenT0 = (await captureFrame(rForest)).rgba;
    forestWind.current = [18, -9, 1.0, 9.2];
    forestView.set(
      { ts0: 1, s: 32, u: 32, h: 26.7, yaw: 0.15, pitch: -0.32, fovRad: 1.2, timeS: dayS + 6.5 },
      true,
    );
    const frozenT1 = (await captureFrame(rForest)).rgba;
    expect(diffPixels(frozenT0, frozenT1)).toBe(0);
    expect(forestErrors).toEqual([]);
    rForest.destroy();

    // 3. Hardware GPU timing check on lush 1080p high-quality terrain (real budget < 0.35 ms on Metal 3).
    if (!isSoft) {
      obs.hist('gpu.groundcover').reset();
      const benchView = new FakeView();
      const benchTerrain = new TerrainPass({ initialQuality: 'high', detail: false });
      const benchCover = new GroundCoverPass({
        initialQuality: 'high',
        provinceStyleId: 'bloom-downs',
      });
      const benchErrors: string[] = [];
      let timestampsSupported = false;
      let f16Supported = false;
      const benchR = new Renderer({
        size: { width: 1920, height: 1080 },
        flags: new Set([groundCoverFlag]),
        quality: 'high',
        passes: [
          { id: 'terrain', module: { default: () => benchTerrain } },
          { id: 'groundcover', module: { default: () => benchCover } },
        ],
        view: benchView,
        input: null,
        onFatal: (reason) => benchErrors.push(reason),
        onDevice: (gpu) => {
          timestampsSupported = gpu.timestamps;
          f16Supported = gpu.device.features.has('shader-f16');
          if (f16Supported) {
            for (const [label, code] of [
              ['groundcover cull.f16', GROUNDCOVER_SCATTER_SHADER_F16_WGSL],
              ['groundcover render.f16', GROUNDCOVER_SHADER_F16_WGSL],
              ['groundcover rock render.f16', GROUNDCOVER_ROCK_SHADER_F16_WGSL],
              ['groundcover rock prepass.f16', GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL],
            ] as const) {
              const mod = gpu.device.createShaderModule({ label, code });
              void mod.getCompilationInfo().then((info) => {
                for (const m of info.messages) {
                  if (m.type === 'error') benchErrors.push(`${label}: ${m.message}`);
                }
              });
            }
          }
        },
      });
      benchR.uniforms.lightFill = skyLightFill;
      made.push(benchR);
      await benchR.start();
      benchR.setRing(ring);
      await waitFor(() => benchR.stats.passes.includes('groundcover'));
      expect(benchCover.usingF16).toBe(f16Supported);
      preloadNeighborhood(benchTerrain, benchCover, grassTiles);
      benchView.set(
        { ts0: 1, s: 32, u: 32, h: 26.8, yaw: 0.12, pitch: -0.25, fovRad: 1.2, timeS: dayS },
        true,
      );
      // Warmup + sample real GPU timestamps via Renderer's GpuTimer.
      for (let i = 0; i < 4; i++) {
        benchR.frame();
        await new Promise((res) => setTimeout(res, 4));
      }
      obs.hist('gpu.groundcover').reset();
      for (let i = 0; i < 16; i++) {
        benchR.frame();
        await new Promise((res) => setTimeout(res, 6));
      }
      if (timestampsSupported) {
        await waitFor(() => obs.hist('gpu.groundcover').count >= 6, 5_000).catch(() => {});
        const hist = obs.hist('gpu.groundcover');
        if (hist.count > 0) {
          const p50 = hist.percentile(0.5);
          const p95 = hist.percentile(0.95);
          console.log(
            `[groundcover-micro] Metal 3 1080p high gpu.groundcover (n=${hist.count}): p50=${p50.toFixed(4)} ms p95=${p95.toFixed(4)} ms`,
          );
          // Real budget is 0.35 ms; CI wall/GPU assertion uses 10x headroom (AGENTS.md Rule 9).
          expect(p50).toBeLessThan(3.5);
        }
      }
      expect(benchErrors).toEqual([]);
      benchR.destroy();
    }
  }, 120_000);

  it('excludes O’Neill Option B window-strip cells in scatter.wgsl while keeping land-strip & Option A groundcover intact', async () => {
    if (!(await hasWebGpu())) return;
    const bandedRing = {
      ...debugRing(),
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    const optionARing = {
      ...bandedRing,
      bands: 1,
      generator: 'oneill-habitat-v1' as const,
    };

    const dayS = timeForDayFraction(bandedRing, 53 * 64 + 21.3333, 0.5);
    const view = new FakeView();
    // Stand right over the Land Strip 0 / Window Strip 1 boundary (s = 3413.33 m -> ts0 = 53, s = 21.3333 m)
    // looking along +u (yaw = pi/2, right = -s):
    // - Right half of frame (x in 80..122) sees -s -> Land Strip 0 (p < 0.5)
    // - Left half of frame  (x in 6..48)   sees +s -> Window Strip 1 (p >= 0.5)
    view.set(
      {
        ts0: 53,
        s: 21.3333,
        u: 0,
        h: 26.8,
        yaw: Math.PI / 2,
        pitch: -0.32,
        fovRad: 1.1,
        timeS: dayS,
      },
      true,
    );
    const cover = new GroundCoverPass();
    const r = new Renderer({
      size: { width: 128, height: 72 },
      flags: new Set([groundCoverFlag]),
      quality: 'high',
      passes: [{ id: 'groundcover', module: { default: () => cover } }],
      view,
      input: null,
    });
    r.uniforms.lightFill = skyLightFill;
    made.push(r);
    await r.start();
    r.setRing(bandedRing);
    await waitFor(() => r.stats.passes.includes('groundcover'));

    const loadGrassNeighborhood = (ringSpec: Parameters<typeof computeRingKey>[0]) => {
      const rk = computeRingKey(ringSpec);
      for (let tu = -2; tu <= 2; tu++) {
        for (let ts = 51; ts <= 55; ts++) {
          cover.preloadTile(makeFlatTile(rk, { level: 0, ts, tu }, 25, 2));
        }
      }
    };

    const countLitHalf = (rgba: Uint8Array, w: number, h: number, x0: number, x1: number) => {
      let lit = 0;
      for (let y = Math.floor(h * 0.4); y < h - 4; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          if ((rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0) > 8) lit++;
        }
      }
      return lit;
    };

    loadGrassNeighborhood(bandedRing);
    const bandedShot = await captureFrame(r);
    const bandedClumps = await cover.readClumpCount();
    const windowLitBanded = countLitHalf(
      bandedShot.rgba,
      bandedShot.width,
      bandedShot.height,
      6,
      48,
    );
    const landLitBanded = countLitHalf(
      bandedShot.rgba,
      bandedShot.width,
      bandedShot.height,
      80,
      122,
    );
    expect(bandedClumps).toBeGreaterThan(200);
    expect(landLitBanded).toBeGreaterThan(200);
    expect(windowLitBanded).toBe(0);

    // Moving strictly inside Window Strip 1 (ts0 = 70 -> s = 4,480 m) fast-skips compute dispatch on CPU.
    view.set(
      {
        ts0: 70,
        s: 0,
        u: 0,
        h: 26.8,
        yaw: Math.PI / 2,
        pitch: -0.32,
        fovRad: 1.1,
        timeS: dayS,
      },
      true,
    );
    await captureFrame(r);
    expect(cover.stats.drawnCells).toBe(0);

    // Flip to Option A (bands = 1) back at the boundary: BOTH halves draw lush groundcover!
    r.setRing(optionARing);
    view.set(
      {
        ts0: 53,
        s: 21.3333,
        u: 0,
        h: 26.8,
        yaw: Math.PI / 2,
        pitch: -0.32,
        fovRad: 1.1,
        timeS: dayS,
      },
      true,
    );
    loadGrassNeighborhood(optionARing);
    const optAShot = await captureFrame(r);
    const optAClumps = await cover.readClumpCount();
    const windowLitOptA = countLitHalf(optAShot.rgba, optAShot.width, optAShot.height, 6, 48);
    const landLitOptA = countLitHalf(optAShot.rgba, optAShot.width, optAShot.height, 80, 122);
    expect(optAClumps).toBeGreaterThan(bandedClumps * 1.5);
    expect(landLitOptA).toBeGreaterThan(200);
    expect(windowLitOptA).toBeGreaterThan(200);

    // Defaulted oneill-banded-v1 (omitted bands) must also fast-skip inside Window Strip 1
    // and render finite hue-preserved f16 HDR blades under extreme 1e6 star radiance (zero NaN).
    const defaultedBandedRing = {
      ...debugRing(),
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 20_480,
      ends: 'caps' as const,
      generator: 'oneill-banded-v1' as const,
    };
    r.setRing(defaultedBandedRing);
    await cover.waitForPendingPipelines();
    expect(cover.pendingSpecializedPipelineCount).toBe(0);
    view.set(
      {
        ts0: 70,
        s: 0,
        u: 0,
        h: 26.8,
        yaw: Math.PI / 2,
        pitch: -0.32,
        fovRad: 1.1,
        timeS: dayS,
      },
      true,
    );
    await captureFrame(r);
    expect(cover.stats.drawnCells).toBe(0);

    // Extreme [1e6, 1e5, 1e3] star radiance on Land Strip 0: previously overflowed f16 sunColH * sunColH -> NaN.
    r.uniforms.lightFill = (_ring, v, sunDir, sunColor, light, time) => {
      const inv = 1 / Math.hypot(0.5, 0.3, 0.8);
      sunDir[0] = 0.5 * inv;
      sunDir[1] = 0.3 * inv;
      sunDir[2] = 0.8 * inv;
      sunDir[3] = 1;
      sunColor[0] = 1e6;
      sunColor[1] = 1e5;
      sunColor[2] = 1e3;
      sunColor[3] = 0.0046;
      light.fill(0);
      time[0] = v.timeS;
      time[1] = 0.5;
    };
    view.set(
      {
        ts0: 53,
        s: 21.3333,
        u: 0,
        h: 26.8,
        yaw: Math.PI / 2,
        pitch: -0.32,
        fovRad: 1.1,
        timeS: dayS,
      },
      true,
    );
    loadGrassNeighborhood(defaultedBandedRing);
    const hdrShot = await captureFrame(r);
    let hdrLit = 0;
    let sumR = 0;
    let sumB = 0;
    for (let y = Math.floor(hdrShot.height * 0.4); y < hdrShot.height - 4; y++) {
      for (let x = 80; x < 122; x++) {
        const i = (y * hdrShot.width + x) * 4;
        const rr = hdrShot.rgba[i] ?? 0;
        const gg = hdrShot.rgba[i + 1] ?? 0;
        const bb = hdrShot.rgba[i + 2] ?? 0;
        if (rr + gg + bb > 8) {
          hdrLit++;
          sumR += rr;
          sumB += bb;
        }
      }
    }
    expect(hdrLit).toBeGreaterThan(200);
    expect(sumR / hdrLit).toBeGreaterThan(sumB / hdrLit + 20);
    expect(cover.lastUsedF16).toBe(cover.usingF16);

    // Non-finite sunColor channels (NaN / +Inf) remain finite under Metal 3 -ffast-math ordered guards.
    r.uniforms.lightFill = (_ring, v, sunDir, sunColor, light, time) => {
      const inv = 1 / Math.hypot(0.5, 0.3, 0.8);
      sunDir[0] = 0.5 * inv;
      sunDir[1] = 0.3 * inv;
      sunDir[2] = 0.8 * inv;
      sunDir[3] = 1;
      sunColor[0] = Number.NaN;
      sunColor[1] = 1.0;
      sunColor[2] = Number.POSITIVE_INFINITY;
      sunColor[3] = 0.0046;
      light.fill(0);
      time[0] = v.timeS;
      time[1] = 0.5;
    };
    const nanShot = await captureFrame(r);
    expect(countLitHalf(nanShot.rgba, nanShot.width, nanShot.height, 80, 122)).toBeGreaterThan(200);
  });

  it('responds to season look: spring flowers, dry straw, snow shortening, and deep-winter burial culling (#5209)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const adapter = await navigator.gpu?.requestAdapter();
    const isSoft = isSoftwareWebGpuAdapter(adapter);
    const size = isSoft ? { width: 64, height: 36 } : { width: W, height: H };
    const areaScale = (size.width * size.height) / (W * H);

    const ring = debugRing();
    const ringKey = computeRingKey(ring);
    const dayS = timeForDayFraction(ring, 1 * 64 + 32, 0.5);
    const seasonRef: { current: Readonly<SeasonLook> } = {
      current: GROUNDCOVER_SEASON_PRESETS.neutral,
    };

    const h = createHarness('low', true, 'bloom-downs', size);
    h.groundCover.setWindStrength(0);
    attachUniformSeason(h.r, seasonRef);
    await h.r.start();
    h.r.setRing(ring);
    await waitFor(() => h.r.stats.passes.includes('groundcover'));
    preloadNeighborhood(h.terrain, h.groundCover, makeFlatGrassGrid(ringKey));

    const cam = {
      ts0: 1,
      s: 32,
      u: 32,
      h: 26.8,
      yaw: 0.1,
      pitch: -0.35,
      fovRad: 1.2,
      timeS: dayS,
    };
    h.view.set(cam, true);

    // 1. Neutral baseline
    const neutralShot = (await captureFrame(h.r)).rgba;
    const neutralCount = await h.groundCover.readClumpCount();
    expect(neutralCount).toBeGreaterThan(100);

    // 2. Spring peak bloom: flower accents visibly lift tips while keeping meadow density
    seasonRef.current = GROUNDCOVER_SEASON_PRESETS.spring;
    const springShot = (await captureFrame(h.r)).rgba;
    const springCount = await h.groundCover.readClumpCount();
    expect(springCount).toBeGreaterThanOrEqual(neutralCount);
    expect(diffPixels(neutralShot, springShot)).toBeGreaterThan(Math.round(40 * areaScale));

    // 3. Dry summer: lush green shifts toward warm straw (higher R/G ratio)
    seasonRef.current = GROUNDCOVER_SEASON_PRESETS.drySummer;
    const dryShot = (await captureFrame(h.r)).rgba;
    expect(diffPixels(neutralShot, dryShot)).toBeGreaterThan(Math.round(100 * areaScale));
    const rgRatio = (rgba: Uint8Array) => {
      let rSum = 0;
      let gSum = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        rSum += rgba[i] ?? 0;
        gSum += rgba[i + 1] ?? 0;
      }
      return rSum / Math.max(1, gSum);
    };
    expect(rgRatio(dryShot)).toBeGreaterThan(rgRatio(neutralShot) + 0.03);

    // 4. Shallow snow: shortens & thins meadow clumps without burying everything
    seasonRef.current = GROUNDCOVER_SEASON_PRESETS.shallowSnow;
    await captureFrame(h.r);
    const shallowCount = await h.groundCover.readClumpCount();
    expect(shallowCount).toBeGreaterThan(0);
    expect(shallowCount).toBeLessThan(neutralCount);

    // 5. Deep winter on flat meadow: 100% of buried clumps culled in compute (winter costs less)
    seasonRef.current = GROUNDCOVER_SEASON_PRESETS.deepWinter;
    await captureFrame(h.r);
    const winterFlatCount = await h.groundCover.readClumpCount();
    expect(winterFlatCount).toBe(0);

    // 6. Steep slope under deep winter (`slopeTan = 0.60 <= meadow-bloom 0.625`, `slopeSin = 0.514 > 0.5`):
    // snow slides off steep ground so hardy tufts still spawn.
    const steepTiles: TileData[] = [];
    for (let tu = -1; tu <= 1; tu++) {
      for (let ts = 10; ts <= 12; ts++) {
        steepTiles.push(makeFlatTile(ringKey, { level: 0, ts, tu }, 25, 2, 0.6));
      }
    }
    preloadNeighborhood(h.terrain, h.groundCover, steepTiles);
    h.view.set(
      {
        ts0: 11,
        s: 32,
        u: 32,
        h: 25 + 32 * 0.6 + 2.2,
        yaw: 0.1,
        pitch: -0.35,
        fovRad: 1.2,
        timeS: dayS,
      },
      true,
    );
    await captureFrame(h.r);
    const winterSteepCount = await h.groundCover.readClumpCount();
    expect(winterSteepCount).toBeGreaterThan(0);
    expect(h.fatalErrors).toEqual([]);
  }, 90_000);
});

function makeFlatGrassGrid(ringKey: string): TileData[] {
  const tiles: TileData[] = [];
  for (let tu = -1; tu <= 1; tu++) {
    for (let ts = 0; ts <= 2; ts++) {
      tiles.push(makeFlatTile(ringKey, { level: 0, ts, tu }, 25, 2));
    }
  }
  return tiles;
}

function attachUniformWind(
  r: Renderer,
  windRef: { current: readonly [number, number, number, number] },
): void {
  const origWrite = r.uniforms.write.bind(r.uniforms);
  r.uniforms.write = (ui) => origWrite({ ...ui, wind: windRef.current });
}

function attachUniformSeason(r: Renderer, seasonRef: { current: Readonly<SeasonLook> }): void {
  const origWrite = r.uniforms.write.bind(r.uniforms);
  r.uniforms.write = (ui) => {
    const out = origWrite(ui);
    const s = seasonRef.current;
    out[FRAME_UNIFORM_OFFSETS.season] = s.leaf;
    out[FRAME_UNIFORM_OFFSETS.season + 1] = s.turn;
    out[FRAME_UNIFORM_OFFSETS.season + 2] = s.snow;
    out[FRAME_UNIFORM_OFFSETS.season + 3] = s.dry;
    out[FRAME_UNIFORM_OFFSETS.seasonExtra] = s.bloom;
    out[FRAME_UNIFORM_OFFSETS.seasonExtra + 1] = s.phaseSin;
    out[FRAME_UNIFORM_OFFSETS.seasonExtra + 2] = s.phaseCos;
    out[FRAME_UNIFORM_OFFSETS.seasonExtra + 3] = s.snowLineShiftM;
    return out;
  };
}
