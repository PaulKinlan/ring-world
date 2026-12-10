// WebGPU browser tests for ?flags=shader-debug (Deliverable 3 of #187):
// - Auto-discovered behind ?flags=shader-debug (never activates unflagged).
// - Reconstructs flat datum world normal (0, 0, +1) -> blue-lavender RGB from debug-grid depth.
// - Visualizes near-to-far depth gradient and distinct sky pixels where depth == 0.
// - Renders split-screen divider and logarithmic distance contours cleanly.
import { FRAME_UNIFORMS_BYTES, type FrameContext, PASS_ORDER } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import debugGridFactory, { DEBUG_GRID_ORDER, flag as debugGridFlag } from '../debug/pass.ts';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import * as depthPassModule from '../shader-debug-depth/pass.ts';
import * as distancePassModule from '../shader-debug-distance/pass.ts';
import * as normalsPassModule from '../shader-debug-normals/pass.ts';
import * as localPassModule from './pass.ts';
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
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out waiting for passes');
    await new Promise((res) => setTimeout(res, 10));
  }
}

function pixelAt(rgba: ArrayLike<number>, x: number, y: number): [number, number, number] {
  const o = (y * W + x) * 4;
  return [rgba[o] ?? 0, rgba[o + 1] ?? 0, rgba[o + 2] ?? 0];
}

describe('ShaderDebugPass (WebGPU)', () => {
  it('registers all four ?flags=shader-debug* modes without activating unflagged', () => {
    const all: PassEntry[] = [
      { id: 'shader-debug', module: localPassModule },
      { id: 'shader-debug-depth', module: depthPassModule },
      { id: 'shader-debug-normals', module: normalsPassModule },
      { id: 'shader-debug-distance', module: distancePassModule },
    ];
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

  it('keeps split divider, unprojected normals, and bottom-right compute probe exact under 2x TAA dynamic resolution (#1256)', async (t) => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return t.skip();
    const device = await adapter.requestDevice();
    cleanups.push(() => device.destroy());

    const intW = 64;
    const intH = 36;
    const outW = intW * 2;
    const outH = intH * 2;
    const ring = debugRing();

    const colorTex = device.createTexture({
      label: 'shader-debug-dynres-color',
      size: [intW, intH],
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const depthTex = device.createTexture({
      label: 'shader-debug-dynres-depth',
      size: [intW, intH],
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const frameBuf = device.createBuffer({
      label: 'shader-debug-dynres-frame',
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const bpr = Math.ceil((intW * 8) / 256) * 256;
    const readback = device.createBuffer({
      label: 'shader-debug-dynres-readback',
      size: bpr * intH,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    cleanups.push(() => {
      readback.destroy();
      frameBuf.destroy();
      depthTex.destroy();
      colorTex.destroy();
    });

    const debugPass = debugGridFactory();
    const shaderDbg = new ShaderDebugPass({ mode: 'split', splitX: 0.5 });
    await debugPass.init(device, ring);
    await shaderDbg.init(device, ring);
    cleanups.push(() => {
      shaderDbg.destroy();
      debugPass.destroy();
    });

    const fakeView = new FakeView();
    fakeView.set({ ts0: 0, s: 0, u: 0, h: 5, yaw: 0, pitch: -0.25, fovRad: 1.2 }, true);
    const viewState = fakeView.state;
    const writer = new FrameUniformWriter();
    writer.write({
      view: viewState,
      ring,
      toCamera: new Float64Array([0, 0, 5]),
      width: intW,
      height: intH,
      outputWidth: outW,
      outputHeight: outH,
      frameIndex: 1,
      exposure: 1,
      resetHistory: true,
    });
    device.queue.writeBuffer(frameBuf, 0, writer.data);

    const colorView = colorTex.createView();
    const depthView = depthTex.createView();
    const ctx: FrameContext = {
      device,
      encoder: null as unknown as GPUCommandEncoder,
      colorView,
      depthView,
      frameUniforms: frameBuf,
      view: viewState,
      origin: { absS: 0, u: 0, h: 0 },
      ring,
      width: intW,
      height: intH,
      quality: 'low',
      timeS: 0,
    };

    // Queue a compute probe in the bottom-right quadrant (0.75, 0.85), which exceeded
    // internalSize/viewport (0.5, 0.5) and returned sky (depth = 0) before #1256.
    const probePromise = shaderDbg.requestProbe(0.75, 0.85);

    const encoder = device.createCommandEncoder();
    // Clear color + reversed-Z depth to 0 before debug-grid draws the h=0 datum plane.
    const clearPass = encoder.beginRenderPass({
      colorAttachments: [
        { view: colorView, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] },
      ],
      depthStencilAttachment: {
        view: depthView,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 0,
      },
    });
    clearPass.end();

    const frameCtx = { ...ctx, encoder };
    debugPass.encode(frameCtx);
    shaderDbg.encode(frameCtx);
    encoder.copyTextureToBuffer({ texture: colorTex }, { buffer: readback, bytesPerRow: bpr }, [
      intW,
      intH,
    ]);
    device.queue.submit([encoder.finish()]);

    const probe = await probePromise;
    expect(probe).not.toBeNull();
    expect(probe?.depth ?? 0).toBeGreaterThan(0);
    expect(probe?.worldPos?.[2] ?? 0).toBeCloseTo(-5, 0);
    expect(probe?.normal?.[2] ?? 0).toBeGreaterThan(0.99);
    expect(Math.abs(probe?.normal?.[0] ?? 1)).toBeLessThan(0.05);
    expect(Math.abs(probe?.normal?.[1] ?? 1)).toBeLessThan(0.05);

    await readback.mapAsync(GPUMapMode.READ);
    const u16 = new Uint16Array(readback.getMappedRange().slice(0));
    readback.unmap();

    const f16ToF32 = (bits: number): number => {
      const sign = (bits & 0x8000) !== 0 ? -1 : 1;
      const exp = (bits >> 10) & 0x1f;
      const frac = bits & 0x03ff;
      if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
      if (exp === 31) return frac === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
      return sign * 2 ** (exp - 15) * (1 + frac / 1024);
    };
    const linearAt = (x: number, y: number): [number, number, number] => {
      const o = y * (bpr / 2) + x * 4;
      return [f16ToF32(u16[o] ?? 0), f16ToF32(u16[o + 1] ?? 0), f16ToF32(u16[o + 2] ?? 0)];
    };

    // 1. Center split divider sits at x = intW / 2 (32), NOT shifted off to output width (64).
    const divider = linearAt(intW / 2, 30);
    expect(divider[0]).toBeGreaterThan(1.0);
    expect(divider[1]).toBeGreaterThan(1.0);
    expect(divider[2]).toBeGreaterThan(1.0);

    // 2. Right half reconstructs exact flat datum normal (0, 0, +1) -> (0.5, 0.5, 1.0).
    const rightNormal = linearAt(52, 30);
    expect(rightNormal[0]).toBeCloseTo(0.5, 1);
    expect(rightNormal[1]).toBeCloseTo(0.5, 1);
    expect(rightNormal[2]).toBeCloseTo(1.0, 1);
  }, 30_000);
});
