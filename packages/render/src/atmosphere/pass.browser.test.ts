// Browser WebGPU tests for AtmospherePass (order 300, docs/tasks/render-atmosphere.md):
// - pass discovery (flag = 'render-atmosphere', order = 300, strictly after sky & terrain)
// - zero modification of sky pixels (depth == 0)
// - monotonic aerial haze & terrain/sky horizon seam join across all 4 presets
// - shadow-plate dimming (noon vs plate night) & vacuum ring pass-through
// - LUT dirty-tracking (rebuilt only on init, ring change, or star/atmosphere change)
// - 128x72 software golden comparison with real SkyPass + TerrainPass + AtmospherePass + CPU encode time
import {
  FRAME_BUDGET_MS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';
import type { PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { skyLightFill } from '../sky/light-compat.ts';
import * as skyPassModule from '../sky/pass.ts';
import { createSkyPass } from '../sky/pass.ts';
import { type SkyPresetId, skyPresetById } from '../sky/presets.ts';
import * as terrainPassModule from '../terrain/pass.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { createSelectScratch, selectTilesInto } from '../terrain/select.ts';
import { generateSyntheticTile } from '../terrain/synthetic.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import * as atmospherePassModule from './pass.ts';
import { type AtmospherePass, flag as atmosFlag, createAtmospherePass } from './pass.ts';

const PRESETS: readonly SkyPresetId[] = ['great', 'orbital', 'tuned', 'small'];
const W = 128;
const H = 72;
const GOLDEN_PATH = 'src/atmosphere/__golden__/atmos-seam-128x72.json';

async function hasWebGpu(): Promise<boolean> {
  return !!(await navigator.gpu?.requestAdapter());
}

async function waitFor(cond: () => boolean, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for passes');
    await new Promise((r) => setTimeout(r, 5));
  }
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i] ?? 0);
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function diffFraction(a: Uint8Array, b: Uint8Array, tolerance: number): number {
  let bad = 0;
  const total = a.length / 4;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      if (Math.abs((a[i + c] ?? 0) - (b[i + c] ?? 0)) > tolerance) {
        bad++;
        break;
      }
    }
  }
  return bad / total;
}

async function verifyOrWriteGolden(path: string, actual: Uint8Array): Promise<void> {
  const stored = await commands.readFile(path).catch(() => null);
  if (stored === null) {
    await commands.writeFile(path, JSON.stringify({ width: W, height: H, rgba: toBase64(actual) }));
    console.warn(`wrote ${path}; inspect and check it in`);
    return;
  }
  const want = fromBase64((JSON.parse(stored) as { rgba: string }).rgba);
  const diff = diffFraction(want, actual, 14);
  console.log(`golden ${path}: ${(diff * 100).toFixed(2)}% pixels differ`);
  expect(diff).toBeLessThan(0.015);
}

// Controlled synthetic curved ground slab (order 200) for exact GPU seam & dimming assertions.
const TEST_GROUND_WGSL = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct GroundParams {
  geom: vec4<f32>,
  color: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> ground: GroundParams;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let x = f32(i32(vid & 1u) * 4 - 1);
  let y = f32(i32(vid >> 1u) * 4 - 1);
  var out: VOut;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  out.ndc = vec2<f32>(x, y);
  return out;
}

struct FOut {
  @location(0) color: vec4<f32>,
  @builtin(frag_depth) depth: f32,
};

@fragment
fn fs(in: VOut) -> FOut {
  let clipH = frame.invViewProj * vec4<f32>(in.ndc, 0.5, 1.0);
  let dir = normalize(clipH.xyz / clipH.w);
  let R = ground.geom.x;
  let camH = ground.geom.y;
  let maxDist = ground.geom.z;

  let eh = camH / R;
  let rc = 1.0 - eh;
  let cCyl = eh * (2.0 - eh);
  let a = dir.x * dir.x + dir.z * dir.z;
  let b = rc * dir.z;
  let disc = b * b + a * cCyl;
  if (a <= 1e-12 || disc < 0.0) {
    discard;
  }
  let sq = sqrt(disc);
  let t = select(cCyl / max(sq - b, 1e-30), (b + sq) / a, b >= 0.0);
  let distM = t * R;
  if (distM <= 1.0 || distM > maxDist) {
    discard;
  }
  let camRel = dir * distM;
  let clipPos = frame.viewProj * vec4<f32>(camRel, 1.0);
  let depth = clipPos.z / max(clipPos.w, 1e-6);
  if (depth <= 0.0 || depth > 1.0) {
    discard;
  }
  return FOut(vec4<f32>(ground.color.rgb, 1.0), depth);
}
`;

class FlatGroundTestPass implements RenderPass {
  readonly name = 'test-ground';
  readonly order = PASS_ORDER.terrain;
  maxDistM = 400_000;
  albedo: [number, number, number] = [0.06, 0.14, 0.04];

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #buf: GPUBuffer | null = null;
  #bg: GPUBindGroup | null = null;
  #boundUniforms: GPUBuffer | null = null;
  readonly #data = new Float32Array(8);

  async init(device: GPUDevice): Promise<void> {
    this.#device = device;
    this.#layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    const mod = device.createShaderModule({ code: TEST_GROUND_WGSL });
    this.#pipeline = await device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.#layout] }),
      vertex: { module: mod, entryPoint: 'vs' },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
      primitive: { topology: 'triangle-list' },
    });
    this.#buf = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
  }

  setRing(): void {}

  encode(ctx: FrameContext): void {
    if (!this.#device || !this.#pipeline || !this.#layout || !this.#buf) return;
    if (!this.#bg || this.#boundUniforms !== ctx.frameUniforms) {
      this.#bg = this.#device.createBindGroup({
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: this.#buf } },
        ],
      });
      this.#boundUniforms = ctx.frameUniforms;
    }
    this.#data[0] = ctx.ring.radiusM;
    this.#data[1] = ctx.view.h;
    this.#data[2] = this.maxDistM;
    this.#data[3] = 0;
    this.#data[4] = this.albedo[0];
    this.#data[5] = this.albedo[1];
    this.#data[6] = this.albedo[2];
    this.#data[7] = 1;
    this.#device.queue.writeBuffer(this.#buf, 0, this.#data);
    const pass = ctx.encoder.beginRenderPass({
      colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: {
        view: ctx.depthView,
        depthLoadOp: 'load',
        depthStoreOp: 'store',
      },
    });
    pass.setPipeline(this.#pipeline);
    pass.setBindGroup(0, this.#bg);
    pass.draw(3);
    pass.end();
  }

  destroy(): void {
    this.#buf?.destroy();
    this.#buf = null;
    this.#bg = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
  }
}

function rowMeanRgb(
  rgba: Uint8Array,
  y: number,
  x0 = Math.floor(W * 0.25),
  x1 = Math.floor(W * 0.75),
): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let x = x0; x < x1; x++) {
    const i = (y * W + x) * 4;
    r += rgba[i] ?? 0;
    g += rgba[i + 1] ?? 0;
    b += rgba[i + 2] ?? 0;
    n++;
  }
  return [r / n, g / n, b / n];
}

function luma(rgb: readonly [number, number, number]): number {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

describe('AtmospherePass (WebGPU)', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    while (cleanups.length) cleanups.pop()?.();
  });

  // Reuse a single SkyPass + FlatGroundTestPass + AtmospherePass Renderer across preset/plate/clamp
  // tests so SwiftShader CI compiles those 3 pipelines once instead of 6 separate GPUDevices.
  let sharedGroundAtmos: {
    renderer: Renderer;
    view: FakeView;
    ground: FlatGroundTestPass;
    atmos: AtmospherePass;
  } | null = null;
  afterAll(() => {
    sharedGroundAtmos?.renderer.destroy();
    sharedGroundAtmos = null;
  });

  async function getSharedGroundAtmos(ring: RingSpec) {
    if (!sharedGroundAtmos) {
      const ground = new FlatGroundTestPass();
      const atmos = createAtmospherePass();
      const view = new FakeView();
      const renderer = new Renderer({
        size: { width: W, height: H },
        flags: new Set<string>(),
        quality: 'low',
        view,
        passes: [
          { id: 'sky', module: { default: () => createSkyPass() } },
          { id: ground.name, module: { default: () => ground } },
          { id: atmos.name, module: { default: () => atmos } },
        ],
      });
      renderer.uniforms.lightFill = skyLightFill;
      renderer.setRing(ring);
      await renderer.start();
      await waitFor(() => renderer.stats.passes.length === 3);
      sharedGroundAtmos = { renderer, view, ground, atmos };
    }
    sharedGroundAtmos.atmos.setEnabled(true);
    sharedGroundAtmos.ground.maxDistM = 450_000;
    sharedGroundAtmos.ground.albedo = [0.06, 0.14, 0.04];
    sharedGroundAtmos.renderer.setRing(ring);
    return sharedGroundAtmos;
  }

  async function makeRenderer(
    passes: RenderPass[],
    ring: RingSpec,
  ): Promise<{ renderer: Renderer; view: FakeView }> {
    const view = new FakeView();
    const renderer = new Renderer({
      size: { width: W, height: H },
      flags: new Set<string>(),
      quality: 'low',
      view,
      passes: passes.map((p) => ({ id: p.name, module: { default: () => p } })),
    });
    renderer.uniforms.lightFill = skyLightFill;
    renderer.setRing(ring);
    cleanups.push(() => renderer.destroy());
    await renderer.start();
    await waitFor(() => renderer.stats.passes.length === passes.length);
    return { renderer, view };
  }

  it('is discovered behind flag "render-atmosphere" with order 300 after sky and terrain', () => {
    const entries: PassEntry[] = [
      { id: 'sky', module: skyPassModule },
      { id: 'terrain', module: terrainPassModule },
      { id: 'atmosphere', module: atmospherePassModule },
    ];
    const sky = entries.find((e) => e.id === 'sky');
    const terrain = entries.find((e) => e.id === 'terrain');
    const atmos = entries.find((e) => e.id === 'atmosphere');
    expect(atmos).toBeDefined();
    expect(atmos?.module.flag).toBe(atmosFlag);
    expect(atmosFlag).toBe('render-atmosphere');
    const pass = atmos?.module.default();
    expect(pass?.name).toBe('atmosphere');
    expect(pass?.order).toBe(PASS_ORDER.atmosphere);
    expect(pass?.order).toBeGreaterThan(sky?.module.default().order ?? 0);
    expect(pass?.order).toBeGreaterThan(terrain?.module.default().order ?? 0);
    pass?.destroy();
  });

  it('leaves pure sky pixels (depth == 0) bit-for-bit untouched', async () => {
    if (!(await hasWebGpu())) return;
    const ring = skyPresetById('great').spec;
    const atmos = createAtmospherePass();
    const { renderer, view } = await makeRenderer([createSkyPass(), atmos], ring);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 320,
        yaw: 0,
        pitch: 0.35,
        fovRad: (75 * Math.PI) / 180,
        timeS: timeForDayFraction(ring, 0, 0.5),
      },
      true,
    );

    atmos.setEnabled(false);
    const skyOnly = (await captureFrame(renderer)).rgba;
    atmos.setEnabled(true);
    const withAtmos = (await captureFrame(renderer)).rgba;

    expect(diffFraction(skyOnly, withAtmos, 0)).toBe(0);
  });

  it('applies monotonic aerial haze that joins terrain seamlessly to sky across all presets', async () => {
    if (!(await hasWebGpu())) return;
    const { renderer, view, ground, atmos } = await getSharedGroundAtmos(
      skyPresetById('great').spec,
    );
    for (const preset of PRESETS) {
      const ring = skyPresetById(preset).spec;
      ground.maxDistM = 450_000;
      ground.albedo = [0.06, 0.14, 0.04];
      renderer.setRing(ring);
      // Camera at 6 km with a 35 deg FOV so multiple rows at 128x72 resolve the 100..450 km horizon.
      view.set(
        {
          ts0: 0,
          s: 0,
          u: 0,
          h: 6_000,
          yaw: 0,
          pitch: 0.0,
          fovRad: (35 * Math.PI) / 180,
          timeS: timeForDayFraction(ring, 0, 0.5),
        },
        true,
      );

      atmos.setEnabled(false);
      const raw = (await captureFrame(renderer)).rgba;
      atmos.setEnabled(true);
      const hazed = (await captureFrame(renderer)).rgba;

      let boundaryY = -1;
      for (let y = 5; y < H - 10; y++) {
        const above = luma(rowMeanRgb(raw, y - 1));
        const below = luma(rowMeanRgb(raw, y));
        if (above - below > 35) {
          boundaryY = y;
          break;
        }
      }
      expect(boundaryY, `${preset} found terrain/sky boundary`).toBeGreaterThan(0);

      const rawStep = Math.abs(
        luma(rowMeanRgb(raw, boundaryY - 1)) - luma(rowMeanRgb(raw, boundaryY)),
      );
      const hazedStep = Math.abs(
        luma(rowMeanRgb(hazed, boundaryY - 1)) - luma(rowMeanRgb(hazed, boundaryY)),
      );
      expect(hazedStep, `${preset} seam step reduced`).toBeLessThan(rawStep * 0.35);

      const nearHazeDelta = Math.abs(luma(rowMeanRgb(hazed, H - 3)) - luma(rowMeanRgb(raw, H - 3)));
      const farHazeDelta = Math.abs(
        luma(rowMeanRgb(hazed, boundaryY)) - luma(rowMeanRgb(raw, boundaryY)),
      );
      expect(farHazeDelta, `${preset} monotonic haze increase`).toBeGreaterThan(
        nearHazeDelta * 1.4,
      );
    }

    // Dawn/dusk boundary join on orbital ring (uses consistent camera-local illumination with SkyPass).
    const orbital = skyPresetById('orbital').spec;
    ground.maxDistM = 450_000;
    ground.albedo = [0.06, 0.14, 0.04];
    renderer.setRing(orbital);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 6_000,
        yaw: 0,
        pitch: 0.0,
        fovRad: (35 * Math.PI) / 180,
        timeS: timeForDayFraction(orbital, 0, 0.258),
      },
      true,
    );
    atmos.setEnabled(false);
    const duskRaw = (await captureFrame(renderer)).rgba;
    atmos.setEnabled(true);
    const duskHazed = (await captureFrame(renderer)).rgba;

    let duskBoundaryY = -1;
    for (let y = 5; y < H - 10; y++) {
      if (luma(rowMeanRgb(duskRaw, y - 1)) - luma(rowMeanRgb(duskRaw, y)) > 25) {
        duskBoundaryY = y;
        break;
      }
    }
    expect(duskBoundaryY).toBeGreaterThan(0);
    const duskRawStep = Math.abs(
      luma(rowMeanRgb(duskRaw, duskBoundaryY - 1)) - luma(rowMeanRgb(duskRaw, duskBoundaryY)),
    );
    const duskHazedStep = Math.abs(
      luma(rowMeanRgb(duskHazed, duskBoundaryY - 1)) - luma(rowMeanRgb(duskHazed, duskBoundaryY)),
    );
    expect(duskHazedStep).toBeLessThan(duskRawStep * 0.35);

    // Above-atmosphere (50 km) boundary join: far-shell skyFarAtmosphere shades terrain looking down.
    ground.maxDistM = 500_000;
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 50_000,
        yaw: 0,
        pitch: -0.1,
        fovRad: (45 * Math.PI) / 180,
        timeS: timeForDayFraction(orbital, 0, 0.5),
      },
      true,
    );
    atmos.setEnabled(false);
    const highRaw = (await captureFrame(renderer)).rgba;
    atmos.setEnabled(true);
    const highHazed = (await captureFrame(renderer)).rgba;
    expect(diffFraction(highRaw, highHazed, 2)).toBeGreaterThan(0.15);
  }, 120_000);

  it('dims aerial perspective under shadow plates and leaves vacuum rings unchanged', async () => {
    if (!(await hasWebGpu())) return;
    const great = skyPresetById('great').spec;
    const { renderer, view, ground, atmos } = await getSharedGroundAtmos(great);
    ground.maxDistM = 350_000;
    // Black test ground isolates pure atmospheric in-scatter from unlit test geometry.
    ground.albedo = [0, 0, 0];

    const basePose = {
      ts0: 0,
      s: 0,
      u: 0,
      h: 5_000,
      yaw: 0,
      pitch: -0.04,
      fovRad: (45 * Math.PI) / 180,
    };

    view.set({ ...basePose, timeS: timeForDayFraction(great, 0, 0.5) }, true);
    const noonImg = (await captureFrame(renderer)).rgba;

    view.set({ ...basePose, timeS: timeForDayFraction(great, 0, 0.225) }, true);
    const edgeImg = (await captureFrame(renderer)).rgba;

    view.set({ ...basePose, timeS: timeForDayFraction(great, 0, 0.0) }, true);
    const nightImg = (await captureFrame(renderer)).rgba;

    const rowY = Math.floor(H * 0.65);
    const noonL = luma(rowMeanRgb(noonImg, rowY));
    const edgeL = luma(rowMeanRgb(edgeImg, rowY));
    const nightL = luma(rowMeanRgb(nightImg, rowY));
    expect(noonL).toBeGreaterThan(50);
    expect(edgeL).toBeLessThan(noonL);
    expect(nightL).toBeLessThan(noonL * 0.25);

    // Vacuum ring (haze = 0): AtmospherePass produces exact 0% diff over terrain.
    const vacuum: RingSpec = {
      ...great,
      atmosphere: { ...great.atmosphere, haze: 0 },
    };
    renderer.setRing(vacuum);
    view.set({ ...basePose, timeS: timeForDayFraction(vacuum, 0, 0.5) }, true);
    atmos.setEnabled(false);
    const vacOff = (await captureFrame(renderer)).rgba;
    atmos.setEnabled(true);
    const vacOn = (await captureFrame(renderer)).rgba;
    expect(diffFraction(vacOff, vacOn, 0)).toBe(0);

    // Thin atmosphere past 80 airmasses: skyNearAtmosphere fallback avoids LUT clamping step/darkening.
    const thin: RingSpec = {
      ...great,
      atmosphere: { ...great.atmosphere, density: 0.02, haze: 0.5 },
    };
    renderer.setRing(thin);
    ground.maxDistM = 2_850_000;
    ground.albedo = [0.45, 0.45, 0.45];
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 28_000,
        yaw: 0,
        pitch: -0.022,
        fovRad: (18 * Math.PI) / 180,
        timeS: timeForDayFraction(thin, 0, 0.5),
      },
      true,
    );
    const thinImg = (await captureFrame(renderer)).rgba;
    ground.albedo = [0.0, 0.0, 0.0];
    const thinScatterOnly = (await captureFrame(renderer)).rgba;
    // With 0.45 albedo, distant terrain at m1 > 80 must stay at least as bright as pure in-scatter
    // and show no abrupt brightening/darkening drop across the m1 = 80 boundary row.
    const checkRow = Math.floor(H * 0.55);
    expect(luma(rowMeanRgb(thinImg, checkRow))).toBeGreaterThanOrEqual(
      luma(rowMeanRgb(thinScatterOnly, checkRow)),
    );
    expect(luma(rowMeanRgb(thinScatterOnly, checkRow))).toBeGreaterThan(20);
  });

  it('rebuilds precomputed LUTs only on init, ring change, or star/atmosphere change', async () => {
    if (!(await hasWebGpu())) return;
    const great = skyPresetById('great').spec;
    const ground = new FlatGroundTestPass();
    ground.maxDistM = 350_000;
    ground.albedo = [0, 0, 0];
    const atmos: AtmospherePass = createAtmospherePass();
    const { renderer, view } = await makeRenderer([createSkyPass(), ground, atmos], great);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 320,
        yaw: 0,
        pitch: -0.04,
        fovRad: (45 * Math.PI) / 180,
        timeS: timeForDayFraction(great, 0, 0.5),
      },
      true,
    );

    expect(atmos.stats.lutRebuilds).toBe(1);
    for (let i = 0; i < 5; i++) renderer.frame();
    expect(atmos.stats.lutRebuilds).toBe(1);

    const orbital = skyPresetById('orbital').spec;
    renderer.setRing(orbital);
    renderer.frame();
    expect(atmos.stats.lutRebuilds).toBe(2);

    // Capture rendered twilight scatter at two distinct nonzero warmth values with visible terrain:
    // base LUTs are reused (lutRebuilds stays 2) while #blendedScatterTex updates visibly.
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 320,
        yaw: 0,
        pitch: -0.04,
        fovRad: (45 * Math.PI) / 180,
        timeS: timeForDayFraction(orbital, 0, 0.258),
      },
      true,
    );
    const warmLowSun = (await captureFrame(renderer)).rgba;
    expect(atmos.stats.lutRebuilds).toBe(2);

    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 320,
        yaw: 0,
        pitch: -0.04,
        fovRad: (45 * Math.PI) / 180,
        timeS: timeForDayFraction(orbital, 0, 0.285),
      },
      true,
    );
    const warmHigherSun = (await captureFrame(renderer)).rgba;
    expect(atmos.stats.lutRebuilds).toBe(2);
    const groundRow = Math.floor(H * 0.72);
    const warm1Rgb = rowMeanRgb(warmLowSun, groundRow);
    const warm2Rgb = rowMeanRgb(warmHigherSun, groundRow);
    expect(diffFraction(warmLowSun, warmHigherSun, 4)).toBeGreaterThan(0.2);
    expect(warm1Rgb[0] / Math.max(1, warm1Rgb[2])).toBeGreaterThan(
      warm2Rgb[0] / Math.max(1, warm2Rgb[2]),
    );

    // Changing star colour at the same warmth must re-blend using the new LUTs.
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 320,
        yaw: 0,
        pitch: -0.04,
        fovRad: (45 * Math.PI) / 180,
        timeS: timeForDayFraction(orbital, 0, 0.258),
      },
      true,
    );
    const redStar: RingSpec = {
      ...orbital,
      star: { ...orbital.star, colorRGB: [1, 0.35, 0.15] },
    };
    renderer.setRing(redStar);
    const redStarImg = (await captureFrame(renderer)).rgba;
    expect(atmos.stats.lutRebuilds).toBe(3);
    expect(diffFraction(warmLowSun, redStarImg, 4)).toBeGreaterThan(0.2);

    atmos.invalidateLuts();
    renderer.frame();
    expect(atmos.stats.lutRebuilds).toBe(4);
  });

  it('matches the 128x72 golden render with real SkyPass + TerrainPass + AtmospherePass and meets CPU budget', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const software = isSoftwareWebGpuAdapter(adapter);
    const ring = skyPresetById('orbital').spec;
    const sky = createSkyPass();
    const terrain = new TerrainPass({ initialQuality: 'low' });
    const atmos = createAtmospherePass();
    const { renderer, view } = await makeRenderer([sky, terrain, atmos], ring);

    const pose = {
      ts0: 0,
      s: 0,
      u: 0,
      h: 320,
      yaw: 0,
      pitch: 0.02,
      fovRad: (70 * Math.PI) / 180,
      timeS: timeForDayFraction(ring, 0, 0.5),
    };
    view.set(pose, true);

    // Deterministically preload visible synthetic tiles so the golden needs no worker timing.
    const scratch = createSelectScratch(512);
    selectTilesInto(
      {
        ring,
        cam: { ts0: pose.ts0, s: pose.s, u: pose.u, h: pose.h },
        yaw: pose.yaw,
        pitch: pose.pitch,
        fovRad: pose.fovRad,
        aspect: W / H,
        viewportHeight: H,
        quality: 'low',
        refH: 0,
        frustumCull: true,
      },
      scratch,
    );
    const ringKey = `${ring.gen}:${ring.seed.toString(16)}`;
    for (let i = 0; i < scratch.count; i++) {
      const key = scratch.tiles[i]?.key;
      if (key) terrain.preloadTile(generateSyntheticTile(ring, ringKey, key));
    }

    // Warm up JIT and drain queued software-WebGPU work from preloading tiles before timing.
    for (let i = 0; i < (software ? 2 : 3); i++) renderer.frame();
    await renderer.device?.queue.onSubmittedWorkDone();

    const m = await measureBudget(
      () => {
        renderer.frame();
      },
      { warmups: software ? 0 : 1, rounds: software ? 1 : 3 },
    );
    await renderer.device?.queue.onSubmittedWorkDone();
    // Real budget: FRAME_BUDGET_MS.renderCpu (3 ms) for the full 3-pass render frame
    // (SkyPass + TerrainPass + AtmospherePass); shared CI machines fail only at 10x
    // (AGENTS.md rule 9), normalised by runner speed via measureBudget.
    console.log(
      `atmosphere CPU per frame (${software ? 'software WebGPU' : 'hardware GPU'}, not a performance figure): ${m.normalisedMs.toFixed(3)} ms (raw=${m.ms.toFixed(3)} ms, factor=${m.runnerFactor.toFixed(2)}x)`,
    );
    expect(m.normalisedMs).toBeLessThan(FRAME_BUDGET_MS.renderCpu * 10);

    const img = (await captureFrame(renderer)).rgba;
    await verifyOrWriteGolden(GOLDEN_PATH, img);
  }, 120_000);

  it('matches seamlessly across the LUT-clamp threshold and preserves small-ring far-shell scatter', async () => {
    if (!(await hasWebGpu())) return;
    const great = skyPresetById('great').spec;
    const belowClamp: RingSpec = {
      ...great,
      atmosphere: { ...great.atmosphere, density: 1.0, haze: 0.07999 },
    };
    const aboveClamp: RingSpec = {
      ...great,
      atmosphere: { ...great.atmosphere, density: 1.0, haze: 0.08001 },
    };
    const { renderer, view, ground, atmos } = await getSharedGroundAtmos(belowClamp);
    ground.maxDistM = 8_500_000;
    ground.albedo = [0.35, 0.35, 0.35];
    const grazingPose = {
      ts0: 0,
      s: 0,
      u: 0,
      h: 28_000,
      yaw: 0,
      // At 128x72 / 18 deg FOV with maxDistM = 8,500 km, pitch = -0.019 puts a full 128-px row at m1 ≈ 267.1 (> 250).
      pitch: -0.019,
      fovRad: (18 * Math.PI) / 180,
      timeS: timeForDayFraction(great, 0, 0.255),
    };
    view.set(grazingPose, true);
    const analyticTail = (await captureFrame(renderer)).rgba;

    renderer.setRing(aboveClamp);
    view.set(grazingPose, true);
    const clampedTail = (await captureFrame(renderer)).rgba;
    expect(diffFraction(analyticTail, clampedTail, 1)).toBe(0);

    // Inside-slab rising arch on small ring (distM > dReenter, dir.z > 0) still bypasses the
    // near/downward fast path cleanly and shades the distant terrain without distortion.
    const small = skyPresetById('small').spec;
    renderer.setRing(small);
    ground.maxDistM = 11_000_000;
    ground.albedo = [0.0, 0.0, 0.0];
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 6_000,
        yaw: 0,
        pitch: 0.45,
        fovRad: (60 * Math.PI) / 180,
        timeS: timeForDayFraction(small, 0, 0.5),
      },
      true,
    );
    atmos.setEnabled(false);
    const archRaw = (await captureFrame(renderer)).rgba;
    atmos.setEnabled(true);
    const archHazed = (await captureFrame(renderer)).rgba;
    expect(diffFraction(archRaw, archHazed, 2)).toBeGreaterThan(0.1);
  });

  it('reports usingF16 parity, keeps extreme HDR star radiance finite via ATMOS_HDR_CAP, and emits zero GPU validation errors', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const expectedF16 = adapter.features.has('shader-f16');
    const ring = skyPresetById('orbital').spec;
    const ground = new FlatGroundTestPass();
    ground.maxDistM = 350_000;
    ground.albedo = [0, 0, 0];
    const atmos = createAtmospherePass();
    const { renderer, view } = await makeRenderer([createSkyPass(), ground, atmos], ring);

    expect(atmos.usingF16).toBe(expectedF16);

    const dev = renderer.device;
    expect(dev).not.toBeNull();
    dev?.pushErrorScope('validation');

    // Extreme HDR star radiance (1e6 : 1e5 : 1e3) must stay strictly finite & hue-preserving
    // (warm red >> blue after clamping to ATMOS_HDR_CAP = 32), never overflowing rgba16float into NaN/whiteout.
    const extremeStarRing: RingSpec = {
      ...ring,
      star: { ...ring.star, colorRGB: [1e6, 1e5, 1e3] },
    };
    renderer.setRing(extremeStarRing);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 320,
        yaw: 0,
        pitch: -0.04,
        fovRad: (45 * Math.PI) / 180,
        timeS: timeForDayFraction(extremeStarRing, 0, 0.5),
      },
      true,
    );
    const img = (await captureFrame(renderer)).rgba;
    const groundMean = rowMeanRgb(img, Math.floor(H * 0.72));
    expect(groundMean[0]).toBeGreaterThan(200);
    expect(groundMean[0]).toBeGreaterThan(groundMean[2] + 50);

    const gpuErr = await dev?.popErrorScope();
    expect(gpuErr).toBeNull();

    atmos.destroy();
    expect(atmos.usingF16).toBe(false);
  });
});
