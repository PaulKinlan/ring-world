// WebGPU integration test for TerrainPass + amortized toroidal material clipmap (#5376, #4722).
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { generateSyntheticTile, syntheticHeightAt } from '../terrain/synthetic.ts';

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function waitFor(cond: () => boolean, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for terrain pass init');
    await new Promise((res) => setTimeout(res, 10));
  }
}

function measureDiffRatio(
  a: Uint8Array,
  b: Uint8Array,
  channelTol = 26,
): { diffRatio: number; meanAbsDiff: number } {
  let diffPx = 0;
  let sumAbs = 0;
  const pxCount = a.length / 4;
  for (let i = 0; i < a.length; i += 4) {
    const dr = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    const dg = Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0));
    const db = Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
    sumAbs += (dr + dg + db) / 3;
    if (dr > channelTol || dg > channelTol || db > channelTol) diffPx++;
  }
  return {
    diffRatio: pxCount > 0 ? diffPx / pxCount : 0,
    meanAbsDiff: pxCount > 0 ? sumAbs / pxCount : 0,
  };
}

function hasAnyLitPixel(rgba: Uint8Array): boolean {
  for (let i = 0; i < rgba.length; i += 4) {
    if ((rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0) > 12) return true;
  }
  return false;
}

describe('TerrainPass toroidal material clipmap integration (WebGPU, Prototype #1 Slice 1B)', () => {
  it('keeps default materialClipmap=false inert, bakes amortized <=8 blocks/frame when enabled, hits 0 stationary work, and preserves parity', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const groundH = syntheticHeightAt(ring, 0, 32, 0);
    const cam = { ts0: 0, s: 32, u: 0, h: groundH + 28, yaw: 0.18, pitch: -0.42, fovRad: 1.15 };

    const seedAllLevels = (pass: TerrainPass): void => {
      for (let level = 0; level <= 3; level++) {
        const edge = 64 * (1 << level);
        const nAround = Math.round(ring.circumferenceM / edge);
        for (let ds = -4; ds <= 4; ds++) {
          const ts = ((ds % nAround) + nAround) % nAround;
          for (let tu = -4; tu <= 4; tu++) {
            pass.preloadTile(generateSyntheticTile(ring, rk, { level, ts, tu }));
          }
        }
      }
    };

    const runScenario = async (clipmapOn: boolean, warmupFrames: number) => {
      const terrain = new TerrainPass({
        ringKey: rk,
        initialQuality: 'low',
        surfaces: true,
        surfaceAutoStream: false,
        materialClipmap: clipmapOn,
        clipmapBlocksPerFrame: 8,
      });
      const view = new FakeView();
      view.set(cam, true);
      let gpuDevice: GPUDevice | null = null;
      const renderer = new Renderer({
        size: { width: 160, height: 96 },
        flags: new Set(),
        quality: 'low',
        passes: [{ id: 'terrain', module: { default: () => terrain } }],
        view,
        input: null,
        onDevice: (gpu) => {
          gpuDevice = gpu.device;
        },
      });
      try {
        await renderer.start();
        renderer.setRing(ring);
        await waitFor(() => renderer.stats.passes.includes('terrain'));
        const dev = gpuDevice as GPUDevice | null;
        if (!dev) throw new Error('missing device');
        dev.pushErrorScope('validation');
        seedAllLevels(terrain);

        let shot = (await captureFrame(renderer)).rgba.slice();
        expect(terrain.stats.drawnTiles).toBeGreaterThan(0);
        for (let f = 1; f < warmupFrames; f++) {
          await terrain.waitForPendingPipelines();
          shot = (await captureFrame(renderer)).rgba.slice();
        }
        const stats = terrain.clipmapStats;
        const err = await dev.popErrorScope();
        expect(err?.message ?? null).toBeNull();
        return { rgba: shot, stats, terrain, renderer, dev };
      } catch (e) {
        renderer.destroy();
        throw e;
      }
    };

    // 1. Default materialClipmap=false allocates zero clipmap resources
    const baseline = await runScenario(false, 4);
    expect(baseline.stats).toBeNull();
    expect(baseline.terrain.materialClipmapEnabled).toBe(false);
    expect(hasAnyLitPixel(baseline.rgba)).toBe(true);
    baseline.renderer.destroy();

    // 2. materialClipmap=true converges amortized <=8 blocks/frame, hits stationary 0 work, and holds visual parity
    const clip = await runScenario(true, 45);
    expect(clip.terrain.materialClipmapEnabled).toBe(true);
    expect(clip.stats).not.toBeNull();
    expect(clip.stats?.totalBlocksBaked ?? 0).toBeGreaterThan(0);
    expect(clip.stats?.lastFrameBlocksBaked ?? 99).toBeLessThanOrEqual(8);
    expect(clip.stats?.stationarySkips ?? 0).toBeGreaterThan(0);
    expect(hasAnyLitPixel(clip.rgba)).toBe(true);

    const diff = measureDiffRatio(baseline.rgba, clip.rgba);
    expect(diff.meanAbsDiff).toBeLessThan(12);
    expect(diff.diffRatio).toBeLessThan(0.08);

    // 3. Runtime toggle off -> on still validates cleanly with 0 GPU errors
    clip.dev.pushErrorScope('validation');
    clip.terrain.setMaterialClipmap(false);
    await captureFrame(clip.renderer);
    clip.terrain.setMaterialClipmap(true);
    await clip.terrain.waitForPendingPipelines();
    const toggleShot = await captureFrame(clip.renderer);
    expect(hasAnyLitPixel(toggleShot.rgba)).toBe(true);
    const toggleErr = await clip.dev.popErrorScope();
    expect(toggleErr?.message ?? null).toBeNull();
    clip.renderer.destroy();
  });
});
