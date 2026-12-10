// Browser WebGPU tests for render-atmosphere-hifi (docs/tasks/render-atmosphere-hifi.md, #154):
// - pass discovery behind `?flags=atmo-hifi` (order 20; M1 untouched when flag off)
// - all 4 compute pipelines (transmittance, multi-scatter, skyview, skylight, froxel) + apply + hifi-sky compile & run error-free
// - zero visible terrain/sky seam across preset horizons & depth == 0 untouched
// - tier switch (`laptop` 16 slices <-> `hero` 32 slices + light shafts) & `archBrightness` dial
// - 128x72 software golden check (`SkyPass/HifiSkyPass + TerrainPass + AtmosphereHifiApplyPass`)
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
import * as atmoHifiApplyPassModule from '../atmo-hifi-apply/pass.ts';
import * as atmospherePassModule from '../atmosphere/pass.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import * as hifiSkyPassModule from '../hifi-sky/pass.ts';
import { ringAirThicknessM } from '../sky/geometry.ts';
import { buildOneillCylinderRingSpec } from '../sky/oneill.ts';
import * as skyPassModule from '../sky/pass.ts';
import { skyPresetById } from '../sky/presets.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { createSelectScratch, selectTilesInto } from '../terrain/select.ts';
import { generateSyntheticTile } from '../terrain/synthetic.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { AtmosphereHifiApplyPass } from './apply-pass.ts';
import { computeHifiSkyStarCover, HifiSkyPass, selectHifiSkyStarMode } from './hifi-sky-pass.ts';
import * as atmosphereHifiPassModule from './pass.ts';
import { createAtmosphereHifiPass, flag as hifiFlag } from './pass.ts';

const W = 128;
const H = 72;
const GOLDEN_PATH = 'src/atmosphere-hifi/__golden__/atmo-hifi-seam-128x72.json';

let cachedAdapter: GPUAdapter | null | undefined;
async function getWebGpuAdapter(): Promise<GPUAdapter | null> {
  if (cachedAdapter !== undefined) return cachedAdapter;
  cachedAdapter = (await navigator.gpu?.requestAdapter()) ?? null;
  return cachedAdapter;
}

async function hasWebGpu(): Promise<boolean> {
  return (await getWebGpuAdapter()) !== null;
}

async function isSoftwareWebGpu(): Promise<boolean> {
  return isSoftwareWebGpuAdapter(await getWebGpuAdapter());
}

async function waitFor(cond: () => boolean, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting for passes');
    await new Promise((r) => setTimeout(r, 10));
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

function rowMeanRgb(rgba: Uint8Array, y: number): [number, number, number] {
  const row = y * W * 4;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let x = 0; x < W; x++) {
    const i = row + x * 4;
    r += rgba[i] ?? 0;
    g += rgba[i + 1] ?? 0;
    b += rgba[i + 2] ?? 0;
  }
  return [r / W, g / W, b / W];
}

function luma(rgb: readonly [number, number, number]): number {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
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

const TEST_GROUND_WGSL = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct GroundParams {
  geom: vec4<f32>,
  color: vec4<f32>,
};

@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var<uniform> params: GroundParams;

struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) relPos: vec3<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vid: u32) -> VOut {
  let gx = vid % 33u;
  let gy = vid / 33u;
  let uNorm = (f32(gx) / 32.0) * 2.0 - 1.0;
  let vNorm = (f32(gy) / 32.0);
  let maxDist = params.geom.x;
  let ds = (vNorm * vNorm) * maxDist;
  let du = uNorm * min(params.geom.y, max(ds * 2.2, 2000.0));
  let relZ = (ds * ds) / (2.0 * params.geom.z) - params.geom.w;
  let rel = vec3<f32>(ds, du, relZ);
  var out: VOut;
  out.pos = frame.viewProj * vec4<f32>(rel, 1.0);
  out.relPos = rel;
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4<f32> {
  return vec4<f32>(params.color.rgb, 1.0);
}
`;

class FlatGroundTestPass implements RenderPass {
  readonly name = 'ground-test';
  readonly order = 200;
  maxDistM = 350_000;
  albedo: [number, number, number] = [0.22, 0.2, 0.16];
  #device: GPUDevice | null = null;
  #pipe: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #buf: GPUBuffer | null = null;
  #bg: GPUBindGroup | null = null;
  #boundFrame: GPUBuffer | null = null;
  #idx: GPUBuffer | null = null;
  #idxCount = 0;

  async init(device: GPUDevice): Promise<void> {
    this.#device = device;
    this.#layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    this.#buf = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const mod = device.createShaderModule({ code: TEST_GROUND_WGSL });
    this.#pipe = await device.createRenderPipelineAsync({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.#layout] }),
      vertex: { module: mod, entryPoint: 'vs' },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: SCENE_COLOR_FORMAT }] },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    const idx = new Uint16Array(32 * 32 * 6);
    let k = 0;
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 32; x++) {
        const a = y * 33 + x;
        const b = a + 1;
        const c = a + 33;
        const d = c + 1;
        idx[k++] = a;
        idx[k++] = b;
        idx[k++] = c;
        idx[k++] = b;
        idx[k++] = d;
        idx[k++] = c;
      }
    }
    this.#idxCount = idx.length;
    this.#idx = device.createBuffer({
      size: idx.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this.#idx, 0, idx);
  }

  setRing(): void {}

  encode(ctx: FrameContext): void {
    if (!this.#device || !this.#pipe || !this.#layout || !this.#buf || !this.#idx) return;
    if (!this.#bg || this.#boundFrame !== ctx.frameUniforms) {
      this.#bg = this.#device.createBindGroup({
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: this.#buf } },
        ],
      });
      this.#boundFrame = ctx.frameUniforms;
    }
    const data = new Float32Array([
      this.maxDistM,
      ctx.ring.widthM * 0.45,
      ctx.ring.radiusM,
      ctx.view.h,
      this.albedo[0],
      this.albedo[1],
      this.albedo[2],
      1,
    ]);
    this.#device.queue.writeBuffer(this.#buf, 0, data);
    const p = ctx.encoder.beginRenderPass({
      colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
      depthStencilAttachment: { view: ctx.depthView, depthLoadOp: 'load', depthStoreOp: 'store' },
    });
    p.setPipeline(this.#pipe);
    p.setBindGroup(0, this.#bg);
    p.setIndexBuffer(this.#idx, 'uint16');
    p.drawIndexed(this.#idxCount);
    p.end();
  }

  destroy(): void {
    this.#buf?.destroy();
    this.#idx?.destroy();
  }
}

const renderers: Renderer[] = [];
const suiteRenderers: Renderer[] = [];
let sharedSkyHandle: {
  prepare: ReturnType<typeof createAtmosphereHifiPass>;
  hifiSky: HifiSkyPass;
  renderer: Renderer;
  view: FakeView;
  errors: unknown[];
} | null = null;
afterEach(() => {
  for (const r of renderers.splice(0)) r.destroy();
});
afterAll(() => {
  for (const r of suiteRenderers.splice(0)) r.destroy();
  sharedSkyHandle = null;
});

async function makeRenderer(
  passes: RenderPass[],
  ring: RingSpec,
  quality: 'low' | 'high' = 'high',
  trackSuite = false,
): Promise<{ renderer: Renderer; view: FakeView; errors: unknown[] }> {
  const view = new FakeView();
  const errors: unknown[] = [];
  const renderer = new Renderer({
    size: { width: W, height: H },
    quality,
    flags: new Set([hifiFlag]),
    view,
    passes: passes.map((p) => ({ id: p.name, module: { default: () => p } })),
    onFatal: (reason) => errors.push(reason),
  });
  (trackSuite ? suiteRenderers : renderers).push(renderer);
  await renderer.start();
  renderer.setRing(ring);
  await waitFor(() => renderer.stats.passes.length === passes.length);
  return { renderer, view, errors };
}

describe('AtmosphereHifi (WebGPU)', () => {
  async function getSharedSkyRenderer(ring: RingSpec) {
    if (!sharedSkyHandle) {
      const prepare = createAtmosphereHifiPass();
      const hifiSky = new HifiSkyPass(prepare);
      const { renderer, view, errors } = await makeRenderer([prepare, hifiSky], ring, 'high', true);
      sharedSkyHandle = { prepare, hifiSky, renderer, view, errors };
    } else {
      sharedSkyHandle.errors.length = 0;
      sharedSkyHandle.prepare.setDials({
        hazeScale: 1,
        archBrightness: 1,
      });
      sharedSkyHandle.renderer.setRing(ring);
    }
    return sharedSkyHandle;
  }

  it('is discovered strictly behind ?flags=atmo-hifi at order 20 and supersedes M1 sky and atmosphere', () => {
    const all: PassEntry[] = [
      { id: 'atmosphere-hifi', module: atmosphereHifiPassModule },
      { id: 'hifi-sky', module: hifiSkyPassModule },
      { id: 'atmo-hifi-apply', module: atmoHifiApplyPassModule },
      { id: 'sky', module: skyPassModule },
      { id: 'atmosphere', module: atmospherePassModule },
    ];
    const hifi = all.find((e) => e.id === 'atmosphere-hifi');
    expect(hifi).toBeDefined();
    expect(hifi?.module.flag).toBe('atmo-hifi');
    expect(enabledPasses(all, new Set()).some((e) => e.id === 'atmosphere-hifi')).toBe(false);
    expect(enabledPasses(all, new Set(['atmo-hifi'])).some((e) => e.id === 'atmosphere-hifi')).toBe(
      true,
    );
    const activeIds = enabledPasses(
      all,
      new Set(['render-sky', 'render-atmosphere', 'atmo-hifi']),
    ).map((e) => e.id);
    expect(activeIds).toContain('atmosphere-hifi');
    expect(activeIds).toContain('hifi-sky');
    expect(activeIds).toContain('atmo-hifi-apply');
    expect(activeIds).not.toContain('sky');
    expect(activeIds).not.toContain('atmosphere');
    const p = createAtmosphereHifiPass();
    expect(p.order).toBe(PASS_ORDER.prepare);
    expect(p.order).toBe(20);
  });

  it('builds froxels, skylight, and hifi-sky cleanly across tiers, dials, and horizon seams', async () => {
    if (!(await hasWebGpu())) return;
    const orbital = skyPresetById('orbital').spec;
    const prepare = createAtmosphereHifiPass();
    const hifiSky = new HifiSkyPass(prepare);
    const ground = new FlatGroundTestPass();
    ground.maxDistM = 350_000;
    ground.albedo = [0.5, 0.5, 0.5];
    const apply = new AtmosphereHifiApplyPass(prepare);

    const { renderer, view, errors } = await makeRenderer(
      [prepare, ground, hifiSky, apply],
      orbital,
      'high',
    );

    const pose = {
      ts0: 0,
      s: 0,
      u: 0,
      h: 4_000,
      yaw: 0,
      pitch: -0.02,
      fovRad: (45 * Math.PI) / 180,
      timeS: timeForDayFraction(orbital, 0, 0.5),
    };
    view.set(pose, true);

    apply.setEnabled(false);
    const rawNoon = (await captureFrame(renderer)).rgba;
    apply.setEnabled(true);
    const hifiNoon = (await captureFrame(renderer)).rgba;

    expect(errors).toEqual([]);
    const supportsF16 = Boolean(renderer.device?.features.has('shader-f16'));
    expect(prepare.usingF16).toBe(supportsF16);
    expect(prepare.lastUsedF16).toBe(supportsF16);
    expect(apply.usingF16).toBe(supportsF16);
    expect(apply.lastUsedF16).toBe(supportsF16);
    expect(hifiSky.usingF16).toBe(supportsF16);
    expect(hifiSky.lastUsedF16).toBe(supportsF16);
    expect(prepare.stats.tier).toBe('hero');
    expect(prepare.stats.lutRebuilds).toBe(1);
    expect(prepare.stats.froxelUpdates).toBeGreaterThanOrEqual(2);
    await waitFor(() => prepare.stats.skyLight.up[2] > 0);
    expect(prepare.stats.skyLight.up[2]).toBeGreaterThan(0);

    // Explicit opt-in CPU diagnostic reflects orbital twilight sky glow across horizon.
    const duskDiag = prepare.computeDiagnosticSkyLightCpu({
      ring: orbital,
      view: { ...pose, ts0: 0 },
      timeS: timeForDayFraction(orbital, 0, 0.248),
      quality: 'high',
    });
    expect(duskDiag.up[2]).toBeGreaterThan(0);

    // Pure sky pixels (upper row, depth == 0) are untouched by AtmosphereHifiApplyPass.
    expect(diffFraction(rawNoon.subarray(0, W * 12 * 4), hifiNoon.subarray(0, W * 12 * 4), 0)).toBe(
      0,
    );

    // Aerial perspective smooths the terrain/sky horizon step substantially.
    // The terrain/sky boundary is the largest row-to-row step in the frame drawn without
    // aerial perspective. It measures 24.7 on software WebGPU; it was 25.2 before the far
    // haze reached the far floor near the horizon, so a fixed "> 25" search no longer finds it.
    let boundaryY = -1;
    let boundaryStep = 0;
    for (let y = 5; y < H - 10; y++) {
      const step = Math.abs(luma(rowMeanRgb(rawNoon, y - 1)) - luma(rowMeanRgb(rawNoon, y)));
      if (step > boundaryStep) {
        boundaryStep = step;
        boundaryY = y;
      }
    }
    expect(boundaryY).toBeGreaterThan(0);
    expect(boundaryStep).toBeGreaterThan(15);
    const rawStep = Math.abs(
      luma(rowMeanRgb(rawNoon, boundaryY - 1)) - luma(rowMeanRgb(rawNoon, boundaryY)),
    );
    const hifiStep = Math.abs(
      luma(rowMeanRgb(hifiNoon, boundaryY - 1)) - luma(rowMeanRgb(hifiNoon, boundaryY)),
    );
    expect(hifiStep).toBeLessThan(rawStep * 0.45);

    // Quality tier switch updates froxel allocation cleanly (`hero` 32 -> `laptop` 16 slices).
    renderer.setQuality('low');
    renderer.frame();
    expect(prepare.stats.tier).toBe('laptop');
    expect(prepare.resources?.froxelSlices).toBe(16);
    renderer.setQuality('high');
    renderer.frame();
    expect(prepare.stats.tier).toBe('hero');
    expect(prepare.resources?.froxelSlices).toBe(32);

    // archBrightness dial visibly brightens the curved arch on a small ring looking up.
    const small = skyPresetById('small').spec;
    renderer.setRing(small);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 100,
        yaw: 0,
        pitch: 0.75,
        fovRad: (65 * Math.PI) / 180,
        timeS: timeForDayFraction(small, 0, 0.5),
      },
      true,
    );
    prepare.setDials({ archBrightness: 0.25 });
    const dimArch = (await captureFrame(renderer)).rgba;
    prepare.setDials({ archBrightness: 2.5 });
    const brightArch = (await captureFrame(renderer)).rgba;
    expect(luma(rowMeanRgb(brightArch, 10))).toBeGreaterThan(luma(rowMeanRgb(dimArch, 10)));
    expect(errors).toEqual([]);
  }, 120_000);

  it('keeps the haze over the far arch continuous across the ray that grazes the top of the air', async () => {
    if (!(await hasWebGpu())) return;
    const small = skyPresetById('small').spec;
    const { renderer, view, errors } = await getSharedSkyRenderer(small);

    // Below this elevation a view ray stays inside the air layer all the way to the far floor;
    // above it the ray leaves the air and re-enters. The far haze must not step where the two
    // cases meet (it did: a straight seam across the base of the arch on small rings).
    const camH = 80;
    const airM = ringAirThicknessM(small);
    const tangentEl = Math.acos((small.radiusM - airM) / (small.radiusM - camH));
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: camH,
        yaw: 0,
        // The grazing ray sits between rows H/2 - 1 and H/2.
        pitch: tangentEl,
        fovRad: (12 * Math.PI) / 180,
        timeS: timeForDayFraction(small, 0, 0.5),
      },
      true,
    );
    const img = (await captureFrame(renderer)).rgba;
    expect(errors).toEqual([]);

    const centreLuma = (y: number): number => {
      let sum = 0;
      for (let x = W / 2 - 12; x < W / 2 + 12; x++) {
        const i = (y * W + x) * 4;
        sum += luma([img[i] ?? 0, img[i + 1] ?? 0, img[i + 2] ?? 0]);
      }
      return sum / 24;
    };
    const profile: number[] = [];
    for (let y = H / 2 - 12; y < H / 2 + 12; y++) profile.push(centreLuma(y));
    let maxStep = 0;
    for (let k = 1; k < profile.length; k++) {
      maxStep = Math.max(maxStep, Math.abs((profile[k] ?? 0) - (profile[k - 1] ?? 0)));
    }
    console.log(
      `small-ring grazing-ray luma, rows ${H / 2 - 12}..${H / 2 + 11}: ${profile.map((v) => v.toFixed(1)).join(' ')} (max step ${maxStep.toFixed(1)})`,
    );
    // The arch is in view and lit, so the profile is not flat black or clipped white.
    expect(Math.max(...profile)).toBeGreaterThan(20);
    expect(Math.min(...profile)).toBeLessThan(250);
    // Measured on software WebGPU: 12.3 with the seam, 1.1 without.
    expect(maxStep).toBeLessThan(4);
  }, 120_000);

  it('matches the 128x72 golden render with HifiSky + Terrain + AtmosphereHifiApply', async () => {
    if (!(await hasWebGpu())) return;
    const ring = skyPresetById('orbital').spec;
    const prepare = createAtmosphereHifiPass();
    const hifiSky = new HifiSkyPass(prepare);
    const terrain = new TerrainPass({ initialQuality: 'low' });
    const apply = new AtmosphereHifiApplyPass(prepare);

    const { renderer, view, errors } = await makeRenderer(
      [prepare, terrain, hifiSky, apply],
      ring,
      'high',
    );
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
    const warmupFrames = (await isSoftwareWebGpu()) ? 1 : 3;
    for (let i = 0; i < warmupFrames; i++) renderer.frame();
    await renderer.device?.queue.onSubmittedWorkDone();

    const m = await measureBudget(() => {
      renderer.frame();
    });
    await renderer.device?.queue.onSubmittedWorkDone();
    console.log(
      `atmo-hifi CPU per frame (software WebGPU, not a performance figure): ${m.normalisedMs.toFixed(3)} ms (raw=${m.ms.toFixed(3)} ms, factor=${m.runnerFactor.toFixed(2)}x)`,
    );
    // Real budget: FRAME_BUDGET_MS.renderCpu (3 ms) for the full 3-pass render frame
    // (HifiSky + Terrain + AtmosphereHifiApply); shared CI machines fail only at 10x
    // (AGENTS.md rule 9), normalised by runner speed via measureBudget.
    expect(m.normalisedMs).toBeLessThan(FRAME_BUDGET_MS.renderCpu * 10);
    expect(errors).toEqual([]);

    const img = (await captureFrame(renderer)).rgba;
    await verifyOrWriteGolden(GOLDEN_PATH, img);
  }, 120_000);

  it('skips the apply render pass on vacuum rings and covers all specialized sky star modes', async () => {
    if (!(await hasWebGpu())) return;
    const orbital = skyPresetById('orbital').spec;
    const vacuum: RingSpec = {
      ...orbital,
      atmosphere: { ...orbital.atmosphere, density: 0, haze: 0 },
    };
    const prepare = createAtmosphereHifiPass();
    const hifiSky = new HifiSkyPass(prepare);
    const apply = new AtmosphereHifiApplyPass(prepare);
    const { renderer, view, errors } = await makeRenderer(
      [prepare, hifiSky, apply],
      orbital,
      'high',
    );
    const device = renderer.device;
    expect(device).toBeTruthy();
    if (!device) return;

    // Exercise specialized inside-air pipelines across noon (starMode 0), dusk (1), and night (2).
    for (const tf of [0.5, 0.255, 0.0]) {
      view.set(
        {
          ts0: 0,
          s: 0,
          u: 0,
          h: 600,
          yaw: 0.1,
          pitch: 0.04,
          fovRad: (68 * Math.PI) / 180,
          timeS: timeForDayFraction(orbital, 0, tf),
        },
        true,
      );
      await captureFrame(renderer);
    }
    expect(prepare.resources?.isVacuum).toBe(false);

    // Count `beginRenderPass` calls with label `atmo-hifi apply` on vacuum vs breathable rings.
    let applyPasses = 0;
    const origCreateEncoder = device.createCommandEncoder.bind(device);
    device.createCommandEncoder = (desc?: GPUCommandEncoderDescriptor) => {
      const enc = origCreateEncoder(desc);
      const origBegin = enc.beginRenderPass.bind(enc);
      enc.beginRenderPass = (rpDesc: GPURenderPassDescriptor) => {
        if (rpDesc.label === 'atmo-hifi apply') applyPasses++;
        return origBegin(rpDesc);
      };
      return enc;
    };
    try {
      renderer.setRing(vacuum);
      await captureFrame(renderer);
      expect(prepare.resources?.isVacuum).toBe(true);
      expect(applyPasses).toBe(0);

      renderer.setRing(orbital);
      await captureFrame(renderer);
      expect(prepare.resources?.isVacuum).toBe(false);
      expect(applyPasses).toBeGreaterThanOrEqual(1);
    } finally {
      device.createCommandEncoder = origCreateEncoder;
    }
    expect(errors).toEqual([]);
  }, 120_000);

  it('retains full stars in thin/high air and transitions continuously across star-mode and air boundaries', async () => {
    if (!(await hasWebGpu())) return;
    const orbital = skyPresetById('orbital').spec;
    const airM = ringAirThicknessM(orbital);
    const thin: RingSpec = {
      ...orbital,
      atmosphere: { ...orbital.atmosphere, density: 0.1 },
    };

    // Conservative CPU gate stays in mode 2 (starCover === 0) for thin air, dim stars, high air, and rim edges.
    expect(
      selectHifiSkyStarMode(computeHifiSkyStarCover(true, 1, 0.1, 0.016, 1, 600, airM, 0)),
    ).toBe(2);
    expect(
      selectHifiSkyStarMode(computeHifiSkyStarCover(true, 1, 1, 0.16, 0.2, 600, airM, 0)),
    ).toBe(2);
    expect(
      selectHifiSkyStarMode(computeHifiSkyStarCover(true, 1, 1, 0.16, 1, airM * 0.5, airM, 0)),
    ).toBe(2);
    expect(selectHifiSkyStarMode(computeHifiSkyStarCover(true, 1, 1, 0.16, 1, 600, airM, 1))).toBe(
      2,
    );
    expect(selectHifiSkyStarMode(computeHifiSkyStarCover(true, 1, 1, 0.16, 1, 600, airM, 0))).toBe(
      0,
    );

    const { renderer, view, errors } = await getSharedSkyRenderer(orbital);
    const vTau = 0.16;
    const findHeightForStarCover = (target: number): number => {
      let lo = 0;
      let hi = airM;
      for (let i = 0; i < 40; i++) {
        const mid = 0.5 * (lo + hi);
        if (computeHifiSkyStarCover(true, 1, 1, vTau, 1, mid, airM, 0) > target) lo = mid;
        else hi = mid;
      }
      return 0.5 * (lo + hi);
    };
    const renderZenith = async (ring: RingSpec, h: number, timeFrac: number) => {
      renderer.setRing(ring);
      view.set(
        {
          ts0: 0,
          s: 0,
          u: 0,
          h,
          yaw: 0.4,
          pitch: 1.25,
          fovRad: (68 * Math.PI) / 180,
          timeS: timeForDayFraction(ring, 0, timeFrac),
        },
        true,
      );
      return (await captureFrame(renderer)).rgba;
    };

    // Crossing starMode 2 -> 1 (starCover 0.22) and 1 -> 0 (starCover 0.85) at fixed timeFrac
    // (bit-identical inertial star rotation) produces zero pixel change across the entire frame.
    const hMode2 = findHeightForStarCover(0.2199);
    const hMode1Lo = findHeightForStarCover(0.2201);
    expect(
      selectHifiSkyStarMode(computeHifiSkyStarCover(true, 1, 1, vTau, 1, hMode2, airM, 0)),
    ).toBe(2);
    expect(
      selectHifiSkyStarMode(computeHifiSkyStarCover(true, 1, 1, vTau, 1, hMode1Lo, airM, 0)),
    ).toBe(1);
    expect(
      diffFraction(
        await renderZenith(orbital, hMode2, 0.5),
        await renderZenith(orbital, hMode1Lo, 0.5),
        1,
      ),
    ).toBe(0);

    const hMode1Hi = findHeightForStarCover(0.8499);
    const hMode0 = findHeightForStarCover(0.8501);
    expect(
      selectHifiSkyStarMode(computeHifiSkyStarCover(true, 1, 1, vTau, 1, hMode1Hi, airM, 0)),
    ).toBe(1);
    expect(
      selectHifiSkyStarMode(computeHifiSkyStarCover(true, 1, 1, vTau, 1, hMode0, airM, 0)),
    ).toBe(0);
    expect(
      diffFraction(
        await renderZenith(orbital, hMode1Hi, 0.5),
        await renderZenith(orbital, hMode0, 0.5),
        1,
      ),
    ).toBe(0);

    // Crossing the upper-atmosphere fade knee (altCover reaching 0 at ~8,818 m for airM = 30 km)
    // at noon and the insideAir shell boundary (airM) at night both stay continuous (±10 m avoids
    // changing the physical Rayleigh column depth across the frame).
    const hAltKnee = Math.max(1000, airM * 0.28) * -Math.log(0.35);
    expect(computeHifiSkyStarCover(true, 1, 1, vTau, 1, hAltKnee - 10, airM, 0)).toBeGreaterThan(0);
    expect(computeHifiSkyStarCover(true, 1, 1, vTau, 1, hAltKnee + 10, airM, 0)).toBe(0);
    expect(
      diffFraction(
        await renderZenith(orbital, hAltKnee - 10, 0.5),
        await renderZenith(orbital, hAltKnee + 10, 0.5),
        1,
      ),
    ).toBe(0);
    expect(
      diffFraction(
        await renderZenith(orbital, airM - 10, 0.0),
        await renderZenith(orbital, airM + 10, 0.0),
        1,
      ),
    ).toBe(0);

    // Thin daytime atmosphere retains distinct star pixels above the dark zenith background.
    const thinDay = await renderZenith(thin, 600, 0.5);
    let minL = 255;
    let maxL = 0;
    for (let i = 0; i < thinDay.length; i += 4) {
      const y = luma([thinDay[i] ?? 0, thinDay[i + 1] ?? 0, thinDay[i + 2] ?? 0]);
      if (y < minL) minL = y;
      if (y > maxL) maxL = y;
    }
    expect(maxL - minL).toBeGreaterThan(20);
    expect(errors).toEqual([]);
  }, 120_000);

  it('auto-discovers HifiSkyPass and AtmosphereHifiApplyPass via Renderer and skips legacy M1 sky/atmosphere (#736)', async () => {
    if (!(await hasWebGpu())) return;
    const orbital = skyPresetById('orbital').spec;
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 600,
        yaw: 0,
        pitch: 0.15,
        fovRad: (60 * Math.PI) / 180,
        timeS: timeForDayFraction(orbital, 0, 0.5),
      },
      true,
    );
    const errors: string[] = [];
    const renderer = new Renderer({
      size: { width: W, height: H },
      flags: new Set(['render-sky', 'render-atmosphere', hifiFlag]),
      quality: 'high',
      view,
      input: null,
      onFatal: (reason) => errors.push(reason),
    });
    try {
      renderer.setRing(orbital);
      await renderer.start();
      await waitFor(() => renderer.stats.passes.includes('atmo-hifi-apply'));
      expect(renderer.stats.passes).toEqual(['atmosphere-hifi', 'hifi-sky', 'atmo-hifi-apply']);

      const device = renderer.device;
      if (!device) throw new Error('expected GPUDevice');
      device.pushErrorScope('validation');
      const frame = await captureFrame(renderer);
      await device.queue.onSubmittedWorkDone();
      const err = await device.popErrorScope();
      expect(err).toBeNull();
      expect(errors).toEqual([]);

      let sum = 0;
      for (let i = 0; i < frame.rgba.length; i += 4) {
        sum += (frame.rgba[i] ?? 0) + (frame.rgba[i + 1] ?? 0) + (frame.rgba[i + 2] ?? 0);
      }
      expect(sum).toBeGreaterThan(0);
    } finally {
      renderer.destroy();
    }
  }, 60_000);

  it('renders bright daytime blue upper sky (not black outer hull) when camera dips below datum in a basin (#793)', async () => {
    if (!(await hasWebGpu())) return;
    const orbital = skyPresetById('orbital').spec;
    const { renderer, view, errors } = await getSharedSkyRenderer(orbital);
    const dayTimeS = timeForDayFraction(orbital, 0, 0.45);

    const renderAtH = async (h: number) => {
      view.set(
        {
          ts0: 2,
          s: 12,
          u: -48,
          h,
          yaw: 2.85,
          pitch: 0.24,
          fovRad: (60 * Math.PI) / 180,
          timeS: dayTimeS,
        },
        true,
      );
      return (await captureFrame(renderer)).rgba;
    };

    const above = await renderAtH(22);
    const dipping = await renderAtH(-0.1);
    const basin = await renderAtH(-203.4);
    expect(errors).toEqual([]);

    const topMean = (rgba: Uint8Array): [number, number, number] => {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let y = 4; y < 24; y++) {
        for (let x = 16; x < W - 16; x++) {
          const i = (y * W + x) * 4;
          r += rgba[i] ?? 0;
          g += rgba[i + 1] ?? 0;
          b += rgba[i + 2] ?? 0;
          n++;
        }
      }
      return [r / n, g / n, b / n];
    };

    const mAbove = topMean(above);
    const mDip = topMean(dipping);
    const mBasin = topMean(basin);
    // Daytime upper sky must stay blue and bright (not dark exterior outer hull ~20/255).
    expect(mDip[2]).toBeGreaterThan(100);
    expect(mDip[2]).toBeGreaterThan(mDip[0]);
    expect(Math.abs(mDip[2] - mAbove[2])).toBeLessThan(12);
    expect(mBasin[2]).toBeGreaterThan(100);
    expect(Math.abs(mBasin[2] - mAbove[2])).toBeLessThan(12);
  }, 60_000);

  it('renders closed O’Neill cylinder end caps cleanly in HifiSkyPass without errors (#2219)', async () => {
    if (!(await hasWebGpu())) return;
    const base = skyPresetById('orbital').spec;
    const islandThree = buildOneillCylinderRingSpec(base, 'island-three');
    const openSameScale = { ...islandThree, ends: 'rim' as const };
    const dayTimeS = timeForDayFraction(islandThree, 0, 0.44);

    const { prepare, hifiSky, renderer, view, errors } = await getSharedSkyRenderer(openSameScale);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 120,
        yaw: Math.PI / 2,
        pitch: 0.19,
        fovRad: 1.2,
        timeS: dayTimeS,
      },
      true,
    );
    const openFrame = (await captureFrame(renderer)).rgba;

    renderer.setRing(islandThree);
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 120,
        yaw: Math.PI / 2,
        pitch: 0.19,
        fovRad: 1.2,
        timeS: dayTimeS,
      },
      true,
    );
    const cappedFrame = (await captureFrame(renderer)).rgba;
    expect(errors).toEqual([]);

    let changed = 0;
    const total = cappedFrame.length / 4;
    for (let i = 0; i < cappedFrame.length; i += 4) {
      const dr = Math.abs((cappedFrame[i] ?? 0) - (openFrame[i] ?? 0));
      const dg = Math.abs((cappedFrame[i + 1] ?? 0) - (openFrame[i + 1] ?? 0));
      const db = Math.abs((cappedFrame[i + 2] ?? 0) - (openFrame[i + 2] ?? 0));
      if (dr > 10 || dg > 10 || db > 10) changed++;
    }
    expect(changed / total).toBeGreaterThan(0.05);

    const cx = (Math.floor(H / 2) * W + Math.floor(W / 2)) * 4;
    const centerLuma =
      0.2126 * (cappedFrame[cx] ?? 0) +
      0.7152 * (cappedFrame[cx + 1] ?? 0) +
      0.0722 * (cappedFrame[cx + 2] ?? 0);
    expect(centerLuma).toBeGreaterThan(35);

    // Option B banded cylinder (bands = 6 -> 3 land + 3 window strips + 45° solar mirrors)
    // differs cleanly from continuous Option A overhead with 0 WebGPU validation errors.
    const banded = buildOneillCylinderRingSpec(base, 'island-three-banded');
    view.set(
      { ts0: 0, s: 0, u: 0, h: 1_200, yaw: 0.45, pitch: 0.55, fovRad: 1.35, timeS: dayTimeS },
      true,
    );
    const optAFrame = (await captureFrame(renderer)).rgba;

    renderer.setRing(banded);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 1_200, yaw: 0.45, pitch: 0.55, fovRad: 1.35, timeS: dayTimeS },
      true,
    );
    const optBFrame = (await captureFrame(renderer)).rgba;
    expect(errors).toEqual([]);

    let bandChanged = 0;
    for (let i = 0; i < optBFrame.length; i += 4) {
      const dr = Math.abs((optBFrame[i] ?? 0) - (optAFrame[i] ?? 0));
      const dg = Math.abs((optBFrame[i + 1] ?? 0) - (optAFrame[i + 1] ?? 0));
      const db = Math.abs((optBFrame[i + 2] ?? 0) - (optAFrame[i + 2] ?? 0));
      if (dr > 10 || dg > 10 || db > 10) bandChanged++;
    }
    expect(bandChanged / total).toBeGreaterThan(0.08);

    // Verify shader-f16 telemetry, 0-byte steady-state reducedMotion upload skip, and NaN/1e6 HDR
    // resilience on real WebGPU with 0 GPU validation errors.
    const supportsF16 = Boolean(renderer.device?.features.has('shader-f16'));
    expect(hifiSky.usingF16).toBe(supportsF16);
    expect(hifiSky.lastUsedF16).toBe(supportsF16);

    prepare.setReducedMotion(true);
    hifiSky.setReducedMotion(true);
    renderer.setRing(base);
    view.set(
      { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.25, fovRad: 1.2, timeS: dayTimeS },
      true,
    );
    const rm0 = (await captureFrame(renderer)).rgba;
    view.set(
      { ts0: 0, s: 0, u: 0, h: 50, yaw: 0, pitch: 0.25, fovRad: 1.2, timeS: dayTimeS + 3600 },
      true,
    );
    const rm1 = (await captureFrame(renderer)).rgba;
    expect(rm1).toEqual(rm0);
    expect(prepare.lastUploadedBytes).toBe(0);
    expect(hifiSky.lastUploadedBytes).toBe(0);
    prepare.setReducedMotion(false);
    hifiSky.setReducedMotion(false);

    // Extreme 1e6 star radiance and poisoned NaN/+Inf star/tint stay finite with 0 validation errors.
    renderer.setRing({
      ...base,
      star: { ...base.star, colorRGB: [1e6, 8e5, 6e5] as [number, number, number] },
    });
    const extremeFrame = (await captureFrame(renderer)).rgba;
    expect(
      0.2126 * (extremeFrame[cx] ?? 0) +
        0.7152 * (extremeFrame[cx + 1] ?? 0) +
        0.0722 * (extremeFrame[cx + 2] ?? 0),
    ).toBeGreaterThan(15);

    renderer.setRing({
      ...base,
      star: {
        ...base.star,
        colorRGB: [Number.NaN, Number.POSITIVE_INFINITY, -5] as [number, number, number],
      },
      atmosphere: {
        ...base.atmosphere,
        tintRGB: [Number.NaN, Number.POSITIVE_INFINITY, -5] as [number, number, number],
      },
    });
    const poisonedFrame = (await captureFrame(renderer)).rgba;
    expect(poisonedFrame.length).toBe(W * H * 4);
    expect(errors).toEqual([]);
  }, 60_000);
});
