// WebGPU browser tests for ?flags=shader-debug (Deliverable 3 of #187):
// - Auto-discovered behind ?flags=shader-debug (never activates unflagged).
// - Reconstructs flat datum world normal (0, 0, +1) -> blue-lavender RGB from debug-grid depth.
// - Visualizes near-to-far depth gradient and distinct sky pixels where depth == 0.
// - Renders split-screen divider and logarithmic distance contours cleanly.
import { afterEach, describe, expect, it } from 'vitest';
import debugGridFactory, { flag as debugGridFlag } from '../debug/pass.ts';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import {
  SHADER_DEBUG_ORDER,
  type ShaderDebugMode,
  ShaderDebugPass,
  flag as shaderDebugFlag,
} from './pass.ts';

const W = 128;
const H = 72;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function waitFor(fn: () => boolean, ms = 20_000): Promise<void> {
  const end = performance.now() + ms;
  while (!fn()) {
    if (performance.now() > end) throw new Error('timed out waiting for passes');
    await new Promise((res) => setTimeout(res, 10));
  }
}

function pixelAt(rgba: ArrayLike<number>, x: number, y: number): [number, number, number] {
  const o = (y * W + x) * 4;
  return [rgba[o] ?? 0, rgba[o + 1] ?? 0, rgba[o + 2] ?? 0];
}

describe('ShaderDebugPass (WebGPU)', () => {
  it('registers behind ?flags=shader-debug without activating unflagged', () => {
    const all = discoverPasses();
    expect(all.some((p) => p.id === 'shader-debug' && p.module.flag === shaderDebugFlag)).toBe(
      true,
    );
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'shader-debug')).toBe(false);
    expect(
      enabledPasses(all, new Set([shaderDebugFlag])).some((p) => p.id === 'shader-debug'),
    ).toBe(true);
    expect(SHADER_DEBUG_ORDER).toBeGreaterThan(900);
  });

  it('reconstructs flat datum normal (0, 0, +1), depth heatmap, split divider, and distance contours', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const dbgPass = new ShaderDebugPass({ mode: 'normals' });
    const view = new FakeView();
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set([debugGridFlag, shaderDebugFlag]),
      quality: 'low',
      passes: [
        { id: 'debug', module: { default: debugGridFactory, flag: debugGridFlag } },
        { id: 'shader-debug', module: { default: () => dbgPass, flag: shaderDebugFlag } },
      ],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());
    await r.start();
    r.setRing(debugRing());
    await waitFor(
      () => r.stats.passes.includes('debug') && r.stats.passes.includes('shader-debug'),
    );

    // Standing 5 m above datum looking slightly downward (-0.25 rad): top rows see sky (depth=0),
    // bottom rows see the flat h=0 datum plane whose world normal is (0, 0, +1).
    view.set({ ts0: 0, s: 0, u: 0, h: 5, yaw: 0, pitch: -0.25, fovRad: 1.2 }, true);

    // 1. Normals mode: ground pixel normal = (0, 0, +1) -> linear (0.5, 0.5, 1.0) -> after ACES+sRGB,
    // B channel is strongly dominant while R and G are equal (~0.5 linear).
    r.frame();
    const normalsImg = await captureFrame(r);
    const skyNorm = pixelAt(normalsImg.rgba, 64, 4);
    const groundNorm = pixelAt(normalsImg.rgba, 64, 60);
    expect(skyNorm[2]).toBeLessThan(90);
    expect(groundNorm[2]).toBeGreaterThan(groundNorm[0] + 25);
    expect(Math.abs(groundNorm[0] - groundNorm[1])).toBeLessThan(8);

    // 2. Depth mode: closer ground (y = 68) is warmer (higher R) than distant ground (y = 32).
    const setAndCapture = async (mode: ShaderDebugMode) => {
      dbgPass.setMode(mode);
      r.frame();
      return captureFrame(r);
    };
    const depthImg = await setAndCapture('depth');
    const nearDepth = pixelAt(depthImg.rgba, 64, 68);
    const farDepth = pixelAt(depthImg.rgba, 64, 34);
    expect(nearDepth[0]).toBeGreaterThan(farDepth[0] + 15);
    expect(farDepth[2]).toBeGreaterThan(nearDepth[2]);

    // 3. Split mode: left side matches depth, right side matches normals, center divider is bright.
    const splitImg = await setAndCapture('split');
    const leftPx = pixelAt(splitImg.rgba, 20, 60);
    const rightPx = pixelAt(splitImg.rgba, 108, 60);
    const dividerPx = pixelAt(splitImg.rgba, 64, 60);
    expect(dividerPx[0]).toBeGreaterThan(200);
    expect(dividerPx[1]).toBeGreaterThan(200);
    expect(dividerPx[2]).toBeGreaterThan(200);
    // Right side (normals) has B > R + 25 just like pure normals mode.
    expect(rightPx[2]).toBeGreaterThan(rightPx[0] + 25);
    // Left side (depth) matches depth mode pixel at (20, 60).
    const depthLeft = pixelAt(depthImg.rgba, 20, 60);
    expect(Math.abs(leftPx[0] - depthLeft[0])).toBeLessThan(4);

    // 4. Distance contours mode renders bright contour bands over ground without errors.
    const distImg = await setAndCapture('distance');
    let brightContours = 0;
    for (let y = 30; y < H; y++) {
      const [cr, cg, cb] = pixelAt(distImg.rgba, 64, y);
      if (cr > 170 && cg > 170 && cb > 170) brightContours++;
    }
    expect(brightContours).toBeGreaterThan(0);
  }, 30_000);
});
