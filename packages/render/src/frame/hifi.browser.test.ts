// Browser WebGPU integration tests for render-hifi-integration (#152):
// - Compiles all 5 neutral WGSL hook stubs and terrain's hooked shader (vs, fs, fsPrepass).
// - Verifies prepass clears `motion` to MOTION_CLEAR_VALUE = (2, 2) on empty sky pixels and
//   invokes both `'opaque'` and `'waterSurface'` prepass variants.
// - Verifies dynamic resolution + jitter hooks + output-sized history ping-pong (no resize).
// - Verifies final output hand-over to PASS_ORDER.post (850) skips M1 ToneMap and fires
//   post-tone-map hooks exactly once (whether handled by post or by Renderer).
// - Verifies TerrainPass with PrepassPass (depth compare 'equal') + SceneCopyPass + neutral
//   stubs matches M1 TerrainPass capture without prepass pixel-for-pixel.
import {
  ART_DIAL,
  ART_DIAL_DEFAULTS,
  FRAME_UNIFORMS_WGSL,
  FRAME_UNIFORM_OFFSETS as O,
  PASS_ORDER,
  RENDER_TARGETS,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import ambientAtWgsl from '../ambient/ambient-at.wgsl?raw';
import { debugRing } from '../debug/ring.ts';
import { createGpu } from '../device/device.ts';
import { buildGroundCoverShaderWgsl } from '../groundcover/pass.ts';
import { MOTION_CLEAR_VALUE, PrepassPass, flag as prepassFlag } from '../prepass/pass.ts';
import reflectionAtWgsl from '../reflections/reflection-at.wgsl?raw';
import { SceneCopyPass, flag as sceneCopyFlag } from '../scene-copy/pass.ts';
import shadowAtWgsl from '../shadows/shadow-at.wgsl?raw';
import { buildTerrainShaderWgsl, TerrainPass } from '../terrain/pass.ts';
import { selectTiles } from '../terrain/select.ts';
import { generateSyntheticTile, syntheticHeightAt } from '../terrain/synthetic.ts';
import { isSoftwareWebGpuAdapter, tierForAdapter } from '../testing/software-adapter.ts';
import { buildTreeImpostorShaderWgsl, buildTreeMeshShaderWgsl } from '../trees/pass.ts';
import foliageWgsl from '../vegetation-look/foliage.wgsl?raw';
import windWgsl from '../vegetation-look/wind.wgsl?raw';
import { composeWgsl } from '../wgsl/index.ts';
import { type FrameHookPass, HIFI_FLAG, type HifiFrameContext } from './hifi-hooks.ts';
import type { PassEntry } from './passes.ts';
import { Renderer } from './renderer.ts';
import { captureFrame, FakeView } from './testing.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

let cachedAdapter: GPUAdapter | null | undefined;
async function getWebGpuAdapter(): Promise<GPUAdapter | null> {
  if (cachedAdapter === undefined) {
    cachedAdapter = (await navigator.gpu?.requestAdapter()) ?? null;
  }
  return cachedAdapter;
}

async function waitFor(cond: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for renderer condition');
    await new Promise((res) => setTimeout(res, 10));
  }
}

function f16ToF32(h: number): number {
  const sign = (h & 0x8000) !== 0 ? -1 : 1;
  const exp = (h >> 10) & 0x1f;
  const frac = h & 0x03ff;
  if (exp === 0) return sign * (frac / 1024) * 2 ** -14;
  if (exp === 0x1f) return frac === 0 ? sign * Infinity : Number.NaN;
  return sign * (1 + frac / 1024) * 2 ** (exp - 15);
}

function preloadVisibleTiles(
  pass: TerrainPass,
  ring: RingSpec,
  cam: { ts0: number; s: number; u: number; h: number; yaw: number; pitch: number; fovRad: number },
  refH: number,
  width: number,
  height: number,
): void {
  const rk = computeRingKey(ring);
  const selected = selectTiles({
    ring,
    cam: { ts0: cam.ts0, s: cam.s, u: cam.u, h: cam.h },
    yaw: cam.yaw,
    pitch: cam.pitch,
    fovRad: cam.fovRad,
    aspect: width / height,
    viewportHeight: height,
    quality: 'low',
    refH,
    frustumCull: true,
    heightBoundsM: [-100, 1200],
  });
  for (const s of selected) {
    pass.preloadTile(generateSyntheticTile(ring, rk, s.key));
  }
}

describe('render-hifi-integration (WebGPU)', () => {
  it('compiles all 5 neutral WGSL stub hooks and the hooked terrain shader module', async (t) => {
    if (!(await getWebGpuAdapter())) return t.skip();
    const gpu = await createGpu();
    cleanups.push(() => gpu.device.destroy());

    const stubCode = composeWgsl(
      FRAME_UNIFORMS_WGSL,
      ambientAtWgsl,
      shadowAtWgsl,
      reflectionAtWgsl,
      foliageWgsl,
      windWgsl,
      /* wgsl */ `
@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  let off = windOffset(vec3<f32>(f32(i), 0.0, 0.0), 0.5, 0.2, vec4<f32>(1.0, 0.0, 0.3, 2.0));
  return vec4<f32>(off, 1.0);
}

@fragment
fn fs() -> @location(0) vec4<f32> {
  let n = vec3<f32>(0.0, 0.0, 1.0);
  let ao = ambientAt(vec2<f32>(0.5, 0.5), 1.0, 10.0);
  let sh = shadowAt(vec3<f32>(1.0, 2.0, 3.0), n);
  let rf = reflectionAt(vec2<f32>(0.5, 0.5), n, 0.2) + sampleReflectionProbe(n, 0.5);
  let lit = shadeFoliage(vec3<f32>(ao * sh) + rf, vec3<f32>(0.2), n, n, n, vec3<f32>(1.0), 0.4, sh);
  return vec4<f32>(lit, 1.0);
}
`,
    );
    for (const [label, code] of [
      ['hifi-stubs', stubCode],
      ['terrain-hooked', buildTerrainShaderWgsl()],
      ['groundcover-hooked', buildGroundCoverShaderWgsl()],
      ['trees-mesh-hooked', buildTreeMeshShaderWgsl()],
      ['trees-impostor-hooked', buildTreeImpostorShaderWgsl()],
    ] as const) {
      const mod = gpu.device.createShaderModule({ label, code });
      const info = await mod.getCompilationInfo();
      const errs = info.messages.filter((m) => m.type === 'error');
      expect(errs, `${label}: ${errs.map((e) => e.message).join('; ')}`).toEqual([]);
    }
    expect(prepassFlag).toBe(HIFI_FLAG);
    expect(sceneCopyFlag).toBe(HIFI_FLAG);
  });

  it('wires prepass motion clear (2, 2), waterSurface subpass, resolve hooks, and order-850 output hand-over', async (t) => {
    const adapter = await getWebGpuAdapter();
    if (!adapter) return t.skip();
    const tier = tierForAdapter(adapter, {
      software: { width: 50, height: 40 },
      hardware: { laptop: { width: 100, height: 80 } },
    });
    const events: string[] = [];
    let scale = 0.7;
    let historyBeforeSwap: GPUTextureView | undefined;
    let historyWriteSeen: GPUTextureView | undefined;
    let resolvedFlagAtPost = false;
    let postHooksHandledSelf = false;
    let hookCalls = 0;

    const waterMock: RenderPass = {
      name: 'water-mock',
      order: PASS_ORDER.water,
      prepassKind: 'waterSurface',
      init: async () => {},
      setRing: () => {},
      prepass: () => {
        events.push('water.prepass');
      },
      encode: (ctx) => {
        expect((ctx as HifiFrameContext).prepassRan).toBe(true);
        expect(ctx.targets?.views.sceneCopy).toBeDefined();
        expect(ctx.targets?.views.waterDepth).toBeDefined();
        expect(ctx.targets?.views.waterSurface).toBeDefined();
        events.push('water.encode');
      },
      destroy: () => {},
    };

    const resolveMock: FrameHookPass = {
      name: 'resolve-mock',
      order: PASS_ORDER.resolve,
      frameHooks: {
        internalScale: () => scale,
        jitter: (idx, _w, _h, _q, out2) => {
          out2[0] = idx % 2 === 0 ? 0.005 : -0.005;
          out2[1] = 0.0025;
        },
      },
      init: async () => {},
      setRing: () => {},
      encode: (ctx) => {
        historyBeforeSwap = ctx.targets?.views.history;
        historyWriteSeen = ctx.targets?.historyWrite;
        events.push(`resolve:${ctx.width}x${ctx.height}`);
      },
      destroy: () => {},
    };

    const postMock: RenderPass = {
      name: 'post-mock',
      order: PASS_ORDER.post,
      init: async () => {},
      setRing: () => {},
      encode: (baseCtx) => {
        const ctx = baseCtx as HifiFrameContext;
        resolvedFlagAtPost = !!ctx.resolvedHistory;
        expect(ctx.outputView).toBeDefined();
        expect(ctx.outputTexture).toBeDefined();
        // Paint bright green straight to the output texture to prove M1 ToneMap was skipped.
        const pass = ctx.encoder.beginRenderPass({
          colorAttachments: [
            {
              view: ctx.outputView as GPUTextureView,
              clearValue: { r: 0, g: 1, b: 0, a: 1 },
              loadOp: 'clear',
              storeOp: 'store',
            },
          ],
        });
        pass.end();
        if (postHooksHandledSelf && ctx.postToneMapHooks && ctx.outputView && ctx.outputTexture) {
          for (const h of ctx.postToneMapHooks) h(ctx.encoder, ctx.outputView, ctx.outputTexture);
          ctx.postToneMapHooksRan = true;
        }
        events.push('post');
      },
      destroy: () => {},
    };

    const view = new FakeView();
    view.set({ ts0: 0, s: 10, u: 0, h: 10, yaw: 0, pitch: -0.2, fovRad: 1.2 }, true);
    const passes: PassEntry[] = [
      { id: 'post-mock', module: { default: () => postMock } },
      { id: 'resolve-mock', module: { default: () => resolveMock } },
      { id: 'scene-copy', module: { default: () => new SceneCopyPass() } },
      { id: 'water-mock', module: { default: () => waterMock } },
      { id: 'prepass', module: { default: () => new PrepassPass() } },
    ];
    const r = new Renderer({
      size: { width: tier.width, height: tier.height },
      flags: new Set([HIFI_FLAG]),
      quality: 'low',
      passes,
      view,
      input: null,
    });
    cleanups.push(() => r.destroy());
    r.addPostToneMapHook(() => {
      hookCalls++;
    });

    await r.start();
    r.setRing(debugRing());
    await waitFor(() => r.stats.passes.length === 5);
    expect(r.stats.passes).toEqual([
      'prepass',
      'scene-copy',
      'water-mock',
      'resolve-mock',
      'post-mock',
    ]);

    const w0 = Math.round(tier.width * 0.7);
    const h0 = Math.round(tier.height * 0.7);
    const shot = await captureFrame(r);
    expect(events).toEqual(['water.prepass', 'water.encode', `resolve:${w0}x${h0}`, 'post']);
    expect(resolvedFlagAtPost).toBe(true);
    expect(hookCalls).toBe(1);
    expect(r.hifiTargets.frame.views.ambient).toBeUndefined();
    expect(r.hifiTargets.extentOf('history')).toEqual({ width: tier.width, height: tier.height });
    expect(r.hifiTargets.frame.views.history).toBe(historyWriteSeen);
    expect(r.hifiTargets.frame.historyWrite).toBe(historyBeforeSwap);
    // Output pixel is green (G = 255), confirming M1 ToneMap did not overwrite it with black.
    expect(shot.rgba[0]).toBe(0);
    expect(shot.rgba[1]).toBe(255);
    expect(shot.rgba[2]).toBe(0);

    // Read back pixel (0, 0) of `motion` (rg16float) and confirm clear sentinel (2, 2).
    const device = r.device as GPUDevice;
    const motionTex = r.hifiTargets.frame.textures.motion as GPUTexture;
    expect(motionTex.format).toBe(RENDER_TARGETS.motion.format);
    expect(r.hifiTargets.frame.textures.waterDepth?.format).toBe(RENDER_TARGETS.waterDepth.format);
    expect(r.hifiTargets.frame.textures.waterSurface?.format).toBe(
      RENDER_TARGETS.waterSurface.format,
    );
    const readBuf = device.createBuffer({
      size: 256,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    cleanups.push(() => readBuf.destroy());
    const enc = device.createCommandEncoder();
    enc.copyTextureToBuffer(
      { texture: motionTex },
      { buffer: readBuf, bytesPerRow: 256 },
      { width: 1, height: 1 },
    );
    device.queue.submit([enc.finish()]);
    await readBuf.mapAsync(GPUMapMode.READ);
    const u16 = new Uint16Array(readBuf.getMappedRange(0, 4));
    expect(f16ToF32(u16[0] ?? 0)).toBeCloseTo(MOTION_CLEAR_VALUE, 4);
    expect(f16ToF32(u16[1] ?? 0)).toBeCloseTo(MOTION_CLEAR_VALUE, 4);
    readBuf.unmap();

    // Changing internal resolution keeps the same output history textures and post self-hook fires once.
    const histTexAfterF0 = r.hifiTargets.frame.textures.history;
    scale = 0.6;
    postHooksHandledSelf = true;
    events.length = 0;
    const w1 = Math.round(tier.width * 0.6);
    const h1 = Math.round(tier.height * 0.6);
    r.frame();
    expect(events).toEqual(['water.prepass', 'water.encode', `resolve:${w1}x${h1}`, 'post']);
    expect(hookCalls).toBe(2);
    expect(r.hifiTargets.frame.historyWriteTexture).toBe(histTexAfterF0);
  });

  it('produces a pixel-identical terrain capture with prepass + neutral stubs vs M1 terrain alone', async (t) => {
    const adapter = await getWebGpuAdapter();
    if (!adapter) return t.skip();
    const software = isSoftwareWebGpuAdapter(adapter);
    const tier = tierForAdapter(adapter, {
      // Keep 128x72 on both hardware and software adapters so coarser 96x54 pixel centers
      // do not shift distant coplanar LOD reversed-Z ties (> 2 LSBs); still 9.2k px total.
      software: { width: 128, height: 72 },
      hardware: { laptop: { width: 128, height: 72 } },
    });
    const ring = debugRing();
    const groundH = syntheticHeightAt(ring, 0, 12, 0);
    const cam = { ts0: 0, s: 12, u: 0, h: groundH + 25, yaw: 0.25, pitch: -0.35, fovRad: 1.2 };

    const makeRun = async (withHifi: boolean) => {
      const terrain = new TerrainPass({ initialQuality: 'low' });
      const passes: PassEntry[] = [{ id: 'terrain', module: { default: () => terrain } }];
      if (withHifi) {
        passes.push({ id: 'prepass', module: { default: () => new PrepassPass() } });
        passes.push({ id: 'scene-copy', module: { default: () => new SceneCopyPass() } });
      }
      const view = new FakeView();
      view.set(cam, true);
      const r = new Renderer({
        size: { width: tier.width, height: tier.height },
        flags: new Set(withHifi ? [HIFI_FLAG] : []),
        quality: 'low',
        passes,
        view,
        input: null,
      });
      try {
        await r.start();
        r.setRing(ring);
        await waitFor(() => r.stats.passes.length === passes.length);
        preloadVisibleTiles(terrain, ring, cam, groundH, tier.width, tier.height);
        const shot = await captureFrame(r);
        expect(terrain.stats.drawnTiles).toBeGreaterThan(0);
        return shot.rgba;
      } finally {
        r.destroy();
      }
    };

    const m1 = await makeRun(false);
    const hifi = await makeRun(true);
    let nonBlack = 0;
    let differ = 0;
    let differOver2 = 0;
    let dropouts = 0;
    let firstDiff = '';
    for (let i = 0; i < m1.length; i += 4) {
      const m1Sum = (m1[i] ?? 0) + (m1[i + 1] ?? 0) + (m1[i + 2] ?? 0);
      const hifiSum = (hifi[i] ?? 0) + (hifi[i + 1] ?? 0) + (hifi[i + 2] ?? 0);
      if (m1Sum > 0) nonBlack++;
      if (m1Sum > 0 !== hifiSum > 0) dropouts++;
      const maxDelta = Math.max(
        Math.abs((m1[i] ?? 0) - (hifi[i] ?? 0)),
        Math.abs((m1[i + 1] ?? 0) - (hifi[i + 1] ?? 0)),
        Math.abs((m1[i + 2] ?? 0) - (hifi[i + 2] ?? 0)),
        Math.abs((m1[i + 3] ?? 0) - (hifi[i + 3] ?? 0)),
      );
      if (maxDelta > 0) {
        if (!firstDiff) {
          const px = i / 4;
          firstDiff = `px=(${px % tier.width},${Math.floor(px / tier.width)}) m1=[${m1[i]},${m1[i + 1]},${m1[i + 2]},${m1[i + 3]}] hifi=[${hifi[i]},${hifi[i + 1]},${hifi[i + 2]},${hifi[i + 3]}]`;
        }
        differ++;
        if (maxDelta > 2) differOver2++;
      }
    }
    const minNonBlack = software
      ? Math.round((1000 * tier.width * tier.height) / (128 * 72))
      : 1000;
    expect(nonBlack).toBeGreaterThan(minNonBlack);
    // Zero depth-equal dropout pixels; allow rare +/-2 LSB tie-breaks at exact reversed-Z depth
    // ties between coplanar distant tiles ('greater' keeps the first draw, 'equal' keeps the last;
    // observed 0/9216 on Apple Metal 3 and 1/9216 at (28,16) [181,179,170] vs [182,179,172] on SwiftShader).
    expect(dropouts, firstDiff).toBe(0);
    expect(differOver2, firstDiff).toBe(0);
    expect(differ, firstDiff).toBeLessThanOrEqual(4);
    // Two sequential full WebGPU Renderer + TerrainPass pipelines (M1 baseline + HiFi prepass)
    // can exceed Vitest's default 60 s under concurrent Linux SwiftShader CI load (#489).
  }, 120_000);

  it('forwards reused CPU artDials onto HifiFrameContext so bloom-off skips frame-0 allocation (#486)', async (t) => {
    const adapter = await getWebGpuAdapter();
    if (!adapter) return t.skip();
    const tier = tierForAdapter(adapter, {
      software: { width: 32, height: 18 },
      hardware: { laptop: { width: 64, height: 36 } },
    });
    const seenRefs: Array<readonly [number, number, number, number] | undefined> = [];
    const seenValues: Array<number[]> = [];
    let bloomAllocations = 0;

    const postMock: RenderPass = {
      name: 'post-art-dials-mock',
      order: PASS_ORDER.post,
      init: async () => {},
      setRing: () => {},
      encode: (baseCtx) => {
        const ctx = baseCtx as HifiFrameContext;
        seenRefs.push(ctx.artDials);
        seenValues.push(ctx.artDials ? [...ctx.artDials] : []);
        if ((ctx.artDials?.[ART_DIAL.bloom] ?? 1) > 0 && bloomAllocations === 0) {
          bloomAllocations++;
        }
        const pass = ctx.encoder.beginRenderPass({
          colorAttachments: [
            {
              view: ctx.outputView as GPUTextureView,
              clearValue: { r: 0, g: 0, b: 0, a: 1 },
              loadOp: 'clear',
              storeOp: 'store',
            },
          ],
        });
        pass.end();
      },
      destroy: () => {},
    };

    const view = new FakeView();
    view.set({ ts0: 0, s: 10, u: 0, h: 10, yaw: 0, pitch: -0.2, fovRad: 1.2 }, true);
    const callerTuple: [number, number, number, number] = [0.8, 1.25, 0, 0.5];
    const r = new Renderer({
      size: { width: tier.width, height: tier.height },
      flags: new Set([HIFI_FLAG]),
      quality: 'low',
      passes: [{ id: 'post-art-dials-mock', module: { default: () => postMock } }],
      view,
      input: null,
      artDials: callerTuple,
    });
    cleanups.push(() => r.destroy());

    // Mutating the caller's tuple after construction does not affect the renderer's copy.
    callerTuple[ART_DIAL.bloom] = 9;

    await r.start();
    r.setRing(debugRing());
    await waitFor(() => r.stats.passes.length === 1);

    // Frame 0: bloom is 0, so the post pass skips allocating bloom textures on startup.
    r.frame();
    expect(bloomAllocations).toBe(0);
    expect(seenRefs[0]).toBe(r.uniforms.artDials);
    expect(seenValues[0]).toEqual([0.8, 1.25, 0, 0.5]);
    expect([...r.uniforms.data.subarray(O.artDials, O.artDials + 4)]).toEqual(
      [0.8, 1.25, 0, 0.5].map(Math.fround),
    );

    // Frame 1: enabling bloom updates the same reused array reference in place.
    r.setArtDials([1, 1, 0.75, 0.25]);
    r.frame();
    expect(bloomAllocations).toBe(1);
    expect(seenRefs[1]).toBe(seenRefs[0]);
    expect(seenValues[1]).toEqual([1, 1, 0.75, 0.25]);
    expect([...r.uniforms.data.subarray(O.artDials, O.artDials + 4)]).toEqual(
      [1, 1, 0.75, 0.25].map(Math.fround),
    );

    // Frame 2: non-finite lanes fall back to ART_DIAL_DEFAULTS; null resets all lanes.
    r.setArtDials([Number.NaN, Number.POSITIVE_INFINITY, 0, 0.5]);
    r.frame();
    expect(seenRefs[2]).toBe(seenRefs[0]);
    expect(seenValues[2]).toEqual([ART_DIAL_DEFAULTS[0], ART_DIAL_DEFAULTS[1], 0, 0.5]);

    r.setArtDials(null);
    r.frame();
    expect(seenRefs[3]).toBe(seenRefs[0]);
    expect(seenValues[3]).toEqual([...ART_DIAL_DEFAULTS]);
  });
});
