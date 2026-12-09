import { PASS_ORDER } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import createCraftGhostPass, { CRAFT_GHOST_PASS_ORDER, type CraftGhostPass, flag } from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

describe('CraftGhostPass (WebGPU, ?flags=craft-ghost)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('registers behind ?flags=craft-ghost and renders holographic ghost silhouette and wake trail', async () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'craft-ghost');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(CRAFT_GHOST_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(CRAFT_GHOST_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'craft-ghost')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'craft-ghost')).toBe(true);

    const ring = { ...debugRing(), seed: 888n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: 0.04,
        fovRad: 1.15,
        timeS: 12.0,
      },
      true,
    );

    const pass = createCraftGhostPass() as CraftGhostPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'craft-ghost', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    pass.setGhostPose(null);
    r.frame(100);
    expect(pass.lastInstanceCount).toBe(0);

    pass.setGhostPose({
      pos: { ts0: 0, s: 90, u: 0, h: 44 },
      yaw: 0.1,
      roll: 0.2,
      speedMps: 140,
      boostActive: true,
      mode: 'champion',
      trail: [
        { pos: { ts0: 0, s: 75, u: -2, h: 43 }, age01: 0.2, boostActive: true },
        { pos: { ts0: 0, s: 60, u: -4, h: 42 }, age01: 0.5, boostActive: false },
      ],
    });
    r.frame(116);
    expect(pass.lastInstanceCount).toBe(3);

    const shot = await captureFrame(r);
    expect(shot.width).toBe(160);
    expect(shot.height).toBe(90);
    expect(sumRgb(shot.rgba)).toBeGreaterThan(0);
  });
});
