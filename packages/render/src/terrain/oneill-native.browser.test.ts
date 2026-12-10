// Browser WebGPU tests for native O'Neill cylinder support in TerrainPass & OverviewSkirtPass (#2219):
// - Dynamic CDLOD root level (`L = 6`, 4,096 m tiles) on native `C = 20,480 m` Island Three.
// - Option B window-strip `discard;` in TerrainPass (M1 color + M1.5 prepass/equal) and
//   OverviewSkirtPass (color + prepass), preserving the 2.5% structural retaining-wall lip
//   and leaving Option A continuous-land cylinders & open rings 100% solid.
import {
  type GenJob,
  type GenResult,
  type OverviewData,
  type RingKey,
  type RingSpec,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { JobPool, serveJobs } from '@arcward/transport';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { HIFI_FLAG } from '../frame/hifi-hooks.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { OverviewSkirtPass, flag as skirtFlag } from '../horizon-skirt/pass.ts';
import { PrepassPass } from '../prepass/pass.ts';
import { TerrainPass, flag as terrainFlag } from './pass.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

function islandThreeRing(bands: 1 | 6): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 3_200,
    circumferenceM: 20_480, // 5 × 4,096 m (native level-6 CDLOD root)
    widthM: 32_000,
    rimWallHeightM: 0,
    ends: 'caps',
    bands,
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
  };
}

function makeFlatLandPool() {
  const ch = new MessageChannel();
  const stop = serveJobs<GenJob, GenResult>(ch.port2, (job) => {
    if (job.kind !== 'genTile') throw new Error(`unexpected job ${job.kind}`);
    const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    heights.fill(40); // Bright dry upland well above water datum
    const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4);
    for (let i = 0; i < TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES; i++) {
      material[i * 4] = 160;
      material[i * 4 + 1] = 185;
      material[i * 4 + 2] = 110;
      material[i * 4 + 3] = 220;
    }
    const data: TileData = {
      key: job.key,
      ringKey: job.ringKey,
      heights,
      material,
      minH: 40,
      maxH: 40,
    };
    return {
      result: { kind: 'tile', data },
      transfer: [data.heights.buffer, data.material.buffer],
    };
  });
  const pool = new JobPool<GenJob, GenResult>([ch.port1], { maxInFlightPerWorker: 4 });
  cleanups.push(() => {
    pool.close();
    stop();
  });
  return pool;
}

function makeBrightOverview(ringKey: RingKey, width = 64, height = 16): OverviewData {
  const albedo = new Uint8Array(width * height * 4);
  const heights = new Float32Array(width * height);
  heights.fill(40);
  for (let i = 0; i < width * height; i++) {
    albedo[i * 4] = 160;
    albedo[i * 4 + 1] = 185;
    albedo[i * 4 + 2] = 110;
    albedo[i * 4 + 3] = 0; // dry land
  }
  return { ringKey, width, height, rows: [0, height], albedo, heights };
}

function countNonBlackPixels(rgba: Uint8Array): number {
  let lit = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if ((rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0) > 8) lit++;
  }
  return lit;
}

function posAtSNorm(circM: number, sNorm: number, h: number) {
  const absSM = sNorm * circM;
  const ts0 = Math.floor(absSM / TILE_BASE_M);
  const s = absSM - ts0 * TILE_BASE_M;
  return { ts0, s, u: 0, h };
}

async function pumpUntilResident(
  r: Renderer,
  pass: TerrainPass,
  maxFrames = 60,
): Promise<Uint8Array> {
  let rgba: Uint8Array = new Uint8Array(0);
  for (let i = 0; i < maxFrames; i++) {
    rgba = (await captureFrame(r)).rgba;
    const st = pass.stats;
    if (st.drawnTiles > 0 && st.stream.missingDraws === 0 && st.stream.inFlight === 0) {
      return rgba;
    }
    await new Promise((res) => setTimeout(res, 15));
  }
  return rgba;
}

describe('O-Neill native C=20,480 m TerrainPass & OverviewSkirtPass (WebGPU, #2219)', () => {
  it('streams native level-6 roots and discards Option B window strips in TerrainPass (M1 + M1.5 prepass) while keeping land & Option A solid', async () => {
    const banded = islandThreeRing(6);
    const pool = makeFlatLandPool();
    const view = new FakeView();

    const terrain = new TerrainPass({ pool, detail: false });
    const prepass = new PrepassPass();
    const r = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([terrainFlag, HIFI_FLAG]),
      passes: [
        { id: 'prepass', module: { default: () => prepass } },
        { id: 'terrain', module: { default: () => terrain, flag: terrainFlag } },
      ],
      quality: 'high',
    });
    cleanups.push(() => r.destroy());
    r.setRing(banded);
    await r.start();

    // 1. Center of Land Strip 0 (sNorm = 1/12, phase = 0.25) looking straight down -> solid ground!
    const landPose = posAtSNorm(banded.circumferenceM, 1 / 12, 180);
    view.set({ ...landPose, yaw: 0, pitch: -1.42, fovRad: 0.9, timeS: 0 }, true);
    const landRgba = await pumpUntilResident(r, terrain);
    const landLit = countNonBlackPixels(landRgba);
    expect(terrain.stats.drawnTiles).toBeGreaterThan(0);
    expect(landLit).toBeGreaterThan(128 * 72 * 0.75);

    // 2. Center of Window Strip 0 (sNorm = 3/12 = 0.25, phase = 0.75) looking straight down
    //    (narrow 0.7 rad FOV spans ~220 m << 3,413 m window strip width) -> 100% discarded!
    const winPose = posAtSNorm(banded.circumferenceM, 0.25, 180);
    view.set({ ...winPose, yaw: 0, pitch: -1.42, fovRad: 0.7, timeS: 0 }, true);
    const winRgba = await pumpUntilResident(r, terrain);
    const winLit = countNonBlackPixels(winRgba);
    expect(terrain.stats.drawnTiles).toBeGreaterThan(0);
    expect(winLit).toBe(0);
    expect(terrain.lastUsedF16).toBe(terrain.usingF16);

    // 2b. Defaulted Option B (omitted `bands` on `oneill-banded-v1`) matches explicit bands=6 (0 lit pixels).
    const defaultedBanded = { ...banded, bands: undefined, generator: 'oneill-banded-v1' };
    r.setRing(defaultedBanded);
    const defWinRgba = await pumpUntilResident(r, terrain);
    expect(countNonBlackPixels(defWinRgba)).toBe(0);
    // Repeated stationary frame skips redundant #paramsBuffer upload (0 bytes).
    await captureFrame(r);
    expect(terrain.lastParamsUploadedBytes).toBe(0);

    // 3. Switch to Option A continuous-land cylinder (bands = 1) at the exact same sNorm = 0.25 -> solid!
    const optA = islandThreeRing(1);
    r.setRing(optA);
    const optARgba = await pumpUntilResident(r, terrain);
    expect(countNonBlackPixels(optARgba)).toBeGreaterThan(128 * 72 * 0.75);
  });

  it('discards Option B window strips in OverviewSkirtPass while keeping land strips and Option A solid', async () => {
    const banded = islandThreeRing(6);
    const view = new FakeView();
    const skirt = new OverviewSkirtPass();
    const prepass = new PrepassPass();
    const r = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([skirtFlag, HIFI_FLAG]),
      passes: [
        { id: 'prepass', module: { default: () => prepass } },
        { id: 'horizon-skirt', module: { default: () => skirt, flag: skirtFlag } },
      ],
      quality: 'high',
    });
    cleanups.push(() => r.destroy());
    r.setRing(banded);
    await r.start();
    skirt.uploadOverview(makeBrightOverview(computeRingKey(banded)));
    expect(skirt.ready).toBe(true);

    // 1. Over Land Strip 0 (sNorm = 1/12) looking axially (+u, yaw = pi/2) along the land strip -> solid skirt!
    const landPose = posAtSNorm(banded.circumferenceM, 1 / 12, 600);
    view.set({ ...landPose, yaw: Math.PI * 0.5, pitch: -0.35, fovRad: 0.65, timeS: 0 }, true);
    const landFrame = await captureFrame(r);
    expect(countNonBlackPixels(landFrame.rgba)).toBeGreaterThan(128 * 72 * 0.25);

    // 2. Over Window Strip 0 (sNorm = 0.25, phase = 0.75) looking axially (+u) straight along the window strip -> discarded!
    const winPose = posAtSNorm(banded.circumferenceM, 0.25, 600);
    view.set({ ...winPose, yaw: Math.PI * 0.5, pitch: -0.35, fovRad: 0.45, timeS: 0 }, true);
    const winFrame = await captureFrame(r);
    expect(countNonBlackPixels(winFrame.rgba)).toBe(0);

    // 3. Option A continuous land (bands = 1) at the same sNorm = 0.25 -> solid skirt!
    const optA = islandThreeRing(1);
    r.setRing(optA);
    skirt.uploadOverview(makeBrightOverview(computeRingKey(optA)));
    const optAFrame = await captureFrame(r);
    expect(countNonBlackPixels(optAFrame.rgba)).toBeGreaterThan(128 * 72 * 0.25);
  });
});
