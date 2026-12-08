import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  registerShadowCaster,
  SHADOW_CASTER_GROUP,
  SHADOW_CASTER_UNIFORM_BYTES,
  SHADOW_CASTER_WGSL,
  SHADOW_DEPTH_BIAS_SLOPE_SCALE,
  SHADOW_DEPTH_STENCIL,
  SHADOW_FRONT_FACE,
  SHADOW_MAP_FORMAT,
  type ShadowCaster,
  shadowCasterLayout,
  shadowCasters,
} from './casters.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Enough of a GPUDevice for the registry: it only ever makes one bind group layout. */
function fakeDevice(): { device: GPUDevice; layouts: GPUBindGroupLayoutDescriptor[] } {
  const layouts: GPUBindGroupLayoutDescriptor[] = [];
  const device = {
    createBindGroupLayout(d: GPUBindGroupLayoutDescriptor) {
      layouts.push(d);
      return { label: d.label, n: layouts.length };
    },
  } as unknown as GPUDevice;
  return { device, layouts };
}

function caster(name: string): ShadowCaster {
  return { name, drawShadow() {} };
}

describe('shadow caster registry', () => {
  it('lists casters in the order they registered and removes them again', () => {
    const { device } = fakeDevice();
    expect(shadowCasters(device)).toEqual([]);
    const trees = caster('trees');
    const props = caster('props');
    const removeTrees = registerShadowCaster(device, trees);
    const removeProps = registerShadowCaster(device, props);
    expect(shadowCasters(device).map((c) => c.name)).toEqual(['trees', 'props']);
    removeTrees();
    expect(shadowCasters(device)).toEqual([props]);
    removeTrees(); // twice is harmless
    expect(shadowCasters(device)).toEqual([props]);
    removeProps();
    expect(shadowCasters(device)).toEqual([]);
  });

  it('keeps one entry for a caster registered twice', () => {
    const { device } = fakeDevice();
    const trees = caster('trees');
    const first = registerShadowCaster(device, trees);
    const second = registerShadowCaster(device, trees);
    expect(shadowCasters(device)).toEqual([trees]);
    second();
    expect(shadowCasters(device)).toEqual([]);
    first();
    expect(shadowCasters(device)).toEqual([]);
  });

  it('returns the same live list each time, so a frame reads it without allocating', () => {
    const { device } = fakeDevice();
    const list = shadowCasters(device);
    registerShadowCaster(device, caster('trees'));
    expect(shadowCasters(device)).toBe(list);
    expect(list.length).toBe(1);
  });

  it('keeps each device to itself', () => {
    const a = fakeDevice().device;
    const b = fakeDevice().device;
    registerShadowCaster(a, caster('trees'));
    expect(shadowCasters(a).length).toBe(1);
    expect(shadowCasters(b).length).toBe(0);
  });

  it('makes one bind group layout per device: a uniform at binding 0 for vertex and fragment', () => {
    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    const a = fakeDevice();
    const b = fakeDevice();
    const layout = shadowCasterLayout(a.device);
    expect(shadowCasterLayout(a.device)).toBe(layout);
    expect(a.layouts.length).toBe(1);
    expect(shadowCasterLayout(b.device)).not.toBe(layout);
    expect([...(a.layouts[0]?.entries ?? [])]).toEqual([
      { binding: 0, visibility: 3, buffer: { type: 'uniform', minBindingSize: 80 } },
    ]);
  });
});

describe('what a caster pipeline is built from', () => {
  it('writes depth32float with compare less and a slope-scaled bias away from the star', () => {
    expect(SHADOW_MAP_FORMAT).toBe('depth32float');
    expect(SHADOW_DEPTH_STENCIL.format).toBe(SHADOW_MAP_FORMAT);
    expect(SHADOW_DEPTH_STENCIL.depthCompare).toBe('less');
    expect(SHADOW_DEPTH_STENCIL.depthWriteEnabled).toBe(true);
    // Depth grows away from the star, so a positive bias moves the caster off the surface it lights.
    expect(SHADOW_DEPTH_STENCIL.depthBias).toBeGreaterThan(0);
    expect(SHADOW_DEPTH_STENCIL.depthBiasSlopeScale).toBe(SHADOW_DEPTH_BIAS_SLOPE_SCALE);
    expect(SHADOW_DEPTH_BIAS_SLOPE_SCALE).toBeGreaterThan(0);
    expect(Object.isFrozen(SHADOW_DEPTH_STENCIL)).toBe(true);
    expect(SHADOW_FRONT_FACE).toBe('cw');
  });

  it('declares the cascade uniform at group 0, 80 bytes, with the clip function', () => {
    expect(SHADOW_CASTER_GROUP).toBe(0);
    expect(SHADOW_CASTER_UNIFORM_BYTES).toBe(64 + 16); // mat4x4 + vec4
    expect(SHADOW_CASTER_WGSL).toContain('@group(0) @binding(0) var<uniform> shadowCascade');
    expect(SHADOW_CASTER_WGSL).toContain('fn shadowCasterClip(p: vec3<f32>) -> vec4<f32>');
    // The struct has exactly the two fields the size above counts.
    const body = /struct ShadowCascade \{([^}]*)\}/.exec(SHADOW_CASTER_WGSL)?.[1] ?? '';
    const fields = body
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0)
      .map((l) => l.split(',')[0]);
    expect(fields).toEqual(['viewProj: mat4x4<f32>', 'info: vec4<f32>']);
  });
});
