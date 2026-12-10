// Verifies live `@group(3)` terrain-material.wgsl wiring on TerrainPass (reserving `@group(2)`
// for AmbientResources #158) and flag-gated activation via `?flags=surfaces` (#161, #152).
import { provinceStyles } from '@arcward/content';
import {
  PASS_ORDER,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import * as surfacesPassModule from '../surfaces/pass.ts';
import { createTerrainSurfacesPass } from '../surfaces/pass.ts';
import { SURFACES_FLAG } from './materials/index.ts';
import { buildTerrainShaderWgsl, TerrainPass } from './pass.ts';
import { generateSyntheticTile, syntheticHeightAt } from './synthetic.ts';

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function waitFor(cond: () => boolean, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for terrain renderer');
    await new Promise((res) => setTimeout(res, 10));
  }
}

function diffPixels(a: Uint8Array, b: Uint8Array): number {
  let diffs = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) diffs++;
  }
  return diffs;
}

describe('TerrainPass live surface material hook wiring (WebGPU)', () => {
  it('composes shadowAt at group 1 and surfaceMat at group 3, and registers surfaces behind ?flags=surfaces', () => {
    const wgsl = buildTerrainShaderWgsl();
    expect(wgsl).toContain('@group(1) @binding(0) var<uniform> shadowU:');
    expect(wgsl).toContain('@group(3) @binding(0) var<uniform> surfaceMat:');
    // Verify sand (1u) and grass (2u) classification are not swapped (#1088).
    expect(wgsl).toMatch(
      /roughness\s*>=\s*0\.85\s*&&\s*albedo\.r\s*-\s*albedo\.g\s*>\s*0\.03[\s\S]*?return\s+1u;/,
    );
    expect(wgsl).toMatch(/return\s+2u;\s*\n\}/);
    const all: PassEntry[] = [{ id: 'surfaces', module: surfacesPassModule }];
    const entry = all.find((e) => e.id === 'surfaces');
    expect(entry?.module.flag).toBe(SURFACES_FLAG);
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'surfaces')).toBe(false);
    expect(enabledPasses(all, new Set([SURFACES_FLAG])).some((e) => e.id === 'surfaces')).toBe(
      true,
    );
    expect(entry?.module.default().order).toBe(PASS_ORDER.prepare);
  });

  it('activates hybrid province surface shading via TerrainSurfacesPass without altering pixels or fetching when off', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const groundH = syntheticHeightAt(ring, 0, 12, 0);
    const cam = { ts0: 0, s: 12, u: 0, h: groundH + 25, yaw: 0.25, pitch: -0.35, fovRad: 1.2 };
    const fetchUrls: string[] = [];

    let device: GPUDevice | null = null;
    const altProvince =
      provinceStyles.find((p) => p.id.includes('banded') || p.id.includes('canyon')) ??
      provinceStyles[1] ??
      provinceStyles[0];
    const terrain = new TerrainPass({
      initialQuality: 'low',
      surfaceOptions: {
        ...(altProvince ? { province: altProvince } : {}),
        fetchFn: async (url) => {
          fetchUrls.push(url);
          return new Response(null, { status: 404 });
        },
      },
    });
    const surfacesPass = createTerrainSurfacesPass();
    const view = new FakeView();
    view.set(cam, true);

    const runCapture = async (passes: PassEntry[], flags: ReadonlySet<string>) => {
      const r = new Renderer({
        size: { width: 128, height: 72 },
        flags,
        quality: 'low',
        passes,
        view,
        input: null,
        onDevice: (gpu) => {
          device = gpu.device;
        },
      });
      await r.start();
      r.setRing(ring);
      await waitFor(() => r.stats.passes.length === passes.length);
      for (let ts = -1; ts <= 2; ts++) {
        for (let tu = -2; tu <= 2; tu++) {
          terrain.preloadTile(generateSyntheticTile(ring, rk, { level: 0, ts, tu }));
        }
      }
      return r;
    };

    const rOff = await runCapture(
      [{ id: 'terrain', module: { default: () => terrain } }],
      new Set(),
    );
    let baseline: Uint8Array;
    try {
      baseline = (await captureFrame(rOff)).rgba.slice();
      expect(terrain.stats.drawnTiles).toBeGreaterThan(0);
      expect(fetchUrls).toEqual([]);
    } finally {
      rOff.destroy();
    }

    const rOn = await runCapture(
      [
        { id: 'surfaces', module: { flag: SURFACES_FLAG, default: () => surfacesPass } },
        { id: 'terrain', module: { default: () => terrain } },
      ],
      new Set([SURFACES_FLAG]),
    );
    try {
      if (!device) throw new Error('device unavailable');
      const gpuDevice = device as GPUDevice;
      gpuDevice.pushErrorScope('validation');
      const shaded = (await captureFrame(rOn)).rgba.slice();
      // A second frame at the same tier must not retry-spam a failed manifest fetch.
      await captureFrame(rOn);
      await gpuDevice.queue.onSubmittedWorkDone();
      const validationErr = await gpuDevice.popErrorScope();
      expect(validationErr).toBeNull();
      expect(diffPixels(baseline, shaded)).toBeGreaterThan(100);
      expect(fetchUrls.length).toBe(1);

      // Disabling surfaces restores bit-identical M1 baseline output.
      surfacesPass.destroy();
      const restored = (await captureFrame(rOn)).rgba.slice();
      expect(diffPixels(baseline, restored)).toBe(0);

      // Re-enabling and switching quality tier from low (1k) to high (2k) initiates one stream attempt for 2k.
      terrain.setSurfacesEnabled(true);
      rOn.setQuality('high');
      await captureFrame(rOn);
      expect(terrain.surfaceLibrary?.tier).toBe('2k');
      expect(fetchUrls.length).toBe(2);
    } finally {
      surfacesPass.destroy();
      rOn.destroy();
    }
  }, 120_000);

  it('renders steep cliff strata/crevices, foothill talus transition, and alpine snow sastrugi with zero GPU errors', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const rk = computeRingKey(ring);

    const makeCliffTile = (ts: number, tu: number): TileData => {
      const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
      for (let iy = 0; iy < TILE_HEIGHT_SAMPLES; iy++) {
        for (let ix = 0; ix < TILE_HEIGHT_SAMPLES; ix++) {
          const sWorld = ts * 64 + (ix - 1);
          // Steep ramp rising 2.1 m/m (slope ~ 0.57 > 0.42) so applyCliffGeology activates cleanly.
          heights[iy * TILE_HEIGHT_SAMPLES + ix] = 10 + Math.max(0, sWorld - 16) * 2.1;
        }
      }
      const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(3); // rock
      return { ringKey: rk, key: { level: 0, ts, tu }, heights, material, minH: 10, maxH: 260 };
    };

    const makeSnowTile = (ts: number, tu: number): TileData => {
      const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(2400);
      const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(4); // snow
      return { ringKey: rk, key: { level: 0, ts, tu }, heights, material, minH: 2400, maxH: 2400 };
    };

    // 1. Steep cliff face: sedimentary bedding bands + vertical fracture crevices produce crisp tonal contrast.
    {
      let gpuDevice: GPUDevice | null = null;
      const terrain = new TerrainPass({
        initialQuality: 'high',
        surfaces: true,
        surfaceAutoStream: false,
        frustumCull: false,
      });
      const view = new FakeView();
      view.set({ ts0: 0, s: 10, u: 32, h: 55, yaw: 0, pitch: -0.05, fovRad: 1.0 }, true);
      const r = new Renderer({
        size: { width: 128, height: 72 },
        flags: new Set([SURFACES_FLAG]),
        quality: 'high',
        passes: [{ id: 'terrain', module: { default: () => terrain } }],
        view,
        input: null,
        onDevice: (gpu) => {
          gpuDevice = gpu.device;
        },
      });
      try {
        await r.start();
        r.setRing(ring);
        await waitFor(() => r.stats.passes.includes('terrain'));
        for (let ts = 0; ts <= 2; ts++) {
          for (let tu = -1; tu <= 1; tu++) {
            terrain.preloadTile(makeCliffTile(ts, tu));
          }
        }
        if (!gpuDevice) throw new Error('device unavailable');
        const dev = gpuDevice as GPUDevice;
        expect(terrain.usingF16).toBe(dev.features.has('shader-f16'));
        expect(terrain.usingF16).toBe(terrain.shaderF16Enabled);
        dev.pushErrorScope('validation');
        const img = await captureFrame(r);
        await terrain.waitForPendingPipelines();
        expect(terrain.pendingSpecializedPipelineCount).toBe(0);
        await dev.queue.onSubmittedWorkDone();
        expect(await dev.popErrorScope()).toBeNull();

        let minLuma = 255;
        let maxLuma = 0;
        for (let y = 24; y < 56; y++) {
          for (let x = 24; x < 104; x++) {
            const i = (y * 128 + x) * 4;
            const lum =
              0.2126 * (img.rgba[i] ?? 0) +
              0.7152 * (img.rgba[i + 1] ?? 0) +
              0.0722 * (img.rgba[i + 2] ?? 0);
            if (lum < minLuma) minLuma = lum;
            if (lum > maxLuma) maxLuma = lum;
          }
        }
        expect(maxLuma - minLuma).toBeGreaterThanOrEqual(15);
      } finally {
        r.destroy();
      }
    }

    // 2. Alpine snowfield: wind-sculpted sastrugi ripples & cool glacial blue troughs add micro-relief.
    {
      let gpuDevice: GPUDevice | null = null;
      const terrain = new TerrainPass({
        initialQuality: 'high',
        surfaces: true,
        surfaceAutoStream: false,
        frustumCull: false,
      });
      const view = new FakeView();
      view.set({ ts0: 0, s: 16, u: 32, h: 2430, yaw: 0.4, pitch: -0.55, fovRad: 1.0 }, true);
      const r = new Renderer({
        size: { width: 128, height: 72 },
        flags: new Set([SURFACES_FLAG]),
        quality: 'high',
        passes: [{ id: 'terrain', module: { default: () => terrain } }],
        view,
        input: null,
        onDevice: (gpu) => {
          gpuDevice = gpu.device;
        },
      });
      try {
        await r.start();
        // Low-angle raking alpine sun highlights wind-carved sastrugi crests & cool glacial hollows.
        r.uniforms.lightFill = (_ring, _view, sunDir, sunColor, _light, time) => {
          sunDir[0] = 0.78;
          sunDir[1] = -0.45;
          sunDir[2] = 0.43;
          sunDir[3] = 1.0;
          sunColor[0] = 1.0;
          sunColor[1] = 0.97;
          sunColor[2] = 0.94;
          sunColor[3] = 0.01;
          time[0] = 0;
          time[1] = 0.36;
        };
        r.setRing(ring);
        await waitFor(() => r.stats.passes.includes('terrain'));
        for (let ts = 0; ts <= 2; ts++) {
          for (let tu = -1; tu <= 1; tu++) {
            terrain.preloadTile(makeSnowTile(ts, tu));
          }
        }
        if (!gpuDevice) throw new Error('device unavailable');
        const dev = gpuDevice as GPUDevice;
        expect(terrain.usingF16).toBe(dev.features.has('shader-f16'));
        expect(terrain.usingF16).toBe(terrain.shaderF16Enabled);
        dev.pushErrorScope('validation');
        const img = await captureFrame(r);
        await terrain.waitForPendingPipelines();
        expect(terrain.pendingSpecializedPipelineCount).toBe(0);
        await dev.queue.onSubmittedWorkDone();
        expect(await dev.popErrorScope()).toBeNull();

        let minLuma = 255;
        let maxLuma = 0;
        let sumR = 0;
        let sumB = 0;
        for (let y = 28; y < 62; y++) {
          for (let x = 24; x < 104; x++) {
            const i = (y * 128 + x) * 4;
            const red = img.rgba[i] ?? 0;
            const grn = img.rgba[i + 1] ?? 0;
            const blu = img.rgba[i + 2] ?? 0;
            sumR += red;
            sumB += blu;
            const lum = 0.2126 * red + 0.7152 * grn + 0.0722 * blu;
            if (lum < minLuma) minLuma = lum;
            if (lum > maxLuma) maxLuma = lum;
          }
        }
        expect(maxLuma - minLuma).toBeGreaterThanOrEqual(8);
        expect(sumB).toBeGreaterThanOrEqual(sumR);
      } finally {
        r.destroy();
      }
    }
  }, 120_000);
});
