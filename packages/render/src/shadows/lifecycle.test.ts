import { emptyViewState } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { HifiTargets } from '../frame/hifi-targets.ts';
import { TextureOutput } from '../frame/output.ts';
import { SceneTargets } from '../frame/targets.ts';
import { CascadeShadowPart } from './cascade-part.ts';
import { registerShadowCaster, unregisterShadowCaster } from './casters.ts';
import { ContactShadowPass } from './contact.ts';
import contactBodyWgsl from './contact.wgsl?raw';
import { CONTACT_SHADOWS_PASS_ORDER, ContactShadowsRenderPass } from './contact-pass.ts';
import { FunctionTerrainSource } from './function-source.ts';
import { HeightfieldPart } from './heightfield.ts';
import heightfieldMarchWgsl from './heightfield-march.wgsl?raw';
import { SHADOW_UNIFORM_FLOATS, SHADOW_UNIFORM_OFFSETS } from './layout.ts';
import { ShadowsPass } from './pass.ts';
import { ShadowResources } from './resources.ts';
import shadowSampleWgsl from './shadow-sample.wgsl?raw';

// Minimal WebGPU constants so lifecycle tests run in Node without a browser.
const g = globalThis as unknown as {
  GPUBufferUsage?: Record<string, number>;
  GPUTextureUsage?: Record<string, number>;
  GPUShaderStage?: Record<string, number>;
};
if (!g.GPUBufferUsage) {
  g.GPUBufferUsage = {
    COPY_SRC: 0x0004,
    COPY_DST: 0x0008,
    VERTEX: 0x0020,
    UNIFORM: 0x0040,
    STORAGE: 0x0080,
  };
}
if (!g.GPUTextureUsage) {
  g.GPUTextureUsage = {
    COPY_SRC: 0x01,
    COPY_DST: 0x02,
    TEXTURE_BINDING: 0x04,
    STORAGE_BINDING: 0x08,
    RENDER_ATTACHMENT: 0x10,
  };
}
if (!g.GPUShaderStage) {
  g.GPUShaderStage = {
    VERTEX: 0x1,
    FRAGMENT: 0x2,
    COMPUTE: 0x4,
  };
}

interface TrackedTex {
  label?: string;
  width: number;
  height: number;
  destroyed: boolean;
  createView(): GPUTextureView;
  destroy(): void;
}

interface TrackedBuf {
  label?: string;
  size: number;
  destroyed: boolean;
  destroy(): void;
}

interface FakeDeviceFailures {
  failTextureOnCall?: number;
  failBufferOnCall?: number;
  failBindGroupOnCall?: number;
  failViewOnCall?: number;
}

function createFakeDevice(failures?: FakeDeviceFailures) {
  const textures: TrackedTex[] = [];
  const buffers: TrackedBuf[] = [];
  let texCall = 0;
  let bufCall = 0;
  let bgCall = 0;
  let viewCall = 0;
  const device = {
    limits: {
      minUniformBufferOffsetAlignment: 256,
      maxTextureDimension2D: 8192,
    },
    queue: {
      writeBuffer() {},
      writeTexture() {},
      submit() {},
    },
    createTexture(desc: GPUTextureDescriptor) {
      texCall++;
      if (failures?.failTextureOnCall === texCall) {
        throw new Error(`mock OOM createTexture #${texCall}`);
      }
      const sz = desc.size as GPUExtent3DDict;
      const tex: TrackedTex = {
        label: desc.label,
        width: sz.width,
        height: sz.height ?? 1,
        destroyed: false,
        createView() {
          viewCall++;
          if (failures?.failViewOnCall === viewCall) {
            throw new Error(`mock OOM createView #${viewCall}`);
          }
          return { label: desc.label } as unknown as GPUTextureView;
        },
        destroy() {
          tex.destroyed = true;
        },
      };
      textures.push(tex);
      return tex as unknown as GPUTexture;
    },
    createBuffer(desc: GPUBufferDescriptor) {
      bufCall++;
      if (failures?.failBufferOnCall === bufCall) {
        throw new Error(`mock OOM createBuffer #${bufCall}`);
      }
      const buf: TrackedBuf = {
        label: desc.label,
        size: desc.size,
        destroyed: false,
        destroy() {
          buf.destroyed = true;
        },
      };
      buffers.push(buf);
      return buf as unknown as GPUBuffer;
    },
    createBindGroupLayout(desc: GPUBindGroupLayoutDescriptor) {
      return { label: desc.label } as unknown as GPUBindGroupLayout;
    },
    createPipelineLayout() {
      return {} as unknown as GPUPipelineLayout;
    },
    createShaderModule() {
      return {} as unknown as GPUShaderModule;
    },
    createRenderPipeline() {
      return {} as unknown as GPURenderPipeline;
    },
    createComputePipeline() {
      return {} as unknown as GPUComputePipeline;
    },
    createSampler() {
      return {} as unknown as GPUSampler;
    },
    createBindGroup() {
      bgCall++;
      if (failures?.failBindGroupOnCall === bgCall) {
        throw new Error(`mock OOM createBindGroup #${bgCall}`);
      }
      return {} as unknown as GPUBindGroup;
    },
  } as unknown as GPUDevice;
  return { device, textures, buffers };
}

function createFakeEncoder(): GPUCommandEncoder {
  return {
    beginComputePass() {
      return {
        setPipeline() {},
        setBindGroup() {},
        dispatchWorkgroups() {},
        end() {},
      };
    },
    beginRenderPass() {
      return {
        end() {},
      };
    },
  } as unknown as GPUCommandEncoder;
}

const smallRing = ringSpecFromName('amber-reach', presets.small).spec;

describe('render core GPU lifecycle and target dimension guards', () => {
  it('destroys previous HeightfieldPart GPU resources on re-init', () => {
    const { device, textures, buffers } = createFakeDevice();
    const resources = ShadowResources.acquire(device);
    const part = new HeightfieldPart();
    const texBefore = textures.length;
    const bufBefore = buffers.length;

    part.init(device, smallRing, resources);
    const firstTex = textures.slice(texBefore);
    const firstBuf = buffers.slice(bufBefore);
    expect(firstTex).toHaveLength(6);
    expect(firstBuf).toHaveLength(4);
    expect(firstTex.every((t) => !t.destroyed)).toBe(true);
    expect(firstBuf.every((b) => !b.destroyed)).toBe(true);

    part.init(device, smallRing, resources);
    expect(firstTex.every((t) => t.destroyed)).toBe(true);
    expect(firstBuf.every((b) => b.destroyed)).toBe(true);

    part.destroy();
    expect(textures.slice(texBefore).every((t) => t.destroyed)).toBe(true);
    expect(buffers.slice(bufBefore).every((b) => b.destroyed)).toBe(true);
    resources.release();
  });

  it('destroys previous CascadeShadowPart buffer on re-init', () => {
    const { device, buffers } = createFakeDevice();
    const resources = ShadowResources.acquire(device);
    const part = new CascadeShadowPart();
    const bufBefore = buffers.length;

    part.init(device, smallRing, resources);
    const firstBuf = buffers[bufBefore] as TrackedBuf;
    expect(firstBuf.destroyed).toBe(false);

    part.init(device, smallRing, resources);
    expect(firstBuf.destroyed).toBe(true);

    part.destroy();
    expect(buffers.slice(bufBefore).every((b) => b.destroyed)).toBe(true);
    resources.release();
  });

  it('destroys ContactShadowPass screen texture on hero -> laptop downgrade and guards 0/NaN size', () => {
    const { device, textures } = createFakeDevice();
    const resources = ShadowResources.acquire(device);
    const pass = new ContactShadowPass(device);
    const encoder = createFakeEncoder();
    const frameBuf = {} as GPUBuffer;
    const depthView = {} as GPUTextureView;

    // Clamps 0 / NaN viewport sizes to 1x1 rather than throwing a validation error.
    pass.encode(encoder, resources, frameBuf, depthView, 0, Number.NaN, 'high');
    const clampedTex = textures[textures.length - 1] as TrackedTex;
    expect(clampedTex.width).toBe(1);
    expect(clampedTex.height).toBe(1);
    expect(pass.texture).not.toBeNull();

    // Downgrading to a laptop tier detaches the screen-sized contact texture from ShadowResources
    // immediately while deferring GPU destruction across the active command buffer (#1190).
    pass.encode(encoder, resources, frameBuf, depthView, 1920, 1080, 'low');
    expect(clampedTex.destroyed).toBe(false);
    expect(pass.texture).toBeNull();
    expect(pass.view).toBeNull();
    // Two subsequent frames (or destroy()) flush the deferred retirement queue cleanly.
    pass.encode(encoder, resources, frameBuf, depthView, 1920, 1080, 'low');
    pass.encode(encoder, resources, frameBuf, depthView, 1920, 1080, 'low');
    expect(clampedTex.destroyed).toBe(true);

    pass.destroy();
    resources.release();
  });

  it('clamps non-finite and non-positive extents in SceneTargets, TextureOutput, and HifiTargets depthCopy', () => {
    const { device, textures } = createFakeDevice();

    const scene = new SceneTargets();
    expect(scene.ensure(device, 0, -10)).toBe(true);
    expect([scene.width, scene.height]).toEqual([1, 1]);
    expect(scene.ensure(device, Number.NaN, Number.POSITIVE_INFINITY)).toBe(false);
    scene.destroy();
    expect([scene.width, scene.height]).toEqual([0, 0]);

    const out = new TextureOutput(device, 0, Number.NaN);
    expect([out.width, out.height]).toEqual([1, 1]);
    const outTex = out.current();
    expect([outTex.width, outTex.height]).toEqual([1, 1]);
    out.resize(-5, 0);
    expect([out.width, out.height]).toEqual([1, 1]);
    out.destroy();

    const hifi = new HifiTargets();
    hifi.frame.requestDepthCopy();
    hifi.ensure(device, 'laptop', 0, Number.NaN, 0, -2);
    expect(hifi.frame.depthCopyTexture?.width).toBe(1);
    expect(hifi.frame.depthCopyTexture?.height).toBe(1);
    expect(hifi.frame.internalWidth).toBe(1);
    expect(hifi.frame.internalHeight).toBe(1);
    hifi.destroy();

    expect(textures.every((t) => t.destroyed)).toBe(true);
  });

  it('destroys partial GPU resources on OOM/init failures across shadow classes (#848)', async () => {
    // 1. ShadowResources constructor OOM on texture #2 (#noHf) destroys #noCascades + uniformBuffer.
    {
      const { device, textures, buffers } = createFakeDevice({ failTextureOnCall: 2 });
      expect(() => ShadowResources.acquire(device)).toThrow(/createTexture #2/);
      expect(textures.every((t) => t.destroyed)).toBe(true);
      expect(buffers.every((b) => b.destroyed)).toBe(true);
    }

    // 2. HeightfieldPart.init OOM on texture #3 destroys first 2 textures.
    {
      const { device, textures, buffers } = createFakeDevice({ failTextureOnCall: 6 });
      const resources = ShadowResources.acquire(device);
      const part = new HeightfieldPart();
      expect(() => part.init(device, smallRing, resources)).toThrow(/createTexture #6/);
      expect(textures.slice(3).every((t) => t.destroyed)).toBe(true);
      resources.release();
      expect(textures.every((t) => t.destroyed)).toBe(true);
      expect(buffers.every((b) => b.destroyed)).toBe(true);
    }

    // 3. CascadeShadowPart.init OOM on bindGroup destroys #casterBuffer; #makeMaps preserves old map on view OOM.
    {
      const { device, buffers } = createFakeDevice({ failBindGroupOnCall: 1 });
      const resources = ShadowResources.acquire(device);
      const part = new CascadeShadowPart();
      expect(() => part.init(device, smallRing, resources)).toThrow(/createBindGroup #1/);
      expect(buffers.slice(1).every((b) => b.destroyed)).toBe(true);
      resources.release();
    }
    {
      // ShadowResources calls 3 createView, first #makeMaps calls 1 + 2 = 3 createView, second #makeMaps hits view #8.
      const { device, textures } = createFakeDevice({ failViewOnCall: 8 });
      const resources = ShadowResources.acquire(device);
      const part = new CascadeShadowPart();
      part.init(device, smallRing, resources);
      const encoder = createFakeEncoder();
      const fakeCtx = {
        encoder,
        view: emptyViewState(),
        ring: smallRing,
        quality: 'low' as const,
        width: 1920,
        height: 1080,
      } as unknown as Parameters<CascadeShadowPart['encode']>[0];
      part.encode(fakeCtx, resources);
      const lowTex = part.texture;
      expect(lowTex).not.toBeNull();

      expect(() => part.encode({ ...fakeCtx, quality: 'high' }, resources)).toThrow(
        /createView #8/,
      );
      // New cascade texture destroyed cleanly; original low-tier texture preserved live.
      expect(part.texture).toBe(lowTex);
      expect(textures[textures.length - 1]?.destroyed).toBe(true);
      expect(textures[textures.length - 2]?.destroyed).toBe(false);
      part.destroy();
      resources.release();
      expect(textures.every((t) => t.destroyed)).toBe(true);
    }

    // 4. ShadowsPass.init partial failure (cascades fails after heightfield) cleans heightfield and releases ShadowResources.
    {
      const { device, textures, buffers } = createFakeDevice({ failBufferOnCall: 4 });
      const pass = new ShadowsPass();
      await expect(pass.init(device, smallRing)).rejects.toThrow(/createBuffer #4/);
      expect(pass.resources).toBeNull();
      expect(textures.every((t) => t.destroyed)).toBe(true);
      expect(buffers.every((b) => b.destroyed)).toBe(true);
    }

    // 5. ContactShadowPass constructor OOM on createView destroys #fallbackNr; resize OOM keeps old texture.
    {
      const { device, textures } = createFakeDevice({ failViewOnCall: 1 });
      expect(() => new ContactShadowPass(device)).toThrow(/createView #1/);
      expect(textures.every((t) => t.destroyed)).toBe(true);
    }
    {
      // ShadowResources calls 3 createView, ContactShadowPass constructor calls 1, first encode calls 1 (#5), resize hits #6.
      const { device, textures } = createFakeDevice({ failViewOnCall: 6 });
      const resources = ShadowResources.acquire(device);
      const pass = new ContactShadowPass(device);
      const encoder = createFakeEncoder();
      const frameBuf = {} as GPUBuffer;
      const depthView = {} as GPUTextureView;
      pass.encode(encoder, resources, frameBuf, depthView, 640, 360, 'high');
      const prevTex = pass.texture;
      expect(() => pass.encode(encoder, resources, frameBuf, depthView, 1280, 720, 'high')).toThrow(
        /createView #6/,
      );
      expect(pass.texture).toBe(prevTex);
      expect(textures[textures.length - 1]?.destroyed).toBe(true);
      expect(textures[textures.length - 2]?.destroyed).toBe(false);
      pass.destroy();
      resources.release();
      expect(textures.every((t) => t.destroyed)).toBe(true);
    }
  });

  it('guards HeightfieldPart/ContactShadowPass non-finite inputs & post-destroy encode and skips redundant uniform uploads (#951)', () => {
    let writeBufCalls = 0;
    const { device, textures } = createFakeDevice();
    device.queue.writeBuffer = () => {
      writeBufCalls++;
    };
    const resources = ShadowResources.acquire(device);
    const encoder = createFakeEncoder();

    // 1. HeightfieldPart guards non-finite view inputs and skips redundant markDirty() on unchanged frames.
    const hf = new HeightfieldPart();
    hf.init(device, smallRing, resources);
    const baseCtx = {
      encoder,
      view: emptyViewState(),
      ring: smallRing,
      quality: 'low' as const,
      width: 1280,
      height: 720,
    } as unknown as Parameters<HeightfieldPart['encode']>[0];

    hf.encode(baseCtx, resources);
    resources.flush();
    expect(writeBufCalls).toBe(1);

    // Identical second frame with source === null must not trigger another writeBuffer.
    hf.encode(baseCtx, resources);
    resources.flush();
    expect(writeBufCalls).toBe(1);

    // Non-finite view inputs must not poison ShadowResources.uniformData with NaN.
    hf.encode(
      {
        ...baseCtx,
        view: { ...baseCtx.view, u: Number.NaN, h: Number.POSITIVE_INFINITY },
      },
      resources,
    );
    for (let i = 0; i < resources.uniformData.length; i++) {
      expect(Number.isFinite(resources.uniformData[i])).toBe(true);
    }
    hf.destroy();

    // 2. CascadeShadowPart skips starSource evaluation when no shadow casters are registered.
    let starCalls = 0;
    const cascades = new CascadeShadowPart({
      star: (_ctx, out) => {
        starCalls++;
        out.x = 0;
        out.y = 0;
        out.z = 1;
        out.visible = 1;
        return out;
      },
    });
    cascades.init(device, smallRing, resources);
    cascades.encode(baseCtx, resources);
    expect(starCalls).toBe(0);
    cascades.destroy();

    // 3. ContactShadowPass clamps oversized viewports to maxTextureDimension2D and no-ops after destroy().
    const contact = new ContactShadowPass(device);
    const frameBuf = {} as GPUBuffer;
    const depthView = {} as GPUTextureView;
    contact.encode(encoder, resources, frameBuf, depthView, 99_999, 100_000, 'high');
    const clampedTex = textures[textures.length - 1] as TrackedTex;
    expect(clampedTex.width).toBe(8192);
    expect(clampedTex.height).toBe(8192);

    const countBeforeDestroy = textures.length;
    contact.destroy();
    contact.encode(encoder, resources, frameBuf, depthView, 1280, 720, 'high');
    expect(textures.length).toBe(countBeforeDestroy);

    resources.release();
    expect(textures.every((t) => t.destroyed)).toBe(true);
  });

  it('wires ContactShadowsRenderPass cleanly after prepass, releases on prepass-off/laptop, and rolls back on OOM (#1056)', async () => {
    const { device, textures } = createFakeDevice();
    const encoder = createFakeEncoder();
    const pass = new ContactShadowsRenderPass();
    expect(pass.name).toBe('contact-shadows');
    expect(pass.order).toBe(CONTACT_SHADOWS_PASS_ORDER);

    await pass.init(device, smallRing);
    const resources = pass.resources;
    expect(resources).not.toBeNull();

    const frameUniforms = {} as GPUBuffer;
    const depthView = {} as GPUTextureView;
    const normalView = {} as GPUTextureView;
    const baseCtx = {
      device,
      encoder,
      colorView: {} as GPUTextureView,
      depthView,
      frameUniforms,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 1.7 },
      ring: smallRing,
      timeS: 0,
      quality: 'high' as const,
      width: 1280,
      height: 720,
      prepassRan: false,
      targets: {
        internalWidth: 1280,
        internalHeight: 720,
        views: { normalRoughness: normalView },
      },
    } as unknown as Parameters<ContactShadowsRenderPass['encode']>[0];

    // 1. Without prepassRan, no contact shadow target is allocated and contactInfo.x remains 0.
    pass.encode(baseCtx);
    expect(pass.contact?.texture).toBeNull();
    expect(resources?.uniformData[SHADOW_UNIFORM_OFFSETS.contactInfo]).toBe(0);

    // 2. With prepassRan on hero ('high'), allocates target and enables contactInfo.x = 1.
    pass.encode({ ...baseCtx, prepassRan: true } as typeof baseCtx);
    const activeTex = pass.contact?.texture as unknown as TrackedTex | null;
    expect(activeTex).not.toBeNull();
    expect(activeTex?.width).toBe(1280);
    expect(activeTex?.height).toBe(720);
    expect(resources?.uniformData[SHADOW_UNIFORM_OFFSETS.contactInfo]).toBe(1);

    // 3. Dropping prepassRan detaches contactInfo.x = 0 immediately and defers texture destroy (#1190).
    pass.encode(baseCtx);
    expect(activeTex?.destroyed).toBe(false);
    expect(pass.contact?.texture).toBeNull();
    expect(resources?.uniformData[SHADOW_UNIFORM_OFFSETS.contactInfo]).toBe(0);

    // 4. Re-enabling then switching to laptop ('low') retires the second target cleanly and flushes activeTex.
    pass.encode({ ...baseCtx, prepassRan: true } as typeof baseCtx);
    const secondTex = pass.contact?.texture as unknown as TrackedTex | null;
    expect(secondTex).not.toBeNull();
    pass.encode({ ...baseCtx, prepassRan: true, quality: 'low' } as typeof baseCtx);
    expect(activeTex?.destroyed).toBe(true);
    expect(secondTex?.destroyed).toBe(false);
    expect(resources?.uniformData[SHADOW_UNIFORM_OFFSETS.contactInfo]).toBe(0);

    // 5. Dynamic-resolution resize defers previous texture destruction until post-submit frames.
    pass.encode({ ...baseCtx, prepassRan: true } as typeof baseCtx);
    const fullTex = pass.contact?.texture as unknown as TrackedTex | null;
    expect(fullTex).not.toBeNull();
    pass.encode({
      ...baseCtx,
      prepassRan: true,
      targets: {
        internalWidth: 960,
        internalHeight: 540,
        views: { normalRoughness: normalView },
      },
    } as unknown as typeof baseCtx);
    expect(fullTex?.destroyed).toBe(false);
    expect(pass.contact?.texture).not.toBe(fullTex);

    // 6. Destroy releases active and deferred GPU textures immediately and clears ShadowResources.
    pass.destroy();
    expect(fullTex?.destroyed).toBe(true);
    expect(secondTex?.destroyed).toBe(true);
    expect(pass.resources).toBeNull();
    expect(pass.contact).toBeNull();
    expect(textures.every((t) => t.destroyed)).toBe(true);

    // 6. OOM during ContactShadowPass constructor rolls back acquired ShadowResources cleanly.
    // ShadowResources creates 3 textures (noCascades, noHf, white); call #4 is ContactShadowPass fallbackNr.
    const oom = createFakeDevice({ failTextureOnCall: 4 });
    const oomPass = new ContactShadowsRenderPass();
    await expect(oomPass.init(oom.device, smallRing)).rejects.toThrow(/createTexture #4/);
    expect(oomPass.resources).toBeNull();
    expect(oom.textures.every((t) => t.destroyed)).toBe(true);
    expect(oom.buffers.every((b) => b.destroyed)).toBe(true);
  });

  it('defers CascadeShadowPart map retirement across quality toggles and closes passes on throw (#1277)', () => {
    const { device, textures } = createFakeDevice();
    const resources = ShadowResources.acquire(device);
    const part = new CascadeShadowPart();
    part.init(device, smallRing, resources);

    const makeCtx = (quality: 'high' | 'low', encoder: GPUCommandEncoder) =>
      ({
        device,
        encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: emptyViewState(),
        origin: { absS: 0, u: 0, h: 1.7 },
        ring: smallRing,
        timeS: 0,
        quality,
        width: 1280,
        height: 720,
      }) as unknown as Parameters<CascadeShadowPart['encode']>[0];

    const enc = createFakeEncoder();
    // 1. Frame 1 ('high'): allocates first cascade texture array.
    part.encode(makeCtx('high', enc), resources);
    const highTex = part.texture as unknown as TrackedTex | null;
    expect(highTex).not.toBeNull();
    expect(highTex?.destroyed).toBe(false);

    // 2. Frame 2 ('low'): replaces cascade map; highTex stays alive through this encoder submit.
    part.encode(makeCtx('low', enc), resources);
    const lowTex = part.texture as unknown as TrackedTex | null;
    expect(lowTex).not.toBeNull();
    expect(lowTex).not.toBe(highTex);
    expect(highTex?.destroyed).toBe(false);

    // 3. Frame 3 ('low'): shifts highTex from #retireNow -> #retirePrev (still alive for 1 more frame).
    part.encode(makeCtx('low', enc), resources);
    expect(highTex?.destroyed).toBe(false);

    // 4. Frame 4 ('high'): flushes highTex and defers lowTex.
    part.encode(makeCtx('high', enc), resources);
    const highTex2 = part.texture as unknown as TrackedTex | null;
    expect(highTex?.destroyed).toBe(true);
    expect(lowTex?.destroyed).toBe(false);
    expect(highTex2).not.toBe(lowTex);

    // 5. Throwing inside beginRenderPass's setBindGroup still calls pass.end().
    let ended = 0;
    const throwingEncoder = {
      ...createFakeEncoder(),
      beginRenderPass() {
        return {
          setPipeline() {},
          setBindGroup() {
            throw new Error('simulated cascade bind failure');
          },
          end() {
            ended++;
          },
        };
      },
    } as unknown as GPUCommandEncoder;
    const dummyCaster = {
      name: 'dummy-throw-test',
      drawShadow() {},
    };
    const starUp = new CascadeShadowPart({
      star(_ctx, out) {
        out.x = 0;
        out.y = 0;
        out.z = 1;
        out.visible = 1;
        out.angularRadius = 0.01;
        return out;
      },
    });
    starUp.init(device, smallRing, resources);
    registerShadowCaster(device, dummyCaster);
    try {
      expect(() => starUp.encode(makeCtx('high', throwingEncoder), resources)).toThrow(
        /simulated cascade bind failure/,
      );
      expect(ended).toBe(1);
    } finally {
      unregisterShadowCaster(device, dummyCaster);
      starUp.destroy();
    }

    // 6. destroy() reclaims active and retired cascade maps immediately.
    part.destroy();
    expect(lowTex?.destroyed).toBe(true);
    expect(highTex2?.destroyed).toBe(true);
    resources.release();
    expect(textures.every((t) => t.destroyed)).toBe(true);
  });

  it('closes ContactShadowPass and HeightfieldPart passes unconditionally on throw (#1277)', () => {
    const { device } = createFakeDevice();
    const resources = ShadowResources.acquire(device);
    const contact = new ContactShadowPass(device);

    let computeEnded = 0;
    const throwingComputeEnc = {
      beginComputePass() {
        return {
          setPipeline() {},
          setBindGroup() {},
          dispatchWorkgroups() {
            throw new Error('simulated contact dispatch failure');
          },
          end() {
            computeEnded++;
          },
        };
      },
    } as unknown as GPUCommandEncoder;

    expect(() =>
      contact.encode(
        throwingComputeEnc,
        resources,
        {} as GPUBuffer,
        {} as GPUTextureView,
        128,
        72,
        'high',
        {} as GPUTextureView,
      ),
    ).toThrow(/simulated contact dispatch failure/);
    expect(computeEnded).toBe(1);

    contact.destroy();
    resources.release();
  });

  it('fences ShadowsPass async init against destroy() and overlapping init() (#1618)', async () => {
    // 1. destroy() while an async part.init() is pending tears down initialized parts and releases ShadowResources.
    {
      const { device, textures, buffers } = createFakeDevice();
      let resolvePart!: () => void;
      let partDestroyed = 0;
      const slowPart = {
        name: 'slow-hf',
        init() {
          return new Promise<void>((resolve) => {
            resolvePart = resolve;
          });
        },
        setRing() {},
        encode() {},
        destroy() {
          partDestroyed++;
        },
      } as unknown as HeightfieldPart;
      const cascades = new CascadeShadowPart();
      const pass = new ShadowsPass(slowPart, cascades);

      const pending = pass.init(device, smallRing);
      pass.destroy();
      resolvePart();
      await pending;

      expect(pass.resources).toBeNull();
      expect(partDestroyed).toBeGreaterThanOrEqual(2);
      expect(textures.every((t) => t.destroyed)).toBe(true);
      expect(buffers.every((b) => b.destroyed)).toBe(true);
    }

    // 2. Overlapping init() cancels the earlier in-flight init without clobbering the newer session or leaking refcount.
    {
      const { device, textures, buffers } = createFakeDevice();
      const resolvers: Array<() => void> = [];
      let activeToken = 0;
      let destroyedAfterSecond = 0;
      const asyncPart = {
        name: 'async-hf',
        init() {
          activeToken++;
          return new Promise<void>((resolve) => {
            resolvers.push(resolve);
          });
        },
        setRing() {},
        encode() {},
        destroy() {
          if (activeToken >= 2) destroyedAfterSecond++;
        },
      } as unknown as HeightfieldPart;
      const cascades = new CascadeShadowPart();
      const pass = new ShadowsPass(asyncPart, cascades);

      const first = pass.init(device, smallRing);
      const second = pass.init(device, smallRing);
      // Resolve the stale first init before the second finishes: must release its own refcount and not destroy part #2.
      resolvers[0]?.();
      await first;
      expect(pass.resources).toBeNull();
      expect(destroyedAfterSecond).toBe(0);

      resolvers[1]?.();
      await second;
      expect(pass.resources).not.toBeNull();
      expect(pass.resources?.destroyed).toBe(false);

      pass.destroy();
      expect(pass.resources).toBeNull();
      expect(textures.every((t) => t.destroyed)).toBe(true);
      expect(buffers.every((b) => b.destroyed)).toBe(true);
    }
  });

  it('falls back to ctx.width/height when ContactShadowsRenderPass receives partial targets (#1618)', async () => {
    const { device, textures } = createFakeDevice();
    const encoder = createFakeEncoder();
    const pass = new ContactShadowsRenderPass();
    await pass.init(device, smallRing);

    const ctx = {
      device,
      encoder,
      colorView: {} as GPUTextureView,
      depthView: {} as GPUTextureView,
      frameUniforms: {} as GPUBuffer,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 1.7 },
      ring: smallRing,
      timeS: 0,
      quality: 'high' as const,
      width: 1280,
      height: 720,
      prepassRan: true,
      targets: {
        views: { normalRoughness: {} as GPUTextureView },
      },
    } as unknown as Parameters<ContactShadowsRenderPass['encode']>[0];

    pass.encode(ctx);
    const tex = pass.contact?.texture as unknown as TrackedTex | null;
    expect(tex).not.toBeNull();
    expect(tex?.width).toBe(1280);
    expect(tex?.height).toBe(720);

    pass.destroy();
    expect(textures.every((t) => t.destroyed)).toBe(true);
  });

  it('guards WGSL shadow-sample, contact, and heightfield-march edge cases (#1618)', () => {
    // shadow-sample.wgsl: atan2(0,0) & tan(pi/2), array count clamps, smoothstep fadeSpan UB, fadeEnd <= 0.
    expect(shadowSampleWgsl).toContain('atan2(worldPos.x, select(1.0, dAxis, hasAngle))');
    expect(shadowSampleWgsl).toContain('clamp(0.5 * theta, -1.5707, 1.5707)');
    expect(shadowSampleWgsl).toContain('let texels = max(1.0, shadowU.hfInfo.y);');
    expect(shadowSampleWgsl).toContain('let count = min(i32(shadowU.hfInfo.x), 8);');
    expect(shadowSampleWgsl).toContain('let count = min(i32(shadowU.cascadeInfo.x), 4);');
    expect(shadowSampleWgsl).toContain('smoothstep(end - max(fadeSpan, 1e-4), end, dist)');
    expect(shadowSampleWgsl).toContain(
      'if (fadeEnd <= 0.0 || dot(worldPos, worldPos) >= fadeEnd * fadeEnd)',
    );

    // contact.wgsl: zero-length octDecodeContact normalize, NaN-safe depth guard, div-free reversed-Z compare & depthDims <= 0.
    expect(contactBodyWgsl).toContain('v * inverseSqrt(max(len2, 1e-8))');
    expect(contactBodyWgsl).not.toContain('return normalize(v);');
    expect(contactBodyWgsl).toContain('if (depthDims.x <= 0 || depthDims.y <= 0)');
    expect(contactBodyWgsl).toContain('!(depth * CONTACT_FADE_END_M > REVERSED_Z_NEAR_M)');
    expect(contactBodyWgsl).toContain('let diffMul = REVERSED_Z_NEAR_M * (sceneDepth - rayRevZ);');

    // heightfield-march.wgsl: level/count bounds, local newHeights early-out & positive texel/penumbra divisors.
    expect(heightfieldMarchWgsl).toContain('level < 0 || level >= MAX_LEVELS');
    expect(heightfieldMarchWgsl).toContain('let count = min(i32(P.job.w), MAX_LEVELS);');
    expect(heightfieldMarchWgsl).toContain('max(texelM, 1e-4)');
    expect(heightfieldMarchWgsl).toContain('let w = max(t * soft + minSoft, 1e-5);');
    expect(heightfieldMarchWgsl).toContain(
      'let staysInNew = newValid && inside(ownAt) && inside(ownEnd);',
    );
  });

  it('keeps shadowAt loop-free with pick-first heightfield selection and <= 2 samples (#736, #4722 Metal 3)', () => {
    const body = (name: string): string => {
      const start = shadowSampleWgsl.indexOf(`fn ${name}(`);
      expect(start).toBeGreaterThanOrEqual(0);
      const next = shadowSampleWgsl.indexOf('\nfn ', start + 1);
      return shadowSampleWgsl.slice(start, next < 0 ? undefined : next);
    };
    // Heightfield: division-free reverse pick over levels 7..0 and at most 2 coherent texture fetches.
    const hf = body('shadowHeightfieldAt');
    expect(hf).not.toMatch(/\bfor\s*\(/);
    const picks = [...hf.matchAll(/shadowHfCovers\((\d), xy\)/g)].map((m) => Number(m[1]));
    expect(picks).toEqual([7, 6, 5, 4, 3, 2, 1, 0]);
    const fetches = [...hf.matchAll(/shadowHfSampleLevel\(/g)];
    expect(fetches).toHaveLength(2);
    expect(body('shadowCascadesAt')).not.toMatch(/\bfor\s*\(/);
    expect(body('shadowCascadesFarAt')).not.toMatch(/\bfor\s*\(/);
    expect(body('shadowAtFar')).not.toContain('shadowContactAt');
  });

  it('matches the 8-step heightfield shadow blend across 20,000 nested & gap-resident points (#4722)', () => {
    const USABLE = 0.8125;
    const BLEND_FROM = 0.65;
    const smooth = (a: number, b: number, x: number): number => {
      const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
      return t * t * (3 - 2 * t);
    };
    let seed = 4722;
    const rand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let t = 0; t < 20_000; t++) {
      const count = 1 + (t % 8);
      const levels: Array<{ cx: number; cy: number; half: number; valid: boolean; vis: number }> =
        [];
      for (let i = 0; i < count; i++) {
        const half = 256 * 2 ** i;
        // Real HeightfieldPart snaps centres within +/- (24/128) * half of camera.
        const maxOff = (24 / 128) * half;
        levels.push({
          cx: (rand() * 2 - 1) * maxOff,
          cy: (rand() * 2 - 1) * maxOff,
          half,
          valid: rand() > 0.12,
          vis: rand(),
        });
      }
      const scale = 256 * 2 ** Math.floor(rand() * (count + 1));
      const px = (rand() * 2 - 1) * scale;
      const py = (rand() * 2 - 1) * scale;

      // Reference 8-step waterfall
      let refAcc = 1;
      let refRem = 1;
      for (let i = 0; i < count; i++) {
        const lv = levels[i];
        if (!lv?.valid || lv.half <= 1e-3) continue;
        const edge = Math.max(Math.abs((px - lv.cx) / lv.half), Math.abs((py - lv.cy) / lv.half));
        if (edge >= USABLE) continue;
        const keep = 1 - smooth(BLEND_FROM, USABLE, edge);
        refAcc -= refRem * keep * (1 - lv.vis);
        refRem *= 1 - keep;
        if (refRem <= 0.001) break;
      }
      const refVal = Math.min(Math.max(refAcc, 0), 1);

      // Pick-first reverse scan 7..0 + <= 2 fetches
      let k0 = -1;
      let k1 = -1;
      for (let i = count - 1; i >= 0; i--) {
        const lv = levels[i];
        if (
          lv?.valid &&
          lv.half > 1e-3 &&
          Math.max(Math.abs(px - lv.cx), Math.abs(py - lv.cy)) < lv.half * USABLE
        ) {
          k1 = k0;
          k0 = i;
        }
      }
      let fastVal = 1;
      const lv0 = k0 >= 0 ? levels[k0] : undefined;
      if (lv0) {
        const edge0 = Math.max(
          Math.abs((px - lv0.cx) / lv0.half),
          Math.abs((py - lv0.cy) / lv0.half),
        );
        if (edge0 <= BLEND_FROM) {
          fastVal = Math.min(Math.max(lv0.vis, 0), 1);
        } else {
          const keep0 = 1 - smooth(BLEND_FROM, USABLE, edge0);
          let acc = 1 - keep0 * (1 - lv0.vis);
          const rem = 1 - keep0;
          const lv1 = k1 >= 0 && rem > 0.001 ? levels[k1] : undefined;
          if (lv1) {
            const edge1 = Math.max(
              Math.abs((px - lv1.cx) / lv1.half),
              Math.abs((py - lv1.cy) / lv1.half),
            );
            const keep1 = 1 - smooth(BLEND_FROM, USABLE, edge1);
            acc -= rem * keep1 * (1 - lv1.vis);
          }
          fastVal = Math.min(Math.max(acc, 0), 1);
        }
      }
      expect(Math.abs(fastVal - refVal)).toBeLessThan(1e-12);
    }
  });

  it('picks the same cascade as the old first-far-beyond scan, monotonic or not (#736)', () => {
    // The scan `shadowCascadesAt` used to run, and the loop-free pick it runs now.
    const scan = (far: number[], count: number, dist: number): number => {
      for (let i = 0; i < count; i++) if (!(dist >= (far[i] ?? 0))) return i;
      return count;
    };
    const pick = (far: number[], count: number, dist: number): number => {
      let i = count;
      if (dist < (far[count - 1] ?? 0)) i = count - 1;
      if (count > 3 && dist < (far[2] ?? 0)) i = 2;
      if (count > 2 && dist < (far[1] ?? 0)) i = 1;
      if (count > 1 && dist < (far[0] ?? 0)) i = 0;
      return i;
    };
    let seed = 7;
    const rnd = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    let checked = 0;
    for (let trial = 0; trial < 4000; trial++) {
      const count = 1 + (trial % 4);
      const monotonic = trial % 3 !== 0;
      const far = [0, 0, 0, 0].map(() => rnd() * 900);
      if (monotonic) far.sort((a, b) => a - b);
      for (const dist of [0, rnd() * 1000, far[0] ?? 0, far[1] ?? 0, (far[2] ?? 0) - 1e-3]) {
        expect(pick(far, count, dist)).toBe(scan(far, count, dist));
        checked++;
      }
    }
    expect(checked).toBe(20000);
  });

  it('guards Metal-3-fast-math-safe ordered-comparison NaN sanitizers in contact.wgsl and heightfield-march.wgsl', () => {
    // contact.wgsl: ordered `!(x > 0.0)` early-out blocks NaN sunDir/normal and `vis >= 0.0` clamps NaN to 1.0.
    expect(contactBodyWgsl).toContain('if (!(frame.sunDir.z > 0.0) || !(frame.sunDir.w > 0.0))');
    expect(contactBodyWgsl).toContain('if (len2 > 1e-8 && !(dot(rawN, frame.sunDir.xyz) > 0.0))');
    expect(contactBodyWgsl).toContain('return select(1.0, clamp(vis, 0.0, 1.0), vis >= 0.0);');

    // heightfield-march.wgsl: ordered `>= 0.0` guards on coarse beyondVis and stored fullVis/farVis.
    expect(heightfieldMarchWgsl).toContain(
      'let beyondVis = hf(select(1.0, clamp(beyond.r, 0.0, 1.0), beyond.r >= 0.0));',
    );
    expect(heightfieldMarchWgsl).toContain(
      'let fullVis = select(1.0, clamp(r.fullVis, 0.0, 1.0), r.fullVis >= 0.0);',
    );
    expect(heightfieldMarchWgsl).toContain(
      'let farVis = select(1.0, clamp(r.farVis, 0.0, 1.0), r.farVis >= 0.0);',
    );
  });

  it('runs shadow passes and FunctionTerrainSource with zero global WebGPU enums', async () => {
    const savedBuf = g.GPUBufferUsage;
    const savedTex = g.GPUTextureUsage;
    const savedStage = g.GPUShaderStage;
    delete g.GPUBufferUsage;
    delete g.GPUTextureUsage;
    delete g.GPUShaderStage;
    try {
      const { device, textures, buffers } = createFakeDevice();
      const encoder = createFakeEncoder();
      const shadows = new ShadowsPass();
      const contact = new ContactShadowsRenderPass();
      const terrain = new FunctionTerrainSource(device, () => 0, smallRing.circumferenceM, 4);
      await shadows.init(device, smallRing);
      await contact.init(device, smallRing);
      shadows.heightfield.setTerrainSource(terrain);

      const ctx = {
        device,
        encoder,
        colorView: {} as GPUTextureView,
        depthView: {} as GPUTextureView,
        frameUniforms: {} as GPUBuffer,
        view: emptyViewState(),
        origin: { absS: 0, u: 0, h: 1.7 },
        ring: smallRing,
        timeS: 0,
        quality: 'high' as const,
        width: 320,
        height: 180,
        prepassRan: true,
        targets: {
          internalWidth: 320,
          internalHeight: 180,
          views: { normalRoughness: {} as GPUTextureView },
        },
      } as unknown as Parameters<ShadowsPass['encode']>[0];

      shadows.encode(ctx);
      contact.encode(ctx);
      expect(contact.contact?.texture).not.toBeNull();

      contact.destroy();
      shadows.destroy();
      terrain.destroy();
      expect(textures.every((t) => t.destroyed)).toBe(true);
      expect(buffers.every((b) => b.destroyed)).toBe(true);
    } finally {
      g.GPUBufferUsage = savedBuf;
      g.GPUTextureUsage = savedTex;
      g.GPUShaderStage = savedStage;
    }
  });

  it('deduplicates bit-identical ShadowResources.flush() uploads and reports lastUploadedBytes', async () => {
    const { device } = createFakeDevice();
    let writes = 0;
    device.queue.writeBuffer = () => {
      writes++;
    };
    const pass = new ShadowsPass();
    await pass.init(device, smallRing);
    const resources = pass.resources as ShadowResources;
    expect(resources.lastUploadedBytes).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);

    resources.flush();
    expect(writes).toBe(1);
    expect(resources.lastUploadedBytes).toBe(SHADOW_UNIFORM_FLOATS * 4);
    expect(pass.lastUploadedBytes).toBe(SHADOW_UNIFORM_FLOATS * 4);

    // Calling markDirty() without mutating uniformData must skip writeBuffer and report 0 bytes.
    resources.markDirty();
    resources.flush();
    expect(writes).toBe(1);
    expect(resources.lastUploadedBytes).toBe(0);
    expect(pass.lastUploadedBytes).toBe(0);

    // Mutating a uniform slot triggers a real upload again.
    resources.uniformData[SHADOW_UNIFORM_OFFSETS.hfInfo] = 6;
    resources.markDirty();
    resources.flush();
    expect(writes).toBe(2);
    expect(resources.lastUploadedBytes).toBe(SHADOW_UNIFORM_FLOATS * 4);

    // Clean flush resets lastUploadedBytes to 0.
    resources.flush();
    expect(writes).toBe(2);
    expect(resources.lastUploadedBytes).toBe(0);

    pass.destroy();
    expect(pass.lastUploadedBytes).toBe(0);
    expect(resources.lastUploadedBytes).toBe(0);
  });

  it('falls back cleanly from f16 to f32 when shader-f16 compute compilation fails and mirrors lastUsedF16', async () => {
    const makeF16Device = (failF16Compile: boolean) => {
      const { device } = createFakeDevice();
      const d = device as unknown as Record<string, unknown>;
      d.features = new Set(['shader-f16']);
      d.createShaderModule = (desc: GPUShaderModuleDescriptor) => ({
        label: desc.label,
        code: desc.code,
      });
      d.createComputePipeline = (desc: GPUComputePipelineDescriptor) => {
        const mod = desc.compute.module as unknown as { code?: string };
        if (failF16Compile && mod.code?.includes('enable f16;')) {
          throw new Error('simulated driver rejection of shader-f16');
        }
        return {};
      };
      return device;
    };

    // 1. Failing shader-f16 compile falls back to f32 cleanly on both ShadowsPass and ContactShadowsRenderPass.
    const fallbackDev = makeF16Device(true);
    const shadowsFallback = new ShadowsPass();
    const contactFallback = new ContactShadowsRenderPass();
    await shadowsFallback.init(fallbackDev, smallRing);
    await contactFallback.init(fallbackDev, smallRing);
    expect(shadowsFallback.usingF16).toBe(false);
    expect(shadowsFallback.lastUsedF16).toBe(false);
    expect(shadowsFallback.heightfield.lastUsedF16).toBe(false);
    expect(contactFallback.usingF16).toBe(false);
    expect(contactFallback.lastUsedF16).toBe(false);
    expect(contactFallback.contact?.lastUsedF16).toBe(false);
    contactFallback.destroy();
    shadowsFallback.destroy();

    // 2. Working shader-f16 compile reports true and resets to false on destroy().
    const okDev = makeF16Device(false);
    const shadowsOk = new ShadowsPass();
    const contactOk = new ContactShadowsRenderPass();
    await shadowsOk.init(okDev, smallRing);
    await contactOk.init(okDev, smallRing);
    expect(shadowsOk.usingF16).toBe(true);
    expect(shadowsOk.lastUsedF16).toBe(true);
    expect(contactOk.usingF16).toBe(true);
    expect(contactOk.lastUsedF16).toBe(true);
    contactOk.destroy();
    shadowsOk.destroy();
    expect(shadowsOk.lastUsedF16).toBe(false);
    expect(contactOk.lastUsedF16).toBe(false);
  });

  it('guards missing/destroyed encode contexts and builds hf blit bindGroup on generation -1', async () => {
    const { device, textures } = createFakeDevice();
    let writeBufCalls = 0;
    let bindGroupCalls = 0;
    const origWrite = device.queue.writeBuffer.bind(device.queue);
    device.queue.writeBuffer = (...args: Parameters<GPUQueue['writeBuffer']>) => {
      writeBufCalls++;
      return origWrite(...args);
    };
    const origCreateBg = device.createBindGroup.bind(device);
    device.createBindGroup = (...args: Parameters<GPUDevice['createBindGroup']>) => {
      bindGroupCalls++;
      return origCreateBg(...args);
    };

    const smallRing = ringSpecFromName('amber-reach', presets.small).spec;
    const encoder = createFakeEncoder();
    const resources = ShadowResources.acquire(device);
    const frameUniforms = {} as GPUBuffer;
    const depthView = {} as GPUTextureView;

    // 1. HeightfieldPart builds its #blitBind even when TerrainSource starts at generation -1,
    //    and skips cleanly when resources are destroyed or encoder/view are absent.
    const hf = new HeightfieldPart();
    hf.init(device, smallRing, resources);
    const bgBeforeSource = bindGroupCalls;
    hf.setTerrainSource({
      heightView: { label: 'gen-neg-1' } as unknown as GPUTextureView,
      generation: -1,
      layerOf: () => -1,
    });
    const validCtx = {
      device,
      encoder,
      colorView: {} as GPUTextureView,
      depthView,
      frameUniforms,
      view: emptyViewState(),
      origin: { absS: 0, u: 0, h: 1.7 },
      ring: smallRing,
      timeS: 0,
      quality: 'high' as const,
      width: 1280,
      height: 720,
    } as unknown as Parameters<HeightfieldPart['encode']>[0];
    hf.encode(validCtx, resources);
    expect(bindGroupCalls).toBe(bgBeforeSource + 1);

    const writesBeforeBadHf = writeBufCalls;
    hf.encode({ ...validCtx, encoder: null as unknown as GPUCommandEncoder }, resources);
    hf.encode(
      { ...validCtx, view: null as unknown as Parameters<HeightfieldPart['encode']>[0]['view'] },
      resources,
    );
    expect(writeBufCalls).toBe(writesBeforeBadHf);
    hf.destroy();

    // 2. CascadeShadowPart guards missing encoder/view/ring and non-finite view coordinates pre-writeBuffer.
    const cascades = new CascadeShadowPart();
    cascades.init(device, smallRing, resources);
    const writesBeforeBadCas = writeBufCalls;
    cascades.encode({ ...validCtx, encoder: null as unknown as GPUCommandEncoder }, resources);
    cascades.encode({ ...validCtx, ring: { ...smallRing, circumferenceM: 0 } }, resources);
    cascades.encode({ ...validCtx, view: { ...validCtx.view, s: Number.NaN } }, resources);
    expect(writeBufCalls).toBe(writesBeforeBadCas);
    cascades.destroy();

    // 3. ContactShadowPass guards missing encoder/frameUniforms/depthView/destroyed resources cleanly.
    const contact = new ContactShadowPass(device);
    const texCountBefore = textures.length;
    contact.encode(
      null as unknown as GPUCommandEncoder,
      resources,
      frameUniforms,
      depthView,
      1280,
      720,
      'high',
    );
    contact.encode(encoder, resources, null as unknown as GPUBuffer, depthView, 1280, 720, 'high');
    contact.encode(
      encoder,
      resources,
      frameUniforms,
      null as unknown as GPUTextureView,
      1280,
      720,
      'high',
    );
    expect(textures.length).toBe(texCountBefore);
    contact.destroy();

    // 4. ShadowsPass & ContactShadowsRenderPass guard missing encoder/frameUniforms/depthView or destroyed resources.
    const shadowsPass = new ShadowsPass();
    await shadowsPass.init(device, smallRing);
    const writesBeforeBadSp = writeBufCalls;
    shadowsPass.encode({ ...validCtx, encoder: null as unknown as GPUCommandEncoder });
    shadowsPass.encode({
      ...validCtx,
      view: null as unknown as Parameters<HeightfieldPart['encode']>[0]['view'],
    });
    expect(writeBufCalls).toBe(writesBeforeBadSp);

    const contactPass = new ContactShadowsRenderPass();
    await contactPass.init(device, smallRing);
    contactPass.encode({
      ...validCtx,
      frameUniforms: null as unknown as GPUBuffer,
      prepassRan: true,
      targets: {
        internalWidth: 1280,
        internalHeight: 720,
        views: { normalRoughness: {} as GPUTextureView },
      },
    } as unknown as Parameters<ContactShadowsRenderPass['encode']>[0]);
    expect(contactPass.contact?.texture).toBeNull();

    contactPass.destroy();
    shadowsPass.destroy();
    resources.release();
    expect(resources.destroyed).toBe(true);
    const writesAtDestroyed = writeBufCalls;
    const hf2 = new HeightfieldPart();
    hf2.init(device, smallRing, resources);
    hf2.encode(validCtx, resources);
    hf2.destroy();
    expect(writeBufCalls).toBe(writesAtDestroyed);
  });

  it('tracks cloud-shadow attachment in contactInfo.w and pins lossless Retina shadowAt diet (#4722)', () => {
    const { device } = createFakeDevice();
    let writes = 0;
    device.queue.writeBuffer = () => {
      writes++;
    };
    const resources = ShadowResources.acquire(device);
    const cloudSlot = SHADOW_UNIFORM_OFFSETS.contactInfo + 3;
    const cloudView = {} as GPUTextureView;
    const contactView = {} as GPUTextureView;

    // 1. Starts detached (`contactInfo.w === 1`) so shadowCloudAt skips mat4 + texture fetch.
    expect(resources.uniformData[cloudSlot]).toBe(1);
    resources.flush();
    expect(writes).toBe(1);

    // 2. setContactShadow preserves contactInfo.w instead of clobbering it back to 0.
    resources.setContactShadow(contactView, 30, 45);
    expect(resources.uniformData[SHADOW_UNIFORM_OFFSETS.contactInfo]).toBe(1);
    expect(resources.uniformData[cloudSlot]).toBe(1);
    resources.flush();
    expect(writes).toBe(2);

    // 3. Attaching a cloud shadow flips contactInfo.w -> 0 and flushes immediately; repeated calls are no-ops.
    resources.setCloudShadow(cloudView);
    expect(resources.uniformData[cloudSlot]).toBe(0);
    expect(writes).toBe(3);
    resources.setCloudShadow(cloudView);
    expect(writes).toBe(3);

    // 4. Detaching flips contactInfo.w -> 1 and flushes immediately; repeated null calls are no-ops.
    resources.setCloudShadow(null);
    expect(resources.uniformData[cloudSlot]).toBe(1);
    expect(writes).toBe(4);
    resources.setCloudShadow(null);
    expect(writes).toBe(4);
    resources.release();

    // 5. Structural WGSL guards for #4722 Retina shadowAt diet.
    const body = (name: string): string => {
      const start = shadowSampleWgsl.indexOf(`fn ${name}(`);
      expect(start).toBeGreaterThanOrEqual(0);
      const next = shadowSampleWgsl.indexOf('\nfn ', start + 1);
      return shadowSampleWgsl.slice(start, next < 0 ? undefined : next);
    };

    const one = body('shadowCascadeOne');
    const oneFast = body('shadowCascadeOneFast');
    expect(one).toContain('shadowU.cascadeBias[c]');
    expect(oneFast).toContain('shadowU.cascadeBias[c]');
    expect(one).not.toContain('inverseSqrt(');
    expect(oneFast).not.toContain('inverseSqrt(');
    expect(one).not.toContain('vec4<f32>(');
    expect(oneFast).not.toContain('vec4<f32>(');

    const cascAt = body('shadowCascadesAt');
    const cascFar = body('shadowCascadesFarAt');
    expect(cascAt.indexOf('let dist = sqrt(dist2);')).toBeGreaterThan(
      cascAt.indexOf('shadowCascadeOne('),
    );
    expect(cascFar.indexOf('let dist = sqrt(dist2);')).toBeGreaterThan(
      cascFar.indexOf('shadowCascadeOneFast('),
    );
    expect(cascAt).toContain('if (v >= 1.0)');
    expect(cascFar).toContain('if (v >= 1.0)');

    const cloudAt = body('shadowCloudAt');
    expect(cloudAt).toContain('if (shadowU.contactInfo.w > 0.5)');
    expect(cloudAt).not.toContain('vec4<f32>(');

    const contactAt = body('shadowContactAt');
    expect(contactAt).toContain('if (cw <= 1e-5)');
    expect(contactAt).not.toContain('vec4<f32>(');

    const ringPos = body('shadowRingPos');
    expect(ringPos).toContain('worldPos.x * u * (0.5 - u2 * 0.125)');

    const hfSample = body('shadowHfSampleLevel');
    expect(hfSample).toContain('if (s.r >= 1.0)');
    expect(hfSample).toContain('if (ringPosZ <= s.g)');
    expect(hfSample).toContain('if (ringPosZ >= s.g + span)');

    // 6. Exact numerical parity for division-free shadowRingPos curvature factor over [-0.01, 0.01].
    for (let k = -200; k <= 200; k++) {
      const u = (k / 200) * 0.01;
      const u2 = Math.fround(u * u);
      const refDiv = Math.fround(
        1 / Math.fround(2 + Math.fround(u2 * Math.fround(0.5 - u2 * 0.125))),
      );
      const poly = Math.fround(0.5 - Math.fround(u2 * 0.125));
      expect(Math.abs(poly - refDiv)).toBeLessThanOrEqual(1e-7);
    }

    // 7. Exact numerical parity for shadowHfSampleLevel fast-path early exits (incl. narrow span < 0.05).
    let seed = 47221;
    const rand = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 10_000; i++) {
      const sr = i % 5 === 0 ? 1.0 : rand();
      const sg = (rand() - 0.5) * 4000;
      const sb = sg + (i % 7 === 0 ? rand() * 0.04 : rand() * 200);
      const z =
        i % 4 === 0
          ? sg - rand() * 10
          : i % 4 === 1
            ? sb + 0.1 + rand() * 10
            : sg + (rand() - 0.1) * Math.max(sb - sg, 0.05) * 1.2;

      const spanRef = Math.max(sb - sg, 0.05);
      const tRef = Math.min(Math.max((z - sg) / spanRef, 0), 1);
      const elevRef = tRef * tRef * (3 - 2 * tRef);
      const ref = Math.max(sr, elevRef);

      let fast: number;
      if (sr >= 1.0) {
        fast = 1.0;
      } else if (z <= sg) {
        fast = Math.max(sr, 0.0);
      } else {
        const span = Math.max(sb - sg, 0.05);
        if (z >= sg + span) {
          fast = 1.0;
        } else {
          const t = Math.min(Math.max((z - sg) / span, 0), 1);
          fast = Math.max(sr, t * t * (3 - 2 * t));
        }
      }
      expect(Math.abs(fast - ref)).toBeLessThanOrEqual(1e-12);
    }
  });
});
