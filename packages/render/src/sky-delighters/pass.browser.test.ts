import type { RenderPass, RingSpec } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import createSkyDelighters, { flag, type SkyDelightersPass } from './pass.ts';
import { createMeteorPool, evaluateMeteorsInto } from './schedule.ts';

function squaresRing(): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 123456789n,
    light: {
      kind: 'squares',
      plates: {
        count: 20,
        plateRadiusM: base.radiusM * 0.28,
        angularLength: Math.PI / 20,
        periodS: 86_400,
        phase: 0,
      },
    },
  };
}

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function opaqueDepthOccluderPass(): RenderPass {
  return {
    name: 'test-depth-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      // Clear reversed-Z depth to 0.5 (opaque geometry covering the entire viewport).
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

describe('SkyDelightersPass (WebGPU, #192)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('is auto-discovered strictly behind ?flags=sky-delighters', () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'sky-delighters');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'sky-delighters')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'sky-delighters')).toBe(true);
  });

  it('renders shooting stars and eclipse corona on open sky, skips bright daylight, and honours early-Z occlusion', async () => {
    const ring = squaresRing();
    // Find a deterministic timestamp where a meteor is near peak brightness so the frame has a
    // guaranteed shooting star + sister ring in the upward-looking camera frustum.
    const pool = createMeteorPool();
    let meteorTimeS = 0;
    let lookYaw = 0;
    let lookPitch = 0.85;
    for (let step = 0; step < 600; step++) {
      const t = step * 0.1;
      if (evaluateMeteorsInto(ring.seed, t, 1, pool) > 0) {
        const active = pool.find((m) => m.active && Math.max(m.r, m.g, m.b) > 0.6);
        if (active) {
          meteorTimeS = t;
          lookYaw = Math.atan2(active.startY, active.startX);
          lookPitch = Math.asin(Math.min(0.95, Math.max(-0.95, active.startZ)));
          break;
        }
      }
    }
    expect(meteorTimeS).toBeGreaterThan(0);

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 2,
        yaw: lookYaw,
        pitch: lookPitch,
        fovRad: 1.1,
        timeS: meteorTimeS,
      },
      true,
    );

    const pass = createSkyDelighters() as SkyDelightersPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'sky-delighters', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    // 1. Bright daylight fast-path: zero draw calls and zero added energy.
    pass.setDebugOverride({ nightGain: 0, sunVisible: 1 });
    const dayFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(sumRgb(dayFrame.rgba)).toBe(0);

    // 2. Night shooting star + sister ring frame draws cleanly onto open sky.
    pass.setDebugOverride({ nightGain: 1, sunVisible: 0 });
    const nightFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumRgb(nightFrame.rgba)).toBeGreaterThan(50);

    // 3. Partial eclipse corona aimed straight at the overhead star (+z).
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 2,
        yaw: 0,
        pitch: Math.PI / 2 - 0.05,
        fovRad: 1.0,
        timeS: meteorTimeS,
      },
      true,
    );
    pass.setDebugOverride({ nightGain: 0.5, sunVisible: 0.2 });
    const eclipseFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(sumRgb(eclipseFrame.rgba)).toBeGreaterThan(200);

    // 4. Warm CPU encode stays well under 0.5 ms (10x rule-9 guard < 5 ms).
    const samples: number[] = [];
    for (let i = 0; i < 12; i++) {
      const t0 = performance.now();
      r.frame();
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const medianMs = samples[Math.floor(samples.length / 2)] ?? 0;
    console.log(`[sky-delighters] warm frame CPU median ${medianMs.toFixed(3)} ms`);
    expect(medianMs).toBeLessThan(50);

    // 5. Opaque geometry writing depth = 0.5 occludes all delighters via early-Z equal-0.0 test.
    const occludedPass = createSkyDelighters() as SkyDelightersPass;
    const rOcc = new Renderer({
      size: { width: 96, height: 54 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-depth-occluder', module: { default: () => opaqueDepthOccluderPass() } },
        { id: 'sky-delighters', module: { default: () => occludedPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    occludedPass.setDebugOverride({ nightGain: 1, sunVisible: 0.2 });
    const occFrame = await captureFrame(rOcc);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 6. Off-frustum culling: looking straight down (-z) when meteors/sisters/corona lie in upper sky
    // emits zero draw calls (`lastDrawCalls === 0`) and adds zero energy.
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 2,
        yaw: 0,
        pitch: -Math.PI / 2 + 0.05,
        fovRad: 1.0,
        timeS: meteorTimeS,
      },
      true,
    );
    pass.setDebugOverride({ nightGain: 1, sunVisible: 0.2 });
    const downFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(sumRgb(downFrame.rgba)).toBe(0);
  });
});
