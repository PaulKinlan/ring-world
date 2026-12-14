// Real WebGPU browser verification for WorldMarkingsPass (#172):
// tests M1 depth-gradient fallback + M1.5 octahedral normalRoughness projection on flat rock,
// angled/grazing rejection, dark cave spore-ink glow vs matte ochre, weathering erosion, and
// camera-inside-OBB rendering.
import {
  FRAME_UNIFORMS_BYTES,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
  type RenderPass,
  type RingSpec,
  type ViewState,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AmbientResources } from '../ambient/resources.ts';
import { createGpu, type Gpu } from '../device/device.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { FrameUniformWriter } from '../frame/uniforms.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { isSoftwareWebGpuAdapter, tierForAdapter } from '../testing/software-adapter.ts';
import { octEncode } from '../wgsl/octahedral.ts';
import { buildStampAtlasTexture } from './atlas.ts';
import {
  createWorldMarkingsPass,
  flag,
  WORLD_MARKINGS_SHADER_F16_WGSL,
  WORLD_MARKINGS_SHADER_WGSL,
} from './pass.ts';
import {
  MARKING_ATLAS_SIZE,
  MARKING_PIGMENT_IDS,
  MARKING_STAMP_IDS,
  MAX_VISIBLE_DECALS,
  type WorldMarkingRenderItem,
} from './types.ts';

const W = 96;
const H = 64;

function makeRing(): RingSpec {
  return {
    seed: 123n,
    ringClass: 'tuned',
    radiusM: 347_000_000,
    circumferenceM: 2 * Math.PI * 347_000_000,
    widthM: 14_400_000,
    rimWallHeightM: 20_000,
    gravityG: 0.74,
    dayLengthS: 43_200,
    condition: 'pristine',
    star: { colorRGB: [1, 0.96, 0.9], angularRadiusRad: 0.00465 },
  } as unknown as RingSpec;
}

function makeView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 2,
    yaw: 0,
    pitch: 0,
    fovRad: 1.0,
    timeS: 10,
    ...overrides,
  } as ViewState;
}

// Minimal rock-wall shader writing reversed-Z depth and flat dark rock colour to hdrColor
// (and optional octahedral normalRoughness to target 1).
const WALL_WGSL = /* wgsl */ `
struct Frame {
  viewProj: mat4x4<f32>,
};
@group(0) @binding(0) var<uniform> frame: Frame;
struct WallParams {
  // xyz: centre, w: halfSize
  posSize: vec4<f32>,
  // xyz: rock colour, w: 0
  color: vec4<f32>,
  // xy: octEncoded normal, z: roughness, w: 1
  nr: vec4<f32>,
  // xyz: wall tangent right, w: 0
  rightAxis: vec4<f32>,
  // xyz: wall up axis, w: 0
  upAxis: vec4<f32>,
};
@group(0) @binding(1) var<uniform> wall: WallParams;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
  var uv = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0),
  )[i];
  let p = wall.posSize.xyz
    + wall.rightAxis.xyz * (uv.x * wall.posSize.w)
    + wall.upAxis.xyz * (uv.y * wall.posSize.w);
  return frame.viewProj * vec4<f32>(p, 1.0);
}

struct FragOut {
  @location(0) color: vec4<f32>,
  @location(1) nr: vec4<f32>,
};

@fragment
fn fs() -> FragOut {
  var out: FragOut;
  out.color = vec4<f32>(wall.color.rgb, 1.0);
  out.nr = wall.nr;
  return out;
}
`;

async function readCenterPatchMean(
  device: GPUDevice,
  tex: GPUTexture,
): Promise<[number, number, number]> {
  const bytesPerRow = Math.ceil((W * 8) / 256) * 256; // rgba16float = 8 bytes/px
  const staging = device.createBuffer({
    size: bytesPerRow * H,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer(
    { texture: tex },
    { buffer: staging, bytesPerRow },
    { width: W, height: H },
  );
  device.queue.submit([enc.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const raw = new Uint16Array(staging.getMappedRange());

  const f16ToF32 = (h: number): number => {
    const s = (h & 0x8000) >> 15;
    const e = (h & 0x7c00) >> 10;
    const m = h & 0x03ff;
    if (e === 0) return (s ? -1 : 1) * 2 ** -14 * (m / 1024);
    if (e === 31) return m ? Number.NaN : s ? -Infinity : Infinity;
    return (s ? -1 : 1) * 2 ** (e - 15) * (1 + m / 1024);
  };

  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  const strideU16 = bytesPerRow / 2;
  for (let y = Math.floor(H * 0.25); y < Math.floor(H * 0.75); y++) {
    for (let x = Math.floor(W * 0.25); x < Math.floor(W * 0.75); x++) {
      const idx = y * strideU16 + x * 4;
      r += f16ToF32(raw[idx] ?? 0);
      g += f16ToF32(raw[idx + 1] ?? 0);
      b += f16ToF32(raw[idx + 2] ?? 0);
      n++;
    }
  }
  staging.unmap();
  staging.destroy();
  return [r / n, g / n, b / n];
}

describe('WorldMarkingsPass WebGPU projection (#172)', () => {
  let gpu: Gpu | null = null;

  beforeAll(async () => {
    try {
      gpu = await createGpu();
    } catch {
      gpu = null;
    }
  });

  afterAll(() => {
    gpu?.device.destroy();
    gpu = null;
  });

  it('projects stamps on M1 depth-gradient and M1.5 normalRoughness, glows spore-ink in dark caves, fades weathering, and rejects grazing normals', async () => {
    if (!gpu) return;
    const device = gpu.device;
    const ring = makeRing();
    const pass = createWorldMarkingsPass();
    await pass.init(device, ring);
    const hasF16 = device.features.has('shader-f16');
    expect(pass.usingF16).toBe(hasF16);

    // Verify both pure-f32 fallback and conditional shader-f16 modules compile cleanly.
    const f32Info = await device
      .createShaderModule({ label: 'wm-f32-check', code: WORLD_MARKINGS_SHADER_WGSL })
      .getCompilationInfo();
    expect(f32Info.messages.filter((m) => m.type === 'error')).toEqual([]);
    if (hasF16) {
      const f16Info = await device
        .createShaderModule({ label: 'wm-f16-check', code: WORLD_MARKINGS_SHADER_F16_WGSL })
        .getCompilationInfo();
      expect(f16Info.messages.filter((m) => m.type === 'error')).toEqual([]);
    }

    const colorTex = device.createTexture({
      size: { width: W, height: H },
      format: SCENE_COLOR_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const depthTex = device.createTexture({
      size: { width: W, height: H },
      format: SCENE_DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const nrTex = device.createTexture({
      size: { width: W, height: H },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const wallParamsBuf = device.createBuffer({
      size: 80,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const wallMod = device.createShaderModule({ code: WALL_WGSL });
    const wallLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    const wallPipe = await device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [wallLayout] }),
      vertex: { module: wallMod, entryPoint: 'vs' },
      fragment: {
        module: wallMod,
        entryPoint: 'fs',
        targets: [{ format: SCENE_COLOR_FORMAT }, { format: 'rgba8unorm' }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
    });
    const wallBg = device.createBindGroup({
      layout: wallLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: wallParamsBuf } },
      ],
    });

    const writer = new FrameUniformWriter();
    const colorView = colorTex.createView();
    const depthView = depthTex.createView();
    const nrView = nrTex.createView();

    const renderScenario = async (opts: {
      markings: readonly WorldMarkingRenderItem[];
      useNr: boolean;
      wallNormal?: [number, number, number];
      wallCenterS?: number;
      darkSun?: boolean;
      viewportScale?: number;
    }): Promise<[number, number, number]> => {
      const view = makeView();
      const [ox, oy] = octEncode(...(opts.wallNormal ?? [-1, 0, 0]));
      const vpScale = opts.viewportScale ?? 1;
      writer.lightFill = (_r, _v, sunDir, sunColor, light, time) => {
        // Point sun straight at the wall (-s facing -> sun at -s/+z) unless dark cave.
        sunDir[0] = -0.8;
        sunDir[1] = 0;
        sunDir[2] = 0.6;
        sunDir[3] = opts.darkSun ? 0 : 1;
        sunColor[0] = opts.darkSun ? 0 : 2.2;
        sunColor[1] = opts.darkSun ? 0 : 2.1;
        sunColor[2] = opts.darkSun ? 0 : 2.0;
        sunColor[3] = 0.005;
        // Leave light block zeroed so decal shader uses sunDir/sunColor cleanly in isolation.
        light.fill(0);
        time[0] = 10;
        time[1] = 0.5;
      };
      writer.write({
        view,
        ring,
        toCamera: new Float64Array([0, 0, 0]),
        width: W * vpScale,
        height: H * vpScale,
        frameIndex: 1,
        exposure: 1,
      });
      device.queue.writeBuffer(frameUniforms, 0, writer.data);

      const wallData = new Float32Array([
        opts.wallCenterS ?? 3.0,
        0,
        0,
        8.0, // posSize
        0.04,
        0.04,
        0.04,
        0, // dark rock backdrop
        ox,
        oy,
        0.9,
        1.0, // octEncoded normal + roughness
        0,
        1,
        0,
        0, // rightAxis (+u)
        0,
        0,
        1,
        0, // upAxis (+h)
      ]);
      device.queue.writeBuffer(wallParamsBuf, 0, wallData);

      device.pushErrorScope('validation');
      const encoder = device.createCommandEncoder();
      const rp = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: colorView,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
          },
          {
            view: nrView,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
          },
        ],
        depthStencilAttachment: {
          view: depthView,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
          depthClearValue: 0,
        },
      });
      rp.setPipeline(wallPipe);
      rp.setBindGroup(0, wallBg);
      rp.draw(6);
      rp.end();

      pass.setMarkings(opts.markings);
      const ctx: HifiFrameContext = {
        device,
        encoder,
        colorView,
        depthView,
        frameUniforms,
        width: W,
        height: H,
        view,
        origin: { absS: 0, u: 0, h: 0 },
        ring,
        quality: 'high',
        timeS: 10,
        ...(opts.useNr
          ? {
              targets: {
                views: { normalRoughness: nrView },
                textures: {},
                internalWidth: W,
                internalHeight: H,
                outputWidth: W,
                outputHeight: H,
                requestDepthCopy: () => {},
              },
            }
          : {}),
      };
      pass.encode(ctx);
      device.queue.submit([encoder.finish()]);
      const valErr = await device.popErrorScope();
      expect(valErr).toBeNull();
      return readCenterPatchMean(device, colorTex);
    };

    const baseWall = await renderScenario({ markings: [], useNr: false });
    expect(pass.lastDrawCalls).toBe(0);

    const freshChalk: WorldMarkingRenderItem = {
      id: 'chalk-fresh',
      pos: { ts0: 0, s: 3.0, u: 0, h: 2.0 },
      normal: [-1, 0, 0],
      tangent: [0, 1, 0],
      radiusM: 1.4,
      stampId: 'handprint',
      pigment: 'chalk',
      weathering: 0,
    };

    // 1. M1 depth-gradient normal fallback projects bright chalk over dark rock.
    const m1Chalk = await renderScenario({ markings: [freshChalk], useNr: false });
    expect(m1Chalk[0]).toBeGreaterThan(baseWall[0] + 0.08);

    // 2. M1.5 octahedral normalRoughness path projects cleanly too.
    const hifiChalk = await renderScenario({ markings: [freshChalk], useNr: true });
    expect(hifiChalk[0]).toBeGreaterThan(baseWall[0] + 0.08);

    // 3. Camera inside decal OBB (wall at s=1.0, radius=1.8 -> OBB spans [-0.35..2.35]).
    const insideObb = await renderScenario({
      markings: [{ ...freshChalk, pos: { ts0: 0, s: 1.0, u: 0, h: 2.0 }, radiusM: 1.8 }],
      useNr: true,
      wallCenterS: 1.0,
    });
    expect(insideObb[0]).toBeGreaterThan(baseWall[0] + 0.05);

    // 4. Heavily weathered marking attenuates significantly vs fresh marking.
    const weatheredChalk = await renderScenario({
      markings: [{ ...freshChalk, weathering: 0.92 }],
      useNr: true,
    });
    expect(weatheredChalk[0]).toBeLessThan(hifiChalk[0] * 0.72);

    // 5. Grazing surface angle (wall normal perpendicular to decal normal: dot = 0 < 0.35) rejects pigment.
    const grazing = await renderScenario({
      markings: [freshChalk],
      useNr: true,
      wallNormal: [0, 0, 1],
    });
    expect(Math.abs(grazing[0] - baseWall[0])).toBeLessThan(0.005);

    // 6. Dark sheltered cave: spore-ink glows distinctly brighter (especially G/B) than matte ochre.
    const caveOchre = await renderScenario({
      markings: [{ ...freshChalk, pigment: 'ochre', sheltered: true }],
      useNr: true,
      darkSun: true,
    });
    const caveSpore = await renderScenario({
      markings: [{ ...freshChalk, pigment: 'spore-ink', sheltered: true }],
      useNr: true,
      darkSun: true,
    });
    expect(caveSpore[1]).toBeGreaterThan(caveOchre[1] + 0.08);
    expect(caveSpore[2]).toBeGreaterThan(caveOchre[2] + 0.06);

    // 7. TAA dynamic-resolution alignment (#1216): output viewport 2x internal depthTex must still
    // unproject and draw identically to 1x (previously shifted off-target via frame.viewport.zw).
    const dynResChalk = await renderScenario({
      markings: [freshChalk],
      useNr: true,
      viewportScale: 2,
    });
    expect(Math.abs(dynResChalk[0] - hifiChalk[0])).toBeLessThan(0.01);

    // 8. Live ShadowResources + AmbientResources grounding (#1216): cast shadow attenuates direct
    // sunlight on markings and GTAO attenuates indirect ambient without affecting direct sun.
    const darkShadowTex = device.createTexture({
      size: { width: 1, height: 1 },
      format: 'r8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: darkShadowTex },
      new Uint8Array([0]),
      { bytesPerRow: 256 },
      { width: 1, height: 1 },
    );
    const darkAoTex = device.createTexture({
      size: { width: 1, height: 1 },
      format: 'r32uint',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    // Pack f16(ao=0.0) in low 16 bits and f16(linZ=3.0 -> 0x4200) in high 16 bits.
    device.queue.writeTexture(
      { texture: darkAoTex },
      new Uint32Array([0x42000000]),
      { bytesPerRow: 256 },
      { width: 1, height: 1 },
    );
    const shadows = ShadowResources.for(device);
    const ambient = AmbientResources.for(device);
    try {
      shadows.setCloudShadow(darkShadowTex.createView());
      const shadowedChalk = await renderScenario({ markings: [freshChalk], useNr: true });
      expect(shadowedChalk[0]).toBeLessThan(hifiChalk[0] * 0.45);
      expect(shadowedChalk[0]).toBeGreaterThan(baseWall[0] + 0.01);

      // Under dark shadow + full GTAO occlusion, indirect ambient darkens further and WM_HAS_AMBIENT activates.
      ambient.setPacked(darkAoTex.createView(), 1.0);
      const occludedChalk = await renderScenario({ markings: [freshChalk], useNr: true });
      expect(pass.lastSpecKey).toBe(9);
      expect(occludedChalk[0]).toBeLessThan(shadowedChalk[0] * 0.7);
    } finally {
      shadows.setCloudShadow(null);
      ambient.setPacked(null, 0);
      darkShadowTex.destroy();
      darkAoTex.destroy();
    }

    // 9. Specialization key transitions & horizon distance fade (WM_HAS_DIST_FADE guard):
    // near chalk at 3 m -> specKey=1 (nr=1, em=0, distFade=0); far chalk at 144 m -> specKey=5 (distFade=1) attenuates smoothly.
    await renderScenario({ markings: [freshChalk], useNr: true });
    expect(pass.lastSpecKey).toBe(1);
    const horizonChalk = await renderScenario({
      markings: [{ ...freshChalk, pos: { ts0: 0, s: 148, u: 0, h: 2.0 }, radiusM: 4.0 }],
      useNr: true,
      wallCenterS: 148,
    });
    expect(pass.lastSpecKey).toBe(5);
    expect(horizonChalk[0]).toBeLessThan(hifiChalk[0]);

    pass.destroy();
    colorTex.destroy();
    depthTex.destroy();
    nrTex.destroy();
    frameUniforms.destroy();
    wallParamsBuf.destroy();
  });

  it('measures 64 visible decals at 1280x720 and 1920x1080 with zero validation errors', async () => {
    if (!gpu) return;
    const device = gpu.device;
    const ring = makeRing();

    const atlasMeas = await measureBudget(() => buildStampAtlasTexture(MARKING_ATLAS_SIZE), {
      rounds: 3,
      warmups: 1,
      pauseMs: 10,
    });
    const atlasMs = atlasMeas.normalisedMs;

    const pass = createWorldMarkingsPass();
    await pass.init(device, ring);

    const decals64: WorldMarkingRenderItem[] = [];
    for (let i = 0; i < MAX_VISIBLE_DECALS; i++) {
      const col = i % 8;
      const row = Math.floor(i / 8);
      // 64 decals distributed across a cliff/cave wall from 8 m to 36 m in front of the camera.
      decals64.push({
        id: `d-${i}`,
        pos: {
          ts0: 0,
          s: 12.0,
          u: (col - 3.5) * 1.4,
          h: 2.0 + (row - 3.5) * 0.9,
        },
        normal: [-1, 0, 0],
        tangent: [0, 1, 0],
        radiusM: 0.5,
        stampId: MARKING_STAMP_IDS[i % MARKING_STAMP_IDS.length] ?? 'handprint',
        pigment: MARKING_PIGMENT_IDS[i % MARKING_PIGMENT_IDS.length] ?? 'ochre',
        weathering: (i % 5) * 0.18,
        sheltered: i % 6 === 5,
      });
    }

    const wallMod = device.createShaderModule({ code: WALL_WGSL });
    const wallLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    const wallPipe = await device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [wallLayout] }),
      vertex: { module: wallMod, entryPoint: 'vs' },
      fragment: {
        module: wallMod,
        entryPoint: 'fs',
        targets: [{ format: SCENE_COLOR_FORMAT }, { format: 'rgba8unorm' }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
    });
    const frameUniforms = device.createBuffer({
      size: FRAME_UNIFORMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const wallParamsBuf = device.createBuffer({
      size: 80,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const wallBg = device.createBindGroup({
      layout: wallLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: wallParamsBuf } },
      ],
    });

    const [ox, oy] = octEncode(-1, 0, 0);
    device.queue.writeBuffer(
      wallParamsBuf,
      0,
      new Float32Array([
        12.0,
        0,
        0,
        24.0,
        0.05,
        0.05,
        0.05,
        0,
        ox,
        oy,
        0.9,
        1.0,
        0,
        1,
        0,
        0,
        0,
        0,
        1,
        0,
      ]),
    );

    const writer = new FrameUniformWriter();
    const view = makeView();
    const hasTs = device.features.has('timestamp-query');
    const software = isSoftwareWebGpuAdapter(gpu.adapter);
    const adapterTier = tierForAdapter(gpu.adapter);
    const RUNS = software ? adapterTier.frames : 20;
    const warmupSkip = software ? 1 : 4;
    const lowW = software ? adapterTier.laptop.width : 1280;
    const lowH = software ? adapterTier.laptop.height : 720;
    const highW = software ? adapterTier.hero.width : 1920;
    const highH = software ? adapterTier.hero.height : 1080;
    const querySet = hasTs ? device.createQuerySet({ type: 'timestamp', count: RUNS * 2 }) : null;
    const resolveBuf = hasTs
      ? device.createBuffer({
          size: RUNS * 16,
          usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        })
      : null;
    const readBuf = hasTs
      ? device.createBuffer({
          size: RUNS * 16,
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        })
      : null;

    const benchRes = async (
      rw: number,
      rh: number,
      useNr: boolean,
      items: readonly WorldMarkingRenderItem[],
      emptyPass = false,
    ) => {
      const colorTex = device.createTexture({
        size: { width: rw, height: rh },
        format: SCENE_COLOR_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const depthTex = device.createTexture({
        size: { width: rw, height: rh },
        format: SCENE_DEPTH_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      const nrTex = device.createTexture({
        size: { width: rw, height: rh },
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      const colorView = colorTex.createView();
      const depthView = depthTex.createView();
      const nrView = nrTex.createView();

      writer.write({
        view,
        ring,
        toCamera: new Float64Array([0, 0, 0]),
        width: rw,
        height: rh,
        frameIndex: 1,
        exposure: 1,
      });
      device.queue.writeBuffer(frameUniforms, 0, writer.data);

      // Populate depth + normalRoughness once.
      const prep = device.createCommandEncoder();
      const rp = prep.beginRenderPass({
        colorAttachments: [
          {
            view: colorView,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
          },
          {
            view: nrView,
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
          },
        ],
        depthStencilAttachment: {
          view: depthView,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
          depthClearValue: 0,
        },
      });
      rp.setPipeline(wallPipe);
      rp.setBindGroup(0, wallBg);
      rp.draw(6);
      rp.end();
      device.queue.submit([prep.finish()]);
      await device.queue.onSubmittedWorkDone();

      pass.setMarkings(items);
      const samplesMs: number[] = [];
      device.pushErrorScope('validation');
      const t0 = Date.now();
      for (let f = 0; f < RUNS; f++) {
        const enc = device.createCommandEncoder();
        if (emptyPass) {
          const ep = enc.beginRenderPass({
            colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
            ...(querySet
              ? {
                  timestampWrites: {
                    querySet,
                    beginningOfPassWriteIndex: f * 2,
                    endOfPassWriteIndex: f * 2 + 1,
                  },
                }
              : {}),
          });
          ep.end();
        } else {
          const timedEnc: GPUCommandEncoder = querySet
            ? ({
                beginRenderPass: (desc: GPURenderPassDescriptor) =>
                  enc.beginRenderPass({
                    ...desc,
                    timestampWrites: {
                      querySet,
                      beginningOfPassWriteIndex: f * 2,
                      endOfPassWriteIndex: f * 2 + 1,
                    },
                  }),
              } as unknown as GPUCommandEncoder)
            : enc;
          const ctx: HifiFrameContext = {
            device,
            encoder: timedEnc,
            colorView,
            depthView,
            frameUniforms,
            width: rw,
            height: rh,
            view,
            origin: { absS: 0, u: 0, h: 0 },
            ring,
            quality: 'high',
            timeS: 10,
            ...(useNr
              ? {
                  targets: {
                    views: { normalRoughness: nrView },
                    textures: {},
                    internalWidth: rw,
                    internalHeight: rh,
                    outputWidth: rw,
                    outputHeight: rh,
                    requestDepthCopy: () => {},
                  },
                }
              : {}),
          };
          pass.encode(ctx);
        }
        if (f === RUNS - 1 && querySet && resolveBuf && readBuf) {
          enc.resolveQuerySet(querySet, 0, RUNS * 2, resolveBuf, 0);
          enc.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, RUNS * 16);
        }
        device.queue.submit([enc.finish()]);
        await device.queue.onSubmittedWorkDone();
      }
      const avgWallMs = (Date.now() - t0) / RUNS;
      if (readBuf) {
        await readBuf.mapAsync(GPUMapMode.READ);
        const ts = new BigUint64Array(readBuf.getMappedRange());
        for (let f = warmupSkip; f < RUNS; f++) {
          const deltaNs = Number((ts[f * 2 + 1] ?? 0n) - (ts[f * 2] ?? 0n));
          if (deltaNs >= 0 && deltaNs < 1e9) samplesMs.push(deltaNs / 1e6);
        }
        readBuf.unmap();
      } else {
        samplesMs.push(avgWallMs);
      }
      const err = await device.popErrorScope();
      expect(err).toBeNull();
      if (!emptyPass) expect(pass.lastVisibleCount).toBe(items.length);
      colorTex.destroy();
      depthTex.destroy();
      nrTex.destroy();
      samplesMs.sort((a, b) => a - b);
      const p50 = samplesMs[Math.floor(samplesMs.length * 0.5)] ?? 0;
      const p95 =
        samplesMs[Math.min(samplesMs.length - 1, Math.floor(samplesMs.length * 0.95))] ?? 0;
      return { p50, p95, hasTimestamp: hasTs };
    };

    // Warm up Apple Metal GPU DVFS clock to steady-state active frequency before timing.
    if (!software) {
      await benchRes(highW, highH, true, decals64);
      await pass.waitForPendingPipelines();
      await benchRes(highW, highH, true, decals64);
    }

    const emptyFhd = await benchRes(highW, highH, true, [], true);
    const hdHifi = await benchRes(lowW, lowH, true, decals64);
    const fhdHifi = await benchRes(highW, highH, true, decals64);
    const hdM1 = await benchRes(lowW, lowH, false, decals64);
    const fhdM1 = await benchRes(highW, highH, false, decals64);
    await pass.waitForPendingPipelines();
    expect(pass.pendingSpecializedPipelineCount).toBe(0);

    console.log(
      `[world-markings gpu] adapter=${software ? 'software' : 'hardware'} f16=${pass.usingF16} ts=${hdHifi.hasTimestamp} atlas=${atlasMs.toFixed(2)}ms | empty(${highW}x${highH})=${emptyFhd.p50.toFixed(3)}ms | ${lowW}x${lowH}(hifi,64): p50=${hdHifi.p50.toFixed(3)}ms p95=${hdHifi.p95.toFixed(3)}ms | ${highW}x${highH}(hifi,64): p50=${fhdHifi.p50.toFixed(3)}ms p95=${fhdHifi.p95.toFixed(3)}ms | ${lowW}x${lowH}(m1,64): p50=${hdM1.p50.toFixed(3)}ms p95=${hdM1.p95.toFixed(3)}ms | ${highW}x${highH}(m1,64): p50=${fhdM1.p50.toFixed(3)}ms p95=${fhdM1.p95.toFixed(3)}ms`,
    );

    querySet?.destroy();
    resolveBuf?.destroy();
    readBuf?.destroy();
    pass.destroy();
    frameUniforms.destroy();
    wallParamsBuf.destroy();
  });

  it('coalesces into an open read-only-depth ctx.sharedColorPass host with zero WebGPU validation errors (#6150)', async () => {
    if (!gpu) return;
    const ring = makeRing();
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 2, yaw: 0, pitch: 0, fovRad: 1.0, timeS: 10 }, true);

    const wallClearPass: RenderPass = (() => {
      let pipeline: GPURenderPipeline | null = null;
      let layout: GPUBindGroupLayout | null = null;
      let bg: GPUBindGroup | null = null;
      let boundUniforms: GPUBuffer | null = null;
      return {
        name: 'wall-clear',
        order: PASS_ORDER.terrain,
        async init(d: GPUDevice) {
          layout = d.createBindGroupLayout({
            entries: [{ binding: 0, visibility: 0x1, buffer: { type: 'uniform' } }],
          });
          const pl = d.createPipelineLayout({ bindGroupLayouts: [layout] });
          const mod = d.createShaderModule({
            code: /* wgsl */ `
              ${FRAME_UNIFORMS_WGSL}
              @group(0) @binding(0) var<uniform> frame: FrameUniforms;
              @vertex fn vs(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
                var uv = array<vec2<f32>, 4>(vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(-1.0, 1.0), vec2(1.0, 1.0))[vid];
                return frame.viewProj * vec4<f32>(12.0, uv.x * 16.0, 2.0 + uv.y * 16.0, 1.0);
              }
              @fragment fn fs() -> @location(0) vec4<f32> { return vec4<f32>(0.2, 0.2, 0.22, 1.0); }
            `,
          });
          pipeline = d.createRenderPipeline({
            layout: pl,
            vertex: { module: mod, entryPoint: 'vs' },
            fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
            primitive: { topology: 'triangle-strip', cullMode: 'none' },
            depthStencil: {
              format: SCENE_DEPTH_FORMAT,
              depthWriteEnabled: true,
              depthCompare: 'greater-equal',
            },
          });
        },
        setRing() {},
        encode(ctx: FrameContext) {
          if (!pipeline || !layout) return;
          if (!bg || boundUniforms !== ctx.frameUniforms) {
            bg = ctx.device.createBindGroup({
              layout,
              entries: [{ binding: 0, resource: { buffer: ctx.frameUniforms } }],
            });
            boundUniforms = ctx.frameUniforms;
          }
          const rp = ctx.encoder.beginRenderPass({
            colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
            depthStencilAttachment: {
              view: ctx.depthView,
              depthLoadOp: 'load',
              depthStoreOp: 'store',
            },
          });
          rp.setPipeline(pipeline);
          rp.setBindGroup(0, bg);
          rp.draw(4);
          rp.end();
        },
        destroy() {
          pipeline = null;
          layout = null;
          bg = null;
        },
      };
    })();

    const roHostPass: RenderPass = {
      name: 'ro-host',
      order: PASS_ORDER.groundcover,
      async init() {},
      setRing() {},
      encode(ctx: FrameContext) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'ro-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        rp.end();
      },
      destroy() {},
    };

    const pass = createWorldMarkingsPass();
    const r = new Renderer({
      size: { width: 128, height: 72 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'wall-clear', module: { default: () => wallClearPass } },
        { id: 'ro-host', module: { default: () => roHostPass } },
        { id: 'world-markings', module: { default: () => pass, flag } },
      ],
      quality: 'high',
    });

    try {
      r.setRing(ring);
      await r.start();
      const dev = r.device as GPUDevice;
      dev.pushErrorScope('validation');
      pass.setMarkings([
        {
          id: 'coalesced-mark',
          pos: { ts0: 0, s: 12.0, u: 0, h: 2.0 },
          normal: [-1, 0, 0],
          tangent: [0, 1, 0],
          radiusM: 0.7,
          stampId: 'handprint',
          pigment: 'ochre',
          weathering: 0.05,
        },
      ]);
      await captureFrame(r);
      expect(await dev.popErrorScope()).toBeNull();
      expect(pass.lastVisibleCount).toBe(1);
      expect(pass.lastDrawCalls).toBe(1);
      expect(pass.lastCoalesced).toBe(true);
      expect(r.stats.coalescedGpuPasses?.['ro-host']).toContain('world-markings');
    } finally {
      r.destroy();
    }
  });
});
