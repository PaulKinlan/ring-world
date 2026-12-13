// WebGPU tests for the cascade part: a box caster (a fixture in this file) is drawn into
// the cascade maps, and a compute shader samples the maps the way `shadowAt` will, with
// the shared shadow bind group: under the box is in shadow, beside it is lit.
import {
  emptyViewState,
  FRAME_UNIFORMS_BYTES,
  type FrameContext,
  QUALITY_TIERS,
  type Quality,
} from '@arcward/core';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { isSoftwareWebGpuAdapter, tierForAdapter } from '../testing/software-adapter.ts';
import { CascadeShadowPart } from './cascade-part.ts';
import {
  registerShadowCaster,
  SHADOW_CASTER_WGSL,
  SHADOW_DEPTH_STENCIL,
  SHADOW_FRONT_FACE,
  type ShadowCaster,
  shadowCasterLayout,
  shadowCasters,
} from './casters.ts';
import { SHADOW_BINDING, SHADOW_UNIFORM_OFFSETS, SHADOW_UNIFORMS_WGSL } from './layout.ts';
import { ShadowResources } from './resources.ts';
import type { Star } from './star.ts';

const O = SHADOW_UNIFORM_OFFSETS;
const MAX_PROBES = 16;

interface SharedCascadeGpu {
  device: GPUDevice;
  isSoftware: boolean;
  tierWidth: number;
  tierHeight: number;
  boxPipeline: GPURenderPipeline;
  probeLayout: GPUBindGroupLayout;
  probeModule: GPUShaderModule;
  probeIn: GPUBuffer;
  probeOut: GPUBuffer;
  probeRead: GPUBuffer;
  probeGroup: GPUBindGroup;
  colorTex: GPUTexture;
  depthTex: GPUTexture;
  colorView: GPUTextureView;
  depthView: GPUTextureView;
  frameUniforms: GPUBuffer;
}

let sharedGpuPromise: Promise<SharedCascadeGpu> | null = null;
let activeErrors: string[] | null = null;
const cleanups: (() => void)[] = [];

async function getSharedCascadeGpu(): Promise<SharedCascadeGpu> {
  if (!sharedGpuPromise) {
    sharedGpuPromise = (async () => {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) throw new Error('no adapter');
      const device = await adapter.requestDevice();
      console.log(
        `adapter: ${adapter.info.vendor} ${adapter.info.architecture} ${adapter.info.description}`,
      );
      device.addEventListener('uncapturederror', (e) => {
        activeErrors?.push((e as GPUUncapturedErrorEvent).error.message);
      });
      const isSoftware = isSoftwareWebGpuAdapter(adapter);
      const tier = tierForAdapter(adapter);

      const boxModule = device.createShaderModule({
        code: /* wgsl */ `${SHADOW_CASTER_WGSL}
@vertex fn vs(@location(0) p: vec3<f32>) -> @builtin(position) vec4<f32> {
  return shadowCasterClip(p);
}`,
      });
      const boxPipeline = device.createRenderPipeline({
        label: 'box caster',
        layout: device.createPipelineLayout({ bindGroupLayouts: [shadowCasterLayout(device)] }),
        vertex: {
          module: boxModule,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: 12,
              attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }],
            },
          ],
        },
        depthStencil: SHADOW_DEPTH_STENCIL,
        primitive: { topology: 'triangle-list', frontFace: SHADOW_FRONT_FACE, cullMode: 'back' },
      });

      const probeLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const probeModule = device.createShaderModule({
        code: /* wgsl */ `${SHADOW_UNIFORMS_WGSL}
@group(0) @binding(${SHADOW_BINDING.uniforms}) var<uniform> shadow: ShadowUniforms;
@group(0) @binding(${SHADOW_BINDING.cascadeMap}) var cascadeMap: texture_depth_2d_array;
@group(0) @binding(${SHADOW_BINDING.cascadeSampler}) var cascadeSampler: sampler_comparison;
struct Probes { at: array<vec4<f32>, ${MAX_PROBES}> }; // xyz: camera-relative position, w: cascade
@group(1) @binding(0) var<uniform> probes: Probes;
@group(1) @binding(1) var<storage, read_write> result: array<vec4<f32>, ${MAX_PROBES}>;

@compute @workgroup_size(1) fn main() {
  for (var i = 0u; i < ${MAX_PROBES}u; i++) {
    let cascade = i32(probes.at[i].w);
    let clip = shadow.cascadeViewProj[cascade] * vec4<f32>(probes.at[i].xyz, 1.0);
    let uv = clip.xy * vec2<f32>(0.5, -0.5) + 0.5;
    let lit = textureSampleCompareLevel(cascadeMap, cascadeSampler, uv, cascade, clip.z);
    let texel = vec2<i32>(uv * shadow.cascadeInfo.y);
    let stored = textureLoad(cascadeMap, texel, cascade, 0);
    result[i] = vec4<f32>(lit, stored, clip.z, 0.0);
  }
}`,
      });
      const probeIn = device.createBuffer({
        size: MAX_PROBES * 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const probeOut = device.createBuffer({
        size: MAX_PROBES * 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      });
      const probeRead = device.createBuffer({
        size: MAX_PROBES * 16,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const probeGroup = device.createBindGroup({
        layout: probeLayout,
        entries: [
          { binding: 0, resource: { buffer: probeIn } },
          { binding: 1, resource: { buffer: probeOut } },
        ],
      });
      const colorTex = device.createTexture({
        size: [1, 1],
        format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const depthTex = device.createTexture({
        size: [1, 1],
        format: 'depth32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const frameUniforms = device.createBuffer({
        size: FRAME_UNIFORMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      return {
        device,
        isSoftware,
        tierWidth: isSoftware ? tier.laptop.width : 1280,
        tierHeight: isSoftware ? tier.laptop.height : 720,
        boxPipeline,
        probeLayout,
        probeModule,
        probeIn,
        probeOut,
        probeRead,
        probeGroup,
        colorTex,
        depthTex,
        colorView: colorTex.createView(),
        depthView: depthTex.createView(),
        frameUniforms,
      };
    })();
  }
  return sharedGpuPromise;
}

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  activeErrors = null;
});

afterAll(async () => {
  if (!sharedGpuPromise) return;
  const shared = await sharedGpuPromise.catch(() => null);
  sharedGpuPromise = null;
  if (!shared) return;
  shared.probeIn.destroy();
  shared.probeOut.destroy();
  shared.probeRead.destroy();
  shared.colorTex.destroy();
  shared.depthTex.destroy();
  shared.frameUniforms.destroy();
  shared.device.destroy();
});

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

type V3 = [number, number, number];

function unit(x: number, y: number, z: number): V3 {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}

/**
 * One square face, two triangles, centred on `c` with half side `h`. `t` and `b` are the
 * unit axes in its plane with t x b = the outward normal, so that (v1 - v0) x (v2 - v0)
 * points outward: the winding of the render conventions (front faces clockwise on screen).
 */
function face(c: V3, t: V3, b: V3, h: number): number[] {
  const at = (st: number, sb: number): V3 => [
    c[0] + (t[0] * st + b[0] * sb) * h,
    c[1] + (t[1] * st + b[1] * sb) * h,
    c[2] + (t[2] * st + b[2] * sb) * h,
  ];
  const [v0, v1, v2, v3] = [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
  return [...v0, ...v1, ...v2, ...v0, ...v2, ...v3];
}

const X: V3 = [1, 0, 0];
const Y: V3 = [0, 1, 0];
const Z: V3 = [0, 0, 1];

/** A closed cube, faces outward. Positions are relative to the camera, metres. */
function cube(c: V3, h: number): number[] {
  return [
    ...face([c[0], c[1], c[2] + h], X, Y, h), // +z
    ...face([c[0], c[1], c[2] - h], Y, X, h), // -z
    ...face([c[0] + h, c[1], c[2]], Y, Z, h), // +x
    ...face([c[0] - h, c[1], c[2]], Z, Y, h), // -x
    ...face([c[0], c[1] + h, c[2]], Z, X, h), // +y
    ...face([c[0], c[1] - h, c[2]], X, Z, h), // -y
  ];
}

// The scene, relative to the camera: flat ground 2 m below it (not drawn: only casters
// are), a 4 m cube floating from 3 to 7 m up, 20 m ahead, and a single square facing
// DOWN, 12 m to the left, which the star sees from behind.
const GROUND = -2;
const BOX: V3 = [20, 0, 5];
const DOWN_FACING: V3 = [25, -12, 5];
function scene(shiftS = 0): Float32Array {
  return new Float32Array([
    ...cube([BOX[0] - shiftS, BOX[1], BOX[2]], 2),
    ...face([DOWN_FACING[0] - shiftS, DOWN_FACING[1], DOWN_FACING[2]], Y, X, 2),
  ]);
}

interface BoxCaster extends ShadowCaster {
  /** The cascade index of every drawShadow call. */
  draws: number[];
  prepared: number;
}

/** The fixture: a depth-only pipeline built exactly as casters.ts tells a caster to. */
function boxCaster(
  device: GPUDevice,
  vertices: Float32Array,
  pipeline: GPURenderPipeline,
): BoxCaster {
  const buffer = device.createBuffer({
    size: vertices.byteLength,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(buffer, 0, vertices);
  cleanups.push(() => buffer.destroy());
  return {
    name: 'box',
    draws: [],
    prepared: 0,
    prepareShadow() {
      this.prepared++;
    },
    drawShadow(pass, cascade) {
      this.draws.push(cascade);
      pass.setPipeline(pipeline);
      pass.setVertexBuffer(0, buffer);
      pass.draw(vertices.length / 3);
    },
  };
}

interface Sample {
  /** What a compare sample gives at the point: 0 in shadow, 1 lit. */
  lit: number;
  /** The depth stored in the texel under the point. */
  stored: number;
  /** The point's own depth in the cascade. */
  depth: number;
}

async function rig(star: Star, useDefaultStar = false) {
  const shared = await getSharedCascadeGpu();
  const { device } = shared;
  const errors: string[] = [];
  activeErrors = errors;
  const resources = ShadowResources.for(device);
  const part = new CascadeShadowPart(
    useDefaultStar
      ? {}
      : {
          star: (_ctx, out) => {
            out.x = star.x;
            out.y = star.y;
            out.z = star.z;
            out.visible = star.visible;
          },
        },
  );
  const ring = debugRing();
  part.init(device, ring, resources);
  cleanups.push(() => {
    part.destroy();
    resources.destroy();
  });

  const view = emptyViewState();
  view.ts0 = 12;
  view.s = 40;
  view.u = 300;
  view.h = 2;
  view.fovRad = 1.2;
  view.pitch = -0.1;
  const ctx: FrameContext = {
    device,
    encoder: null as unknown as GPUCommandEncoder,
    colorView: shared.colorView,
    depthView: shared.depthView,
    frameUniforms: shared.frameUniforms,
    view,
    origin: { absS: 12 * 64, u: 300, h: 0 },
    ring,
    timeS: 0,
    quality: 'low',
    width: shared.tierWidth,
    height: shared.tierHeight,
  };

  /** One frame of the shadow pass, as pass.ts will run it. */
  function frame(quality: Quality = 'low'): void {
    ctx.quality = quality;
    ctx.encoder = device.createCommandEncoder();
    part.encode(ctx, resources);
    resources.flush();
    device.queue.submit([ctx.encoder.finish()]);
  }

  // Samples the cascade maps through the shared shadow bind group, as a lit pass does.
  const probePipeline = device.createComputePipeline({
    layout: device.createPipelineLayout({
      bindGroupLayouts: [resources.layout, shared.probeLayout],
    }),
    compute: { entryPoint: 'main', module: shared.probeModule },
  });

  /** Samples cascade `p[3]` at the camera-relative point `p[0..3)`, for each `p`. */
  async function probe(points: [number, number, number, number][]): Promise<Sample[]> {
    if (points.length > MAX_PROBES) throw new Error('too many probes');
    const data = new Float32Array(MAX_PROBES * 4);
    points.forEach((p, i) => {
      data.set(p, i * 4);
    });
    device.queue.writeBuffer(shared.probeIn, 0, data);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(probePipeline);
    pass.setBindGroup(0, resources.bindGroup);
    pass.setBindGroup(1, shared.probeGroup);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(shared.probeOut, 0, shared.probeRead, 0, MAX_PROBES * 16);
    device.queue.submit([encoder.finish()]);
    await shared.probeRead.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(shared.probeRead.getMappedRange().slice(0));
    shared.probeRead.unmap();
    return points.map((_, i) => ({
      lit: out[i * 4] as number,
      stored: out[i * 4 + 1] as number,
      depth: out[i * 4 + 2] as number,
    }));
  }

  /** Waits for the GPU and returns every validation error the device reported. */
  async function settled(): Promise<string[]> {
    await device.queue.onSubmittedWorkDone();
    return errors;
  }

  return {
    device,
    boxPipeline: shared.boxPipeline,
    resources,
    part,
    view,
    ctx,
    frame,
    probe,
    settled,
  };
}

function star(x: number, y: number, z: number, visible = 1): Star {
  return { x, y, z, visible, angularRadius: 0 };
}

describe('CascadeShadowPart (WebGPU)', () => {
  it('shades a point under a box and leaves a point beside it lit (star at the zenith)', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const r = await rig(star(0, 0, 1));
    const box = boxCaster(r.device, scene(), r.boxPipeline);
    cleanups.push(registerShadowCaster(r.device, box));
    r.frame();

    expect(r.resources.uniformData[O.cascadeInfo]).toBe(2);
    expect(r.resources.uniformData[O.cascadeInfo + 1]).toBe(1024);
    expect(r.part.stats).toEqual({ cascades: 2, casters: 1, passes: 2 });
    expect(box.draws).toEqual([0, 1]);
    expect(box.prepared).toBe(1);
    expect(r.part.texture?.width).toBe(1024);
    expect(r.part.texture?.depthOrArrayLayers).toBe(2);

    const [under, beside, inEdge, outEdge, above, inside, underDown, under1, beside1] =
      await r.probe([
        [20, 0, GROUND, 0], // under the box
        [20, 10, GROUND, 0], // beside it
        [20, 1.5, GROUND, 0], // 0.5 m inside the shadow's edge
        [20, 2.5, GROUND, 0], // 0.5 m outside it
        [20, 0, 7.05, 0], // just above the box's top
        [20, 0, 6.5, 0], // inside the box, under its top face
        [25, -12, GROUND, 0], // under the square that faces down
        [20, 0, GROUND, 1], // the same two points in cascade 1
        [20, 10, GROUND, 1],
      ]);
    console.log(
      `zenith: under ${under?.lit} beside ${beside?.lit} edge ${inEdge?.lit}/${outEdge?.lit} above ${above?.lit} inside ${inside?.lit} down-facing ${underDown?.lit} cascade 1 ${under1?.lit}/${beside1?.lit}`,
    );
    expect(under?.lit).toBe(0);
    expect(beside?.lit).toBe(1);
    expect(inEdge?.lit).toBe(0);
    expect(outEdge?.lit).toBe(1);
    // Depth 0 is nearest the star: above the box is lit, and the map holds the box's TOP
    // (were front and back faces the wrong way round it would hold the bottom, and the
    // inside of the box would read as lit).
    expect(above?.lit).toBe(1);
    expect(inside?.lit).toBe(0);
    // Seen from the star the down-facing square is a back face: culled, no shadow.
    expect(underDown?.lit).toBe(1);
    expect(underDown?.stored).toBe(1);
    expect(under1?.lit).toBe(0);
    expect(beside1?.lit).toBe(1);
    // The stored depth is the top of the box: 9 m nearer the star than the ground.
    const range = r.part.frame.depthRangeM[0] as number;
    expect(((under?.depth ?? 0) - (under?.stored ?? 0)) * range).toBeCloseTo(9, 1);
    expect(beside?.stored).toBe(1);
    expect(await r.settled()).toEqual([]);
  });

  it('throws the shadow along a slanted star, and a lit face does not shade itself', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const sun = unit(0.5, 0, 1);
    const r = await rig(star(sun[0], sun[1], sun[2]));
    cleanups.push(registerShadowCaster(r.device, boxCaster(r.device, scene(), r.boxPipeline)));
    r.frame();
    // The shadow of the box's centre lands 7 m of height further from the star: 3.5 m back.
    const texel = r.part.frame.texelM[0] as number;
    const off = 0.65 * texel; // the receiver offset `shadowAt` applies along the normal
    const nx: V3 = [1, 0, 0];
    const [thrown, under, top, side, topBare, sideBare] = await r.probe([
      [16.5, 0, GROUND, 0],
      [20, 0, GROUND, 0], // straight under the box: the star shines in under it
      [20, 0, 7 + off, 0], // on the top face (faces the star at 27 degrees)
      [22 + nx[0] * off, 0, 5, 0], // on the +s face (the star grazes it at 63 degrees)
      [20, 0, 7, 0], // the same two with no receiver offset: printed, not asserted (the
      [22, 0, 5, 0], // caster's depth bias alone, which depends on the rasteriser)
    ]);
    console.log(
      `slanted: thrown ${thrown?.lit} under ${under?.lit} top ${top?.lit} side ${side?.lit} (texel ${texel.toFixed(4)} m); with no receiver offset: top ${topBare?.lit} side ${sideBare?.lit}`,
    );
    expect(thrown?.lit).toBe(0);
    expect(under?.lit).toBe(1);
    expect(top?.lit).toBe(1);
    expect(side?.lit).toBe(1);
    expect(await r.settled()).toEqual([]);
  });

  it('keeps the shadow under the box when the camera moves', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const r = await rig(star(0, 0, 1));
    let remove = registerShadowCaster(r.device, boxCaster(r.device, scene(), r.boxPipeline));
    r.frame();
    const before = await r.probe([[20, 0, GROUND, 0]]);
    expect(before[0]?.lit).toBe(0);
    // The camera walks 5.3 m along the ring and 2 m across: the box, fixed in the world,
    // is now at (14.7, -2) from it. Casters hand in camera-relative positions.
    remove();
    r.view.s += 5.3;
    r.view.u += 2;
    const moved = new Float32Array(scene(5.3));
    for (let i = 1; i < moved.length; i += 3) moved[i] = (moved[i] as number) - 2;
    remove = registerShadowCaster(r.device, boxCaster(r.device, moved, r.boxPipeline));
    cleanups.push(remove);
    r.frame();
    const [under, old] = await r.probe([
      [14.7, -2, GROUND, 0],
      [20, 3, GROUND, 0],
    ]);
    expect(under?.lit).toBe(0);
    expect(old?.lit).toBe(1);
    expect(await r.settled()).toEqual([]);
  });

  it('uses 4 cascades of 2048 on the hero tier and remakes the maps when the tier changes', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const r = await rig(star(0, 0, 1));
    const box = boxCaster(r.device, scene(), r.boxPipeline);
    cleanups.push(registerShadowCaster(r.device, box));
    r.frame('low');
    const lowTexture = r.part.texture;
    const lowGroup = r.resources.bindGroup;
    r.frame('low');
    // Nothing is remade from frame to frame.
    expect(r.part.texture).toBe(lowTexture);
    expect(r.resources.bindGroup).toBe(lowGroup);

    box.draws.length = 0;
    r.frame('high');
    expect(r.part.texture).not.toBe(lowTexture);
    expect(r.part.texture?.width).toBe(QUALITY_TIERS.hero.shadowMapSize);
    expect(r.part.texture?.depthOrArrayLayers).toBe(QUALITY_TIERS.hero.shadowCascades);
    expect(r.resources.bindGroup).not.toBe(lowGroup);
    expect(r.resources.uniformData[O.cascadeInfo]).toBe(4);
    expect(r.resources.uniformData[O.cascadeInfo + 1]).toBe(2048);
    expect(box.draws).toEqual([0, 1, 2, 3]);
    const far = [...r.resources.uniformData.subarray(O.cascadeFar, O.cascadeFar + 4)];
    expect(far[3]).toBe(1200);
    const samples = await r.probe([
      [20, 0, GROUND, 0],
      [20, 0, GROUND, 1],
      [20, 0, GROUND, 2],
      [20, 0, GROUND, 3],
      [20, 10, GROUND, 0],
      [20, 10, GROUND, 1],
      [20, 10, GROUND, 2],
      [20, 10, GROUND, 3],
    ]);
    console.log(
      `hero: under ${samples.slice(0, 4).map((s) => s.lit)} beside ${samples.slice(4).map((s) => s.lit)}`,
    );
    for (const s of samples.slice(0, 4)) expect(s.lit).toBe(0);
    for (const s of samples.slice(4)) expect(s.lit).toBe(1);
    expect(await r.settled()).toEqual([]);
  });

  it('with no casters: no cascades in the uniforms, the maps cleared to 1 once, then no passes', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    // The default star source: `starAt`, from @arcward/light, on the debug ring.
    const r = await rig(star(0, 0, 1), true);
    r.frame();
    expect(r.part.stats).toEqual({ cascades: 0, casters: 0, passes: 2 });
    expect(r.resources.uniformData[O.cascadeInfo]).toBe(0);
    expect(r.resources.uniformData[O.cascadeInfo + 1]).toBe(1024);
    r.frame();
    r.frame();
    expect(r.part.stats).toEqual({ cascades: 0, casters: 0, passes: 0 });
    // A new texture holds 0 (all in shadow): the clear is what makes these 1.
    const cleared = await r.probe([
      [20, 0, GROUND, 0],
      [20, 0, GROUND, 1],
    ]);
    expect(cleared.map((s) => s.stored)).toEqual([1, 1]);
    expect(await r.settled()).toEqual([]);
  });

  it('draws nothing while the star is down or hidden, and clears what was drawn', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const sky = star(0, 0, 1);
    const r = await rig(sky);
    const box = boxCaster(r.device, scene(), r.boxPipeline);
    const remove = registerShadowCaster(r.device, box);
    cleanups.push(remove);
    r.frame();
    expect(box.draws).toEqual([0, 1]);
    expect((await r.probe([[20, 0, GROUND, 0]]))[0]?.stored).toBeLessThan(1);

    for (const [x, y, z, visible] of [
      [0.6, 0, -0.8, 1], // below the horizon
      [1, 0, 0, 1], // on it
      [0, 0, 1, 0], // up, but fully hidden (behind a shadow square)
    ] as const) {
      Object.assign(sky, { x, y, z, visible });
      box.draws.length = 0;
      box.prepared = 0;
      r.frame();
      expect(box.draws).toEqual([]);
      expect(box.prepared).toBe(0);
      expect(r.resources.uniformData[O.cascadeInfo]).toBe(0);
      expect(r.part.stats.cascades).toBe(0);
    }
    // The first of those frames cleared the maps; the others opened no pass.
    expect(r.part.stats.passes).toBe(0);
    expect((await r.probe([[20, 0, GROUND, 0]]))[0]?.stored).toBe(1);

    // The star comes back: shadows again, and gone again once the caster unregisters.
    Object.assign(sky, { x: 0, y: 0, z: 1, visible: 0.4 });
    r.frame();
    expect(box.draws).toEqual([0, 1]);
    expect((await r.probe([[20, 0, GROUND, 0]]))[0]?.lit).toBe(0);
    remove();
    r.frame();
    expect(r.part.stats).toEqual({ cascades: 0, casters: 0, passes: 2 });
    expect((await r.probe([[20, 0, GROUND, 0]]))[0]?.stored).toBe(1);
    expect(await r.settled()).toEqual([]);
  });

  it('drops a caster that throws and still draws the others', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const r = await rig(star(0, 0, 1));
    let thrown = 0;
    const broken: ShadowCaster = {
      name: 'broken',
      drawShadow() {
        thrown++;
        throw new Error('caster failed (expected by this test)');
      },
    };
    let prepared = 0;
    const brokenPrepare: ShadowCaster = {
      name: 'broken-prepare',
      prepareShadow() {
        prepared++;
        throw new Error('prepare failed (expected by this test)');
      },
      drawShadow() {
        throw new Error('must not be drawn after its prepare threw');
      },
    };
    const box = boxCaster(r.device, scene(), r.boxPipeline);
    cleanups.push(registerShadowCaster(r.device, broken));
    cleanups.push(registerShadowCaster(r.device, brokenPrepare));
    cleanups.push(registerShadowCaster(r.device, box));
    r.frame();
    r.frame();
    expect(thrown).toBe(1);
    expect(prepared).toBe(1);
    expect(shadowCasters(r.device)).toEqual([box]);
    // Frame 1 drops broken casters and draws [0, 1]; frame 2 reuses far cascade 1 on laptop (#5838).
    expect(box.draws).toEqual([0, 1, 0]);
    const [lit0, lit1] = await r.probe([
      [20, 0, GROUND, 0],
      [20, 0, GROUND, 1],
    ]);
    expect(lit0?.lit).toBe(0);
    expect(lit1?.lit).toBe(0);
    expect(await r.settled()).toEqual([]);
  });

  it('gives the maps back on destroy', async (t) => {
    if (!(await hasWebGpu())) return t.skip();
    const r = await rig(star(0, 0, 1));
    cleanups.push(registerShadowCaster(r.device, boxCaster(r.device, scene(), r.boxPipeline)));
    r.frame();
    expect(r.resources.uniformData[O.cascadeInfo]).toBe(2);
    await r.settled();
    r.part.destroy();
    expect(r.part.texture).toBeNull();
    expect(r.resources.uniformData[O.cascadeInfo]).toBe(0);
    // The shared bind group is whole again, on the stand-in texture.
    expect(() => r.resources.bindGroup).not.toThrow();
    r.frame(); // a destroyed part does nothing
    expect(await r.settled()).toEqual([]);
  });
});
