// Verifies M1 water anisotropic GGX Fresnel star glint and 1.5 m wet shoreline dampening (#252)
// inside `terrain.wgsl` without breaking M1.5 hook anchors (`pass.ts`).
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES, type TileData } from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { createTerrainSurfacesPass } from '../surfaces/pass.ts';
import { SURFACES_FLAG } from './materials/index.ts';
import { buildTerrainShaderWgsl, TerrainPass, flag as terrainFlag } from './pass.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function waitFor(cond: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for terrain renderer');
    await new Promise((res) => setTimeout(res, 10));
  }
}

function makeBeachTile(
  ringKey: ReturnType<typeof computeRingKey>,
  ts: number,
  tu: number,
  tileEdgeM: number,
): TileData {
  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  // Slopes steadily along s from -4 m (water) at u-aligned shore up to +6 m (dry sand) at +s.
  let minH = Infinity;
  let maxH = -Infinity;
  for (let iy = 0; iy < TILE_HEIGHT_SAMPLES; iy++) {
    for (let ix = 0; ix < TILE_HEIGHT_SAMPLES; ix++) {
      const worldS =
        (ts * (TILE_HEIGHT_SAMPLES - 1) + (ix - 1)) * (tileEdgeM / (TILE_HEIGHT_SAMPLES - 1));
      const h = (worldS - 18) * 0.25;
      heights[iy * TILE_HEIGHT_SAMPLES + ix] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
  }
  for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
    for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
      const worldS = ts * tileEdgeM + (ix / (TILE_MATERIAL_SAMPLES - 1)) * tileEdgeM;
      const h = (worldS - 18) * 0.25;
      material[iy * TILE_MATERIAL_SAMPLES + ix] = h < 0 ? 0 : 1; // water (0) vs sand (1)
    }
  }
  return { key: { level: 0, ts, tu }, ringKey, heights, material, minH, maxH };
}

function luma(rgba: Uint8Array, i: number): number {
  return 0.2126 * (rgba[i] ?? 0) + 0.7152 * (rgba[i + 1] ?? 0) + 0.0722 * (rgba[i + 2] ?? 0);
}

describe('M1 terrain water glint & wet shoreline transition (#252)', () => {
  it('composes M1.5 shadow & surface anchors cleanly alongside terrain.wgsl enhancements', () => {
    const wgsl = buildTerrainShaderWgsl();
    expect(wgsl).toContain('wetShoreBand');
    expect(wgsl).toContain('waterSpec');
    expect(wgsl).toContain('shadowAt(in.camRelPos, N)');
    expect(wgsl).toContain('evaluateTerrainSurfaceGrad(');
    // Wet shoreline classification reads pre-wet-rim mat.rgb/mat.a and applies surfWetShore afterward (#2835).
    expect(wgsl).toContain('classifyTerrainSurfaceId(shoreWater, mat.rgb, mat.a, localN.z)');
    expect(wgsl).toContain('let surfWetShore =');
  });

  it('renders anisotropic water sun sparkle and darkens the 1.5 m wet shoreline margin', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const rk = computeRingKey(ring);

    const terrain = new TerrainPass({ initialQuality: 'high' });
    const view = new FakeView();
    const W = 128;
    const H = 72;
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set([terrainFlag]),
      quality: 'high',
      passes: [{ id: 'terrain', module: { default: () => terrain, flag: terrainFlag } }],
      view,
      input: null,
    });
    r.uniforms.lightFill = (_ring, _view, sunDir, sunColor, light) => {
      // Low star along +s (azimuth 0) -> crisp sun reflection path when facing +s.
      sunDir[0] = 0.94;
      sunDir[1] = 0;
      sunDir[2] = 0.3411;
      sunDir[3] = 1;
      sunColor[0] = 1;
      sunColor[1] = 0.92;
      sunColor[2] = 0.82;
      sunColor[3] = 0.01;
      light.fill(0);
    };
    cleanups.push(() => r.destroy());
    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.includes('terrain'));

    for (let ts = -2; ts <= 2; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        terrain.preloadTile(makeBeachTile(rk, ts, tu, 64));
      }
    }

    // 1. Over water looking toward low star (+s): crisp GGX glint peak brighter than dark open water.
    view.set({ ts0: 0, s: -25, u: 0, h: 6, yaw: 0, pitch: -0.22, fovRad: 1.1 }, true);
    const towardStar = (await captureFrame(r)).rgba;
    view.set({ ts0: 0, s: 12, u: 0, h: 6, yaw: Math.PI, pitch: -0.22, fovRad: 1.1 }, true);
    const awayFromStar = (await captureFrame(r)).rgba;

    let maxToward = 0;
    let maxAway = 0;
    for (let y = Math.floor(H * 0.45); y < H - 4; y++) {
      for (let x = 8; x < W - 8; x++) {
        const idx = (y * W + x) * 4;
        maxToward = Math.max(maxToward, luma(towardStar, idx));
        maxAway = Math.max(maxAway, luma(awayFromStar, idx));
      }
    }
    expect(maxToward).toBeGreaterThan(maxAway + 18);

    // 2. Looking straight down across shoreline (s = 18 m -> h = 0 m):
    // dry upland sand (+s, right) is brighter than the darkened 1.5 m wet shoreline band near centre.
    view.set({ ts0: 0, s: 22, u: 0, h: 12, yaw: 0, pitch: -1.35, fovRad: 1.1 }, true);
    const shoreFrame = (await captureFrame(r)).rgba;
    const row = Math.floor(H * 0.5);
    const dryX = Math.floor(W * 0.72);
    const wetX = Math.floor(W * 0.5);
    const dryLuma = luma(shoreFrame, (row * W + dryX) * 4);
    const wetLuma = luma(shoreFrame, (row * W + wetX) * 4);
    expect(dryLuma).toBeGreaterThan(wetLuma + 8);
  });

  it('preserves the darkened wet-sand shoreline rim when ?flags=surfaces is active (#2835)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const rk = computeRingKey(ring);

    let device: GPUDevice | null = null;
    const terrain = new TerrainPass({
      initialQuality: 'high',
      surfaceOptions: {
        fetchFn: async () => new Response(null, { status: 404 }),
      },
    });
    const surfacesPass = createTerrainSurfacesPass();
    const view = new FakeView();
    const W = 128;
    const H = 72;
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set([terrainFlag, SURFACES_FLAG]),
      quality: 'high',
      passes: [
        { id: 'surfaces', module: { flag: SURFACES_FLAG, default: () => surfacesPass } },
        { id: 'terrain', module: { default: () => terrain, flag: terrainFlag } },
      ],
      view,
      input: null,
      onDevice: (gpu) => {
        device = gpu.device;
      },
    });
    r.uniforms.lightFill = (_ring, _view, sunDir, sunColor, light) => {
      sunDir[0] = 0.94;
      sunDir[1] = 0;
      sunDir[2] = 0.3411;
      sunDir[3] = 1;
      sunColor[0] = 1;
      sunColor[1] = 0.92;
      sunColor[2] = 0.82;
      sunColor[3] = 0.01;
      light.fill(0);
    };
    cleanups.push(() => r.destroy());
    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.includes('terrain') && r.stats.passes.includes('surfaces'));

    for (let ts = -2; ts <= 2; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        terrain.preloadTile(makeBeachTile(rk, ts, tu, 64));
      }
    }

    if (!device) throw new Error('device unavailable');
    const gpuDevice = device as GPUDevice;
    gpuDevice.pushErrorScope('validation');
    // yaw = 0 faces +s (up-screen = +s dry upland sand, down-screen = -s toward shoreline s = 18 m).
    view.set({ ts0: 0, s: 22, u: 0, h: 12, yaw: 0, pitch: -1.35, fovRad: 1.1 }, true);
    const shoreFrame = (await captureFrame(r)).rgba;
    await gpuDevice.queue.onSubmittedWorkDone();
    expect(await gpuDevice.popErrorScope()).toBeNull();

    const bandMeanLuma = (y: number) => {
      let sum = 0;
      let count = 0;
      for (let x = 24; x < W - 24; x++) {
        sum += luma(shoreFrame, (y * W + x) * 4);
        count++;
      }
      return sum / count;
    };
    // Dry upland sand (+s, top of frame, h ~ 4 m) vs wet shoreline rim (near s = 19 m, h ~ 0.35 m).
    const dryLuma = bandMeanLuma(Math.floor(H * 0.18));
    const wetLuma = bandMeanLuma(Math.floor(H * 0.78));
    expect(dryLuma).toBeGreaterThan(wetLuma + 15);
  });
});
