// WebGPU browser tests for ?flags=shader-debug (Deliverable 3 of #187):
// - Auto-discovered behind ?flags=shader-debug (never activates unflagged).
// - Reconstructs flat datum world normal (0, 0, +1) -> blue-lavender RGB from debug-grid depth.
// - Visualizes near-to-far depth gradient and distinct sky pixels where depth == 0.
// - Renders split-screen divider and logarithmic distance contours cleanly.
import { PASS_ORDER } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import debugGridFactory, { DEBUG_GRID_ORDER, flag as debugGridFlag } from '../debug/pass.ts';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { SHADER_DEBUG_ORDER, type ShaderDebugMode, ShaderDebugPass } from './pass.ts';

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
  it('registers all four ?flags=shader-debug* modes without activating unflagged', () => {
    const all = discoverPasses();
    const expected: readonly [string, ShaderDebugMode][] = [
      ['shader-debug', 'split'],
      ['shader-debug-depth', 'depth'],
      ['shader-debug-normals', 'normals'],
      ['shader-debug-distance', 'distance'],
    ];
    for (const [f, mode] of expected) {
      const entry = all.find((p) => p.module.flag === f);
      expect(entry, `missing pass for ?flags=${f}`).toBeDefined();
      expect(enabledPasses(all, new Set()).some((p) => p.module.flag === f)).toBe(false);
      expect(enabledPasses(all, new Set([f])).some((p) => p.module.flag === f)).toBe(true);
      const instance = entry?.module.default() as ShaderDebugPass;
      expect(instance.mode).toBe(mode);
      expect(instance.name).toBe(f);
      expect(instance.order).toBeGreaterThan(DEBUG_GRID_ORDER);
      expect(instance.order).toBeLessThan(PASS_ORDER.resolve);
    }
    expect(SHADER_DEBUG_ORDER).toBeGreaterThan(DEBUG_GRID_ORDER);
    expect(SHADER_DEBUG_ORDER + 3).toBeLessThan(PASS_ORDER.resolve);
  });

  it('reconstructs flat datum normal (0, 0, +1) including viewport borders and close range, plus depth/split/distance modes', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const dbgPass = new ShaderDebugPass({ mode: 'normals' });
    const view = new FakeView();
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set([debugGridFlag, dbgPass.name]),
      quality: 'low',
      passes: [
        { id: 'debug', module: { default: debugGridFactory, flag: debugGridFlag } },
        { id: 'shader-debug', module: { default: () => dbgPass, flag: dbgPass.name } },
      ],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());
    await r.start();
    r.setRing(debugRing());
    await waitFor(() => r.stats.passes.includes('debug') && r.stats.passes.includes(dbgPass.name));

    // Standing 5 m above datum looking slightly downward (-0.25 rad): top rows see sky (depth=0),
    // bottom rows see the flat h=0 datum plane whose world normal is (0, 0, +1).
    view.set({ ts0: 0, s: 0, u: 0, h: 5, yaw: 0, pitch: -0.25, fovRad: 1.2 }, true);

    // 1. Normals mode: ground pixel normal = (0, 0, +1) -> linear (0.5, 0.5, 1.0) -> after ACES+sRGB,
    // B channel is strongly dominant while R and G are equal (~0.5 linear) both in the interior
    // AND at exact viewport borders (x = 0, x = W - 1, y = H - 1).
    r.frame();
    const normalsImg = await captureFrame(r);
    const skyNorm = pixelAt(normalsImg.rgba, 64, 4);
    const groundNorm = pixelAt(normalsImg.rgba, 64, 60);
    expect(skyNorm[2]).toBeLessThan(90);
    expect(groundNorm[2]).toBeGreaterThan(groundNorm[0] + 25);
    expect(Math.abs(groundNorm[0] - groundNorm[1])).toBeLessThan(8);

    // Viewport borders must match interior normal cleanly (no clamped-neighbour tangent artifacts).
    for (const [bx, by] of [
      [0, 60],
      [W - 1, 60],
      [64, H - 1],
      [0, H - 1],
      [W - 1, H - 1],
    ] as const) {
      const borderPx = pixelAt(normalsImg.rgba, bx, by);
      expect(Math.abs(borderPx[0] - groundNorm[0])).toBeLessThan(8);
      expect(Math.abs(borderPx[1] - groundNorm[1])).toBeLessThan(8);
      expect(Math.abs(borderPx[2] - groundNorm[2])).toBeLessThan(8);
    }

    // Close-range test (h = 0.12 m, pitch = -1.2 rad): pixel world area < 1e-6 yet normalized
    // tangents still reconstruct the flat datum normal cleanly instead of hitting an area cutoff.
    view.set({ ts0: 0, s: 0, u: 0, h: 0.12, yaw: 0, pitch: -1.2, fovRad: 1.2 }, true);
    r.frame();
    const closeNormImg = await captureFrame(r);
    const closePx = pixelAt(closeNormImg.rgba, 64, 36);
    expect(closePx[2]).toBeGreaterThan(closePx[0] + 25);
    expect(Math.abs(closePx[0] - closePx[1])).toBeLessThan(8);

    // Restore 5 m view for depth / split / distance checks.
    view.set({ ts0: 0, s: 0, u: 0, h: 5, yaw: 0, pitch: -0.25, fovRad: 1.2 }, true);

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

  it('switches modes via Renderer.setShaderDebug and probes pixel depth/worldPos/normal on demand', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const view = new FakeView();

    // Unflagged renderer must return null from probeShaderDebug without allocating probe GPU state.
    const plain = new Renderer({
      size: { width: W, height: H },
      flags: new Set([debugGridFlag]),
      quality: 'low',
      passes: [{ id: 'debug', module: { default: debugGridFactory, flag: debugGridFlag } }],
      view,
      input: null,
    });
    cleanups.push(() => plain.destroy());
    await plain.start();
    plain.setRing(debugRing());
    await waitFor(() => plain.stats.passes.includes('debug'));
    expect(await plain.probeShaderDebug(0.5, 0.5)).toBeNull();

    const dbgPass = new ShaderDebugPass({ mode: 'normals' });
    const r = new Renderer({
      size: { width: W, height: H },
      flags: new Set([debugGridFlag, dbgPass.name]),
      quality: 'low',
      passes: [
        { id: 'debug', module: { default: debugGridFactory, flag: debugGridFlag } },
        { id: 'shader-debug', module: { default: () => dbgPass, flag: dbgPass.name } },
      ],
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());
    await r.start();
    r.setRing(debugRing());
    await waitFor(() => r.stats.passes.includes('debug') && r.stats.passes.includes(dbgPass.name));

    view.set({ ts0: 0, s: 0, u: 0, h: 5, yaw: 0, pitch: -0.25, fovRad: 1.2 }, true);

    // Live switch without tearing down passes: depth -> split with shifted divider.
    r.setShaderDebug('depth');
    r.frame();
    const depthImg = await captureFrame(r);
    const farPx = pixelAt(depthImg.rgba, 20, 60);

    r.setShaderDebug('split', 0.25);
    r.frame();
    const splitImg = await captureFrame(r);
    const dividerPx = pixelAt(splitImg.rgba, Math.round(W * 0.25), 60);
    expect(dividerPx[0]).toBeGreaterThan(200);
    const leftDepthPx = pixelAt(splitImg.rgba, 12, 60);
    expect(Math.abs(leftDepthPx[0] - farPx[0])).toBeLessThan(12);

    // On-demand 1x1 probe: ground pixel reconstructs flat datum (h = 0, ~5 m below eye, normal (0, 0, +1)).
    const groundPromise = r.probeShaderDebug(0.5, 60 / H);
    r.frame();
    const ground = await groundPromise;
    expect(ground).not.toBeNull();
    expect(ground?.depth ?? 0).toBeGreaterThan(0);
    expect(ground?.distanceM ?? 0).toBeGreaterThan(5);
    expect(ground?.worldPos?.[2] ?? 0).toBeLessThan(-4.5);
    expect(ground?.normal?.[2] ?? 0).toBeGreaterThan(0.99);
    expect(Math.abs(ground?.normal?.[0] ?? 1)).toBeLessThan(0.05);
    expect(Math.abs(ground?.normal?.[1] ?? 1)).toBeLessThan(0.05);

    // Sky pixel returns zero depth, Infinity distance, and null vectors.
    const skyPromise = r.probeShaderDebug(0.5, 4 / H);
    r.frame();
    const sky = await skyPromise;
    expect(sky).toEqual({
      normX: 0.5,
      normY: 4 / H,
      depth: 0,
      distanceM: Number.POSITIVE_INFINITY,
      worldPos: null,
      normal: null,
    });
  }, 30_000);
});
