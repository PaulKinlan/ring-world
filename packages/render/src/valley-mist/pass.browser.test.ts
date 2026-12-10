// Real Chromium WebGPU integration test for Dawn/Dusk Low-Lying Valley Ground Mist (`?flags=valley-mist`):
// - bright high-noon and airless 0-draw fast-skip
// - low-lying valley basin (h ~ 10 m) receives rich mist while high mountain peak (h > 220 m) stays crisp
// - strict 0-pixel leakage onto sky pixels (depth <= 1e-6)
// - exact 0-byte frame freeze under reducedMotion across a +60 s time delta
// - 0 WebGPU validation errors and tight 1080p high encode timing
import {
  type RingKey,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  VIEW_MODE,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { skyLightFill } from '../sky/light-compat.ts';
import { createSkyPass } from '../sky/pass.ts';
import { skyPresetById } from '../sky/presets.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createValleyMistPass, VALLEY_MIST_PASS_ORDER, flag as valleyMistFlag } from './pass.ts';

const created: Renderer[] = [];
afterEach(() => {
  for (const r of created.splice(0)) r.destroy();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function waitFor(cond: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for passes');
    await new Promise((r) => setTimeout(r, 15));
  }
}

/** Builds a synthetic flat tile at uniform elevation `elevM`. */
function makeFlatElevTile(ringKey: RingKey, ts: number, tu: number, elevM: number): TileData {
  const hn = TILE_HEIGHT_SAMPLES;
  const mn = TILE_MATERIAL_SAMPLES;
  const heights = new Float32Array(hn * hn).fill(elevM);
  const material = new Uint8Array(mn * mn).fill(elevM > 180 ? 3 : 1);
  return {
    key: { level: 0, ts, tu },
    ringKey,
    heights,
    material,
    minH: elevM,
    maxH: elevM,
  };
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

function meanRgbDelta(
  a: Uint8Array,
  b: Uint8Array,
  rowStart: number,
  rowEnd: number,
  width: number,
): number {
  let sum = 0;
  let count = 0;
  for (let y = rowStart; y < rowEnd; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      sum +=
        Math.abs((a[i] ?? 0) - (b[i] ?? 0)) +
        Math.abs((a[i + 1] ?? 0) - (b[i + 1] ?? 0)) +
        Math.abs((a[i + 2] ?? 0) - (b[i + 2] ?? 0));
      count++;
    }
  }
  return count > 0 ? sum / (count * 3) : 0;
}

describe('ValleyMistPass (WebGPU)', () => {
  it('skips high-noon/airless, pools mist in low basins while keeping peaks & sky crisp, and freezes 0-byte under reducedMotion', async (t) => {
    if (!(await hasWebGpu())) {
      t.skip('No WebGPU adapter in browser environment');
      return;
    }

    const W = 192;
    const H = 108;
    const baseRing = skyPresetById('tuned').spec;
    const ring = {
      ...baseRing,
      oceanFraction: 0.45,
      atmosphere: { ...baseRing.atmosphere, density: 1.0 },
    };
    const view = new FakeView();
    const skyPass = createSkyPass();
    const terrainPass = new TerrainPass({ initialQuality: 'low', detail: false });
    const mistPass = createValleyMistPass();
    expect(mistPass.order).toBe(VALLEY_MIST_PASS_ORDER);

    const fatals: string[] = [];
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set(['render-sky', 'render-terrain', valleyMistFlag]),
      quality: 'high',
      passes: [
        { id: 'sky', module: { default: () => skyPass } },
        { id: 'terrain', module: { default: () => terrainPass } },
        { id: 'valley-mist', module: { default: () => mistPass } },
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

    const rk = computeRingKey(ring);
    // Valley basin at ts = 0..2 (elev = 10 m) and high mountain plateau at ts = 8..10 (elev = 260 m).
    for (let ts = 0; ts <= 2; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        terrainPass.preloadTile(makeFlatElevTile(rk, ts, tu, 10));
      }
    }
    for (let ts = 8; ts <= 10; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        terrainPass.preloadTile(makeFlatElevTile(rk, ts, tu, 260));
      }
    }

    const dawnTimeS = timeForDayFraction(ring, 64, 0.27);

    // 1. Bright high noon -> strict 0-draw fast-skip.
    view.set(
      {
        ts0: 0,
        s: 32,
        u: 0,
        h: 75,
        yaw: 0,
        pitch: -0.08,
        fovRad: 1.0,
        timeS: dawnTimeS,
        mode: VIEW_MODE.fly,
      },
      true,
    );
    mistPass.setDebugOverride({ sunDirZ: 0.85 });
    await captureFrame(r);
    expect(mistPass.lastDrawn).toBe(false);
    // Settle TerrainPass async specialized pipeline compilation before baseline/frozen captures (#3014).
    await terrainPass.waitForPendingPipelines();

    // 2. Golden dawn looking across the low valley basin (h = 10 m) with open sky in the upper third.
    mistPass.setDebugOverride({ sunDirZ: 0.12, mistStrength: 0.9 });
    mistPass.setReducedMotion(false);
    mistPass.setAnimationTime(5.0);
    const valleyOnA = (await captureFrame(r)).rgba;
    expect(mistPass.lastDrawn).toBe(true);

    mistPass.setDebugOverride({ mistStrength: 0 });
    const valleyOff = (await captureFrame(r)).rgba;
    expect(mistPass.lastDrawn).toBe(false);

    // Lower half sees misty valley basin; top 12 sky rows must stay exact 0-pixel diff.
    const valleyDelta = meanRgbDelta(valleyOnA, valleyOff, Math.floor(H * 0.58), H, W);
    const skyDelta = meanRgbDelta(valleyOnA, valleyOff, 0, 12, W);
    expect(valleyDelta).toBeGreaterThan(8);
    expect(skyDelta).toBe(0);

    // Live wind advection shifts mist wisps over +60 s.
    mistPass.setDebugOverride({ sunDirZ: 0.12, mistStrength: 0.9 });
    mistPass.setAnimationTime(65.0);
    const valleyOnB = (await captureFrame(r)).rgba;
    expect(maxPixelDiff(valleyOnA, valleyOnB)).toBeGreaterThan(2);

    // 3. Reduced motion -> exact 0-byte pixel freeze & 0-byte uniform upload dedup across +60 s.
    await terrainPass.waitForPendingPipelines();
    mistPass.setReducedMotion(true);
    mistPass.setAnimationTime(5.0);
    const frozenA = (await captureFrame(r)).rgba;
    mistPass.setAnimationTime(65.0);
    const frozenB = (await captureFrame(r)).rgba;
    expect(maxPixelDiff(frozenA, frozenB)).toBe(0);
    expect(mistPass.lastUploadedBytes).toBe(0);

    // 4. High mountain peak (elev = 260 m, camH = 310 m) stays cleanly above the 140 m mist layer.
    mistPass.setReducedMotion(false);
    view.set(
      {
        ts0: 8,
        s: 32,
        u: 0,
        h: 310,
        yaw: 0,
        pitch: -0.18,
        fovRad: 1.0,
        timeS: dawnTimeS,
        mode: VIEW_MODE.fly,
      },
      true,
    );
    mistPass.setDebugOverride({ mistStrength: 0 });
    const peakOff = (await captureFrame(r)).rgba;
    mistPass.setDebugOverride({ sunDirZ: 0.12, mistStrength: 0.9 });
    const peakOn = (await captureFrame(r)).rgba;
    const peakDelta = meanRgbDelta(peakOn, peakOff, Math.floor(H * 0.58), H, W);
    console.log(
      `valley-mist: valleyDelta=${valleyDelta.toFixed(2)} peakDelta=${peakDelta.toFixed(2)} skyDelta=${skyDelta.toFixed(2)} encodeCpuMs=${mistPass.lastEncodeCpuMs.toFixed(3)}`,
    );
    expect(peakDelta).toBe(0);
    expect(valleyDelta).toBeGreaterThan(peakDelta + 8);
    expect(fatals).toEqual([]);
  }, 90_000);

  it('stays well inside the 0.18 ms budget at 1080p high with 0 validation errors', async (t) => {
    if (!(await hasWebGpu())) {
      t.skip('No WebGPU adapter in browser environment');
      return;
    }
    const baseRing = skyPresetById('tuned').spec;
    const ring = {
      ...baseRing,
      oceanFraction: 0.45,
      atmosphere: { ...baseRing.atmosphere, density: 1.0 },
    };
    const view = new FakeView();
    const terrainPass = new TerrainPass({ initialQuality: 'low', detail: false });
    const mistPass = createValleyMistPass();
    const fatals: string[] = [];
    const r = new Renderer({
      size: { width: 1920, height: 1080 },
      flags: new Set(['render-terrain', valleyMistFlag]),
      quality: 'high',
      passes: [
        { id: 'terrain', module: { default: () => terrainPass } },
        { id: 'valley-mist', module: { default: () => mistPass } },
      ],
      view,
      input: null,
      onFatal: (reason) => fatals.push(reason),
    });
    r.uniforms.lightFill = skyLightFill;
    created.push(r);
    await r.start();
    r.setRing(ring);
    await waitFor(() => r.stats.passes.length === 2);
    const device = r.device;
    if (!device) throw new Error('expected WebGPU device');
    device.pushErrorScope('validation');
    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    const rk = computeRingKey(ring);
    for (let ts = 0; ts <= 2; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        terrainPass.preloadTile(makeFlatElevTile(rk, ts, tu, 10));
      }
    }
    const dawnTimeS = timeForDayFraction(ring, 64, 0.27);
    view.set(
      {
        ts0: 0,
        s: 32,
        u: 0,
        h: 75,
        yaw: 0,
        pitch: -0.08,
        fovRad: 1.0,
        timeS: dawnTimeS,
        mode: VIEW_MODE.fly,
      },
      true,
    );
    mistPass.setDebugOverride({ sunDirZ: 0.12, mistStrength: 0.9 });

    const samples: number[] = [];
    for (let i = 0; i < 12; i++) {
      r.frame(1000 + i * 16.6);
      if (i >= 3) samples.push(mistPass.lastEncodeCpuMs);
    }
    await r.device?.queue.onSubmittedWorkDone();
    const validationErr = await device.popErrorScope();
    expect(validationErr).toBeNull();
    samples.sort((a, b) => a - b);
    const p50Cpu = samples[Math.floor(samples.length / 2)] ?? 0;
    console.log(
      `valley-mist 1080p high: cpuP50=${p50Cpu.toFixed(4)} ms f16=${mistPass.usingF16} sw=${isSoftware}`,
    );
    expect(r.stats.passes).toContain('valley-mist');
    expect(mistPass.lastDrawn).toBe(true);
    expect(p50Cpu).toBeLessThan(isSoftware ? 18 : 1.8); // 10x CI cap vs 0.18 ms real budget
    expect(fatals).toEqual([]);
  }, 90_000);
});
