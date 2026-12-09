import { PASS_ORDER } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import createLandingBeaconsPass, {
  flag,
  LANDING_BEACONS_PASS_ORDER,
  type LandingBeaconsPass,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

describe('LandingBeaconsPass (WebGPU, ?flags=landing-beacons)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('registers behind ?flags=landing-beacons and renders landing pads and sky pillars', async () => {
    const all = discoverPasses();
    const entry = all.find((p) => p.id === 'landing-beacons');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(flag);
    expect(LANDING_BEACONS_PASS_ORDER).toBeGreaterThan(PASS_ORDER.clouds);
    expect(LANDING_BEACONS_PASS_ORDER).toBeLessThan(PASS_ORDER.resolve);
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'landing-beacons')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'landing-beacons')).toBe(true);

    const ring = { ...debugRing(), seed: 999n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 35,
        yaw: 0,
        pitch: -0.05,
        fovRad: 1.15,
        timeS: 12.0,
      },
      true,
    );

    const pass = createLandingBeaconsPass() as LandingBeaconsPass;
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'landing-beacons', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    pass.setBeacons([]);
    r.frame(100);
    expect(pass.lastInstanceCount).toBe(0);

    pass.setBeacons([
      { pos: { ts0: 0, s: 120, u: 0, h: 15 }, radiusM: 14, slopeDeg: 2, state: 'locked' },
      { pos: { ts0: 0, s: 240, u: 30, h: 18 }, radiusM: 12, slopeDeg: 3, state: 'clear' },
    ]);
    r.frame(116);
    expect(pass.lastInstanceCount).toBe(2);

    const shot = await captureFrame(r);
    expect(shot.width).toBe(160);
    expect(shot.height).toBe(90);
    expect(sumRgb(shot.rgba)).toBeGreaterThan(0);
  });
});
