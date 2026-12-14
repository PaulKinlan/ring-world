import { PASS_ORDER, type RingPos, type RingSpec } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import * as passModule from './pass.ts';
import {
  createWorldScreensPass,
  flag,
  WORLD_SCREENS_MIPS_WGSL,
  WORLD_SCREENS_SHADER_WGSL,
  type WorldScreensPass,
} from './pass.ts';
import {
  createWorldScreenPackScratch,
  hitWorldScreen,
  MAX_WORLD_SCREENS,
  packWorldScreensInto,
  WORLD_SCREEN_CULL_PER_M,
  WORLD_SCREEN_FAR_EMISSIVE,
  WORLD_SCREENS_FLAG,
  WORLD_SCREENS_HEADER_VEC4S,
  WORLD_SCREENS_ITEM_VEC4S,
  WORLD_SCREENS_PASS_ORDER,
  WORLD_SCREENS_UNIFORM_FLOATS,
  type WorldScreenInput,
  worldScreenBasis,
  worldScreenCullDistanceM,
  worldScreenEmissiveFade,
  worldScreenMipLevels,
  worldScreenRayFromView,
  worldScreenTextureIsDirect,
} from './screens.ts';

const ring: RingSpec = { ...debugRing(), seed: 7n };

function fakeTexture(
  over: Partial<{
    width: number;
    height: number;
    format: string;
    mipLevelCount: number;
    usage: number;
  }> = {},
): GPUTexture {
  const t = {
    width: over.width ?? 512,
    height: over.height ?? 384,
    format: over.format ?? 'rgba8unorm',
    mipLevelCount: over.mipLevelCount ?? 1,
    usage: over.usage ?? 0x04 | 0x10,
    createView: () => ({ label: 'view' }),
    destroy: () => {},
  };
  return t as unknown as GPUTexture;
}

function screen(
  id: string,
  pos: Partial<RingPos>,
  yawRad: number,
  sizeM: [number, number] = [2, 1],
  extra: Partial<WorldScreenInput> = {},
): WorldScreenInput {
  return {
    id,
    pose: { pos: { ts0: 0, s: 0, u: 0, h: 2, ...pos }, yawRad },
    sizeM,
    texture: fakeTexture(),
    ...extra,
  };
}

describe('world screens: basis and fade', () => {
  it('builds an orthonormal basis with +u on the right when the picture faces -s', () => {
    // Facing -s: the viewer looks along +s and, by the render convention, has +u on the right.
    const b = worldScreenBasis(Math.PI, 0);
    expect(b.normal[0]).toBeCloseTo(-1, 9);
    expect(b.right[1]).toBeCloseTo(1, 9);
    expect(b.up[2]).toBeCloseTo(1, 9);
    for (const yaw of [0, 0.7, -2.1]) {
      for (const pitch of [0, 0.4, -1.2, Math.PI / 2]) {
        const q = worldScreenBasis(yaw, pitch);
        const dot = (a: readonly number[], c: readonly number[]) =>
          (a[0] ?? 0) * (c[0] ?? 0) + (a[1] ?? 0) * (c[1] ?? 0) + (a[2] ?? 0) * (c[2] ?? 0);
        expect(dot(q.normal, q.normal)).toBeCloseTo(1, 9);
        expect(dot(q.right, q.right)).toBeCloseTo(1, 9);
        expect(dot(q.up, q.up)).toBeCloseTo(1, 9);
        expect(dot(q.normal, q.right)).toBeCloseTo(0, 9);
        expect(dot(q.normal, q.up)).toBeCloseTo(0, 9);
        expect(dot(q.right, q.up)).toBeCloseTo(0, 9);
      }
    }
  });

  it('dims with distance and stops drawing at the cull distance', () => {
    expect(worldScreenEmissiveFade(5, 1)).toBe(1);
    expect(worldScreenEmissiveFade(150, 1)).toBe(1);
    const mid = worldScreenEmissiveFade(300, 1);
    expect(mid).toBeLessThan(1);
    expect(mid).toBeGreaterThan(WORLD_SCREEN_FAR_EMISSIVE);
    expect(worldScreenEmissiveFade(400, 1)).toBeCloseTo(WORLD_SCREEN_FAR_EMISSIVE, 9);
    expect(worldScreenCullDistanceM(1)).toBe(WORLD_SCREEN_CULL_PER_M);
    expect(worldScreenCullDistanceM(1000)).toBeLessThanOrEqual(4000);
  });

  it('computes the mip chain and the direct-sampling rule', () => {
    expect(worldScreenMipLevels(512, 384)).toBe(10);
    expect(worldScreenMipLevels(1, 1)).toBe(1);
    expect(worldScreenTextureIsDirect(fakeTexture())).toBe(false);
    expect(worldScreenTextureIsDirect(fakeTexture({ format: 'rgba8unorm-srgb' }))).toBe(false);
    expect(
      worldScreenTextureIsDirect(fakeTexture({ format: 'rgba8unorm-srgb', mipLevelCount: 10 })),
    ).toBe(true);
  });
});

describe('world screens: hitScreen', () => {
  const cam: RingPos = { ts0: 0, s: 0, u: 0, h: 2 };
  const facingCam = screen('board', { s: 10 }, Math.PI); // 2 m x 1 m, facing back at the camera

  it('returns the centre for a ray through the centre', () => {
    const hit = hitWorldScreen(ring, worldScreenRayFromView(cam, 0, 0), [facingCam]);
    expect(hit).not.toBeNull();
    expect(hit?.id).toBe('board');
    expect(hit?.u).toBeCloseTo(0.5, 2);
    expect(hit?.v).toBeCloseTo(0.5, 2);
    expect(hit?.distanceM).toBeCloseTo(10, 2);
  });

  it('maps right and up on the picture to u growing and v shrinking', () => {
    // 0.5 m to the right (+u) and 0.25 m up: x = 0.5 / 1, y = 0.25 / 0.5.
    const hit = hitWorldScreen(ring, { origin: cam, dir: [10, 0.5, 0.25] }, [facingCam]);
    expect(hit?.u).toBeCloseTo(0.75, 2);
    expect(hit?.v).toBeCloseTo(0.25, 2);
    const corner = hitWorldScreen(ring, { origin: cam, dir: [10, -0.99, -0.49] }, [facingCam]);
    expect(corner?.u).toBeCloseTo(0.005, 2);
    expect(corner?.v).toBeCloseTo(0.99, 2);
  });

  it('misses outside the picture, from behind, and past maxDistanceM', () => {
    expect(hitWorldScreen(ring, { origin: cam, dir: [10, 1.2, 0] }, [facingCam])).toBeNull();
    const behind: RingPos = { ts0: 0, s: 20, u: 0, h: 2 };
    expect(
      hitWorldScreen(ring, worldScreenRayFromView(behind, Math.PI, 0), [facingCam]),
    ).toBeNull();
    expect(hitWorldScreen(ring, worldScreenRayFromView(cam, 0, 0), [facingCam], 5)).toBeNull();
    expect(hitWorldScreen(ring, { origin: cam, dir: [0, 0, 0] }, [facingCam])).toBeNull();
  });

  it('picks the nearest screen and wraps across s = 0', () => {
    const far = screen('far', { s: 20 }, Math.PI);
    expect(hitWorldScreen(ring, worldScreenRayFromView(cam, 0, 0), [far, facingCam])?.id).toBe(
      'board',
    );
    const circ = ring.circumferenceM;
    const nearEnd: RingPos = { ts0: 0, s: circ - 4, u: 0, h: 2 };
    const pastZero = screen('seam', { s: 6 }, Math.PI);
    const hit = hitWorldScreen(ring, worldScreenRayFromView(nearEnd, 0, 0), [pastZero]);
    expect(hit?.id).toBe('seam');
    expect(hit?.distanceM).toBeCloseTo(10, 1);
  });

  it('agrees with a tilted screen', () => {
    const tilted: WorldScreenInput = {
      ...facingCam,
      pose: { pos: facingCam.pose.pos, yawRad: Math.PI, pitchRad: 0.5 },
    };
    const hit = hitWorldScreen(ring, worldScreenRayFromView(cam, 0, 0), [tilted]);
    expect(hit?.u).toBeCloseTo(0.5, 2);
    expect(hit?.v).toBeCloseTo(0.5, 2);
  });
});

describe('world screens: packing', () => {
  const cam: RingPos = { ts0: 0, s: 0, u: 0, h: 2 };

  it('packs nothing for no screens and for screens past their cull distance', () => {
    const out = new Float32Array(WORLD_SCREENS_UNIFORM_FLOATS);
    const scratch = createWorldScreenPackScratch();
    expect(packWorldScreensInto(out, scratch, ring, cam, [])).toBe(0);
    const far = screen('far', { s: 2 * WORLD_SCREEN_CULL_PER_M }, Math.PI, [1, 0.5]);
    expect(packWorldScreensInto(out, scratch, ring, cam, [far])).toBe(0);
    expect(out[0]).toBe(0);
    expect(scratch.count).toBe(0);
  });

  it('keeps the nearest eight, nearest first', () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      screen(`s${i}`, { s: 100 - i * 7, u: (i % 3) - 1 }, Math.PI),
    );
    const out = new Float32Array(WORLD_SCREENS_UNIFORM_FLOATS);
    const scratch = createWorldScreenPackScratch();
    const n = packWorldScreensInto(out, scratch, ring, cam, many);
    expect(n).toBe(MAX_WORLD_SCREENS);
    expect(out[0]).toBe(MAX_WORLD_SCREENS);
    let prev = -1;
    for (let k = 0; k < n; k++) {
      const o = (WORLD_SCREENS_HEADER_VEC4S + k * WORLD_SCREENS_ITEM_VEC4S) * 4;
      const dist = out[o + 15] as number;
      expect(dist).toBeGreaterThanOrEqual(prev);
      prev = dist;
      // Unit normal, half-sizes in the edge vectors, bezel factors >= 1.
      expect(Math.hypot(out[o + 12] ?? 0, out[o + 13] ?? 0, out[o + 14] ?? 0)).toBeCloseTo(1, 5);
      expect(Math.hypot(out[o + 4] ?? 0, out[o + 5] ?? 0, out[o + 6] ?? 0)).toBeCloseTo(1, 5);
      expect(Math.hypot(out[o + 8] ?? 0, out[o + 9] ?? 0, out[o + 10] ?? 0)).toBeCloseTo(0.5, 5);
      expect(out[o + 7]).toBeGreaterThan(1);
      expect(out[o + 11]).toBeGreaterThan(1);
    }
    // The four farthest (s0..s3) were dropped.
    const kept = new Set(Array.from(scratch.slotInput.subarray(0, n)));
    for (const i of [0, 1, 2, 3]) expect(kept.has(i)).toBe(false);
  });

  it('skips screens with a broken pose instead of throwing', () => {
    const bad = screen('bad', { s: Number.NaN }, 0);
    const out = new Float32Array(WORLD_SCREENS_UNIFORM_FLOATS);
    expect(packWorldScreensInto(out, createWorldScreenPackScratch(), ring, cam, [bad])).toBe(0);
  });
});

interface Calls {
  beginRenderPass: number;
  draws: number;
  writeBuffer: number;
  commandEncoders: number;
  submits: number;
  mipPasses: number;
  textures: number;
}

function makeFakeDevice(calls: Calls): GPUDevice {
  const encoderPass = () => ({
    setPipeline: () => {},
    setBindGroup: () => {},
    setViewport: () => {},
    setScissorRect: () => {},
    draw: () => {
      calls.mipPasses++;
    },
    end: () => {},
  });
  const device = {
    features: new Set<string>(),
    createBindGroupLayout: (d: unknown) => d,
    createPipelineLayout: (d: unknown) => d,
    createShaderModule: (d: unknown) => d,
    createRenderPipelineAsync: async (d: GPURenderPipelineDescriptor) => ({ label: d.label }),
    createSampler: (d: unknown) => d,
    createBuffer: (d: GPUBufferDescriptor) => ({ ...d, destroy: () => {} }),
    createBindGroup: (d: unknown) => ({ d }),
    createTexture: (d: GPUTextureDescriptor) => {
      calls.textures++;
      return {
        ...d,
        width: (d.size as GPUExtent3DDict).width,
        height: (d.size as GPUExtent3DDict).height,
        mipLevelCount: d.mipLevelCount ?? 1,
        createView: () => ({}),
        destroy: () => {},
      };
    },
    createCommandEncoder: () => {
      calls.commandEncoders++;
      return { beginRenderPass: encoderPass, finish: () => ({}) };
    },
    queue: {
      writeBuffer: () => {
        calls.writeBuffer++;
      },
      submit: () => {
        calls.submits++;
      },
    },
  };
  return device as unknown as GPUDevice;
}

function makeCtx(calls: Calls, view: Partial<RingPos> = {}) {
  const encoder = {
    beginRenderPass: () => {
      calls.beginRenderPass++;
      return {
        setPipeline: () => {},
        setBindGroup: () => {},
        setViewport: () => {},
        setScissorRect: () => {},
        draw: () => {
          calls.draws++;
        },
        end: () => {},
      };
    },
  };
  return {
    device: null as unknown as GPUDevice,
    encoder: encoder as unknown as GPUCommandEncoder,
    colorView: {} as GPUTextureView,
    depthView: {} as GPUTextureView,
    frameUniforms: {} as GPUBuffer,
    view: { ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: 0, fovRad: 1, ...view },
    origin: { absS: 0, u: 0, h: 0 },
    ring,
    timeS: 0,
    quality: 'high',
    width: 320,
    height: 180,
  } as unknown as Parameters<WorldScreensPass['encode']>[0];
}

function zeroCalls(): Calls {
  return {
    beginRenderPass: 0,
    draws: 0,
    writeBuffer: 0,
    commandEncoders: 0,
    submits: 0,
    mipPasses: 0,
    textures: 0,
  };
}

describe('WorldScreensPass (fake device)', () => {
  it('is auto-discovered behind ?flags=world-screens at an opaque order before the scene copy', () => {
    expect(flag).toBe(WORLD_SCREENS_FLAG);
    expect(WORLD_SCREENS_PASS_ORDER).toBe(PASS_ORDER.groundcover + 14);
    expect(WORLD_SCREENS_PASS_ORDER).toBeLessThan(PASS_ORDER.sceneCopy);
    const all = [{ id: 'world-screens', module: passModule }] satisfies PassEntry[];
    expect(enabledPasses(all, new Set()).length).toBe(0);
    expect(enabledPasses(all, new Set([flag])).length).toBe(1);
    expect(typeof passModule.default).toBe('function');
  });

  it('uses no WGSL overrides and exposes every entry point it compiles', () => {
    expect(WORLD_SCREENS_SHADER_WGSL).not.toMatch(/^\s*override\s/m);
    expect(WORLD_SCREENS_MIPS_WGSL).not.toMatch(/^\s*override\s/m);
    for (const ep of ['fn vs(', 'fn fs(', 'fn vsPrepass(', 'fn fsPrepass(']) {
      expect(WORLD_SCREENS_SHADER_WGSL).toContain(ep);
    }
    for (const ep of ['fn vsBlit(', 'fn fsCopyLinear(', 'fn fsCopyDecode(', 'fn fsDown(']) {
      expect(WORLD_SCREENS_MIPS_WGSL).toContain(ep);
    }
  });

  it('costs zero GPU calls with zero screens', async () => {
    const calls = zeroCalls();
    const pass = createWorldScreensPass();
    await pass.init(makeFakeDevice(calls), ring);
    const before = { ...calls };
    pass.setScreens([]);
    expect(pass.hasPrepassWork).toBe(false);
    pass.encode(makeCtx(calls));
    expect(calls).toEqual(before);
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.skipReason).toBe('empty');
  });

  it('costs zero draws when every screen is past its cull distance', async () => {
    const calls = zeroCalls();
    const pass = createWorldScreensPass();
    await pass.init(makeFakeDevice(calls), ring);
    pass.setScreens([screen('far', { s: 5000 }, Math.PI, [1, 0.5])]);
    pass.encode(makeCtx(calls));
    expect(calls.beginRenderPass).toBe(0);
    expect(calls.draws).toBe(0);
    expect(calls.commandEncoders).toBe(0);
    expect(pass.stats.skipReason).toBe('none-in-range');
  });

  it('draws one quad per screen and rebuilds a mip chain only when the version changes', async () => {
    const calls = zeroCalls();
    const pass = createWorldScreensPass();
    await pass.init(makeFakeDevice(calls), ring);
    const tex = fakeTexture();
    const a = screen('a', { s: 10 }, Math.PI, [2, 1], { texture: tex, version: 1 });
    const b = screen('b', { s: 30, u: 3 }, Math.PI, [2, 1], { texture: tex, version: 1 });
    pass.setScreens([a, b]);
    pass.encode(makeCtx(calls));
    expect(pass.stats.drawCalls).toBe(2);
    expect(calls.draws).toBe(2);
    expect(pass.stats.mipRebuilds).toBe(2);
    expect(calls.textures).toBe(2);
    // 512x384 -> 10 levels: one copy + nine downsamples per screen.
    expect(calls.mipPasses).toBe(20);

    pass.encode(makeCtx(calls));
    expect(pass.stats.mipRebuilds).toBe(0);
    expect(calls.textures).toBe(2);

    pass.setScreens([{ ...a, version: 2 }, b]);
    pass.encode(makeCtx(calls));
    expect(pass.stats.mipRebuilds).toBe(1);
    expect(calls.textures).toBe(2);

    // Removing a screen frees its chain; a texture without TEXTURE_BINDING is skipped.
    pass.setScreens([{ ...a, version: 2, texture: fakeTexture({ usage: 0x10 }) }]);
    pass.encode(makeCtx(calls));
    expect(pass.stats.drawCalls).toBe(0);
    expect(pass.stats.unusable).toBe(1);
  });

  it('draws into the shared prepass, then tests against its depth without writing', async () => {
    const calls = zeroCalls();
    const pass = createWorldScreensPass();
    await pass.init(makeFakeDevice(calls), ring);
    pass.setScreens([screen('a', { s: 10 }, Math.PI, [2, 1], { version: 1 })]);
    expect(pass.hasPrepassWork).toBe(true);
    const ctx = makeCtx(calls);
    let prepassDraws = 0;
    const shared = {
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {
        prepassDraws++;
      },
    } as unknown as GPURenderPassEncoder;
    pass.prepass(ctx, shared);
    expect(prepassDraws).toBe(1);
    expect(pass.stats.prepassDrawCalls).toBe(1);
    (ctx as unknown as { prepassRan: boolean }).prepassRan = true;
    const rebuildsAfterPrepass = calls.mipPasses;
    pass.encode(ctx);
    expect(pass.stats.usedPrepassDepth).toBe(true);
    expect(pass.stats.drawCalls).toBe(1);
    // The chain was built once, in the prepass.
    expect(calls.mipPasses).toBe(rebuildsAfterPrepass);
  });

  it('hitScreen uses the screens as set', async () => {
    const calls = zeroCalls();
    const pass = createWorldScreensPass();
    expect(pass.hitScreen(worldScreenRayFromView({ ts0: 0, s: 0, u: 0, h: 2 }, 0, 0))).toBeNull();
    await pass.init(makeFakeDevice(calls), ring);
    pass.setScreens([screen('a', { s: 10 }, Math.PI)]);
    const hit = pass.hitScreen(worldScreenRayFromView({ ts0: 0, s: 0, u: 0, h: 2 }, 0, 0));
    expect(hit?.id).toBe('a');
    pass.destroy();
    expect(pass.stats.skipReason).toBe('uninitialized');
  });

  it('coalesces into ctx.sharedColorPass for prepass and writable hosts, avoids depthReadOnly write conflict, and resets lastCoalesced (#6150)', async () => {
    const calls = zeroCalls();
    const pass = createWorldScreensPass();
    await pass.init(makeFakeDevice(calls), ring);
    pass.setScreens([screen('a', { s: 10 }, Math.PI, [2, 1], { version: 1 })]);

    const sharedViewports: Array<[number, number, number, number]> = [];
    let sharedDraws = 0;
    const sharedEncoder = {
      setViewport: (x: number, y: number, w: number, h: number) =>
        sharedViewports.push([x, y, w, h]),
      setScissorRect: () => {},
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {
        sharedDraws++;
      },
    } as unknown as GPURenderPassEncoder;

    // 1. Prepass path (litTestPipeline, depthWriteEnabled: false) coalesces into read-only-depth sharedColorPass.
    const prepassEncoder = {
      setPipeline: () => {},
      setBindGroup: () => {},
      draw: () => {},
    } as unknown as GPURenderPassEncoder;
    const baseCtx = makeCtx(calls);
    pass.prepass(baseCtx, prepassEncoder);
    pass.encode({
      ...baseCtx,
      prepassRan: true,
      targets: {
        views: {},
        internalWidth: 160,
        internalHeight: 90,
        outputWidth: 320,
        outputHeight: 180,
      },
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as Parameters<WorldScreensPass['encode']>[0]);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.stats.usedPrepassDepth).toBe(true);
    expect(pass.stats.drawCalls).toBe(1);
    expect(calls.beginRenderPass).toBe(0);
    expect(sharedDraws).toBe(1);
    expect(sharedViewports).toEqual([[0, 0, 160, 90]]);

    // 2. Non-prepass writable-depth path (litPipeline, depthWriteEnabled: true) coalesces ONLY when not depthReadOnly.
    pass.encode({
      ...baseCtx,
      prepassRan: false,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: false },
    } as unknown as Parameters<WorldScreensPass['encode']>[0]);
    expect(pass.lastCoalesced).toBe(true);
    expect(pass.stats.usedPrepassDepth).toBe(false);
    expect(calls.beginRenderPass).toBe(0);
    expect(sharedDraws).toBe(2);

    // 3. Non-prepass path declines depthReadOnly sharedColorPass to prevent depth-write validation failure.
    pass.encode({
      ...baseCtx,
      prepassRan: false,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: true },
    } as unknown as Parameters<WorldScreensPass['encode']>[0]);
    expect(pass.lastCoalesced).toBe(false);
    expect(calls.beginRenderPass).toBe(1);
    expect(sharedDraws).toBe(2);

    // 4. Depthless sharedColorPass falls back cleanly to standalone pass.
    pass.encode({
      ...baseCtx,
      prepassRan: false,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: false, hasReadOnlyDepth: false },
    } as unknown as Parameters<WorldScreensPass['encode']>[0]);
    expect(pass.lastCoalesced).toBe(false);
    expect(calls.beginRenderPass).toBe(2);

    // 5. Out-of-range cull and destroy reset lastCoalesced cleanly.
    pass.encode({
      ...makeCtx(calls, { s: 5000 }),
      prepassRan: false,
      sharedColorPass: { encoder: sharedEncoder, hasDepth: true, hasReadOnlyDepth: false },
    } as unknown as Parameters<WorldScreensPass['encode']>[0]);
    expect(pass.lastCoalesced).toBe(false);
    pass.destroy();
    expect(pass.lastCoalesced).toBe(false);
  });
});
