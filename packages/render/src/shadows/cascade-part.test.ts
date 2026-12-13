import { emptyViewState } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CascadeShadowPart } from './cascade-part.ts';
import { registerShadowCaster } from './casters.ts';
import { SHADOW_UNIFORM_OFFSETS } from './layout.ts';
import { ShadowsPass } from './pass.ts';
import { ShadowResources } from './resources.ts';

// Minimal WebGPU constants so unit tests run in Node without a browser or cross-file leakage.
beforeAll(() => {
  vi.stubGlobal('GPUBufferUsage', {
    COPY_SRC: 0x0004,
    COPY_DST: 0x0008,
    VERTEX: 0x0020,
    UNIFORM: 0x0040,
    STORAGE: 0x0080,
  });
  vi.stubGlobal('GPUTextureUsage', {
    COPY_SRC: 0x01,
    COPY_DST: 0x02,
    TEXTURE_BINDING: 0x04,
    STORAGE_BINDING: 0x08,
    RENDER_ATTACHMENT: 0x10,
  });
  vi.stubGlobal('GPUShaderStage', {
    VERTEX: 0x1,
    FRAGMENT: 0x2,
    COMPUTE: 0x4,
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

function createMockDevice() {
  let writeBufferCalls = 0;
  const device = {
    limits: {
      minUniformBufferOffsetAlignment: 256,
      maxTextureDimension2D: 8192,
    },
    queue: {
      writeBuffer() {
        writeBufferCalls++;
      },
      writeTexture() {},
      submit() {},
    },
    createTexture() {
      return {
        width: 2048,
        height: 2048,
        createView() {
          return {} as GPUTextureView;
        },
        destroy() {},
      } as unknown as GPUTexture;
    },
    createBuffer() {
      return { destroy() {} } as unknown as GPUBuffer;
    },
    createBindGroupLayout() {
      return {} as GPUBindGroupLayout;
    },
    createPipelineLayout() {
      return {} as GPUPipelineLayout;
    },
    createSampler() {
      return {} as GPUSampler;
    },
    createBindGroup() {
      return {} as GPUBindGroup;
    },
  } as unknown as GPUDevice;
  return {
    device,
    get writeBufferCalls() {
      return writeBufferCalls;
    },
  };
}

function createMockEncoder(): GPUCommandEncoder {
  return {
    beginRenderPass() {
      return {
        setBindGroup() {},
        end() {},
      };
    },
  } as unknown as GPUCommandEncoder;
}

const smallRing = ringSpecFromName('amber-reach', presets.small).spec;

describe('CascadeShadowPart per-layer clear tracking and activeCascadeMask', () => {
  it('skips redundant depth clears for empty cascades and re-clears only vacated dirty layers', () => {
    const mock = createMockDevice();
    const resources = ShadowResources.acquire(mock.device);
    const part = new CascadeShadowPart({
      star: (_ctx, out) => {
        out.x = 0;
        out.y = 0;
        out.z = 1;
        out.visible = 1;
        out.angularRadius = 0.0047;
      },
    });
    part.init(mock.device, smallRing, resources);

    const drawn: number[] = [];
    const caster = {
      name: 'masked-trees',
      activeCascadeMask: 0,
      prepareShadow() {},
      drawShadow(_pass: GPURenderPassEncoder, cascade: number) {
        drawn.push(cascade);
      },
    };
    const unregister = registerShadowCaster(mock.device, caster);
    const ctx = {
      device: mock.device,
      encoder: createMockEncoder(),
      view: emptyViewState(),
      ring: smallRing,
      quality: 'high' as const,
      timeS: 0,
      width: 1920,
      height: 1080,
    } as unknown as Parameters<CascadeShadowPart['encode']>[0];

    // Frame 1 with mask=0 clears all 4 dirty layers once (no draws, skips caster uniform upload)
    // and trims published GPU cascadeInfo count to 0 so lit shaders skip empty shadow map fetches.
    const writesBefore = mock.writeBufferCalls;
    part.encode(ctx, resources);
    expect(part.stats.cascades).toBe(4);
    expect(resources.uniformData[SHADOW_UNIFORM_OFFSETS.cascadeInfo]).toBe(0);
    expect(part.stats.passes).toBe(4);
    expect(drawn).toEqual([]);
    expect(mock.writeBufferCalls).toBe(writesBefore);

    // Frame 2 with mask=0 opens 0 render passes (all 4 layers already clear).
    part.encode(ctx, resources);
    expect(part.stats.passes).toBe(0);
    expect(resources.uniformData[SHADOW_UNIFORM_OFFSETS.cascadeInfo]).toBe(0);
    expect(drawn).toEqual([]);

    // Frame 2b with only cascades 0..2 active trims published GPU cascadeInfo count to 3.
    caster.activeCascadeMask = 0b0111;
    part.encode(ctx, resources);
    expect(resources.uniformData[SHADOW_UNIFORM_OFFSETS.cascadeInfo]).toBe(3);
    expect(drawn).toEqual([0, 1, 2]);
    drawn.length = 0;

    // Frame 3 with only cascades 1 and 3 active opens exactly 2 passes and publishes count 4.
    caster.activeCascadeMask = (1 << 1) | (1 << 3);
    part.encode(ctx, resources);
    expect(resources.uniformData[SHADOW_UNIFORM_OFFSETS.cascadeInfo]).toBe(4);
    expect(part.stats.passes).toBe(4);
    expect(drawn).toEqual([1, 3]);
    expect(mock.writeBufferCalls).toBe(writesBefore + 2);

    // Frame 4 back to mask=0 clears only the 2 dirty layers (1 and 3), leaving 0 and 2 untouched.
    drawn.length = 0;
    caster.activeCascadeMask = 0;
    part.encode(ctx, resources);
    expect(resources.uniformData[SHADOW_UNIFORM_OFFSETS.cascadeInfo]).toBe(0);
    expect(part.stats.passes).toBe(2);
    expect(drawn).toEqual([]);

    // Frame 5 back to steady-state mask=0 opens 0 passes again.
    part.encode(ctx, resources);
    expect(part.stats.passes).toBe(0);

    unregister();
    part.destroy();
    resources.release();
  });

  it('treats casters that omit activeCascadeMask as active on every cascade', () => {
    const mock = createMockDevice();
    const resources = ShadowResources.acquire(mock.device);
    const part = new CascadeShadowPart({
      star: (_ctx, out) => {
        out.x = 0;
        out.y = 0;
        out.z = 1;
        out.visible = 1;
        out.angularRadius = 0.0047;
      },
    });
    part.init(mock.device, smallRing, resources);

    const drawn: number[] = [];
    const unregister = registerShadowCaster(mock.device, {
      name: 'legacy-caster',
      drawShadow(_pass, cascade) {
        drawn.push(cascade);
      },
    });
    const ctx = {
      device: mock.device,
      encoder: createMockEncoder(),
      view: emptyViewState(),
      ring: smallRing,
      quality: 'high' as const,
      timeS: 0,
      width: 1920,
      height: 1080,
    } as unknown as Parameters<CascadeShadowPart['encode']>[0];

    part.encode(ctx, resources);
    expect(part.stats.passes).toBe(4);
    expect(drawn).toEqual([0, 1, 2, 3]);

    unregister();
    part.destroy();
    resources.release();
  });

  it('staggers far cascades (2, 3) with deltaCam reprojection and refreshes immediately on margin exit or caster change', () => {
    const mock = createMockDevice();
    const resources = ShadowResources.acquire(mock.device);
    const part = new CascadeShadowPart({
      star: (_ctx, out) => {
        out.x = 0.2;
        out.y = 0;
        out.z = 0.98;
        out.visible = 1;
        out.angularRadius = 0.0047;
      },
    });
    part.init(mock.device, smallRing, resources);

    const drawn: number[] = [];
    const unregister = registerShadowCaster(mock.device, {
      name: 'forest',
      drawShadow(_pass, cascade) {
        drawn.push(cascade);
      },
    });
    const view = emptyViewState();
    view.s = 100;
    view.h = 5;
    const ctx = {
      device: mock.device,
      encoder: createMockEncoder(),
      view,
      ring: smallRing,
      quality: 'high' as const,
      timeS: 0,
      width: 1920,
      height: 1080,
    } as unknown as Parameters<CascadeShadowPart['encode']>[0];

    // Frame 1: draws all 4 cascades.
    part.encode(ctx, resources);
    expect(drawn).toEqual([0, 1, 2, 3]);

    // Frame 2 with small 0.05 m walk: reuses cascades 2 & 3 cleanly, re-anchoring cascadeViewProj[2].
    const prevTx2 = resources.uniformData[2 * 16 + 12] as number;
    drawn.length = 0;
    view.s += 0.05;
    part.encode(ctx, resources);
    expect(drawn).toEqual([0, 1]);
    expect(resources.uniformData[2 * 16 + 12]).not.toBe(prevTx2);

    // Frame 3: still within cascade 2 & 3 cadence.
    drawn.length = 0;
    part.encode(ctx, resources);
    expect(drawn).toEqual([0, 1]);

    // Frame 4: cascade 2 refreshes cleanly while cascade 3 waits (staggered).
    drawn.length = 0;
    part.encode(ctx, resources);
    expect(drawn).toEqual([0, 1, 2]);

    // Frame 5: cascade 3 refreshes on the next frame (never colliding with cascade 2).
    drawn.length = 0;
    part.encode(ctx, resources);
    expect(drawn).toEqual([0, 1, 3]);

    // Large camera jump forces immediate refresh of both far cascades.
    drawn.length = 0;
    view.s += 250;
    part.encode(ctx, resources);
    expect(drawn).toEqual([0, 1, 2, 3]);

    // Registering a new caster immediately invalidates cached far cascades.
    drawn.length = 0;
    const unregisterExtra = registerShadowCaster(mock.device, {
      name: 'extra',
      drawShadow() {},
    });
    part.encode(ctx, resources);
    expect(drawn).toEqual([0, 1, 2, 3]);

    unregisterExtra();
    unregister();
    part.destroy();
    resources.release();
  });

  it('locks stationary far cascades across frames when reducedMotion is enabled and invalidates on motion', () => {
    const mock = createMockDevice();
    const resources = ShadowResources.acquire(mock.device);
    let sunX = 0.2;
    const part = new CascadeShadowPart({
      reducedMotion: true,
      star: (_ctx, out) => {
        out.x = sunX;
        out.y = 0.1;
        out.z = 0.95;
        out.visible = 1;
        out.angularRadius = 0.0047;
      },
    });
    const shadowsPass = new ShadowsPass(undefined, part);
    expect(shadowsPass.reducedMotion).toBe(true);
    part.init(mock.device, smallRing, resources);

    const drawn: number[] = [];
    const unregister = registerShadowCaster(mock.device, {
      name: 'forest',
      drawShadow(_pass, cascade) {
        drawn.push(cascade);
      },
    });
    const view = emptyViewState();
    view.s = 100;
    view.h = 5;
    const ctx = {
      device: mock.device,
      encoder: createMockEncoder(),
      view,
      ring: smallRing,
      quality: 'high' as const,
      timeS: 0,
      width: 1920,
      height: 1080,
    } as unknown as Parameters<CascadeShadowPart['encode']>[0];

    // Frame 1 draws all 4 cascades.
    part.encode(ctx, resources);
    expect(drawn).toEqual([0, 1, 2, 3]);

    // Frames 2..9 stationary: far cascades 2 & 3 stay locked without periodic cadence churn.
    for (let f = 0; f < 8; f++) {
      drawn.length = 0;
      part.encode(ctx, resources);
      expect(drawn).toEqual([0, 1]);
    }

    // Moving the star immediately invalidates and re-draws far cascades.
    drawn.length = 0;
    sunX = 0.35;
    part.encode(ctx, resources);
    expect(drawn).toEqual([0, 1, 2, 3]);

    // Toggling reducedMotion via ShadowsPass propagates to CascadeShadowPart.
    shadowsPass.setReducedMotion(false);
    expect(shadowsPass.reducedMotion).toBe(false);
    expect(part.reducedMotion).toBe(false);

    unregister();
    part.destroy();
    resources.release();
  });

  it('reuses far cascade 1 on 2-cascade laptop (?q=low) with deltaCam re-anchoring and invalidates on same-length caster swap (#5838)', () => {
    const mock = createMockDevice();
    const resources = ShadowResources.acquire(mock.device);
    const part = new CascadeShadowPart({
      star: (_ctx, out) => {
        out.x = 0.2;
        out.y = 0;
        out.z = 0.98;
        out.visible = 1;
        out.angularRadius = 0.0047;
      },
    });
    part.init(mock.device, smallRing, resources);

    const drawn: number[] = [];
    const unregisterA = registerShadowCaster(mock.device, {
      name: 'forest-a',
      drawShadow(_pass, cascade) {
        drawn.push(cascade);
      },
    });
    const view = emptyViewState();
    view.s = 100;
    view.h = 5;
    const ctx = {
      device: mock.device,
      encoder: createMockEncoder(),
      view,
      ring: smallRing,
      quality: 'low' as const,
      timeS: 0,
      width: 1920,
      height: 1080,
    } as unknown as Parameters<CascadeShadowPart['encode']>[0];

    // Frame 1: draws both laptop cascades (0 and 1).
    part.encode(ctx, resources);
    expect(drawn).toEqual([0, 1]);

    // Frames 2 & 3 with small walk: reuses cascade 1 (400 m) cleanly while re-anchoring its translation.
    const prevTx1 = resources.uniformData[16 + 12] as number;
    drawn.length = 0;
    view.s += 0.05;
    part.encode(ctx, resources);
    expect(drawn).toEqual([0]);
    expect(resources.uniformData[16 + 12]).not.toBe(prevTx1);

    drawn.length = 0;
    part.encode(ctx, resources);
    expect(drawn).toEqual([0]);

    // Frame 4: maxAge (2) reached -> refreshes cascade 1.
    drawn.length = 0;
    part.encode(ctx, resources);
    expect(drawn).toEqual([0, 1]);

    // Replacing a caster (same caster count = 1, different object) invalidates cascade 1 immediately.
    unregisterA();
    const unregisterB = registerShadowCaster(mock.device, {
      name: 'forest-b',
      drawShadow(_pass, cascade) {
        drawn.push(cascade);
      },
    });
    drawn.length = 0;
    part.encode(ctx, resources);
    expect(drawn).toEqual([0, 1]);

    unregisterB();
    part.destroy();
    resources.release();
  });
});
