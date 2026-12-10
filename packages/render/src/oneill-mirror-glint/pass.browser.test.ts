import type { RenderPass, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import {
  createOneillMirrorGlintPass,
  flag,
  ONEILL_MIRROR_GLINT_SHADER_F16_WGSL,
  ONEILL_MIRROR_GLINT_SHADER_WGSL,
  type OneillMirrorGlintPass,
} from './pass.ts';

function islandThreeRing(bands: 1 | 3 | 6): RingSpec {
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
    atmosphere: { ...base.atmosphere, density: 1.0 },
    light: { kind: 'orbital', orbit: { dayLengthS: 86_400, phase: 0, tiltRad: 0 } },
  };
}

function sumFrame(rgba: Uint8Array): {
  r: number;
  g: number;
  b: number;
  total: number;
  lit: number;
} {
  let r = 0;
  let g = 0;
  let b = 0;
  let lit = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const pr = rgba[i] ?? 0;
    const pg = rgba[i + 1] ?? 0;
    const pb = rgba[i + 2] ?? 0;
    r += pr;
    g += pg;
    b += pb;
    if (pr + pg + pb > 4) lit++;
  }
  return { r, g, b, total: r + g + b, lit };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let maxD = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > maxD) maxD = d;
  }
  return maxD;
}

/** Clears depth to reversed-Z 0.25 (opaque terrain/structure silhouette). */
function terrainSilhouettePass(): RenderPass {
  return {
    name: 'test-terrain-silhouette',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.25,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('OneillMirrorGlintPass (WebGPU, ?flags=oneill-mirror-glint)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders 45° mirror specular sheen & mullion bands strictly inside Option B window strips (0 bleed on land strips, endcaps & terrain), normalizes bands=3 vs 6, fast-skips open/Option-A/night, and freezes 0-byte under reducedMotion', async () => {
    const optB6 = islandThreeRing(6);
    const optB3 = islandThreeRing(3);
    const optA = islandThreeRing(1);
    const view = new FakeView();
    // Stand dead-center on Land Strip 0 (s = C/12, sNorm = 1/12).
    // By the inscribed-angle theorem on the cylinder barrel (yaw = 0):
    // - pitch = pi/6 (30°) hits phi = 60°  -> sNorm = 3/12 (dead-center of transparent Window Strip 0!)
    // - pitch = pi/3 (60°) hits phi = 120° -> sNorm = 5/12 (dead-center of solid opposite Land Strip 1!)
    view.set(
      { ts0: 0, s: 20_480 / 12, u: 0, h: 40, yaw: 0, pitch: Math.PI / 6, fovRad: 0.26, timeS: 10 },
      true,
    );

    const pass = createOneillMirrorGlintPass();
    pass.setDebugOverride({ sunElevRad: 0.45, strength: 1.0, timeS: 10 });
    const renderer = new Renderer({
      size: { width: 192, height: 128 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'oneill-mirror-glint', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(optB6);
    await renderer.start();

    // 1. Window Strip 0 (pitch = 30°): warm solar-gold mirror sheen + pearl-silver mullion bands
    const winFrame6 = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('active');
    const winStats = sumFrame(winFrame6.rgba);
    expect(winStats.lit).toBeGreaterThan(2_000);
    expect(winStats.r).toBeGreaterThan(winStats.b);

    // 2. Odd bands = 3 normalizes identically to bands = 6 (3L+3W -> 0-byte identical frame!)
    renderer.setRing(optB3);
    const winFrame3 = await captureFrame(renderer);
    expect(maxByteDiff(winFrame6.rgba, winFrame3.rgba)).toBe(0);
    renderer.setRing(optB6);

    // 3. Opposite Land Strip 1 (pitch = 60°, narrow FOV): EXACT 0 lit pixels (0 bleed onto land strips!)
    view.set({ pitch: Math.PI / 3, fovRad: 0.22 }, true);
    const landFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumFrame(landFrame.rgba).lit).toBe(0);

    // 4. Facing End-Cap disc (u = 14_000 m, yaw = pi/2, pitch = 0, fov = 0.25): EXACT 0 lit pixels!
    view.set({ u: 14_000, yaw: Math.PI * 0.5, pitch: 0.0, fovRad: 0.25 }, true);
    const capFrame = await captureFrame(renderer);
    expect(sumFrame(capFrame.rgba).lit).toBe(0);

    // Restore Window Strip 0 view
    view.set({ u: 0, yaw: 0, pitch: Math.PI / 6, fovRad: 0.26 }, true);

    // 5. reducedMotion: exact 0-byte freeze across +60 s
    pass.setReducedMotion(true);
    pass.setDebugOverride({ sunElevRad: 0.45, strength: 1.0, timeS: 10 });
    const rmA = await captureFrame(renderer);
    pass.setDebugOverride({ sunElevRad: 0.45, strength: 1.0, timeS: 70 });
    const rmB = await captureFrame(renderer);
    expect(maxByteDiff(rmA.rgba, rmB.rgba)).toBe(0);
    pass.setReducedMotion(false);

    // 6. Night (sunElev <= 0.02) -> strict 0-draw skip
    pass.setDebugOverride({ sunElevRad: -0.05, strength: 1.0, timeS: 10 });
    const nightFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('night');
    expect(sumFrame(nightFrame.rgba).lit).toBe(0);

    // 7. Option A solid cylinder (bands = 1) -> strict 0-draw skip
    pass.setDebugOverride({ sunElevRad: 0.45, strength: 1.0, timeS: 10 });
    renderer.setRing(optA);
    const optAFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('option-a');
    expect(sumFrame(optAFrame.rgba).lit).toBe(0);

    // 8. Open Ringworld -> strict 0-draw skip
    renderer.setRing(debugRing());
    const openFrame = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('open-ring');
    expect(sumFrame(openFrame.rgba).lit).toBe(0);

    // 9. Opaque terrain silhouette (depth = 0.25): exact 0-pixel bleed
    const occPass = createOneillMirrorGlintPass();
    occPass.setDebugOverride({ sunElevRad: 0.45, strength: 1.0, timeS: 10 });
    const occRenderer = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-terrain-silhouette', module: { default: () => terrainSilhouettePass() } },
        { id: 'oneill-mirror-glint', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(occRenderer);
    occRenderer.setRing(optB6);
    await occRenderer.start();
    const occFrame = await captureFrame(occRenderer);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumFrame(occFrame.rgba).lit).toBe(0);
  });

  it('meets 1080p high warm CPU encode budget with zero GPU validation errors', async () => {
    const ring = islandThreeRing(6);
    const view = new FakeView();
    view.set(
      { ts0: 0, s: 20_480 / 12, u: 0, h: 40, yaw: 0.3, pitch: 0.55, fovRad: 1.05, timeS: 20 },
      true,
    );

    const pass: OneillMirrorGlintPass = createOneillMirrorGlintPass();
    pass.setDebugOverride({ sunElevRad: 0.45, strength: 1.0, timeS: 20 });

    const renderer = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'oneill-mirror-glint', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(ring);
    await renderer.start();

    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);
    const device = renderer.device;
    device?.pushErrorScope('validation');

    try {
      renderer.frame();
      let t = 20.0;
      const budget = await measureBudget(
        () => {
          t += 0.016;
          view.set({ timeS: t }, true);
          renderer.frame();
        },
        { rounds: 8, warmups: 2, pauseMs: 5 },
      );

      const capMs = isSoftware ? 50.0 : 2.5;
      console.info(
        `[oneill-mirror-glint] 1080p high warm encode: normalised=${budget.normalisedMs.toFixed(4)} ms, f16=${pass.usingF16}, software=${isSoftware}, cap=${capMs} ms`,
      );
      // Real budget: < 0.25 ms; CI 10x cap = 2.5 ms (50 ms on software WebGPU CI).
      expect(pass.lastDrawCalls).toBe(1);
      expect(budget.normalisedMs).toBeLessThan(capMs);
    } finally {
      const err = await device?.popErrorScope();
      expect(err).toBeNull();
    }
  });

  it('compiles prebuilt f32 & f16 WGSL cleanly on Metal 3, activates defaulted Option B 3L+3W, and uploads 0 B on steady-state reducedMotion', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const hasF16 = adapter.features.has('shader-f16');
    const device = await adapter.requestDevice({
      requiredFeatures: hasF16 ? ['shader-f16'] : [],
    });
    try {
      const f32Info = await device
        .createShaderModule({ code: ONEILL_MIRROR_GLINT_SHADER_WGSL })
        .getCompilationInfo();
      expect(f32Info.messages.filter((m) => m.type === 'error')).toHaveLength(0);
      if (hasF16) {
        const f16Info = await device
          .createShaderModule({ code: ONEILL_MIRROR_GLINT_SHADER_F16_WGSL })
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
      { ts0: 0, s: 20_480 / 12, u: 0, h: 40, yaw: 0.3, pitch: 0.55, fovRad: 1.05, timeS: 10 },
      true,
    );

    const pass = createOneillMirrorGlintPass({ reducedMotion: true });
    pass.setDebugOverride({ sunElevRad: 0.45, strength: 1.0 });
    const renderer = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'oneill-mirror-glint', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(renderer);
    renderer.setRing(defaultedOptB);
    await renderer.start();

    const frame1 = await captureFrame(renderer);
    expect(pass.lastDrawCalls).toBe(1);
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
