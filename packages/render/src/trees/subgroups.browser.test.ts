// Real WebGPU parity test for TreePass subgroup wave-aggregated bucket compaction (#5376):
// renders a dense mixed-species forest spanning Band 0 (opaque/fade), Band 1 (simple), and
// Band 2 (impostors) with `cullSubgroups: false` vs `cullSubgroups: true` and asserts identical
// compacted counts, 0% pixel difference, and zero GPU validation errors.
import { PLANT_FIELD, PLANT_INSTANCE_FLOATS, PLANT_TILE_LEVEL } from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { deviceHasSubgroups } from '../device/subgroups.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { TreePass, flag as treesFlag } from './pass.ts';
import { generateSyntheticTreeMesh } from './synthetic.ts';

const W = 512;
const H = 288;

async function waitFor(pred: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out waiting for Renderer');
    await new Promise((res) => setTimeout(res, 2));
  }
}

function makeMixedForestInstances(ringKey: string) {
  const totalInstances = 80;
  const instances = new Float32Array(totalInstances * PLANT_INSTANCE_FLOATS);
  for (let i = 0; i < totalInstances; i++) {
    const o = i * PLANT_INSTANCE_FLOATS;
    const isFar = i >= 48;
    instances[o + PLANT_FIELD.ds] = isFar ? 480 + (i - 48) * 18 : 28 + (i % 12) * 14;
    instances[o + PLANT_FIELD.du] = -48 + (i % 11) * 9;
    instances[o + PLANT_FIELD.h] = 0;
    instances[o + PLANT_FIELD.scale] = 0.7 + (i % 4) * 0.15;
    instances[o + PLANT_FIELD.species] = i % 3;
    instances[o + PLANT_FIELD.variant] = i % 2;
    instances[o + PLANT_FIELD.yaw] = i * 0.55;
    instances[o + PLANT_FIELD.tint] = ((i * 7) % 10) * 0.1;
  }
  return {
    key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
    ringKey,
    count: totalInstances,
    instances,
  };
}

describe('TreePass subgroup compaction GPU parity (Chromium)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  async function renderVariant(isSw: boolean, cullSubgroups: boolean) {
    const gpuErrors: string[] = [];
    const ring = { ...debugRing(), radiusM: 1_000_000, circumferenceM: 40_960, widthM: 8_192 };
    const rk = computeRingKey(ring);
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 12, yaw: 0, pitch: -0.05, fovRad: 1.15 }, true);

    const trees = new TreePass({
      pool: null,
      ringKey: rk,
      initialQuality: 'low',
      windStrength: 0,
      bakeViewsPerFrame: 48,
      frustumCull: true,
      hizCull: false,
      cullSubgroups,
    });

    const renderer = new Renderer({
      size: { width: W, height: H },
      readable: true,
      flags: new Set([treesFlag]),
      quality: 'low',
      view,
      input: null,
      passes: [{ id: 'trees', module: { default: () => trees, flag: treesFlag } }],
      onFatal: (msg) => gpuErrors.push(msg),
    });
    cleanups.push(() => renderer.destroy());

    await renderer.start();
    const device = renderer.device;
    expect(device).not.toBeNull();
    if (!device) {
      throw new Error('GPUDevice missing');
    }
    device.pushErrorScope('validation');

    renderer.setRing(ring);
    await waitFor(() => renderer.stats.passes.includes('trees'));
    await trees.waitForPendingPipelines();

    for (let s = 0; s < 3; s++) {
      for (let v = 0; v < 2; v++) {
        expect(trees.preloadMesh(generateSyntheticTreeMesh(ring.seed, s, v))).toBe(true);
      }
    }
    expect(trees.preloadTile(makeMixedForestInstances(rk))).toBe(true);

    for (let f = 0; f < 4; f++) {
      await captureFrame(renderer);
    }
    const shot = await captureFrame(renderer);
    const counts = await trees.readVisibleCounts();
    const gpuErr = await device.popErrorScope();
    return {
      isSw,
      hasSubgroups: deviceHasSubgroups(device),
      cullUsingSubgroups: trees.cullUsingSubgroups,
      counts,
      rgba: shot.rgba,
      gpuErr,
      gpuErrors,
    };
  }

  it('produces identical compacted counts and pixel output on Metal 3 subgroups vs scalar fallback', async (t) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return t.skip();
    const isSw = await isSoftwareWebGpuAdapter(adapter);

    const baseline = await renderVariant(isSw, false);
    const subgrouped = await renderVariant(isSw, true);

    expect(baseline.gpuErr).toBeNull();
    expect(baseline.gpuErrors).toEqual([]);
    expect(subgrouped.gpuErr).toBeNull();
    expect(subgrouped.gpuErrors).toEqual([]);

    expect(baseline.cullUsingSubgroups).toBe(false);
    expect(subgrouped.cullUsingSubgroups).toBe(subgrouped.hasSubgroups);
    expect(baseline.counts).not.toBeNull();
    expect(subgrouped.counts).toEqual(baseline.counts);
    expect(subgrouped.counts?.total).toBeGreaterThan(20);

    const totalPixels = W * H;
    let diffPixels = 0;
    for (let i = 0; i < totalPixels; i++) {
      const p = i * 4;
      const dr = Math.abs((baseline.rgba[p] ?? 0) - (subgrouped.rgba[p] ?? 0));
      const dg = Math.abs((baseline.rgba[p + 1] ?? 0) - (subgrouped.rgba[p + 1] ?? 0));
      const db = Math.abs((baseline.rgba[p + 2] ?? 0) - (subgrouped.rgba[p + 2] ?? 0));
      if (dr > 1 || dg > 1 || db > 1) diffPixels++;
    }
    const diffPct = (diffPixels / totalPixels) * 100;
    console.info(
      `[trees-subgroups] sw=${subgrouped.isSw} sg=${subgrouped.cullUsingSubgroups} total=${subgrouped.counts?.total} diffPct=${diffPct.toFixed(4)}%`,
    );
    expect(diffPct).toBe(0);
  }, 60_000);
});
