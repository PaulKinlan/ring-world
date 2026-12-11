// Real WebGPU tests for the arch telescope eyepiece (#4931): the shader compiles, closed
// leaves the picture alone, open draws a lit patch inside the circle only, and the same
// patch is dark when the far place is in shadow.
import { lightAt } from '@arcward/light';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { telescopeAim, telescopeBasis } from './geometry.ts';
import createArchTelescopePass, { type ArchTelescopePass, flag } from './pass.ts';
import { makeTestPatch } from './test-patch.ts';

const PITCH = 0.35;
const SIZE = { width: 160, height: 90 };

function luma(f: { width: number; rgba: Uint8Array }, x: number, y: number): number {
  const o = (y * f.width + x) * 4;
  return (f.rgba[o] ?? 0) + (f.rgba[o + 1] ?? 0) + (f.rgba[o + 2] ?? 0);
}

describe('ArchTelescopePass (WebGPU, ?flags=arch-telescope)', () => {
  const renderers: Renderer[] = [];
  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  async function start(pass: ArchTelescopePass, timeS: number): Promise<Renderer> {
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: PITCH, fovRad: 1.15, timeS }, true);
    const r = new Renderer({
      size: SIZE,
      view,
      flags: new Set([flag]),
      passes: [{ id: 'arch-telescope', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(debugRing());
    await r.start();
    return r;
  }

  it('closed leaves the picture alone; open lights the patch inside the circle and nothing outside; night is dark', async () => {
    const ring = debugRing();
    const dir: [number, number, number] = [...telescopeBasis(0, PITCH).forward];
    const aim = telescopeAim(ring, { ts0: 0, s: 0, u: 0, h: 2 }, dir);
    if (!aim) throw new Error('the test aim must meet the ring');
    let nightS = -1;
    let dayS = -1;
    for (let t = 0; t < 86_400 && (nightS < 0 || dayS < 0); t += 600) {
      const l = lightAt(ring, aim.absS, aim.u, t);
      if (nightS < 0 && l.sunVisible < 0.001) nightS = t;
      if (dayS < 0 && l.sunVisible > 0.999 && l.sunDirLocal[2] > 0.5) dayS = t;
    }
    expect(nightS).toBeGreaterThanOrEqual(0);
    expect(dayS).toBeGreaterThanOrEqual(0);
    const patch = makeTestPatch({
      centreAbsS: aim.absS,
      centreU: aim.u,
      stepM: 4096,
      circumferenceM: ring.circumferenceM,
      land: [0.6, 0.6, 0.6],
      cloud: 0,
    });
    const cx = SIZE.width / 2;
    const cy = SIZE.height / 2;

    const pass = createArchTelescopePass() as ArchTelescopePass;
    const day = await start(pass, dayS);
    const closed = await captureFrame(day);
    expect(pass.lastDraws).toBe(0);
    expect(luma(closed, cx, cy)).toBe(0);

    pass.setView({ dir, zoom: 100, patch });
    const lit = await captureFrame(day);
    expect(pass.lastDraws).toBe(1);
    expect(pass.lastPatchDrawn).toBe(true);
    expect(pass.lastFarSunVisible).toBeGreaterThan(0.999);
    expect(luma(lit, cx + 5, cy + 4)).toBeGreaterThan(120);
    // Outside the eyepiece nothing is touched: the corners and the far left stay empty.
    expect(luma(lit, 2, 2)).toBe(0);
    expect(luma(lit, 10, cy)).toBe(0);
    expect(luma(lit, SIZE.width - 3, SIZE.height - 3)).toBe(0);

    pass.setView(null);
    const closedAgain = await captureFrame(day);
    expect(pass.lastDraws).toBe(0);
    expect(luma(closedAgain, cx + 5, cy + 4)).toBe(0);

    const nightPass = createArchTelescopePass() as ArchTelescopePass;
    const night = await start(nightPass, nightS);
    nightPass.setView({ dir, zoom: 100, patch });
    const dark = await captureFrame(night);
    expect(nightPass.lastPatchDrawn).toBe(true);
    expect(nightPass.lastFarSunVisible).toBeLessThan(0.001);
    expect(luma(dark, cx + 5, cy + 4)).toBeLessThan(luma(lit, cx + 5, cy + 4) / 4);
  }, 180_000);
});
