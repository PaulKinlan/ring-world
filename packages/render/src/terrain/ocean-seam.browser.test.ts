// Regression tests for #1319: distant suppressed ocean floor clamping, high-altitude
// seabed-bleed prevention, grazing Schlick Fresnel sky reflection on TerrainPass ocean,
// and preservation of near-field (< 1600 m) carved seabeds (#413).
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES, type TileData } from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { DepthProbePass } from './depth-probe.ts';
import { TerrainPass, flag as terrainFlag } from './pass.ts';

const W = 128;
const H = 72;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function waitFor(cond: () => boolean, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Timed out waiting for condition');
}

function makeSeaTile(
  ringKey: string,
  level: number,
  ts: number,
  tu: number,
  depthM: number,
): TileData {
  return {
    key: { level, ts, tu },
    ringKey,
    heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(depthM),
    material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(0),
    minH: depthM,
    maxH: depthM,
  };
}

describe('TerrainPass distant ocean seam & grazing reflection (#1319)', () => {
  it('clamps suppressed ocean floor near -10 m across 4..16 km, adds daytime grazing reflection, and keeps night dark', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing(2 * Math.PI * 1e10);
    const ringKey = computeRingKey(ring);

    const runScenario = async (opts: { suppressFlatWaterBeforeM: number; sunVis: number }) => {
      const pass = new TerrainPass({
        initialQuality: 'high',
        detail: false,
        frustumCull: false,
        suppressFlatWaterBeforeM: opts.suppressFlatWaterBeforeM,
      });
      const probe = new DepthProbePass();
      const view = new FakeView();
      const r = new Renderer({
        size: { width: W, height: H },
        flags: new Set([terrainFlag]),
        quality: 'low',
        passes: [
          { id: 'terrain', module: { default: () => pass, flag: terrainFlag } },
          { id: 'depth-probe', module: { default: () => probe } },
        ],
        view,
        input: null,
      });
      cleanups.push(() => r.destroy());
      try {
        await r.start();
        r.uniforms.lightFill = (_ring, _view, sunDir, sunColor, _light, time) => {
          sunDir[0] = 0.25;
          sunDir[1] = 0.2;
          sunDir[2] = 0.947;
          sunDir[3] = opts.sunVis;
          sunColor[0] = 1.0;
          sunColor[1] = 0.96;
          sunColor[2] = 0.9;
          sunColor[3] = 0.01;
          time[0] = 0;
          time[1] = 0.5;
        };
        r.setRing(ring);
        await waitFor(
          () => r.stats.passes.includes('terrain') && r.stats.passes.includes('depth-probe'),
        );
        // Preload levels 6..8 (4 km, 8 km, 16 km tiles) covering s = 0..32 km around u = 2048 m so
        // TerrainPass renders continuous ocean across near, crossfade (14..16.1 km), and far bands.
        for (let ts = 0; ts < 6; ts++) {
          for (let tu = -1; tu <= 1; tu++) {
            pass.preloadTile(makeSeaTile(ringKey, 6, ts, tu, -2000));
          }
        }
        for (let ts = 0; ts < 4; ts++) {
          for (let tu = -1; tu <= 1; tu++) {
            pass.preloadTile(makeSeaTile(ringKey, 7, ts, tu, -2000));
          }
        }
        for (let ts = 0; ts < 3; ts++) {
          for (let tu = -1; tu <= 1; tu++) {
            pass.preloadTile(makeSeaTile(ringKey, 8, ts, tu, -2000));
          }
        }
        for (let ts = 0; ts < 2; ts++) {
          for (let tu = -1; tu <= 1; tu++) {
            pass.preloadTile(makeSeaTile(ringKey, 9, ts, tu, -2000));
          }
        }
        view.set({ ts0: 0, s: 100, u: 2048, h: 800, yaw: 0, pitch: -0.07, fovRad: 0.9 }, true);

        // Probe along vertical center strip spanning ~5..28 km ocean (rows 31..46).
        const coords: Array<[number, number]> = [];
        for (let py = 31; py <= 46; py++) coords.push([Math.floor(W / 2), py]);
        const pPromise = probe.samplePixels(coords);
        const img = await captureFrame(r);
        const samples = await pPromise;
        return { coords, samples, rgba: img.rgba };
      } finally {
        r.destroy();
      }
    };

    const m15Day = await runScenario({ suppressFlatWaterBeforeM: 14_000, sunVis: 1 });
    const m1Day = await runScenario({ suppressFlatWaterBeforeM: 0, sunVis: 1 });
    const m15Night = await runScenario({ suppressFlatWaterBeforeM: 14_000, sunVis: 0 });

    let checkedSuppressedFar = 0;
    let checkedBeyondFade = 0;
    let sumLumaM15 = 0;
    let sumLumaM1 = 0;
    let lumaCount = 0;
    let maxNightChannel = 0;

    for (let i = 0; i < m15Day.samples.length; i++) {
      const s = m15Day.samples[i];
      const coord = m15Day.coords[i];
      if (!s || !coord || !s.hit) continue;
      const [px, py] = coord;
      const idx = (py * W + px) * 4;
      const r15 = m15Day.rgba[idx] ?? 0;
      const g15 = m15Day.rgba[idx + 1] ?? 0;
      const b15 = m15Day.rgba[idx + 2] ?? 0;
      const r1 = m1Day.rgba[idx] ?? 0;
      const g1 = m1Day.rgba[idx + 1] ?? 0;
      const b1 = m1Day.rgba[idx + 2] ?? 0;
      const rN = m15Night.rgba[idx] ?? 0;
      const gN = m15Night.rgba[idx + 1] ?? 0;
      const bN = m15Night.rgba[idx + 2] ?? 0;

      if (s.ds >= 4_000 && s.ds <= 16_000) {
        checkedSuppressedFar++;
        // Suppressed seabed clamps at -10 m (well above HorizonSkirtPass -58..-146 m and never
        // plunging to raw -2000 m); allow grazing reversed-Z depth32float interpolation error on
        // SwiftShader across 4..16 km tiles (exact [-10.5, +0.5] clamping is checked straight-down
        // at 12 km in the next test).
        expect(s.drawnH).toBeGreaterThanOrEqual(-18);
        expect(s.drawnH).toBeLessThanOrEqual(2);
        // Must remain blue ocean (not brown sand/rock seabed fallback).
        expect(b15).toBeGreaterThan(r15);
      }
      if (s.ds > 16_200 && s.ds < 32_000) {
        checkedBeyondFade++;
        expect(Math.abs(s.drawnH)).toBeLessThan(4);
      }
      if (s.ds >= 10_000 && s.ds <= 22_000) {
        const l15 = 0.2126 * r15 + 0.7152 * g15 + 0.0722 * b15;
        const l1 = 0.2126 * r1 + 0.7152 * g1 + 0.0722 * b1;
        sumLumaM15 += l15;
        sumLumaM1 += l1;
        lumaCount++;
        maxNightChannel = Math.max(maxNightChannel, rN, gN, bN);
      }
    }

    expect(checkedSuppressedFar).toBeGreaterThanOrEqual(3);
    expect(checkedBeyondFade).toBeGreaterThanOrEqual(1);
    expect(lumaCount).toBeGreaterThanOrEqual(3);
    // Grazing Fresnel sky reflection brightens distant M1.5 ocean noticeably above dark diffuse M1 slate.
    expect(sumLumaM15 / lumaCount).toBeGreaterThan(sumLumaM1 / lumaCount + 12);
    // At night/eclipse (sunVis == 0), grazing reflection stays dark with zero daytime cyan glow.
    expect(maxNightChannel).toBeLessThan(35);
  }, 90_000);

  it('prevents brown seabed bleed at 12 km altitude and keeps near (< 1600 m) carved seabeds intact', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing(2 * Math.PI * 1e10);
    const ringKey = computeRingKey(ring);

    // 1. High-altitude (h = 12 km) straight-down view over -2000 m ocean with suppressBefore = 14 km:
    //    3D distance is >= 12 km >> 3600 m, so farFloorBlend == 1 clamps height to -10 m and keeps ocean blue.
    {
      const pass = new TerrainPass({
        initialQuality: 'low',
        detail: false,
        frustumCull: false,
        suppressFlatWaterBeforeM: 14_000,
      });
      const probe = new DepthProbePass();
      const view = new FakeView();
      const r = new Renderer({
        size: { width: W, height: H },
        flags: new Set([terrainFlag]),
        quality: 'low',
        passes: [
          { id: 'terrain', module: { default: () => pass, flag: terrainFlag } },
          { id: 'depth-probe', module: { default: () => probe } },
        ],
        view,
        input: null,
      });
      cleanups.push(() => r.destroy());
      try {
        await r.start();
        r.setRing(ring);
        await waitFor(
          () => r.stats.passes.includes('terrain') && r.stats.passes.includes('depth-probe'),
        );
        for (let ts = -1; ts <= 1; ts++) {
          for (let tu = -1; tu <= 1; tu++) {
            pass.preloadTile(makeSeaTile(ringKey, 7, ts, tu, -2000));
          }
        }
        view.set({ ts0: 0, s: 1000, u: 1000, h: 12_000, yaw: 0, pitch: -1.45, fovRad: 1.0 }, true);
        const cx = Math.floor(W / 2);
        const cy = Math.floor(H / 2);
        const pPromise = probe.samplePixels([[cx, cy]]);
        const img = await captureFrame(r);
        const [sample] = await pPromise;
        expect(sample?.hit).toBe(true);
        expect(sample?.drawnH ?? -9999).toBeGreaterThanOrEqual(-10.5);
        expect(sample?.drawnH ?? 9999).toBeLessThanOrEqual(0.5);
        const idx = (cy * W + cx) * 4;
        expect(img.rgba[idx + 2] ?? 0).toBeGreaterThan(img.rgba[idx] ?? 255);
      } finally {
        r.destroy();
      }
    }

    // 2. Near-field (dist < 1600 m) carved seabed (-40 m) with suppressBefore = 14 km stays unclamped
    //    at -40 m with coastal seabed fallback (preserving #413 and shallow refraction).
    {
      const pass = new TerrainPass({
        initialQuality: 'low',
        detail: false,
        frustumCull: false,
        suppressFlatWaterBeforeM: 14_000,
      });
      const probe = new DepthProbePass();
      const view = new FakeView();
      const r = new Renderer({
        size: { width: W, height: H },
        flags: new Set([terrainFlag]),
        quality: 'low',
        passes: [
          { id: 'terrain', module: { default: () => pass, flag: terrainFlag } },
          { id: 'depth-probe', module: { default: () => probe } },
        ],
        view,
        input: null,
      });
      cleanups.push(() => r.destroy());
      try {
        await r.start();
        r.setRing(ring);
        await waitFor(
          () => r.stats.passes.includes('terrain') && r.stats.passes.includes('depth-probe'),
        );
        for (let ts = 0; ts < 3; ts++) {
          pass.preloadTile(makeSeaTile(ringKey, 0, ts, 0, -40));
        }
        view.set({ ts0: 0, s: 16, u: 32, h: 20, yaw: 0, pitch: -0.9, fovRad: 1.0 }, true);
        const cx = Math.floor(W / 2);
        const cy = Math.floor(H * 0.65);
        const pPromise = probe.samplePixels([[cx, cy]]);
        const img = await captureFrame(r);
        const [sample] = await pPromise;
        expect(sample?.hit).toBe(true);
        expect(sample?.drawnH ?? 0).toBeCloseTo(-40, 0);
        const idx = (cy * W + cx) * 4;
        // Coastal sand seabed fallback has red >= blue (not ocean blue).
        expect(img.rgba[idx] ?? 0).toBeGreaterThanOrEqual(img.rgba[idx + 2] ?? 255);
      } finally {
        r.destroy();
      }
    }
  }, 90_000);

  it('gives mid-distance shallow bays grazing depth clearance and tints far forested terrain with province canopy continuity', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing(2 * Math.PI * 1e10);
    const rk = computeRingKey(ring);

    // 1. Shallow bay (-0.05 m) viewed at mid-far range (~2,800 m) with WaterPass suppression:
    //    `bayClearanceM` sinks submerged corners cleanly below h = 0 (~ -1.4 m) to prevent grazing
    //    striping, with >4x margin above SwiftShader's f32 depth-interpolation rounding (~0.25 m).
    {
      const pass = new TerrainPass({
        initialQuality: 'high',
        detail: false,
        frustumCull: false,
        suppressFlatWaterBeforeM: 14_000,
      });
      const probe = new DepthProbePass();
      const view = new FakeView();
      const r = new Renderer({
        size: { width: W, height: H },
        flags: new Set([terrainFlag]),
        quality: 'high',
        passes: [
          { id: 'terrain', module: { default: () => pass, flag: terrainFlag } },
          { id: 'depth-probe', module: { default: () => probe } },
        ],
        view,
        input: null,
      });
      cleanups.push(() => r.destroy());
      try {
        await r.start();
        r.setRing(ring);
        await waitFor(
          () => r.stats.passes.includes('terrain') && r.stats.passes.includes('depth-probe'),
        );
        for (let ts = 0; ts < 5; ts++) {
          for (let tu = -1; tu <= 1; tu++) {
            pass.preloadTile(makeSeaTile(rk, 4, ts, tu, -0.05));
          }
        }
        view.set({ ts0: 0, s: 10, u: 0, h: 40, yaw: 0, pitch: -0.01, fovRad: 0.5 }, true);
        const cx = Math.floor(W / 2);
        const cy = Math.floor(H / 2);
        const pPromise = probe.samplePixels([[cx, cy]]);
        await captureFrame(r);
        const [sample] = await pPromise;
        expect(sample?.hit).toBe(true);
        expect(sample?.ds ?? 0).toBeGreaterThan(1500);
        expect(sample?.drawnH ?? 0).toBeLessThanOrEqual(-0.8);
      } finally {
        r.destroy();
      }
    }

    // 2. Distant bloom-downs forested terrain (~1,200 m, materialId=2, h=60 m) blends
    //    crimson-dome/orchid-spire canopy continuity while close-up (< 200 m) stays green turf.
    {
      const makeGrassTile = (level: number, ts: number, tu: number): TileData => {
        const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
        heights.fill(60);
        const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
        material.fill(2); // grass / forest floor
        return { ringKey: rk, key: { level, ts, tu }, heights, material, minH: 60, maxH: 60 };
      };
      const pass = new TerrainPass({
        initialQuality: 'high',
        surfaces: true,
        surfaceAutoStream: false,
        surfaceOptions: { province: 'bloom-downs' },
        frustumCull: false,
      });
      const view = new FakeView();
      const r = new Renderer({
        size: { width: W, height: H },
        flags: new Set([terrainFlag]),
        quality: 'high',
        passes: [{ id: 'terrain', module: { default: () => pass, flag: terrainFlag } }],
        view,
        input: null,
      });
      cleanups.push(() => r.destroy());
      try {
        await r.start();
        r.setRing(ring);
        await waitFor(() => r.stats.passes.includes('terrain'));
        // Wait for lazy async `terrain.surfaces*` pipelines started when `surfaces: true` (#6555).
        await pass.waitForPendingPipelines();
        for (let ts = 0; ts < 4; ts++) {
          for (let tu = -2; tu <= 2; tu++) {
            pass.preloadTile(makeGrassTile(4, ts, tu));
          }
        }
        // Close-up downward view (~70 m distance): canopy blanket inactive -> green turf dominates.
        view.set({ ts0: 0, s: 100, u: 100, h: 120, yaw: 0, pitch: -1.1, fovRad: 1.0 }, true);
        const nearImg = await captureFrame(r);
        // Flying view looking ~1,300 m ahead across the forested plain: crimson-plum canopy shifts R/G ratio upward.
        view.set({ ts0: 0, s: 100, u: 100, h: 220, yaw: 0, pitch: -0.14, fovRad: 1.0 }, true);
        const farImg = await captureFrame(r);

        const sampleRatio = (rgba: Uint8Array, yFrac: number): number => {
          let sumR = 0;
          let sumG = 0;
          const y = Math.floor(H * yFrac);
          for (let x = Math.floor(W * 0.25); x < Math.floor(W * 0.75); x += 4) {
            const i = (y * W + x) * 4;
            sumR += rgba[i] ?? 0;
            sumG += rgba[i + 1] ?? 0;
          }
          return sumR / Math.max(1, sumG);
        };
        const nearRG = sampleRatio(nearImg.rgba, 0.55);
        const farRG = sampleRatio(farImg.rgba, 0.54);
        expect(farRG).toBeGreaterThan(nearRG + 0.18);
      } finally {
        r.destroy();
      }
    }
  }, 90_000);
});
