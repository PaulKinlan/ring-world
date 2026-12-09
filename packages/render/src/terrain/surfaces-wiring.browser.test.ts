// Verifies live `@group(3)` terrain-material.wgsl wiring on TerrainPass (reserving `@group(2)`
// for AmbientResources #158) and flag-gated activation via `?flags=surfaces` (#161, #152).
import { provinceStyles } from '@arcward/content';
import { PASS_ORDER } from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses, type PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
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
    const all = discoverPasses();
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
});
