// Real headless Chromium WebGPU verification for EchoStonesPass (`?flags=echo-stones`, Refs #193):
// checks auto-discovery, dormant 0-draw fast skip, 4-timbre monolith + harmonic pulse rendering,
// reversed-Z terrain occlusion, reduced-motion static stability, and frame GPU budget.
import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import * as localPassModule from './pass.ts';
import createEchoStones, { type EchoStonesPass, flag } from './pass.ts';
import {
  ECHO_CADENCES,
  ECHO_TIMBRES,
  type EchoStoneRenderItem,
  MAX_VISIBLE_ECHO_STONES,
} from './types.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function nearOccluderPass(): RenderPass {
  return {
    name: 'test-near-rock-occluder',
    order: PASS_ORDER.terrain,
    async init() {},
    setRing() {},
    encode(ctx) {
      // Reversed-Z 0.99 occluder directly in front of camera.
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.99,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('EchoStonesPass (WebGPU, Refs #193)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('discovers strictly behind ?flags=echo-stones', () => {
    const all = [{ id: 'echo-stones', module: localPassModule }] satisfies PassEntry[];
    const entry = all.find((p) => p.id === 'echo-stones');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'echo-stones')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'echo-stones')).toBe(true);
  });

  it('fast-skips empty rings, renders 4-timbre monoliths + pulses, honours occlusion, and respects reducedMotion', async () => {
    const ring = { ...debugRing(), seed: 193193n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 2.0,
        yaw: 0,
        pitch: -0.08,
        fovRad: 1.15,
        timeS: 8.2,
      },
      true,
    );

    const pass = createEchoStones() as EchoStonesPass;
    let gpuDevice: GPUDevice | null = null;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'echo-stones', module: { default: () => pass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        gpuDevice = gpu.device;
      },
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    if (!gpuDevice) throw new Error('WebGPU device unavailable');
    expect(pass.usingF16).toBe((gpuDevice as GPUDevice).features.has('shader-f16'));

    // 1. Dormant empty list -> zero draws & dark baseline.
    pass.setEchoStones([]);
    const emptyShot = await captureFrame(r);
    const emptyEnergy = sumRgb(emptyShot.rgba);
    expect(pass.stats.lastVisibleCount).toBe(0);
    expect(pass.stats.lastDrawCalls).toBe(0);

    // 2. Render all 4 timbres + harmonic pulse rings directly in front of camera.
    const stones: EchoStoneRenderItem[] = [
      {
        pos: { ts0: 0, s: 7.5, u: -2.4, h: 0.4 },
        timbre: 'crystal',
        cadence: 'beacon',
        patina: 0.1,
        activation: 0.95,
      },
      {
        pos: { ts0: 0, s: 8.2, u: -0.8, h: 0.4 },
        timbre: 'brass',
        cadence: 'welcome',
        patina: 0.3,
        activation: 0.85,
      },
      {
        pos: { ts0: 0, s: 8.2, u: 0.8, h: 0.4 },
        timbre: 'basalt',
        cadence: 'warning',
        patina: 0.4,
        activation: 0.9,
      },
      {
        pos: { ts0: 0, s: 7.5, u: 2.4, h: 0.4 },
        timbre: 'reed',
        cadence: 'wonder',
        patina: 0.2,
        activation: 0.8,
      },
    ];
    pass.setEchoStones(stones);
    const activeShot = await captureFrame(r);
    const activeEnergy = sumRgb(activeShot.rgba);
    expect(pass.stats.lastVisibleCount).toBe(4);
    expect(pass.stats.lastDrawCalls).toBe(2);
    expect(activeEnergy).toBeGreaterThan(emptyEnergy + 20_000);

    // 3. Reduced-motion freezes temporal harmonic wave propagation exact 0-byte across timeS advances (static solar angle).
    const staticSunRing = {
      ...ring,
      light: { kind: 'orbital' as const, orbit: { tiltRad: 0.4, dayLengthS: 1e12, phase: 0.25 } },
    };
    r.setRing(staticSunRing);
    pass.setReducedMotion(true);
    await captureFrame(r);
    await pass.waitForPendingPipelines();
    const rm1 = await captureFrame(r);
    view.set({ timeS: 68.9 }, false);
    const rm2 = await captureFrame(r);
    let maxDiff = 0;
    for (let i = 0; i < rm1.rgba.length; i++) {
      const d = Math.abs((rm1.rgba[i] ?? 0) - (rm2.rgba[i] ?? 0));
      if (d > maxDiff) maxDiff = d;
    }
    expect(maxDiff).toBe(0);

    // 4. Reversed-Z near occluder completely rejects monoliths behind rock face.
    pass.setReducedMotion(false);
    const rOccluded = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'occluder', module: { default: nearOccluderPass } },
        { id: 'echo-stones', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOccluded);
    rOccluded.setRing(ring);
    await rOccluded.start();
    const occludedShot = await captureFrame(rOccluded);
    expect(sumRgb(occludedShot.rgba)).toBe(emptyEnergy);
  });

  it('encodes 48 dense visible Echo-Stones within CPU/WebGPU frame budget', async () => {
    const ring = { ...debugRing(), seed: 40404n };
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 2.2, yaw: 0, pitch: -0.06, fovRad: 1.15, timeS: 3.1 }, true);
    const pass = createEchoStones() as EchoStonesPass;
    const stones: EchoStoneRenderItem[] = [];
    for (let i = 0; i < MAX_VISIBLE_ECHO_STONES; i++) {
      stones.push({
        pos: { ts0: 0, s: 8 + (i % 8) * 5, u: -14 + Math.floor(i / 8) * 5, h: 0.4 },
        timbre: ECHO_TIMBRES[i % ECHO_TIMBRES.length] ?? 'crystal',
        cadence: ECHO_CADENCES[i % ECHO_CADENCES.length] ?? 'beacon',
        patina: (i % 5) * 0.2,
        activation: 0.65,
      });
    }
    pass.setEchoStones(stones);

    const r = new Renderer({
      size: { width: 320, height: 180 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'echo-stones', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    r.frame();

    const m = await measureBudget(() => {
      r.frame();
    });
    console.log(
      `[echo-stones] 48-instance frame best=${m.ms.toFixed(3)} ms, ${m.normalisedMs.toFixed(3)} ms after runner factor ${m.runnerFactor.toFixed(2)} (real budget 0.30 ms)`,
    );
    expect(pass.stats.lastVisibleCount).toBe(MAX_VISIBLE_ECHO_STONES);
    // Real GPU/encode target <= 0.30 ms; CI shared WebGPU ceiling relaxed 10x per Rule 9.
    expect(m.normalisedMs).toBeLessThan(3.0);
  });
});
