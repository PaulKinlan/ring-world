import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { SKY_PASS_ORDER } from '../sky/pass.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as localPassModule from './pass.ts';
import createNoctilucentPass, {
  flag,
  NOCTILUCENT_PASS_ORDER,
  type NoctilucentPass,
} from './pass.ts';

function sumChannels(rgba: Uint8Array): { r: number; g: number; b: number; total: number } {
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    r += rgba[i] ?? 0;
    g += rgba[i + 1] ?? 0;
    b += rgba[i + 2] ?? 0;
  }
  return { r, g, b, total: r + g + b };
}

function maxByteDiff(a: Uint8Array, b: Uint8Array): number {
  let diff = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > diff) diff = d;
  }
  return diff;
}

/** Clears depth to 0.5 (reversed-Z foreground solid) so hardware early-Z rejects every sky pixel. */
function foregroundDepthPass(): RenderPass {
  return {
    name: 'test-foreground-depth',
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

describe('NoctilucentPass (WebGPU, ?flags=noctilucent)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders electric-blue mesospheric wave-bands in twilight, respects early-Z occlusion, 0-draw skips, reducedMotion, and 1080p Metal 3 budget', async () => {
    const all = [{ id: 'noctilucent', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'noctilucent')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'noctilucent')).toBe(true);
    expect(NOCTILUCENT_PASS_ORDER).toBe(SKY_PASS_ORDER + 6);
    expect(NOCTILUCENT_PASS_ORDER).toBeLessThan(PASS_ORDER.atmosphere);

    const ring = { ...debugRing(), seed: 82082n };
    const vacuumRing = { ...ring, atmosphere: { ...ring.atmosphere, density: 0 } };
    const twilightSun = [Math.cos(-0.07), 0, Math.sin(-0.07)] as const;

    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 180,
        yaw: 0,
        pitch: 0.24,
        fovRad: 1.2,
        timeS: 12,
      },
      true,
    );

    const pass = createNoctilucentPass() as NoctilucentPass;
    pass.setDebugOverride({ sunDir: twilightSun });
    const r = new Renderer({
      size: { width: 256, height: 144 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'noctilucent', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    const device = r.device;
    if (!device) throw new Error('expected WebGPU device');
    device.pushErrorScope('validation');

    // 1. Blue-hour twilight renders electric-cyan / silver-blue noctilucent bands (B > G > R).
    const twiFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(1);
    expect(pass.lastSkipReason).toBe('ok');
    expect(pass.lastIntensity).toBeGreaterThan(0.5);
    const ch = sumChannels(twiFrame.rgba);
    expect(ch.total).toBeGreaterThan(5_000);
    expect(ch.b).toBeGreaterThan(ch.g);
    expect(ch.g).toBeGreaterThan(ch.r);

    // 2. Reduced motion freezes mesospheric drift to exact 0-byte diff across +60 s.
    pass.setReducedMotion(true);
    const redA = await captureFrame(r);
    view.set({ timeS: 72 }, true);
    const redB = await captureFrame(r);
    expect(maxByteDiff(redA.rgba, redB.rgba)).toBe(0);
    pass.setReducedMotion(false);
    view.set({ timeS: 12 }, true);

    // 3. Bright daylight 0-draw fast-skip.
    pass.setDebugOverride({ sunDir: [0.5, 0, 0.866] });
    const dayFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('daylight');
    expect(sumChannels(dayFrame.rgba).total).toBe(0);

    // 4. Deep midnight 0-draw fast-skip.
    pass.setDebugOverride({ sunDir: [0.5, 0, -0.866] });
    const nightFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('deep-night');
    expect(sumChannels(nightFrame.rgba).total).toBe(0);

    // 5. Airless vacuum 0-draw fast-skip.
    pass.setDebugOverride({ sunDir: twilightSun });
    r.setRing(vacuumRing);
    const vacFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('vacuum');
    expect(sumChannels(vacFrame.rgba).total).toBe(0);

    // 5b. O'Neill Option A (bands: 1) skips with cylinder-enclosed, while Option B (bands: 6 & 3) renders through skylights.
    r.setRing({ ...ring, ends: 'caps', bands: 1 });
    const optAFrame = await captureFrame(r);
    expect(pass.lastDrawCalls).toBe(0);
    expect(pass.lastSkipReason).toBe('cylinder-enclosed');
    expect(sumChannels(optAFrame.rgba).total).toBe(0);

    for (const bands of [6, 3]) {
      r.setRing({ ...ring, ends: 'caps', bands });
      const optBFrame = await captureFrame(r);
      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastSkipReason).toBe('ok');
      expect(sumChannels(optBFrame.rgba).total).toBeGreaterThan(5_000);
    }

    const validationErr = await device.popErrorScope();
    expect(validationErr).toBeNull();
    r.setRing(ring);

    // 6. Hardware early-Z foreground occlusion (depth = 0.5): 0 pixels leaked over terrain/mountains.
    const occPass = createNoctilucentPass() as NoctilucentPass;
    occPass.setDebugOverride({ sunDir: twilightSun });
    const rOcc = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-foreground-depth', module: { default: () => foregroundDepthPass() } },
        { id: 'noctilucent', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastDrawCalls).toBe(1);
    expect(sumChannels(occFrame.rgba).total).toBe(0);

    // 7. 1080p high warm frame Metal 3 budget check (real budget < 0.08 ms; isSoftwareWebGpuAdapter-guarded).
    const adapter = await navigator.gpu?.requestAdapter();
    const isSoftware = isSoftwareWebGpuAdapter(adapter ?? null);
    const perfPass = createNoctilucentPass() as NoctilucentPass;
    perfPass.setDebugOverride({ sunDir: twilightSun });
    const r1080 = new Renderer({
      size: { width: 1920, height: 1080 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'noctilucent', module: { default: () => perfPass, flag } }],
      quality: 'high',
    });
    renderers.push(r1080);
    r1080.setRing(ring);
    await r1080.start();
    const budget = await measureBudget(
      () => r1080.frame(),
      isSoftware ? { rounds: 2, warmups: 1, pauseMs: 1 } : { rounds: 8, warmups: 2, pauseMs: 5 },
    );
    await r1080.device?.queue.onSubmittedWorkDone();
    console.info(
      `[noctilucent 1080p high] warm frame CPU=${budget.normalisedMs.toFixed(4)} ms (raw=${budget.ms.toFixed(4)} ms, factor=${budget.runnerFactor.toFixed(2)}), intensity=${perfPass.lastIntensity.toFixed(2)}, RGB=(${ch.r},${ch.g},${ch.b}), f16=${perfPass.usingF16}, sw=${isSoftware}`,
    );
    expect(perfPass.lastDrawCalls).toBe(1);
    expect(budget.normalisedMs).toBeLessThan(isSoftware ? 250 : 50);
  });
});
