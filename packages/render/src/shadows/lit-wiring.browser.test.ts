// Verifies that TerrainPass (@group(1)), GroundCoverPass (@group(1)), and TreePass (@group(2))
// bind the live device-shared ShadowResources from #156 (shadowAtWgsl) instead of the neutral stub.
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import type { PassEntry } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { buildGroundCoverShaderWgsl } from '../groundcover/pass.ts';
import { buildTerrainShaderWgsl, TerrainPass } from '../terrain/pass.ts';
import { generateSyntheticTile, syntheticHeightAt } from '../terrain/synthetic.ts';
import { buildTreeImpostorShaderWgsl, buildTreeMeshShaderWgsl } from '../trees/pass.ts';
import { HF_SHADOW_FORMAT, SHADOW_UNIFORM_OFFSETS } from './layout.ts';
import { ShadowsPass } from './pass.ts';
import { ShadowResources } from './resources.ts';

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function waitFor(cond: () => boolean, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for renderer condition');
    await new Promise((res) => setTimeout(res, 10));
  }
}

describe('live ShadowResources hook wiring (WebGPU)', () => {
  it('binds live shadowAtWgsl at group 1 for terrain/groundcover and group 2 for trees', () => {
    expect(buildTerrainShaderWgsl()).toContain('@group(1) @binding(0) var<uniform> shadowU:');
    expect(buildGroundCoverShaderWgsl()).toContain('@group(1) @binding(0) var<uniform> shadowU:');
    expect(buildTreeMeshShaderWgsl()).toContain('@group(2) @binding(0) var<uniform> shadowU:');
    expect(buildTreeImpostorShaderWgsl()).toContain('@group(2) @binding(0) var<uniform> shadowU:');
  });

  it('darkens sunlit terrain when ShadowResources supplies an occluding cloud shadow and restores on clear', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const groundH = syntheticHeightAt(ring, 0, 12, 0);
    const cam = { ts0: 0, s: 12, u: 0, h: groundH + 25, yaw: 0.25, pitch: -0.35, fovRad: 1.2 };

    let device: GPUDevice | null = null;
    let darkTex: GPUTexture | null = null;
    const terrain = new TerrainPass({ initialQuality: 'low' });
    const passes: PassEntry[] = [{ id: 'terrain', module: { default: () => terrain } }];
    const view = new FakeView();
    view.set(cam, true);
    const r = new Renderer({
      size: { width: 128, height: 72 },
      flags: new Set(),
      quality: 'low',
      passes,
      view,
      input: null,
      onDevice: (gpu) => {
        device = gpu.device;
      },
    });
    try {
      await r.start();
      r.setRing(ring);
      await waitFor(() => r.stats.passes.length === 1);
      for (let ts = -1; ts <= 2; ts++) {
        for (let tu = -2; tu <= 2; tu++) {
          terrain.preloadTile(generateSyntheticTile(ring, rk, { level: 0, ts, tu }));
        }
      }

      // Prime TerrainPass specialized async pipeline compilation before capturing baseline
      // so frame 1 and the restored frame render through the identical compiled pipeline (#3014).
      await captureFrame(r);
      await terrain.waitForPendingPipelines();
      const lit = (await captureFrame(r)).rgba;
      expect(terrain.stats.drawnTiles).toBeGreaterThan(0);

      if (!device) throw new Error('device unavailable');
      const gpuDevice = device as GPUDevice;
      darkTex = gpuDevice.createTexture({
        label: 'test black cloud shadow',
        size: { width: 1, height: 1 },
        format: 'r8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      gpuDevice.queue.writeTexture(
        { texture: darkTex },
        new Uint8Array([0, 0, 0, 255]),
        {},
        [1, 1, 1],
      );

      const shadows = ShadowResources.for(gpuDevice);
      shadows.setCloudShadow(darkTex.createView());
      const shadowed = (await captureFrame(r)).rgba;

      shadows.setCloudShadow(null);
      const restored = (await captureFrame(r)).rgba;

      let litSum = 0;
      let shadowedSum = 0;
      let restoredDiffs = 0;
      for (let i = 0; i < lit.length; i += 4) {
        litSum += (lit[i] ?? 0) + (lit[i + 1] ?? 0) + (lit[i + 2] ?? 0);
        shadowedSum += (shadowed[i] ?? 0) + (shadowed[i + 1] ?? 0) + (shadowed[i + 2] ?? 0);
        if (
          lit[i] !== restored[i] ||
          lit[i + 1] !== restored[i + 1] ||
          lit[i + 2] !== restored[i + 2]
        ) {
          restoredDiffs++;
        }
      }
      expect(litSum).toBeGreaterThan(0);
      expect(shadowedSum).toBeLessThan(litSum * 0.85);
      expect(restoredDiffs).toBe(0);
    } finally {
      if (device) ShadowResources.for(device).setCloudShadow(null);
      darkTex?.destroy();
      r.destroy();
    }
  }, 120_000);

  it('keeps shared ShadowResources alive and unshadowed for surviving lit passes when ShadowsPass is destroyed', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const groundH = syntheticHeightAt(ring, 0, 12, 0);
    const cam = { ts0: 0, s: 12, u: 0, h: groundH + 25, yaw: 0.25, pitch: -0.35, fovRad: 1.2 };

    let device: GPUDevice | null = null;
    let hfTex: GPUTexture | null = null;
    let shared: ShadowResources | null = null;
    const terrain = new TerrainPass({ initialQuality: 'low' });
    const shadowsPass = new ShadowsPass();
    const view = new FakeView();
    view.set(cam, true);
    const r = new Renderer({
      size: { width: 128, height: 72 },
      flags: new Set(),
      quality: 'low',
      passes: [{ id: 'terrain', module: { default: () => terrain } }],
      view,
      input: null,
      onDevice: (gpu) => {
        device = gpu.device;
      },
    });
    try {
      await r.start();
      r.setRing(ring);
      await waitFor(() => r.stats.passes.length === 1);
      for (let ts = -1; ts <= 2; ts++) {
        for (let tu = -2; tu <= 2; tu++) {
          terrain.preloadTile(generateSyntheticTile(ring, rk, { level: 0, ts, tu }));
        }
      }

      // Prime TerrainPass specialized async pipeline compilation before capturing baseline
      // so frame 1 and afterDestroy render through the identical compiled pipeline (#3014).
      await captureFrame(r);
      await terrain.waitForPendingPipelines();
      const baseline = (await captureFrame(r)).rgba;
      if (!device) throw new Error('device unavailable');
      const gpuDevice = device as GPUDevice;
      shared = ShadowResources.for(gpuDevice);
      await shadowsPass.init(gpuDevice, ring);
      expect(shadowsPass.resources).toBe(shared);

      hfTex = gpuDevice.createTexture({
        label: 'test transient hf shadow',
        size: { width: 1, height: 1, depthOrArrayLayers: 1 },
        format: HF_SHADOW_FORMAT,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      shared.setHfShadow(hfTex.createView({ dimension: '2d-array' }));
      shared.uniformData[SHADOW_UNIFORM_OFFSETS.hfInfo] = 1;
      shared.markDirty();
      shared.flush();

      // Simulate removing a failing ShadowsPass and tearing down its producer texture.
      hfTex.destroy();
      hfTex = null;
      shadowsPass.destroy();
      expect(shared.destroyed).toBe(false);

      gpuDevice.pushErrorScope('validation');
      const afterDestroy = (await captureFrame(r)).rgba;
      await gpuDevice.queue.onSubmittedWorkDone();
      const validationErr = await gpuDevice.popErrorScope();
      expect(validationErr).toBeNull();
      expect(afterDestroy).toEqual(baseline);
    } finally {
      shadowsPass.destroy();
      hfTex?.destroy();
      r.destroy();
    }
    expect(shared?.destroyed).toBe(true);
  }, 120_000);
});
