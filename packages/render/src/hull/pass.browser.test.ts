// Real WebGPU tests for the hull walk view (#4953): the shader compiles and draws, inside draws
// nothing at all, going in and back out leaves nothing stale (the first frame back out is the
// same picture), the deck under the lamp is lit while the stars above stay dark, and past the
// edge of the band the lit far side of the ring is there.
import type { RingSpec } from '@arcward/core';
import { lightAt } from '@arcward/light';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import createHullPass, { flag, type HullPass } from './pass.ts';
import { resolveHullScene, traceHullRay } from './scene.ts';
import { HULL_MATERIAL_IDS, type HullSurfacePatch, type HullView } from './types.ts';

const SIZE = { width: 192, height: 108 };
const DECK_H = -120;

function luma(f: { width: number; rgba: Uint8Array }, x: number, y: number): number {
  const o = (y * f.width + x) * 4;
  return (f.rgba[o] ?? 0) + (f.rgba[o + 1] ?? 0) + (f.rgba[o + 2] ?? 0);
}

function meanLuma(
  f: { width: number; height: number; rgba: Uint8Array },
  y0: number,
  y1: number,
): number {
  let sum = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < f.width; x++) {
      sum += luma(f, x, y);
      n++;
    }
  }
  return sum / Math.max(1, n);
}

function hullView(u: number, pitch: number, extra: Partial<HullView> = {}): HullView {
  return {
    active: true,
    pos: { ts0: 40, s: 10, u, h: DECK_H - 1.7 },
    deckH: DECK_H,
    yaw: 0,
    pitch,
    fovRad: 1.15,
    hatches: [{ pos: { ts0: 40, s: 22, u: u + 1.5 }, radiusM: 3 }],
    ...extra,
  };
}

describe('HullPass (WebGPU, ?flags=hull-walk)', () => {
  const renderers: Renderer[] = [];
  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  async function start(pass: HullPass, ring: RingSpec, timeS = 0): Promise<Renderer> {
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: 0, fovRad: 1.15, timeS }, true);
    const r = new Renderer({
      size: SIZE,
      view,
      flags: new Set([flag]),
      passes: [{ id: 'hull', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();
    return r;
  }

  it('inside draws nothing; outside lights the deck under the lamp, the stars stay dark; back out is the same picture', async () => {
    const ring = ringSpecFromName('hull-wb', presets.great).spec;
    const pass = createHullPass() as HullPass;
    const r = await start(pass, ring);

    const inside = await captureFrame(r);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(meanLuma(inside, 0, SIZE.height)).toBe(0);

    pass.setHullView(hullView(0, -0.45));
    const out1 = await captureFrame(r);
    expect(pass.stats.lastDrawCalls).toBe(1);
    // Lower half: the deck, lit by the suit lamp. Upper rows: space.
    const deck = meanLuma(out1, Math.floor(SIZE.height * 0.6), SIZE.height);
    const sky = meanLuma(out1, 0, 8);
    expect(deck).toBeGreaterThan(30);
    expect(deck).toBeGreaterThan(sky * 4);

    pass.setHullView(null);
    const backIn = await captureFrame(r);
    expect(pass.stats.lastDrawCalls).toBe(0);
    expect(meanLuma(backIn, 0, SIZE.height)).toBe(0);

    pass.setHullView(hullView(0, -0.45));
    const out2 = await captureFrame(r);
    let diff = 0;
    for (let i = 0; i < out1.rgba.length; i++) {
      diff = Math.max(diff, Math.abs((out1.rgba[i] ?? 0) - (out2.rgba[i] ?? 0)));
    }
    expect(diff).toBe(0);
    expect(pass.stats.transitions).toBe(3);
  }, 180_000);

  it('past the edge of the band, the lit far side of the ring shows where the CPU mirror says', async () => {
    const ring = ringSpecFromName('hull-wb-small', presets.small).spec;
    const halfW = ring.widthM / 2;
    const past = ((ring.rimWallHeightM + 200) * 1.2 * halfW) / ring.radiusM + 2000;
    const u = halfW + past;
    const R = ring.radiusM;
    const forwardRaw: [number, number, number] = [0, -u / (2 * R), 1];
    const len = Math.hypot(...forwardRaw);
    const forward: [number, number, number] = [0, forwardRaw[1] / len, forwardRaw[2] / len];
    const right: [number, number, number] = [1, 0, 0];
    const up: [number, number, number] = [
      forward[1] * right[2] - forward[2] * right[1],
      forward[2] * right[0] - forward[0] * right[2],
      forward[0] * right[1] - forward[1] * right[0],
    ];
    const view = hullView(u, 0, { basis: { forward, right, up }, hatches: [] });
    const scene = resolveHullScene(ring, view, 0);
    if (!scene) throw new Error('scene');
    const hit = traceHullRay(scene, forward);
    expect(hit.kind).toBe('far-ring');
    // A time when the far place is in daylight.
    let dayS = -1;
    for (let t = 0; t < 400_000 && dayS < 0; t += 300) {
      if (lightAt(ring, hit.sNorm * ring.circumferenceM, hit.u, t).sunVisible > 0.95) dayS = t;
    }
    expect(dayS).toBeGreaterThanOrEqual(0);
    const pass = createHullPass() as HullPass;
    const r = await start(pass, ring, dayS);
    pass.setHullView(view);
    const f = await captureFrame(r);
    expect(pass.stats.lastDrawCalls).toBe(1);
    const cx = SIZE.width / 2;
    const cy = SIZE.height / 2;
    expect(luma(f, cx, cy)).toBeGreaterThan(20);
  }, 180_000);

  it('draws near-field HullSurfacePatch radiators and scars where sampled, and reverts cleanly on clear (#5175)', async () => {
    const ring = ringSpecFromName('hull-wb-patch', presets.great).spec;
    const pass = createHullPass() as HullPass;
    const r = await start(pass, ring);

    // Lamp off so the radiator glow is unmistakably separated from the dark impact scar.
    const view = hullView(0, -0.55, { hatches: [], lampOn: false });
    pass.setHullView(view);
    const baseline = await captureFrame(r);
    expect(pass.stats.lastPatchActive).toBe(false);

    // Build a 64x64 near-field patch centred right under the eye:
    // Facing +s with outward up, right = (0, -1, 0), so +u (ju >= size/2) is screen-left
    // (glowing radiator bank) and -u (ju < size/2) is screen-right (dark impact scar).
    const size = 64;
    const n = size * size;
    const reliefM = new Float32Array(n);
    const materialId = new Uint8Array(n);
    const emissive = new Float32Array(n);
    for (let ju = 0; ju < size; ju++) {
      const isRadiator = ju >= size / 2;
      for (let is = 0; is < size; is++) {
        const idx = ju * size + is;
        if (isRadiator) {
          reliefM[idx] = 0.8;
          materialId[idx] = HULL_MATERIAL_IDS.radiator;
          emissive[idx] = 1.0;
        } else {
          reliefM[idx] = -2.5;
          materialId[idx] = HULL_MATERIAL_IDS.scar;
          emissive[idx] = 0.0;
        }
      }
    }
    const patch: HullSurfacePatch = {
      center: { ts0: 40, s: 10, u: 0 },
      spanM: 64,
      size,
      reliefM,
      materialId,
      emissive,
      revision: 1,
    };

    pass.setHullPatch(patch);
    const patched = await captureFrame(r);
    expect(pass.stats.lastPatchActive).toBe(true);
    expect(pass.stats.lastPatchUploadedBytes).toBe(size * size * 4);

    // Sample lower deck rows (y in 70%..92%): left half = radiator (warm red glow), right half = scar (dark).
    const y0 = Math.floor(SIZE.height * 0.7);
    const y1 = Math.floor(SIZE.height * 0.92);
    const leftX0 = Math.floor(SIZE.width * 0.12);
    const leftX1 = Math.floor(SIZE.width * 0.42);
    const rightX0 = Math.floor(SIZE.width * 0.58);
    const rightX1 = Math.floor(SIZE.width * 0.88);
    let radR = 0;
    let radB = 0;
    let radN = 0;
    let scarSum = 0;
    let scarN = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = leftX0; x < leftX1; x++) {
        const o = (y * patched.width + x) * 4;
        radR += patched.rgba[o] ?? 0;
        radB += patched.rgba[o + 2] ?? 0;
        radN++;
      }
      for (let x = rightX0; x < rightX1; x++) {
        scarSum += luma(patched, x, y);
        scarN++;
      }
    }
    const meanRadR = radR / Math.max(1, radN);
    const meanRadB = radB / Math.max(1, radN);
    const meanScar = scarSum / Math.max(1, scarN);
    expect(meanRadR).toBeGreaterThan(25);
    expect(meanRadR).toBeGreaterThan(meanRadB * 2.5);
    expect(meanRadR).toBeGreaterThan(meanScar * 2);

    // Clearing the patch reverts to the exact baseline procedural frame.
    pass.setHullPatch(null);
    const cleared = await captureFrame(r);
    expect(pass.stats.lastPatchActive).toBe(false);
    let maxDiff = 0;
    for (let i = 0; i < baseline.rgba.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs((baseline.rgba[i] ?? 0) - (cleared.rgba[i] ?? 0)));
    }
    expect(maxDiff).toBe(0);
  }, 180_000);
});
