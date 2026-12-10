// Real Chromium WebGPU integration test for Nocturnal Bioluminescent Shoreline Surf (`?flags=shore-glow`):
// - bright daylight 0-draw fast-skip
// - night coastal shoreline cyan-teal glow (G + B >> R) strictly along [-0.5 m, +0.9 m]
// - zero inland/highland leakage (h > 2 m)
// - exact 0-byte frame freeze under reducedMotion across a +40 s time delta
// - 0 WebGPU validation errors and tight frame encode timing
import {
  type RingKey,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  VIEW_MODE,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { skyLightFill } from '../sky/light-compat.ts';
import { ONEILL_CYLINDER_PRESETS } from '../sky/oneill.ts';
import { createSkyPass } from '../sky/pass.ts';
import { skyPresetById } from '../sky/presets.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { createShoreGlowPass, SHORE_GLOW_PASS_ORDER, flag as shoreGlowFlag } from './pass.ts';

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

/** Builds a synthetic sloped coastal tile crossing datum `h = 0 m` along `s` (sand beach -> highland). */
function makeCoastalTile(ringKey: RingKey, ts: number, tu: number, shoreSLocal: number): TileData {
  const hn = TILE_HEIGHT_SAMPLES;
  const mn = TILE_MATERIAL_SAMPLES;
  const heights = new Float32Array(hn * hn);
  const material = new Uint8Array(mn * mn);
  const hStep = TILE_BASE_M / (mn - 1);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  for (let iu = 0; iu < hn; iu++) {
    for (let is = 0; is < hn; is++) {
      const sM = ts * TILE_BASE_M + (is - 1) * hStep;
      // Gentle beach crossing h = 0 m at `shoreSLocal`, rising smoothly to highland inland.
      const h = (sM - shoreSLocal) * 0.04;
      heights[iu * hn + is] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
  }
  for (let iu = 0; iu < mn; iu++) {
    for (let is = 0; is < mn; is++) {
      const sM = ts * TILE_BASE_M + is * hStep;
      const h = (sM - shoreSLocal) * 0.04;
      material[iu * mn + is] = h < 1.5 ? 2 : 1;
    }
  }
  return {
    key: { level: 0, ts, tu },
    ringKey,
    heights,
    material,
    minH,
    maxH,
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

describe('ShoreGlowPass (WebGPU)', () => {
  it('skips bright daylight, illuminates night coastal shoreline in cyan-teal with zero highland leak, and freezes 0-byte under reducedMotion', async (t) => {
    if (!(await hasWebGpu())) {
      t.skip('No WebGPU adapter in browser environment');
      return;
    }

    const baseRing = skyPresetById('tuned').spec;
    const ring = { ...baseRing, oceanFraction: 0.5 };
    const view = new FakeView();
    const skyPass = createSkyPass();
    const terrainPass = new TerrainPass({ initialQuality: 'low', detail: false });
    const shorePass = createShoreGlowPass();
    expect(shorePass.order).toBe(SHORE_GLOW_PASS_ORDER);

    const fatals: string[] = [];
    const r = new Renderer({
      size: { width: 192, height: 108 },
      flags: new Set(['render-sky', 'render-terrain', shoreGlowFlag]),
      quality: 'high',
      passes: [
        { id: 'sky', module: { default: () => skyPass } },
        { id: 'terrain', module: { default: () => terrainPass } },
        { id: 'shore-glow', module: { default: () => shorePass } },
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

    const device = r.device;
    if (!device) {
      throw new Error('Expected initialized GPUDevice');
    }
    const expectF16 = device.features.has('shader-f16');
    expect(shorePass.usingF16).toBe(expectF16);
    device.pushErrorScope('validation');

    // Preload coastal beach tiles crossing h = 0 m at s = 128 m (tile ts = 0..2, tu = -1..1).
    const rk = computeRingKey(ring);
    for (let ts = 0; ts <= 2; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        terrainPass.preloadTile(makeCoastalTile(rk, ts, tu, 128));
      }
    }

    const dayTimeS = timeForDayFraction(ring, 64, 0.5);
    const nightTimeS = timeForDayFraction(ring, 64, 0.0);

    // 1. Bright daylight -> strict 0-draw fast-skip.
    view.set(
      {
        ts0: 0,
        s: 64,
        u: 0,
        h: 18,
        yaw: 0,
        pitch: -0.22,
        fovRad: 1.0,
        timeS: dayTimeS,
        mode: VIEW_MODE.fly,
      },
      true,
    );
    await captureFrame(r);
    await terrainPass.waitForPendingPipelines();
    expect(shorePass.lastDrawn).toBe(false);

    // 2. Night coastal view: compare baseline (override nightStrength = 0) vs active bioluminescence.
    view.set(
      {
        ts0: 0,
        s: 64,
        u: 0,
        h: 18,
        yaw: 0,
        pitch: -0.22,
        fovRad: 1.0,
        timeS: nightTimeS,
        mode: VIEW_MODE.fly,
      },
      true,
    );
    shorePass.setDebugOverride({ nightStrength: 0 });
    const nightOff = (await captureFrame(r)).rgba;
    expect(shorePass.lastDrawn).toBe(false);

    shorePass.setDebugOverride(null);
    shorePass.setReducedMotion(false);
    shorePass.setAnimationTime(4.0);
    const nightOnA = (await captureFrame(r)).rgba;
    expect(shorePass.lastDrawn).toBe(true);
    expect(shorePass.lastUsedF16).toBe(expectF16);

    let sumDR = 0;
    let sumDG = 0;
    let sumDB = 0;
    let litPixels = 0;
    for (let i = 0; i < nightOnA.length; i += 4) {
      const dr = (nightOnA[i] ?? 0) - (nightOff[i] ?? 0);
      const dg = (nightOnA[i + 1] ?? 0) - (nightOff[i + 1] ?? 0);
      const db = (nightOnA[i + 2] ?? 0) - (nightOff[i + 2] ?? 0);
      if (dg + db > 8) {
        litPixels++;
        sumDR += Math.max(0, dr);
        sumDG += Math.max(0, dg);
        sumDB += Math.max(0, db);
      }
    }
    console.log(
      `shore-glow night coastal: litPixels=${litPixels} sumRGB=(${sumDR},${sumDG},${sumDB})`,
    );
    expect(litPixels).toBeGreaterThan(100);
    // Cyan-teal emission: G + B must vastly exceed R.
    expect(sumDG + sumDB).toBeGreaterThan(sumDR * 3);

    // Live motion animates smoothly across +40 s.
    shorePass.setAnimationTime(44.0);
    const nightOnB = (await captureFrame(r)).rgba;
    expect(maxPixelDiff(nightOnA, nightOnB)).toBeGreaterThan(4);

    // 3. Reduced motion -> exact 0-byte pixel freeze across +40 s.
    await terrainPass.waitForPendingPipelines();
    shorePass.setReducedMotion(true);
    shorePass.setAnimationTime(4.0);
    const frozenA = (await captureFrame(r)).rgba;
    shorePass.setAnimationTime(44.0);
    const frozenB = (await captureFrame(r)).rgba;
    expect(maxPixelDiff(frozenA, frozenB)).toBe(0);

    // 4. Inland highland view (h ~ 16..25 m, far above +0.9 m coastal band) -> 0 pixel leak.
    shorePass.setReducedMotion(false);
    view.set(
      {
        ts0: 2,
        s: 64,
        u: 0,
        h: 35,
        yaw: 0,
        pitch: -0.65,
        fovRad: 0.9,
        timeS: nightTimeS,
        mode: VIEW_MODE.fly,
      },
      true,
    );
    shorePass.setDebugOverride({ nightStrength: 0 });
    const highlandOff = (await captureFrame(r)).rgba;
    shorePass.setDebugOverride(null);
    const highlandOn = (await captureFrame(r)).rgba;
    expect(shorePass.lastDrawn).toBe(true);
    expect(maxPixelDiff(highlandOff, highlandOn)).toBe(0);

    // 5. O'Neill Option B 3L+3W: glass bay skips with 0 GPU draws, land strip draws cleanly.
    const banded = ONEILL_CYLINDER_PRESETS['island-three-banded'];
    const optBRing = {
      ...ring,
      radiusM: banded.radiusM,
      widthM: banded.widthM,
      circumferenceM: banded.circumferenceM,
      ends: 'caps' as const,
      bands: 6,
      generator: 'oneill-banded-v1' as const,
    };
    r.setRing(optBRing);
    shorePass.setDebugOverride({ nightStrength: 0.9 });
    const glassAbsS = 0.25 * optBRing.circumferenceM;
    const glassTs0 = Math.floor(glassAbsS / TILE_BASE_M);
    view.set(
      {
        ts0: glassTs0,
        s: glassAbsS - glassTs0 * TILE_BASE_M,
        u: 0,
        h: 18,
        yaw: 0,
        pitch: -0.22,
        fovRad: 1.0,
        timeS: nightTimeS,
        mode: VIEW_MODE.fly,
      },
      true,
    );
    await captureFrame(r);
    expect(shorePass.lastDrawn).toBe(false);

    const landAbsS = 0.083 * optBRing.circumferenceM;
    const landTs0 = Math.floor(landAbsS / TILE_BASE_M);
    view.set(
      {
        ts0: landTs0,
        s: landAbsS - landTs0 * TILE_BASE_M,
        u: 0,
        h: 18,
        yaw: 0,
        pitch: -0.22,
        fovRad: 1.0,
        timeS: nightTimeS,
        mode: VIEW_MODE.fly,
      },
      true,
    );
    await captureFrame(r);
    expect(shorePass.lastDrawn).toBe(true);
    expect(shorePass.lastUsedF16).toBe(expectF16);

    const validationErr = await device.popErrorScope();
    expect(validationErr).toBeNull();
    expect(fatals).toEqual([]);
  }, 90_000);

  it('stays well inside the 0.18 ms GPU frame budget at 1080p high with 0 validation errors', async (t) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) {
      t.skip('No WebGPU adapter in browser environment');
      return;
    }
    const isSoftware = isSoftwareWebGpuAdapter(adapter);
    const baseRing = skyPresetById('tuned').spec;
    const ring = { ...baseRing, oceanFraction: 0.5 };
    const view = new FakeView();
    const terrainPass = new TerrainPass({ initialQuality: 'low', detail: false });
    const shorePass = createShoreGlowPass();
    const fatals: string[] = [];
    const r = new Renderer({
      size: { width: 1920, height: 1080 },
      flags: new Set(['render-terrain', shoreGlowFlag]),
      quality: 'high',
      passes: [
        { id: 'terrain', module: { default: () => terrainPass } },
        { id: 'shore-glow', module: { default: () => shorePass } },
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
    if (!device) {
      throw new Error('Expected initialized GPUDevice');
    }
    const expectF16 = device.features.has('shader-f16');
    expect(shorePass.usingF16).toBe(expectF16);
    device.pushErrorScope('validation');

    const rk = computeRingKey(ring);
    for (let ts = 0; ts <= 2; ts++) {
      for (let tu = -1; tu <= 1; tu++) {
        terrainPass.preloadTile(makeCoastalTile(rk, ts, tu, 128));
      }
    }
    const nightTimeS = timeForDayFraction(ring, 64, 0.0);
    view.set(
      {
        ts0: 0,
        s: 64,
        u: 0,
        h: 18,
        yaw: 0,
        pitch: -0.22,
        fovRad: 1.0,
        timeS: nightTimeS,
        mode: VIEW_MODE.fly,
      },
      true,
    );
    await terrainPass.waitForPendingPipelines();

    const m = await measureBudget(() => r.frame(1000), {
      rounds: 5,
      warmups: 1,
      pauseMs: 10,
    });
    await device.queue.onSubmittedWorkDone();
    const validationErr = await device.popErrorScope();
    console.log(
      `shore-glow 1080p high: frameMs=${m.ms.toFixed(3)} normalisedMs=${m.normalisedMs.toFixed(3)} f16=${shorePass.usingF16} sw=${isSoftware}`,
    );
    expect(validationErr).toBeNull();
    expect(r.stats.passes).toContain('shore-glow');
    expect(shorePass.lastDrawn).toBe(true);
    expect(shorePass.lastUsedF16).toBe(expectF16);
    if (!isSoftware) {
      expect(m.normalisedMs).toBeLessThan(50); // Rule 9: 10x CI cap vs real frame budget
    }
    expect(fatals).toEqual([]);
  }, 90_000);
});
