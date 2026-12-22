// render-compat-depth-copy (#7358): the pass does nothing on a full device, copies with
// no draw on a compatibility device, and the helpers pick the right type for each.
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { registerDeviceFeatureLevel } from '../device/device.ts';
import { DEPTH_COPY_ORDER, DepthCopyPass, depthCopyBytesPerRow } from './depth-copy.ts';
import {
  adaptSceneDepthWgsl,
  DEPTH_COPY_FORMAT,
  sceneDepthLayoutEntry,
  sceneDepthView,
} from './scene-depth.ts';
import { registerSceneDepthCompat, sceneDepthWgsl } from './scene-depth-compat.ts';

// What `createGpu` does on a compatibility device.
registerSceneDepthCompat();

(globalThis as Record<string, unknown>).GPUBufferUsage ??= { COPY_SRC: 4, COPY_DST: 8 };
(globalThis as Record<string, unknown>).GPUTextureUsage ??= {
  COPY_SRC: 1,
  COPY_DST: 2,
  TEXTURE_BINDING: 4,
};

function fakeDevice(level: 'core' | 'compatibility') {
  const made: string[] = [];
  const device = {
    features: new Set(level === 'core' ? ['core-features-and-limits'] : []),
    limits: { maxStorageBuffersInVertexStage: level === 'core' ? 8 : 0 },
    createBuffer(d: GPUBufferDescriptor) {
      made.push(`buffer ${d.size}`);
      return { size: d.size, destroy() {} } as unknown as GPUBuffer;
    },
    createTexture(d: GPUTextureDescriptor) {
      const size = d.size as GPUExtent3DDict;
      made.push(`texture ${d.format} ${size.width}x${size.height}`);
      return {
        width: size.width,
        height: size.height,
        createView: () => ({ label: 'copy view' }) as unknown as GPUTextureView,
        destroy() {},
      } as unknown as GPUTexture;
    },
  } as unknown as GPUDevice;
  return { device, made };
}

function fakeCtx(device: GPUDevice, w: number, h: number) {
  const calls: string[] = [];
  const encoder = {
    beginRenderPass() {
      calls.push('draw pass');
    },
    beginComputePass() {
      calls.push('compute pass');
    },
    copyTextureToBuffer(src: GPUTexelCopyTextureInfo, dst: GPUTexelCopyBufferInfo) {
      calls.push(`depth->buffer ${src.aspect} ${dst.bytesPerRow}`);
    },
    copyBufferToTexture() {
      calls.push('buffer->r32float');
    },
  } as unknown as GPUCommandEncoder;
  const depthView = { label: 'depth view' } as unknown as GPUTextureView;
  const ctx = {
    device,
    encoder,
    depthView,
    width: w,
    height: h,
    targets: { sceneDepthTexture: { width: w, height: h } },
  };
  return { ctx: ctx as never, calls, depthView };
}

describe('DepthCopyPass', () => {
  it('runs right after the prepass', () => {
    expect(DEPTH_COPY_ORDER).toBe(154);
    expect(DEPTH_COPY_FORMAT).toBe('r32float');
  });

  it('on a full device it costs nothing: no draw, no copy, no allocation', async () => {
    const { device, made } = fakeDevice('core');
    const pass = new DepthCopyPass();
    await pass.init(device, debugRing());
    expect(pass.active).toBe(false);
    const { ctx, calls, depthView } = fakeCtx(device, 320, 180);
    pass.encode(ctx);
    pass.encode(ctx);
    expect(calls).toEqual([]);
    expect(made).toEqual([]);
    expect(sceneDepthView(device, depthView)).toBe(depthView);
    pass.destroy();
  });

  it('on a compatibility device it copies with two copies and no draw, allocating once', async () => {
    const { device, made } = fakeDevice('compatibility');
    const pass = new DepthCopyPass();
    await pass.init(device, debugRing());
    expect(pass.active).toBe(true);
    const { ctx, calls, depthView } = fakeCtx(device, 300, 2);
    expect(sceneDepthView(device, depthView)).toBe(depthView);
    pass.encode(ctx);
    pass.encode(ctx);
    expect(calls).toEqual([
      'depth->buffer depth-only 1280',
      'buffer->r32float',
      'depth->buffer depth-only 1280',
      'buffer->r32float',
    ]);
    expect(made).toEqual(['buffer 2560', 'texture r32float 300x2']);
    const copy = sceneDepthView(device, depthView);
    expect(copy).not.toBe(depthView);
    expect(pass.texture?.width).toBe(300);
    pass.destroy();
  });

  it('reallocates when the depth target changes size', async () => {
    const { device, made } = fakeDevice('compatibility');
    const pass = new DepthCopyPass();
    await pass.init(device, debugRing());
    pass.encode(fakeCtx(device, 64, 64).ctx);
    pass.encode(fakeCtx(device, 128, 32).ctx);
    expect(made).toEqual([
      'buffer 16384',
      'texture r32float 64x64',
      'buffer 16384',
      'texture r32float 128x32',
    ]);
    pass.destroy();
  });

  it('force runs it on a full device (for the comparison test)', async () => {
    const { device } = fakeDevice('core');
    const pass = new DepthCopyPass({ force: true });
    await pass.init(device, debugRing());
    expect(pass.active).toBe(true);
    pass.destroy();
  });

  it('skips a frame with no depth target', async () => {
    const { device, made } = fakeDevice('compatibility');
    const pass = new DepthCopyPass();
    await pass.init(device, debugRing());
    const { ctx, calls } = fakeCtx(device, 10, 10);
    (ctx as { targets?: unknown }).targets = undefined;
    pass.encode(ctx);
    expect(calls).toEqual([]);
    expect(made).toEqual([]);
  });
});

describe('scene depth helpers', () => {
  it('rows are padded to 256 bytes', () => {
    expect(depthCopyBytesPerRow(1)).toBe(256);
    expect(depthCopyBytesPerRow(64)).toBe(256);
    expect(depthCopyBytesPerRow(65)).toBe(512);
    expect(depthCopyBytesPerRow(1920)).toBe(7680);
  });

  it('the WGSL helper reads the depth texture on core and the copy on compatibility', () => {
    const core = sceneDepthWgsl('core');
    expect(core).toContain('alias SceneDepthTexture = texture_depth_2d;');
    expect(core).toContain('return textureLoad(t, px, 0);');
    const compat = sceneDepthWgsl('compatibility');
    expect(compat).toContain('alias SceneDepthTexture = texture_2d<f32>;');
    expect(compat).toContain('return textureLoad(t, px, 0).x;');
    for (const code of [core, compat]) {
      expect(code).not.toMatch(/SCENE_DEPTH_(TEXTURE|LOAD)/);
      expect(code).toContain('fn sceneDepthLoad(t: SceneDepthTexture, px: vec2<i32>) -> f32');
    }
  });

  it('the layout entry is a depth texture on core and unfilterable float on compatibility', () => {
    expect(sceneDepthLayoutEntry('core', 3, 2)).toEqual({
      binding: 3,
      visibility: 2,
      texture: { sampleType: 'depth' },
    });
    expect(sceneDepthLayoutEntry('compatibility', 1, 2).texture).toEqual({
      sampleType: 'unfilterable-float',
    });
    const marked = { features: new Set(), limits: {} } as unknown as GPUDevice;
    registerDeviceFeatureLevel(marked, 'compatibility');
    expect(sceneDepthLayoutEntry(marked, 0, 1).texture?.sampleType).toBe('unfilterable-float');
  });
});

describe('adaptSceneDepthWgsl', () => {
  const src = [
    '@group(0) @binding(2) var depthTex: texture_depth_2d;',
    '@group(0) @binding(3) var otherDepth: texture_depth_2d;',
    'fn f(px: vec2<i32>) -> f32 {',
    '  let d = textureLoad(depthTex, clamp(px, vec2<i32>(0), dims(1, 2)), 0);',
    '  let g = textureGather(depthTex, samp, (vec2<f32>(px) + 1.0) * inv);',
    '  let o = textureLoad(otherDepth, px, 0);',
    '  return d + g.x + o + f32(textureDimensions(depthTex, 0).x);',
    '}',
  ].join('\n');

  it('leaves the shader byte for byte as it is on a full device', () => {
    expect(adaptSceneDepthWgsl(src, 'core', ['depthTex'])).toBe(src);
  });

  it('adapts scene depth parameters in composed functions as well as globals', () => {
    const fn =
      'fn read(depthTex: texture_depth_2d) -> f32 { return textureLoad(depthTex, vec2i(0), 0); }';
    const out = adaptSceneDepthWgsl(fn, 'compatibility', ['depthTex']);
    expect(out).toContain('fn read(depthTex: SceneDepthTexture)');
    expect(out).toContain('return sceneDepthLoad(depthTex, vec2i(0))');
  });

  it('keeps shader directives before the helper declarations', () => {
    const code = `enable f16;\nenable subgroups;\n${src}`;
    expect(adaptSceneDepthWgsl(code, 'compatibility', ['depthTex'])).toMatch(
      /^enable f16;\nenable subgroups;/,
    );
  });

  it('on a compatibility device reads the named textures through the helper', () => {
    const out = adaptSceneDepthWgsl(src, 'compatibility', ['depthTex']);
    expect(out).toContain(sceneDepthWgsl('compatibility'));
    expect(out).toContain('var depthTex: SceneDepthTexture;');
    expect(out).toContain('let d = sceneDepthLoad(depthTex, clamp(px, vec2<i32>(0), dims(1, 2)));');
    expect(out).toContain('let g = textureGather(0, depthTex, samp, (vec2<f32>(px) + 1.0) * inv);');
    expect(out).toContain('textureDimensions(depthTex, 0)');
    // A texture not named is left alone.
    expect(out).toContain('var otherDepth: texture_depth_2d;');
    expect(out).toContain('textureLoad(otherDepth, px, 0)');
  });
});
