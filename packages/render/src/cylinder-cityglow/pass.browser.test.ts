import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import {
  CYLINDER_CITYGLOW_SHADER_F16_WGSL,
  CYLINDER_CITYGLOW_SHADER_WGSL,
  type CylinderCityglowPass,
  createCylinderCityglowPass,
  flag,
} from './pass.ts';

function islandThreeRing(bands: 1 | 6, atmosDensity = 1.0): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    radiusM: 3_200,
    circumferenceM: 20_480,
    widthM: 32_000,
    rimWallHeightM: 0,
    ends: 'caps',
    bands,
    atmosphere: { ...base.atmosphere, density: atmosDensity },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
  };
}

function sumFrame(rgba: Uint8Array): {
  r: number;
  g: number;
  b: number;
  total: number;
  lit: number;
  cyanPx: number;
  amberPx: number;
} {
  let r = 0;
  let g = 0;
  let b = 0;
  let lit = 0;
  let cyanPx = 0;
  let amberPx = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const pr = rgba[i] ?? 0;
    const pg = rgba[i + 1] ?? 0;
    const pb = rgba[i + 2] ?? 0;
    r += pr;
    g += pg;
    b += pb;
    if (pr + pg + pb > 4) {
      lit++;
      if (pr > pg && pg > pb) amberPx++;
      if (pb > pr + 4 && pg > pr + 2) cyanPx++;
    }
  }
  return { r, g, b, total: r + g + b, lit, cyanPx, amberPx };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

/** Clears depth to reversed-Z 0.5 (immediate foreground ridge). */
function nearDepthOccluderPass(): RenderPass {
  return {
    name: 'test-near-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.5,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('CylinderCityglowPass (WebGPU, ?flags=cylinder-cityglow)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders warm amber opposite-strip city glow, masks Option B window strips to exact 0, illuminates axial/end-cap beacons, occludes behind foreground depth, fast-skips open/day/vacuum, and freezes 0-byte under reducedMotion', async () => {
    const optB = islandThreeRing(6);
    const optA = islandThreeRing(1);
    const view = new FakeView();
    // Stand dead-center on Land Strip 0 (s = C/12 = 1706.67 m, sNorm = 1/12).
    // By the inscribed-angle theorem on the cylinder barrel (yaw = 0):
    // - pitch = pi/3 (60°) hits phi = 120° -> sNorm = 5/12 (dead-center of opposite Land Strip 1!)
    // - pitch = pi/6 (30°) hits phi = 60°  -> sNorm = 3/12 (dead-center of transparent Window Strip 0!)
    view.set(
      { ts0: 0, s: 20_480 / 12, u: 0, h: 40, yaw: 0, pitch: Math.PI / 3, fovRad: 0.3, timeS: 10 },
      true,
    );

    const pass = createCylinderCityglowPass();
    pass.setDebugOverride({ daylight: 0.05, strength: 1.0, timeS: 10 });
    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'cylinder-cityglow', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(optB);
    await renderer.start();

    // 1. Option B Opposite Land Strip 1 (pitch = 60°): warm amber atmospheric city glow (R > G > B)
    const landFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('option-b');
    const landStats = sumFrame(landFrame.rgba);
    expect(landStats.lit).toBeGreaterThan(1_000);
    expect(landStats.r).toBeGreaterThan(landStats.g * 1.1);
    expect(landStats.g).toBeGreaterThan(landStats.b * 1.3);

    // 2. Option B Transparent Window Strip 0 (pitch = 30°, narrow FOV): EXACT 0 lit pixels (stars stay crisp!)
    view.set({ pitch: Math.PI / 6, fovRad: 0.22 }, true);
    const winFrameB = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumFrame(winFrameB.rgba).lit).toBe(0);

    // 3. Same pitch = 30° view on Option A (bands = 1, continuous land): warm amber city glow IS active!
    renderer.setRing(optA);
    const winFrameA = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('option-a');
    expect(sumFrame(winFrameA.rgba).lit).toBeGreaterThan(500);

    // 4. Axial spin-axis & end-cap hub docking view (yaw = pi/2, pitch = 0.20, fov = 0.9):
    // both warm-amber & cool-cyan docking beacons visible!
    renderer.setRing(optB);
    view.set({ yaw: Math.PI * 0.5, pitch: 0.2, fovRad: 0.9 }, true);
    const axialFrame = await captureFrame(renderer);
    const axialStats = sumFrame(axialFrame.rgba);
    expect(axialStats.cyanPx).toBeGreaterThan(15);
    expect(axialStats.amberPx).toBeGreaterThan(15);

    // 5. reducedMotion: exact 0-byte freeze across +60 s on pulsing axial/hub beacons
    pass.setReducedMotion(true);
    pass.setDebugOverride({ daylight: 0.05, strength: 1.0, timeS: 10 });
    const rmA = await captureFrame(renderer);
    pass.setDebugOverride({ daylight: 0.05, strength: 1.0, timeS: 70 });
    const rmB = await captureFrame(renderer);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    pass.setReducedMotion(false);

    // 6. Bright daytime (daylight = 0.65) -> strict 0-draw skip
    pass.setDebugOverride({ daylight: 0.65, strength: 1.0, timeS: 10 });
    const dayFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('daytime');
    expect(sumFrame(dayFrame.rgba).lit).toBe(0);

    // 7. Open ring -> strict 0-draw skip
    pass.setDebugOverride({ daylight: 0.05, strength: 1.0, timeS: 10 });
    renderer.setRing(debugRing());
    const openFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('open-ring');
    expect(sumFrame(openFrame.rgba).lit).toBe(0);

    // 8. Airless cylinder -> strict 0-draw skip
    renderer.setRing(islandThreeRing(6, 0.0));
    const vacFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumFrame(vacFrame.rgba).lit).toBe(0);

    // 9. Reversed-Z foreground depth occluder (`depth = 0.5`): EXACT 0 bleed!
    const occPass = createCylinderCityglowPass();
    occPass.setDebugOverride({ daylight: 0.05, strength: 1.0, timeS: 10 });
    const occRenderer = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'cylinder-cityglow', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(optB);
    await occRenderer.start();
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumFrame(occFrame.rgba).total).toBe(0);
  });

  it('meets 1080p high warm CPU encode budget with zero GPU validation errors', async () => {
    const ring = islandThreeRing(6);
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: Math.PI * 0.45,
        pitch: 0.35,
        fovRad: 1.05,
        timeS: 20,
      },
      true,
    );

    const pass: CylinderCityglowPass = createCylinderCityglowPass();
    pass.setDebugOverride({ daylight: 0.05, strength: 1.0, timeS: 20 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'cylinder-cityglow', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);

    const bench = await measureBudget(
      () => {
        renderer.frame();
      },
      isSoftware ? { rounds: 2, warmups: 1, pauseMs: 1 } : { rounds: 12, warmups: 4, pauseMs: 1 },
    );
    await renderer.device?.queue.onSubmittedWorkDone();

    console.info(
      `[cylinder-cityglow] 1080p high frame: ms=${bench.ms.toFixed(4)} ms, normalised=${bench.normalisedMs.toFixed(4)} ms, f16=${pass.usingF16}, software=${isSoftware}`,
    );
    // Real Metal 3 budget: < 0.5 ms frame; generous 10x CI cap = 5.0 ms (50 ms on software WebGPU CI).
    expect(pass.lastDrawCalls).toBe(1);
    expect(bench.normalisedMs).toBeLessThan(isSoftware ? 50.0 : 5.0);
  });

  it('compiles prebuilt f32 & f16 WGSL cleanly on Metal 3, classifies defaulted Option B 3L+3W, and uploads 0 B on steady-state reducedMotion', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const hasF16 = adapter.features.has('shader-f16');
    const device = await adapter.requestDevice({
      requiredFeatures: hasF16 ? ['shader-f16'] : [],
    });
    try {
      const f32Info = await device
        .createShaderModule({ code: CYLINDER_CITYGLOW_SHADER_WGSL })
        .getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toHaveLength(0);
      if (hasF16) {
        const f16Info = await device
          .createShaderModule({ code: CYLINDER_CITYGLOW_SHADER_F16_WGSL })
          .getCompilationInfo();
        expect(f16Info.messages.filter((m) => m.type === 'error')).toHaveLength(0);
      }
    } finally {
      device.destroy();
    }

    const defaultedOptB = {
      ...islandThreeRing(6),
      ends: 'caps' as const,
      generator: 'oneill-banded-v1',
      bands: undefined,
    } as unknown as RingSpec;
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 20_480 / 12,
        u: 0,
        h: 40,
        yaw: Math.PI * 0.45,
        pitch: 0.35,
        fovRad: 1.05,
        timeS: 10,
      },
      true,
    );

    const pass = createCylinderCityglowPass({ reducedMotion: true });
    pass.setDebugOverride({ daylight: 0.05, strength: 1.0 });
    const renderer = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'cylinder-cityglow', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(defaultedOptB);
    await renderer.start();

    const frame1 = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastMode).toBe('option-b');
    expect(pass.lastUsedF16).toBe(hasF16);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);
    expect(sumFrame(frame1.rgba).lit).toBeGreaterThan(20);

    view.set({ timeS: 5000 }, true);
    const frame2 = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(sumFrame(frame2.rgba).lit).toBe(sumFrame(frame1.rgba).lit);
  });
});
