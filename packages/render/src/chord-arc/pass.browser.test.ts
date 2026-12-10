import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import type { ChordArcPointInput } from './arc.ts';
import * as localPassModule from './pass.ts';
import createChordArcPass, { CHORD_ARC_PASS_ORDER, type ChordArcPass, flag } from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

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

function makeScenicArcPoints(): ChordArcPointInput[] {
  const pts: ChordArcPointInput[] = [];
  for (let i = 0; i < 32; i++) {
    const t = i / 31;
    pts.push({
      pos: {
        ts0: 0,
        s: 120 + t * 24_000,
        u: (t - 0.5) * 400,
        h: 80 + Math.sin(t * Math.PI) * 14_000,
      },
      tNorm: t,
      effectiveG: 1 - Math.sin(t * Math.PI) * 0.85,
    });
  }
  return pts;
}

describe('ChordArcPass (WebGPU, ?flags=chord-arc)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders luminous 3D ballistic ribbon, apex marker, and landing ring with depth occlusion and coalescing', async () => {
    const all = [{ id: 'chord-arc', module: localPassModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'chord-arc')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'chord-arc')).toBe(true);
    expect(CHORD_ARC_PASS_ORDER).toBe(PASS_ORDER.clouds + 38);

    const ring = { ...debugRing(), seed: 736888n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 120,
        yaw: 0,
        pitch: 0.35,
        fovRad: 1.15,
        timeS: 4.2,
      },
      true,
    );

    const pass = createChordArcPass() as ChordArcPass;
    let device: GPUDevice | null = null;

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'chord-arc', module: { default: () => pass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        device = gpu.device;
      },
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    if (!device) throw new Error('WebGPU device unavailable');
    const gpuDevice = device as GPUDevice;

    // 1. Empty arc emits zero GPU work and zero lit pixels.
    const emptyFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('empty');
    expect(sumRgb(emptyFrame.rgba)).toBe(0);

    // 2. Populated ballistic arc renders luminous ribbon + apex + target ring with 0 validation errors.
    const pts = makeScenicArcPoints();
    pass.setArc({
      points: pts,
      airTopM: 8_000,
      apexAltM: 14_080,
      phase: 'ballistic-coast',
      progressNorm: 0.25,
      intensity: 1.2,
    });

    gpuDevice.pushErrorScope('validation');
    const litFrame = await captureFrame(r);
    await gpuDevice.queue.onSubmittedWorkDone();
    expect(await gpuDevice.popErrorScope()).toBeNull();

    expect(pass.lastActive).toBe(true);
    expect(pass.usingF16).toBe(gpuDevice.features.has('shader-f16'));
    expect(pass.lastUsedF16).toBe(pass.usingF16);
    expect(pass.lastSegmentCount).toBe(31);
    expect(pass.lastInstanceCount).toBe(33); // 31 ribbon segments + 1 apex + 1 target ring
    expect(sumRgb(litFrame.rgba)).toBeGreaterThan(2000);

    // 3. Reduced motion still renders cleanly with zero motion flicker & 0-byte steady-state upload skip.
    pass.setReducedMotion(true);
    const rmFrame = await captureFrame(r);
    expect(pass.lastActive).toBe(true);
    expect(sumRgb(rmFrame.rgba)).toBeGreaterThan(1500);
    view.set({ timeS: 64.2 }, true);
    const rmFrame2 = await captureFrame(r);
    expect(pass.lastUploadedBytes).toBe(0);
    expect(sumRgb(rmFrame2.rgba)).toBe(sumRgb(rmFrame.rgba));

    // 4. Dormant setActive(false) emits zero GPU draws and zero pixels.
    pass.setActive(false);
    const dormantFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('inactive');
    expect(sumRgb(dormantFrame.rgba)).toBe(0);

    // 5. Reversed-Z depth occlusion hides the ribbon cleanly behind a near foreground depth wall.
    const occPass = createChordArcPass() as ChordArcPass;
    occPass.setArc({ points: pts, airTopM: 8_000, apexAltM: 14_080, intensity: 1.2 });
    const rOcc = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'chord-arc', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastInstanceCount).toBe(33);
    expect(sumRgb(occFrame.rgba)).toBe(0);
  });
});
